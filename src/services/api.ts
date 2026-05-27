const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:8787";

export interface TranscriptMsg {
  role: "system" | "ai" | "candidate";
  content: string;
  created_at?: string;
}

export const api = {
  // Starts the interview OR resumes it if it's already active
  async startInterview(interviewId?: string): Promise<any> {
    const res = await fetch(`${BACKEND_URL}/api/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ interviewId: interviewId || null }),
    });
    
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to start interview");
    return data;
  },

  async sendChat(
    interviewId: string,
    transcript: string,
    audioBase64?: string,
    clientId?: string
  ): Promise<{ response: string }> {
    const res = await fetch(`${BACKEND_URL}/api/chat/${interviewId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript, audioBase64, clientId }),
    });
    
    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      if (res.status === 409 || errorData.type === 'SESSION_CONFLICT') {
        throw new Error('SESSION_CONFLICT');
      }
      throw new Error(errorData.error || "Failed to send chat");
    }
    return res.json();
  },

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

  sendHeartbeat: async (interviewId: string, clientId: string) => {
    return fetch(`${BACKEND_URL}/api/heartbeat/${interviewId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId }),
      keepalive: true
    }).catch(() => {});
  },

  releaseLock: async (interviewId: string, clientId: string) => {
    return fetch(`${BACKEND_URL}/api/release/${interviewId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId }),
      keepalive: true
    }).catch(() => {});
  }
};
