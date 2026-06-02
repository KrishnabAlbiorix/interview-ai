import { useState, useCallback, useRef } from "react";
import { useInterviewStore } from "../store/useInterviewStore";

const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL || "http://localhost:8787").replace(/\/$/, "");
const BACKEND_WS_URL = BACKEND_URL.startsWith("https")
  ? BACKEND_URL.replace(/^https/, "wss")
  : BACKEND_URL.replace(/^http/, "ws");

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

  // Prevents stale utterance callbacks from firing after we cancel/restart
  const speechLockRef = useRef(0);
  
  // NEW: Gatekeeper to ensure mic stays off until the AI has spoken at least once
  const hasAiSpokenRef = useRef(false);

  // ==========================================
  // PAUSE: Stop capture but KEEP AudioContext alive
  // Called when AI starts speaking
  // ==========================================
  const pauseListening = useCallback(() => {
    if (pingIntervalRef.current) {
      window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }

    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (sourceRef.current) {
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }

    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }

    setIsListening(false);
  }, []);

  // ==========================================
  // STOP: Full teardown (AudioContext + everything)
  // Called only on fatal error or interview end
  // ==========================================
  const stopListening = useCallback(() => {
    pauseListening();

    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
  }, [pauseListening]);

  // INTERNAL CORE LOGIC: The actual function that connects to the mic and websocket
  const startListeningInternal = useCallback(async () => {
    try {
      const { interviewId, clientId } = useInterviewStore.getState();
      if (!interviewId || !clientId) return;

      const ws = new WebSocket(
        `${BACKEND_WS_URL}/api/stream?interviewId=${interviewId}&clientId=${clientId}`
      );
      wsRef.current = ws;

      const wsConnectTimeout = window.setTimeout(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          ws.close();
          setIsListening(false);
        }
      }, 8000);

      ws.onopen = async () => {
        window.clearTimeout(wsConnectTimeout);
        setIsListening(true);

        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: { sampleRate: 16000, channelCount: 1 },
          });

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
              if (pendingTextRef.current) {
                submitCandidateAnswer(pendingTextRef.current, base64data);
                pendingTextRef.current = null;
              }
            };
            stream.getTracks().forEach((track) => track.stop());
          };
          mediaRecorder.start();

          let audioContext = audioContextRef.current;
          if (!audioContext || audioContext.state === "closed") {
            audioContext = new (window.AudioContext || (window as any).webkitAudioContext)({
              sampleRate: 16000,
            });
            audioContextRef.current = audioContext;
          }

          if (audioContext.state === "suspended") {
            try {
              await audioContext.resume();
            } catch (e) {
              console.warn("[Speech] AudioContext resume failed:", e);
            }
          }

          const source = audioContext.createMediaStreamSource(stream);
          sourceRef.current = source;

          const processor = audioContext.createScriptProcessor(4096, 1, 1);
          processorRef.current = processor;

          source.connect(processor);
          processor.connect(audioContext.destination);

          processor.onaudioprocess = (e) => {
            if (ws.readyState === WebSocket.OPEN) {
              const inputData = e.inputBuffer.getChannelData(0);
              const pcm16 = new Int16Array(inputData.length);
              for (let i = 0; i < inputData.length; i++) {
                pcm16[i] = Math.max(-1, Math.min(1, inputData[i])) * 32767;
              }
              ws.send(pcm16.buffer);
            }
          };

          pingIntervalRef.current = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "ping" }));
            }
          }, 20000);
        } catch (err: any) {
          console.error("[Speech] Mic access error:", err);
          let errorMsg = "Microphone access failed. Check browser permissions.";
          if (err.name === "NotAllowedError") {
            errorMsg =
              "Microphone denied. Click the lock icon in the address bar, allow Mic, and refresh.";
          } else if (err.name === "NotFoundError") {
            errorMsg = "No microphone detected. Plug one in and refresh.";
          }
          useInterviewStore.setState({ error: errorMsg, isAiThinking: false });
          stopListening();
        }
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === "InterviewControl" && data.action === "SubmitAnswer") {
            pendingTextRef.current = data.text;
            // Removed setLiveText("") so the transcript stays visible
            pauseListening(); 
          } else if (data.type === "InterviewControl" && data.action === "KillSession") {
            useInterviewStore.setState({
              error: "Session paused: opened on another device.",
              status: "idle",
              isAiThinking: false,
            });
            stopListening();
          } else if (data.type === "LiveTranscript") {
            setLiveText(data.text); // Capture live streaming text
          }
        } catch (e) {
          // Ignore non-JSON binary frames
        }
      };

      ws.onerror = (e) => {
        console.error("[Speech] WebSocket error:", e);
        stopListening();
      };

      ws.onclose = () => {
        setIsListening(false);
      };
    } catch (err: any) {
      console.error("[Speech] WS init error:", err);
      useInterviewStore.setState({
        error: "Failed to initialize audio stream.",
        isAiThinking: false,
      });
      stopListening();
    }
  }, [submitCandidateAnswer, stopListening, pauseListening]);

  // THE GATEKEEPER: Exposed to the rest of the app to block early mic activation
  const startListening = useCallback(() => {
    if (!hasAiSpokenRef.current) {
      console.log("[Speech] Blocked premature mic activation. Waiting for AI to speak first.");
      return;
    }
    startListeningInternal();
  }, [startListeningInternal]);

  const speak = useCallback(
    (text: string) => {
      hasAiSpokenRef.current = true;
      pauseListening();
      window.speechSynthesis.cancel();
      
      setLiveText(""); // Clear previous transcript when AI starts next turn

      const lockId = ++speechLockRef.current;

      // FIX: 150ms delay bypasses the Chrome phantom 'onend' bug caused by cancel()
      setTimeout(() => {
        if (speechLockRef.current !== lockId) return;

        setAiSpeaking(true);
        const utterance = new SpeechSynthesisUtterance(text);
        (window as any)._synthUtterance = utterance;

        // More generous fallback timeout in case the AI response is long
        const fallbackTimeout = window.setTimeout(() => {
          if (speechLockRef.current !== lockId) return;
          console.warn("[Speech] onend dropped. Failsafe mic unlock.");
          setAiSpeaking(false);
          startListeningInternal();
        }, Math.max(text.length * 150, 5000));

        utterance.onstart = () => {
          if (speechLockRef.current !== lockId) return;
          setAiSpeaking(true);
        };

        utterance.onend = () => {
          if (speechLockRef.current !== lockId) return;
          window.clearTimeout(fallbackTimeout);
          setAiSpeaking(false);
          startListeningInternal();
        };

        utterance.onerror = (e) => {
          if (speechLockRef.current !== lockId) return;
          console.error("[Speech] Synthesis error:", e);
          window.clearTimeout(fallbackTimeout);
          setAiSpeaking(false);
          startListeningInternal();
        };

        window.speechSynthesis.speak(utterance);
      }, 150);
    },
    [setAiSpeaking, pauseListening, startListeningInternal]
  );

  // STABLE cancelSpeech 
  const cancelSpeech = useCallback(() => {
    window.speechSynthesis.cancel();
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
