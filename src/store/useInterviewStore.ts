// ==========================================
// File: react/src/store/useInterviewStore.ts
// ==========================================

import { create } from "zustand";
import { api } from "../services/api";
import type { TranscriptMsg } from "../services/api";

interface InterviewState {
  status: "idle" | "active" | "completed";
  interviewId: string | null;
  clientId: string | null;
  history: TranscriptMsg[];
  duration: number;
  startedAt: number | null;

  isAiThinking: boolean;
  isAiSpeaking: boolean;
  isMicrophoneActive: boolean;
  error: string | null;

  // Coding Round State
  isCodingMode: boolean;
  code: string;
  language: string;
  codeOutput: string;

  // Actions
  startSession: (targetInterviewId?: string, duration?: number) => Promise<void>;
  submitCandidateAnswer: (text: string, audioBase64?: string) => Promise<void>;
  endSession: () => Promise<void>;
  setAiSpeaking: (isSpeaking: boolean) => void;
  setMicrophoneActive: (isActive: boolean) => void;
  clearError: () => void;
  
  // Coding Actions
  toggleCodingMode: () => void;
  setCode: (code: string) => void;
  setLanguage: (lang: string) => void;
  setCodeOutput: (output: string) => void;
  submitCodeToAi: () => Promise<void>;
  submitCode: (code: string, output: string) => Promise<void>;
}

export const useInterviewStore = create<InterviewState>((set, get) => ({
  status: "idle",
  interviewId: null,
  clientId: null,
  history: [],
  duration: 15,
  startedAt: null,
  isAiThinking: false,
  isAiSpeaking: false,
  isMicrophoneActive: false,
  error: null,

  isCodingMode: false,
  code: "// Write your solution here\n\nfunction solve() {\n  \n}\n\nconsole.log(solve());",
  language: "javascript",
  codeOutput: "",

  startSession: async (targetInterviewId?: string, duration?: number) => {
    try {
      set({ status: "idle", error: null, isAiThinking: true });
      const data = await api.startInterview(targetInterviewId);
      
      if (data.status === 'resumed') {
        set({
          status: "active",
          interviewId: data.interviewId,
          clientId: data.clientId,
          history: data.history,
          isAiThinking: false,
          duration: duration || 15,
          startedAt: data.startedAt ? new Date(data.startedAt).getTime() : Date.now(),
        });
      } else {
        set({
          status: "active",
          interviewId: data.interviewId,
          clientId: data.clientId,
          history: [{ role: "ai", content: data.greeting }],
          isAiThinking: false,
          duration: duration || 15,
          startedAt: data.startedAt ? new Date(data.startedAt).getTime() : Date.now(),
        });
      }
    } catch (error: any) {
      if (error.message.includes('SESSION_LOCKED')) {
        set({ error: error.message, isAiThinking: false, status: "idle" });
      } else {
        set({ error: error.message || "Failed to start session", isAiThinking: false });
      }
    }
  },

  submitCandidateAnswer: async (text: string, audioBase64?: string) => {
    const { interviewId, history, clientId } = get();
    if (!interviewId) return;

    set({
      history: [...history, { role: "candidate", content: text }],
      isAiThinking: true,
      error: null,
    });
    
    try {
      const { response } = await api.sendChat(interviewId, text, audioBase64, clientId || undefined);
      
      set((state) => ({
        history: [...state.history, { role: "ai", content: response }],
        isAiThinking: false,
      }));
    } catch (error: any) {
      if (error.message === 'SESSION_CONFLICT') {
        set({
          error: "Session paused: This assessment is active on another device or tab.",
          isAiThinking: false,
          status: "idle" // This forces the active screen to unmount
        });
      } else {
        set({
          error: error.message || "Failed to get AI response",
          isAiThinking: false,
        });
      }
    }
  },

  submitCodeToAi: async () => {
    const { code, codeOutput } = get();
    await get().submitCode(code, codeOutput || "None");
  },

  submitCode: async (code: string, output: string) => {
    set({ isCodingMode: false });
    const { interviewId, clientId } = get();

    if (interviewId) {
      fetch(`${import.meta.env.VITE_BACKEND_URL}/api/code/${interviewId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: 'javascript', code, output, clientId })
      }).then(async (res) => {
          if (res.status === 409) {
             set({ error: "Session paused: This assessment is active on another device or tab.", status: "idle" });
          }
      }).catch(console.error);
    }

    const codeSubmissionMessage = `I have completed the code. Here is my submission:\n\nCode:\n${code}\n\nExecution Output:\n${output}`;
    get().submitCandidateAnswer(codeSubmissionMessage);
  },

  endSession: async () => {
    const { interviewId } = get();
    if (!interviewId) return;
    
    try {
      set({ isAiThinking: true, error: null });
      const { history } = await api.endInterview(interviewId);
      
      set({
        status: "completed",
        history,
        isAiThinking: false,
        isAiSpeaking: false,
        isMicrophoneActive: false,
      });
      
    } catch (error: any) {
      set({
        error: error.message || "Failed to end session",
        isAiThinking: false,
      });
    }
  },

  setAiSpeaking: (isSpeaking) => set({ isAiSpeaking: isSpeaking }),
  setMicrophoneActive: (isActive) => set({ isMicrophoneActive: isActive }),
  clearError: () => set({ error: null }),

  toggleCodingMode: () =>
    set((state) => ({ isCodingMode: !state.isCodingMode })),
  setCode: (code) => set({ code }),
  setLanguage: (language) => set({ language }),
  setCodeOutput: (codeOutput) => set({ codeOutput }),
}));
