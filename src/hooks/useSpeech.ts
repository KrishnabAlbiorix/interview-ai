import { useState, useCallback, useRef } from "react";
import { useInterviewStore } from "../store/useInterviewStore";

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:8787";
const BACKEND_WS_URL = BACKEND_URL.replace(/^http/, 'ws');

export const useSpeech = () => {
  const [isListening, setIsListening] = useState(false);
  const { setAiSpeaking, submitCandidateAnswer } = useInterviewStore();
  
  const wsRef = useRef<WebSocket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  
  // MediaRecorder refs for saving audio chunks
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const pendingTextRef = useRef<string | null>(null);

  const stopListening = useCallback(() => {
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
      const ws = new WebSocket(`${BACKEND_WS_URL}/api/stream`);
      wsRef.current = ws;

      ws.onopen = async () => {
        setIsListening(true);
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
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === "InterviewControl" && data.action === "SubmitAnswer") {
            // Server commanded submission. Save text and stop listening to trigger audio conversion.
            pendingTextRef.current = data.text;
            stopListening();
          }
        } catch (e) {
          // Ignore parse errors from raw binary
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
