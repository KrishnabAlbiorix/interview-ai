import { useState, useCallback, useRef } from "react";
import { useInterviewStore } from "../store/useInterviewStore";

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:8787";
const BACKEND_WS_URL = BACKEND_URL.replace(/^http/, 'ws');

export const useSpeech = () => {
  const [isListening, setIsListening] = useState(false);
  const { setAiSpeaking, submitCandidateAnswer } = useInterviewStore();
  
  const wsRef = useRef<WebSocket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const pingIntervalRef = useRef<number | null>(null); // Keep-alive reference

  // MediaRecorder refs for saving audio chunks
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const pendingTextRef = useRef<string | null>(null);

  const stopListening = useCallback(() => {
    if (pingIntervalRef.current) { window.clearInterval(pingIntervalRef.current); pingIntervalRef.current = null; }
    if (audioContextRef.current) { audioContextRef.current.close(); audioContextRef.current = null; }
    if (wsRef.current) { wsRef.current.close(); wsRef.current = null; }
    
    // Stop recording so the onstop event fires and triggers submission
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    
    setIsListening(false);
  }, []);

  const startListening = useCallback(async () => {
    try {
      const { interviewId, clientId } = useInterviewStore.getState();
      const ws = new WebSocket(`${BACKEND_WS_URL}/api/stream?interviewId=${interviewId}&clientId=${clientId}`);
      wsRef.current = ws;

      ws.onopen = async () => {
        setIsListening(true);

        // Start Ping-Pong Keep-Alive (every 20 seconds)
        pingIntervalRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);

        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: { sampleRate: 16000, channelCount: 1 } });
        
        // --- Setup MediaRecorder for Supabase Storage ---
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
          // Release microphone tracks
          stream.getTracks().forEach(track => track.stop());
        };
        mediaRecorder.start();
        // ----------------------------------------------

        const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
        audioContextRef.current = audioContext;
        
        const source = audioContext.createMediaStreamSource(stream);
        const processor = audioContext.createScriptProcessor(4096, 1, 1);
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

        } catch (err: any) {
          console.error("[Speech Hook] Microphone access error:", err);
          
          let errorMsg = "Microphone access failed. Please check your browser permissions.";
          if (err.name === "NotAllowedError" || err.message?.includes("Permission denied")) {
            errorMsg = "Microphone access was denied. Please click the lock icon in your browser's address bar, allow microphone access, and refresh.";
          } else if (err.name === "NotFoundError" || err.message?.includes("Requested device not found")) {
            errorMsg = "No microphone detected. Please plug in a microphone and refresh the page.";
          }

          useInterviewStore.setState({ 
            error: errorMsg,
            isAiThinking: false 
          });
          
          stopListening();
        }
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === "InterviewControl" && data.action === "SubmitAnswer") {
            pendingTextRef.current = data.text;
            stopListening();
          } else if (data.type === "InterviewControl" && data.action === "KillSession") {
            useInterviewStore.setState({ 
              error: "Session paused: This assessment was opened on another device.",
              status: "idle",
              isAiThinking: false 
            });
            stopListening();
          }
        } catch (e) {
          // Ignore parse errors from raw binary
        }
      };
    } catch (err: any) { 
      console.error("[Speech Hook] Microphone access error:", err);
      
      let errorMsg = "Microphone access failed. Please check your browser permissions.";
      if (err.name === "NotAllowedError" || (err.message && err.message.includes("Permission denied"))) {
        errorMsg = "Microphone access was denied. Please click the lock icon in your browser's address bar, allow microphone access, and refresh.";
      } else if (err.name === "NotFoundError" || (err.message && err.message.includes("Requested device not found"))) {
        errorMsg = "No microphone detected. Please plug in a microphone and refresh the page.";
      }

      // Surface the error to the global Zustand store so the UI displays the red banner
      useInterviewStore.setState({ 
        error: errorMsg,
        isAiThinking: false 
      });
      
      stopListening(); 
    }
  }, [submitCandidateAnswer, stopListening]);

  const speak = useCallback((text: string) => {
    stopListening();
    window.speechSynthesis.cancel();
    setAiSpeaking(true);
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.onend = () => { setAiSpeaking(false); startListening(); };
    window.speechSynthesis.speak(utterance);
  }, [setAiSpeaking, stopListening, startListening]);

  return { speak, startListening, stopListening, cancelSpeech: () => { window.speechSynthesis.cancel(); stopListening(); }, isListening };
};
