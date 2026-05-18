// ==========================================
// File: react/src/store/useInterviewStore.ts
// ==========================================

import { create } from "zustand";
import { api } from "../services/api";
import type { TranscriptMsg } from "../services/api"; // Added 'type' keyword here

interface InterviewState {
  status: "idle" | "active" | "completed";
  interviewId: string | null;
  history: TranscriptMsg[];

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
  startSession: (targetInterviewId?: string) => Promise<void>;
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
}

export const useInterviewStore = create<InterviewState>((set, get) => ({
  status: "idle",
  interviewId: null,
  history: [],
  isAiThinking: false,
  isAiSpeaking: false,
  isMicrophoneActive: false,
  error: null,

  isCodingMode: false,
  code: "// Write your solution here\n\nfunction solve() {\n  \n}\n\nconsole.log(solve());",
  language: "javascript",
  codeOutput: "",

  startSession: async (targetInterviewId?: string) => {
    try {
      set({ status: "idle", error: null, isAiThinking: true });
      const { interviewId, greeting } = await api.startInterview(targetInterviewId);
      
      set({
        status: "active",
        interviewId,
        history: [{ role: "ai", content: greeting }],
        isAiThinking: false,
      });
    } catch (error: any) {
      set({
        error: error.message || "Failed to start session",
        isAiThinking: false,
      });
    }
  },

  submitCandidateAnswer: async (text: string, audioBase64?: string) => {
    const { interviewId, history } = get();
    if (!interviewId) return;

    set({
      history: [...history, { role: "candidate", content: text }],
      isAiThinking: true,
      error: null,
    });
    try {
      const { response } = await api.sendChat(interviewId, text, audioBase64);
      set((state) => ({
        history: [...state.history, { role: "ai", content: response }],
        isAiThinking: false,
      }));
    } catch (error: any) {
      set({
        error: error.message || "Failed to get AI response",
        isAiThinking: false,
      });
    }
  },

  submitCodeToAi: async () => {
    const { code, codeOutput, submitCandidateAnswer } = get();
    
    // We format the code as a spoken submission to the AI
    const submissionText = `I have completed the code.\n\nHere is my submission:\n\nCode:\n${code}\n\nExecution Output:\n${codeOutput || "None"}\n\nPlease review it and let me know your thoughts.`;
    await submitCandidateAnswer(submissionText);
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
