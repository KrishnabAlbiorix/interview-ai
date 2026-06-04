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
  const pendingAudioIdRef = useRef<string | null>(null);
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

      if (wsRef.current || isConnectingRef.current) return;

      isConnectingRef.current = true;
      const wsUrl = `${BACKEND_WS_URL}/api/stream?interviewId=${interviewId}&clientId=${clientId}`;
      const ws = new WebSocket(wsUrl);

      // 1. Run WebSocket connection and Microphone request concurrently to hide latency!
      const wsPromise = new Promise<WebSocket>((resolve, reject) => {
        ws.onopen = () => resolve(ws);
        ws.onerror = (err) => reject(err);
      });

      const micPromise = navigator.mediaDevices.getUserMedia({
        audio: { sampleRate: 16000, channelCount: 1, echoCancellation: true }
      });

      // 2. Wait for BOTH backend and hardware to be fully locked in before proceeding
      const [connectedWs, stream] = await Promise.all([wsPromise, micPromise]);

      wsRef.current = connectedWs;
      streamRef.current = stream;
      isConnectingRef.current = false;

      // Visual UI Update: Show mic is active ONLY now that both are 100% ready
      const { isAiSpeaking } = useInterviewStore.getState();
      if (!isAiSpeaking) setIsListening(true);

      audioChunksRef.current = [];
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      mediaRecorder.onstop = () => {
        const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
        const reader = new FileReader();
        reader.readAsDataURL(blob);
        reader.onloadend = () => {
          const base64data = (reader.result as string).split(",")[1];
          // Fire the audio to the detached background route using the tracked ID
          if (pendingAudioIdRef.current) {
            const { interviewId } = useInterviewStore.getState();
            if (interviewId) {
              import("../services/api").then(({ api }) => {
                api.uploadAudio(interviewId, base64data, pendingAudioIdRef.current!);
              });
            }
            pendingAudioIdRef.current = null;
          }
        };
      };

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
        if (connectedWs.readyState === WebSocket.OPEN) {
          const inputData = e.inputBuffer.getChannelData(0);
          const pcm16 = new Int16Array(inputData.length);
          for (let i = 0; i < inputData.length; i++) {
            pcm16[i] = Math.max(-1, Math.min(1, inputData[i])) * 32767;
          }
          connectedWs.send(pcm16.buffer);
        }
      };

      connectedWs.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === "InterviewControl" && data.action === "SubmitAnswer") {
            const { isAiThinking, isAiSpeaking } = useInterviewStore.getState();
            if (isAiThinking || isAiSpeaking) return;

            // Generate an ID to link the text and audio without waiting
            const audioId = Date.now().toString();
            pendingAudioIdRef.current = audioId;
            
            // Fire the text instantly (Process B)
            submitCandidateAnswer(data.text, audioId);
            pendingTextRef.current = null;
            
            // Stop the mic, triggering the background audio encoding (Process A)
            stopListening();

          } else if (data.type === "InterviewControl" && data.action === "KillSession") {
            stopListening();
            window.location.href = "/";
          } else if (data.type === "LiveTranscript" && data.text) {
            const { isAiSpeaking, isAiThinking } = useInterviewStore.getState();
            if (!isAiSpeaking && !isAiThinking) {
              setLiveText(data.text);
            }
          }
        } catch (e) {}
      };

      connectedWs.onclose = () => {
        wsRef.current = null;
        setIsListening(false);
        isConnectingRef.current = false;
      };

    } catch (error) {
      console.error("[Speech] Setup Error:", error);
      isConnectingRef.current = false;
      setIsListening(false);
    }
  }, [setLiveText, setIsListening, submitCandidateAnswer, stopListening]);

  const startListening = useCallback(() => {
    startListeningInternal();
  }, [startListeningInternal]);

  const speak = useCallback(
    async (text: string, messageId?: string, voiceModel?: string, audioBase64?: string) => {
      setAiSpeaking(true);
      setIsListening(false); 
      const lockId = ++speechLockRef.current;

      try {
        const audio = ((window as any)._globalAiAudio as HTMLAudioElement) || new Audio();
        (window as any)._globalAiAudio = audio;

        if (audioBase64) {
          audio.src = `data:audio/mp3;base64,${audioBase64}`;
        } else {
          const rawBackendUrl = (import.meta.env.VITE_USE_LOCAL_BACKEND === "true" 
            ? import.meta.env.VITE_LOCAL_BACKEND_URL 
            : import.meta.env.VITE_BACKEND_URL) || "http://localhost:8787";
          const cleanUrl = rawBackendUrl.endsWith('/') ? rawBackendUrl.slice(0, -1) : rawBackendUrl;
          
          audio.src = messageId 
            ? `${cleanUrl}/api/audio/${messageId}?voice=${voiceModel || 'aura-2-thalia-en'}`
            : `${cleanUrl}/api/tts?text=${encodeURIComponent(text)}&voice=${voiceModel || 'aura-2-thalia-en'}`;
          audio.crossOrigin = "anonymous";
        }

        audio.onended = () => {
          if (speechLockRef.current !== lockId) return;
          setAiSpeaking(false);

          // Start the mic and WS concurrently EXACTLY when the AI finishes speaking
          startListeningInternal();
        };

        audio.onerror = () => {
          if (speechLockRef.current !== lockId) return;
          setAiSpeaking(false);
          startListeningInternal();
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
        startListeningInternal();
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
