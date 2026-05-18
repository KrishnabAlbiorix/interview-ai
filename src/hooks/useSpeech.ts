// ==========================================
// File: react/src/hooks/useSpeech.ts
// ==========================================
import { useState, useCallback, useRef } from "react";
import { useInterviewStore } from "../store/useInterviewStore";

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:8787";
const BACKEND_WS_URL = BACKEND_URL.replace(/^http/, 'ws');

export const useSpeech = () => {
  const [isListening, setIsListening] = useState(false);
  const { setAiSpeaking, submitCandidateAnswer } = useInterviewStore();
  
  const wsRef = useRef<WebSocket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);

  const stopListening = useCallback(() => {
    if (audioContextRef.current) { audioContextRef.current.close(); audioContextRef.current = null; }
    if (wsRef.current) { wsRef.current.close(); wsRef.current = null; }
    setIsListening(false);
  }, []);

  const startListening = useCallback(async () => {
    try {
      const ws = new WebSocket(`${BACKEND_WS_URL}/api/stream`);
      wsRef.current = ws;

      ws.onopen = async () => {
        setIsListening(true);
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { sampleRate: 16000, channelCount: 1 } });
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
            ws.send(pcm16.buffer); // Blindly stream audio
          }
        };
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          
          // 🔥 The frontend is now completely dumb. It only acts when the server commands it.
          if (data.type === "InterviewControl" && data.action === "SubmitAnswer") {
            console.log("[STT] Server commanded submission:", data.text);
            submitCandidateAnswer(data.text);
            stopListening();
          }
        } catch (e) {
          // Ignore parse errors from raw binary or unexpected data
        }
      };
    } catch (err) { console.error(err); stopListening(); }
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
