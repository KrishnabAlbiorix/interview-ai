import { useState, useCallback, useRef } from "react";
import { useInterviewStore } from "../store/useInterviewStore";

const PROD_BACKEND_URL = (import.meta.env.VITE_BACKEND_URL || "http://localhost:8787").replace(/\/$/, "");
const LOCAL_BACKEND_URL = (import.meta.env.VITE_LOCAL_BACKEND_URL || "http://localhost:8787").replace(/\/$/, "");
const USE_LOCAL = import.meta.env.VITE_USE_LOCAL_BACKEND === "true";

const BACKEND_URL = USE_LOCAL ? LOCAL_BACKEND_URL : PROD_BACKEND_URL;
const BACKEND_WS_URL = BACKEND_URL.startsWith("https")
  ? BACKEND_URL.replace(/^https/, "wss")
  : BACKEND_URL.replace(/^http/, "ws");

export const unlockAudio = () => {
  if (!(window as any)._globalAiAudio) {
    const audio = new Audio();
    // Play a tiny, silent base64 audio file to prove to the browser that the user interacted
    audio.src = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
    audio.play().catch((err) => {
      console.warn("[Speech] Autoplay unlock failed. User may need to click again.", err);
    });
    (window as any)._globalAiAudio = audio;
  }
};

export const useSpeech = () => {
  const [isListening, setIsListening] = useState(false);
  const [liveText, setLiveText] = useState("");
  const { setAiSpeaking, submitCandidateAnswer } = useInterviewStore();

  const wsRef = useRef<WebSocket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const pingIntervalRef = useRef<number | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const pendingTextRef = useRef<string | null>(null);
  // NEW: Keep track of the active microphone stream for proper teardown
  const streamRef = useRef<MediaStream | null>(null);

  // Prevents stale utterance callbacks from firing after we cancel/restart
  const speechLockRef = useRef(0);

  
  // NEW: Keep-Alive Pipeline Refs
  const isMutedRef = useRef(true);
  const isConnectingRef = useRef(false);

  // ==========================================
  // PAUSE: Mute the mic, but KEEP the pipeline alive!
  // ==========================================
  const pauseListening = useCallback(() => {
    isMutedRef.current = true;
    setIsListening(false);
  }, []);

  // ==========================================
  // STOP: Full teardown (Only on unmount or fatal error)
  // ==========================================
  const stopListening = useCallback(() => {
    pauseListening();
    isConnectingRef.current = false;

    if (pingIntervalRef.current) { window.clearInterval(pingIntervalRef.current); pingIntervalRef.current = null; }
    if (processorRef.current) { processorRef.current.disconnect(); processorRef.current.onaudioprocess = null; processorRef.current = null; }
    if (sourceRef.current) { sourceRef.current.disconnect(); sourceRef.current = null; }
    if (wsRef.current) { wsRef.current.close(); wsRef.current = null; }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") { mediaRecorderRef.current.stop(); }
    
    // FIX: Only destroy the microphone tracks when the interview is completely over
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
  }, [pauseListening]);

  // INTERNAL CORE LOGIC: The actual function that connects to the mic and websocket
  const startListeningInternal = useCallback(async () => {
    try {
      const { interviewId, clientId } = useInterviewStore.getState();
      if (!interviewId || !clientId) return;

      // 1. TRUE BACKGROUND: Only connect exactly ONCE per interview.
      if (wsRef.current || isConnectingRef.current) return;
      
      isConnectingRef.current = true;
      const ws = new WebSocket(`${BACKEND_WS_URL}/api/stream?interviewId=${interviewId}&clientId=${clientId}`);
      wsRef.current = ws;

      ws.onopen = async () => {
        isConnectingRef.current = false;
        // FIX: Ensure UI accurately reflects if the AI is currently talking during startup
        const { isAiSpeaking } = useInterviewStore.getState();
        setIsListening(!isAiSpeaking); 

        try {
          // 2. NATIVE AUDIO: Call getUserMedia exactly once. 
          // echoCancellation: true prevents the AI voice from looping back, keeping audio quality high.
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: { sampleRate: 16000, channelCount: 1, echoCancellation: true }
          });
          streamRef.current = stream;

          audioChunksRef.current = [];
          const mediaRecorder = new MediaRecorder(stream);
          mediaRecorderRef.current = mediaRecorder;
          
          mediaRecorder.ondataavailable = (e) => {
            if (e.data.size > 0) audioChunksRef.current.push(e.data);
          };

          mediaRecorder.onstop = () => {
            // Uploads candidate audio when a turn finishes
            const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
            const reader = new FileReader();
            reader.readAsDataURL(blob);
            reader.onloadend = () => {
              const base64data = (reader.result as string).split(",")[1];
              if (pendingTextRef.current) {
                submitCandidateAnswer(pendingTextRef.current, base64data);
                pendingTextRef.current = null;
              }
            };
          };
          
          // Start recording the candidate's first turn
          mediaRecorder.start();

          let audioContext = audioContextRef.current;
          if (!audioContext || audioContext.state === "closed") {
            audioContext = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
            audioContextRef.current = audioContext;
          }
          if (audioContext.state === "suspended") await audioContext.resume().catch(() => {});

          const source = audioContext.createMediaStreamSource(stream);
          sourceRef.current = source;
          const processor = audioContext.createScriptProcessor(4096, 1, 1);
          processorRef.current = processor;

          source.connect(processor);
          processor.connect(audioContext.destination);
          
          processor.onaudioprocess = (e) => {
            if (ws.readyState === WebSocket.OPEN) {
              // 3. CONTINUOUS STREAM: Send audio 24/7. NEVER stop or send 0s. 
              // This keeps VAD perfectly calibrated so first words are NEVER cut off.
              const inputData = e.inputBuffer.getChannelData(0);
              const pcm16 = new Int16Array(inputData.length);
              for (let i = 0; i < inputData.length; i++) {
                pcm16[i] = Math.max(-1, Math.min(1, inputData[i])) * 32767;
              }
              ws.send(pcm16.buffer);
            }
          };

        } catch (err) {
          console.error("[Speech] Mic Access Error:", err);
          isConnectingRef.current = false;
        }
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === "InterviewControl" && data.action === "SubmitAnswer") {
            const { isAiThinking, isAiSpeaking } = useInterviewStore.getState();
            if (isAiThinking || isAiSpeaking) return; // Block ghost submissions

            pendingTextRef.current = data.text;
            // Stop recording this turn to trigger the upload
            if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
              mediaRecorderRef.current.stop();
            } else {
              submitCandidateAnswer(data.text);
              pendingTextRef.current = null;
            }
            // Notice: We NO LONGER pause/mute the mic here. It stays alive.
            
          } else if (data.type === "InterviewControl" && data.action === "KillSession") {
            stopListening();
            window.location.href = "/";
          } else if (data.type === "LiveTranscript" && data.text) {
            const { isAiSpeaking, isAiThinking } = useInterviewStore.getState();
            // Only update UI transcript if the candidate is meant to be speaking
            if (!isAiSpeaking && !isAiThinking) {
              setLiveText(data.text);
            }
          }
        } catch (e) {}
      };

      ws.onclose = () => {
        wsRef.current = null;
        setIsListening(false);
        isConnectingRef.current = false;
      };

    } catch (error) {
      console.error("[Speech] Setup Error:", error);
      isConnectingRef.current = false;
    }
  }, [setLiveText, setIsListening, submitCandidateAnswer]);

  const startListening = useCallback(() => {
    startListeningInternal();
  }, [startListeningInternal]);

  const speak = useCallback(
    async (text: string, messageId?: string, voiceModel?: string, audioBase64?: string) => {
      setAiSpeaking(true);
      setIsListening(false); // Visually update the UI to show it's the AI's turn
      const lockId = ++speechLockRef.current;

      // FIX: WARM UP THE PIPELINE! 
      // This was missing. We must trigger the background mic connection when the interview starts.
      startListeningInternal();

      try {
        const audio = ((window as any)._globalAiAudio as HTMLAudioElement) || new Audio();
        (window as any)._globalAiAudio = audio;

        if (audioBase64) {
          audio.src = `data:audio/mp3;base64,${audioBase64}`;
        } else {
          const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL || "http://localhost:8787").replace(/\/$/, "");
          audio.src = messageId 
            ? `${BACKEND_URL}/api/audio/${messageId}?voice=${voiceModel || 'aura-2-thalia-en'}`
            : `${BACKEND_URL}/api/tts?text=${encodeURIComponent(text)}&voice=${voiceModel || 'aura-2-thalia-en'}`;
          audio.crossOrigin = "anonymous";
        }

        audio.onended = () => {
          if (speechLockRef.current !== lockId) return;
          setAiSpeaking(false);
          setIsListening(true); // Visually turn the mic back on for the candidate's turn

          // Restart recording for the candidate's next answer
          if (mediaRecorderRef.current && mediaRecorderRef.current.state === "inactive") {
            audioChunksRef.current = [];
            mediaRecorderRef.current.start();
          }
        };

        audio.onerror = () => {
          if (speechLockRef.current !== lockId) return;
          setAiSpeaking(false);
          setIsListening(true);
        };

        try {
          await audio.play();
        } catch (playErr: any) {
          if (playErr.name === 'AbortError') return;
          throw playErr;
        }
      } catch (err) {
        console.error("[Speech] Audio Error:", err);
        if (speechLockRef.current !== lockId) return;
        setAiSpeaking(false);
        setIsListening(true);
      }
    },
    [setAiSpeaking, setIsListening, startListeningInternal]
  );

  const cancelSpeech = useCallback(() => {
    speechLockRef.current++;
    const audio = (window as any)._globalAiAudio as HTMLAudioElement;
    if (audio) {
      try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch (e) {}
    }
    stopListening();
  }, [stopListening]);


  return {
    speak,
    startListening, // Exports the safe Gatekeeper
    stopListening,
    cancelSpeech,
    isListening,
    liveText,
  };
};
