// ==========================================
// File: react/src/services/api.ts
// ==========================================

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:8787";

export interface TranscriptMsg {
  role: "system" | "ai" | "candidate";
  content: string;
  created_at?: string;
}

export const api = {
  // Starts the interview and gets the initial AI greeting
  async startInterview(interviewId?: string): Promise<{ interviewId: string; greeting: string }> {
    const res = await fetch(`${BACKEND_URL}/api/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ interviewId: interviewId || null }),
    });
    if (!res.ok) throw new Error("Failed to start interview");
    return res.json();
  },

  // Sends candidate speech text and audio to the backend and gets the AI's response
  async sendChat(
    interviewId: string,
    transcript: string,
    audioBase64?: string
  ): Promise<{ response: string }> {
    const res = await fetch(`${BACKEND_URL}/api/chat/${interviewId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript, audioBase64 }),
    });
    if (!res.ok) throw new Error("Failed to send chat");
    return res.json();
  },

  // Ends the interview and retrieves the full conversation history
  async endInterview(
    interviewId: string,
  ): Promise<{ success: boolean; history: TranscriptMsg[] }> {
    const res = await fetch(`${BACKEND_URL}/api/end/${interviewId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) throw new Error("Failed to end interview");
    return res.json();
  },
};
