import { useState, useEffect } from "react";
import { Users, Calendar, ArrowLeft, MessageSquare, Briefcase, ChevronRight, Plus, Link as LinkIcon, Copy, Check, Code2, Clock } from "lucide-react";
import { supabase } from "../lib/supabase";
import { useAuthStore } from "../store/useAuthStore";

export function Dashboard() {
  const [interviews, setInterviews] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [details, setDetails] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);

  // Modal State
  const [showInviteModal, setShowInviteModal] = useState(false);
  
  // Date calculation for min/max
  const today = new Date();
  const minDate = today.toISOString().split('T')[0];
  const maxDateObj = new Date(today);
  maxDateObj.setDate(maxDateObj.getDate() + 7);
  const maxDate = maxDateObj.toISOString().split('T')[0];

  const [inviteForm, setInviteForm] = useState({ 
    candidate_name: "", 
    candidate_email: "", 
    position: "", 
    interview_type: "Technical", 
    difficulty: "Medium",
    date: minDate,
    time: "09:00"
  });

  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const { user } = useAuthStore();

  const fetchInterviews = async () => {
    try {
      const { data, error } = await supabase
        .from('interviews')
        .select('*, interview_evaluations(overall_score)')
        .order('created_at', { ascending: false });
      if (error) throw error;
      setInterviews(data || []);
    } catch (err) {
      console.error("Failed to fetch interviews:", err);
      setInterviews([]); 
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (user) fetchInterviews();
  }, [user]);

  const loadDetails = async (id: string) => {
    setLoading(true);
    setSelectedId(id);
    try {
      const { data: interviewData } = await supabase.from('interviews').select('*').eq('id', id).single();
      const { data: messagesData } = await supabase.from('interview_messages').select('*').eq('interview_id', id).order('timestamp', { ascending: true });
      const { data: evalData } = await supabase.from('interview_evaluations').select('*').eq('interview_id', id).single();
      const { data: codeData } = await supabase.from('coding_submissions').select('*').eq('interview_id', id).order('created_at', { ascending: false });
      
      setDetails({ 
        interview: interviewData, 
        transcripts: messagesData || [], 
        evalData: evalData || null,
        codeSubmissions: codeData || []
      });
    } catch (err) {
      console.error("Failed to load details:", err);
    }
    setLoading(false);
  };

  const closeDetails = () => {
    setSelectedId(null);
    setDetails(null);
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return alert("You must be logged in");
    setIsCreating(true);
    try {
      // Combine date and time into ISO string
      const scheduledAt = new Date(`${inviteForm.date}T${inviteForm.time}`).toISOString();

      const { data, error } = await supabase.from('interviews').insert({
        created_by: user.id,
        candidate_name: inviteForm.candidate_name,
        candidate_email: inviteForm.candidate_email,
        position: inviteForm.position || "Software Engineer",
        interview_type: inviteForm.interview_type,
        difficulty: inviteForm.difficulty,
        scheduled_at: scheduledAt,
        status: 'pending'
      }).select().single();

      if (error) throw error;
      
      if (data && data.id) {
        const link = `${window.location.origin}?id=${data.id}`;
        setGeneratedLink(link);
        fetchInterviews();
      }
    } catch (err: any) {
      alert("Error generating link: " + err.message);
    }
    setIsCreating(false);
  };

  const copyToClipboard = () => {
    if (generatedLink) {
      navigator.clipboard.writeText(generatedLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  if (loading && !interviews.length && !selectedId) {
    return <div className="text-zinc-400 p-8 text-center animate-pulse">Loading dashboard data...</div>;
  }

  // --- DETAIL VIEW ---
  if (selectedId && details) {
    const { interview, transcripts, evalData, codeSubmissions } = details;
    return (
      <div className="max-w-6xl mx-auto animate-fade-in w-full pb-12">
        <button onClick={closeDetails} className="flex items-center space-x-2 text-zinc-400 hover:text-white mb-6 transition-colors">
          <ArrowLeft className="w-4 h-4" /> <span>Back to Leaderboard</span>
        </button>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1 space-y-6">
            <div className="glass-panel p-6 rounded-2xl border border-white/10">
              <h2 className="text-2xl font-bold text-white mb-1">{interview.candidate_name || "Anonymous Candidate"}</h2>
              <div className="flex flex-wrap gap-2 mb-6">
                 <span className="px-2 py-1 bg-indigo-500/10 text-indigo-400 text-xs rounded-md border border-indigo-500/20 flex items-center"><Briefcase className="w-3 h-3 mr-1" />{interview.position}</span>
                 <span className="px-2 py-1 bg-zinc-800 text-zinc-300 text-xs rounded-md border border-white/10">{interview.interview_type}</span>
                 <span className="px-2 py-1 bg-zinc-800 text-zinc-300 text-xs rounded-md border border-white/10">{interview.difficulty}</span>
              </div>
              
              {evalData ? (
                <div className="space-y-6">
                  <div className="text-center p-4 bg-zinc-950/50 rounded-xl border border-indigo-500/20">
                    <div className="text-4xl font-black text-white mb-1">{evalData.overall_score}<span className="text-lg text-zinc-500">/10</span></div>
                    <div className="text-xs text-zinc-400 uppercase tracking-widest">Overall Score</div>
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-zinc-500 uppercase tracking-wider mb-3">Skill Breakdown</h3>
                    <div className="space-y-3">
                      <div className="flex justify-between items-center text-sm">
                        <span className="text-zinc-300">Communication</span>
                        <span className="font-mono text-indigo-400 font-bold">{evalData.communication_score}/10</span>
                      </div>
                      <div className="flex justify-between items-center text-sm">
                        <span className="text-zinc-300">Technical</span>
                        <span className="font-mono text-indigo-400 font-bold">{evalData.technical_score}/10</span>
                      </div>
                      <div className="flex justify-between items-center text-sm">
                        <span className="text-zinc-300">Problem Solving</span>
                        <span className="font-mono text-indigo-400 font-bold">{evalData.coding_score}/10</span>
                      </div>
                    </div>
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-emerald-500/80 uppercase tracking-wider mb-2 mt-4">Top Strengths</h3>
                    <ul className="space-y-2">
                      {evalData.strengths?.map((s: string, i: number) => (
                        <li key={i} className="text-sm text-zinc-300 flex items-start"><span className="text-emerald-500 mr-2">✦</span>{s}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-red-400/80 uppercase tracking-wider mb-2">Areas to Improve</h3>
                    <ul className="space-y-2">
                      {evalData.weaknesses?.map((w: string, i: number) => (
                        <li key={i} className="text-sm text-zinc-300 flex items-start"><span className="text-red-400 mr-2">✦</span>{w}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <div className="text-zinc-500 italic text-sm p-4 bg-zinc-900/50 rounded-xl border border-white/5">No evaluation generated yet.</div>
              )}

              {codeSubmissions && codeSubmissions.length > 0 && (
                <div className="mt-8 border-t border-white/10 pt-6">
                  <h3 className="text-sm font-bold text-zinc-500 uppercase tracking-wider mb-4 flex items-center">
                    <Code2 className="w-4 h-4 mr-2" /> Code Submitted
                  </h3>
                  <div className="space-y-4">
                    {codeSubmissions.map((sub: any, i: number) => (
                      <div key={i} className="bg-zinc-950 rounded-xl border border-white/5 overflow-hidden shadow-inner">
                        <div className="flex justify-between items-center px-4 py-2 bg-zinc-900/50 border-b border-white/5">
                          <span className="text-xs text-indigo-400 font-mono font-medium">{sub.language}</span>
                          <span className="text-[10px] text-zinc-500">{new Date(sub.created_at).toLocaleTimeString()}</span>
                        </div>
                        <div className="p-4 overflow-x-auto custom-scrollbar">
                          <pre className="text-[13px] leading-relaxed font-mono text-zinc-300">{sub.code}</pre>
                        </div>
                        {sub.output && (
                          <div className="px-4 py-3 bg-black/60 border-t border-white/5">
                            <span className="text-[10px] text-zinc-500 uppercase tracking-wider block mb-1">Execution Output:</span>
                            <pre className="text-xs font-mono text-zinc-400">{sub.output}</pre>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-2 glass-panel p-6 rounded-2xl border border-white/10 h-[800px] flex flex-col">
            <div className="flex items-center space-x-2 mb-6 border-b border-white/5 pb-4">
              <MessageSquare className="w-5 h-5 text-zinc-400" />
              <h3 className="font-semibold text-zinc-200">Session Transcript</h3>
            </div>
            
            <div className="flex-1 overflow-y-auto custom-scrollbar space-y-6 pr-4">
              {transcripts?.filter((m: any) => m.speaker !== 'system').map((msg: any, index: number) => (
                <div key={index} className={`flex flex-col ${msg.speaker === 'candidate' ? 'items-end' : 'items-start'}`}>
                  <span className={`text-[11px] font-bold mb-1.5 uppercase tracking-wider ${msg.speaker === 'candidate' ? 'text-indigo-400' : 'text-zinc-500'}`}>
                    {msg.speaker === 'candidate' ? 'Candidate' : 'AI Interviewer'}
                  </span>
                  <div className={`p-4 rounded-2xl max-w-[85%] text-sm leading-relaxed shadow-md ${
                    msg.speaker === 'candidate' 
                      ? 'bg-indigo-600 text-white rounded-tr-sm' 
                      : 'bg-zinc-800/80 border border-white/5 text-zinc-200 rounded-tl-sm'
                  }`}>
                    <pre className="whitespace-pre-wrap font-sans">{msg.cleaned_transcript || msg.raw_transcript}</pre>
                    {msg.audio_url && msg.speaker === 'candidate' && (
                      <audio controls src={msg.audio_url} className="h-8 w-full mt-3 rounded-md opacity-90 filter invert sepia hue-rotate-180" />
                    )}
                  </div>
                </div>
              ))}
              
              {(!transcripts || transcripts.length === 0) && (
                 <div className="h-full flex items-center justify-center text-zinc-500 italic">No conversation recorded yet.</div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // --- LIST VIEW ---
  return (
    <div className="max-w-5xl mx-auto w-full animate-fade-in pb-12 relative">
      <div className="mb-8 flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-bold text-white mb-2 flex items-center"><Users className="w-8 h-8 mr-3 text-indigo-400"/> Candidate Leaderboard</h1>
          <p className="text-zinc-400">Review completed interviews or invite new candidates.</p>
        </div>
        <button 
           onClick={() => { 
            setShowInviteModal(true); 
            setGeneratedLink(null); 
            setInviteForm({...inviteForm, candidate_name: "", candidate_email: "", position: "", interview_type: "Technical", difficulty: "Medium", date: minDate, time: "09:00"}); 
          }}
          className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded-xl transition-all shadow-[0_0_15px_rgba(79,70,229,0.3)] flex items-center space-x-2"
        >
           <Plus className="w-4 h-4" /> <span>Invite Candidate</span>
        </button>
      </div>

      <div className="glass-panel rounded-2xl border border-white/10 overflow-hidden">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-white/5 bg-white/5">
              <th className="p-4 text-sm font-semibold text-zinc-400 uppercase tracking-wider">Candidate</th>
              <th className="p-4 text-sm font-semibold text-zinc-400 uppercase tracking-wider">Status</th>
              <th className="p-4 text-sm font-semibold text-zinc-400 uppercase tracking-wider">Type</th>
              <th className="p-4 text-sm font-semibold text-zinc-400 uppercase tracking-wider">Scheduled</th>
              <th className="p-4 text-sm font-semibold text-zinc-400 uppercase tracking-wider text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {interviews.map((int) => (
              <tr key={int.id} className="hover:bg-white/5 transition-colors group">
                <td className="p-4">
                  <div className="font-medium text-zinc-200">{int.candidate_name || "Anonymous"}</div>
                  <div className="text-xs text-zinc-500 flex items-center mt-1"><Briefcase className="w-3 h-3 mr-1"/>{int.position}</div>
                </td>
                <td className="p-4">
                  <span className={`px-2 py-1 text-xs rounded-full font-medium ${
                    int.status === 'completed' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 
                    int.status === 'active' ? 'bg-blue-500/10 text-blue-400 border border-blue-500/20' :
                    'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                  }`}>
                    {int.status}
                  </span>
                </td>
                <td className="p-4">
                  <div className="text-sm text-zinc-300">{int.interview_type}</div>
                  <div className="text-xs text-zinc-500">{int.difficulty}</div>
                </td>
                <td className="p-4 text-sm text-zinc-400 flex items-center">
                  <Clock className="w-4 h-4 mr-2 opacity-50"/> 
                  {int.scheduled_at ? new Date(int.scheduled_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'N/A'}
                </td>
                <td className="p-4 text-right">
                  <button onClick={() => loadDetails(int.id)} className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white rounded-lg transition-all text-sm font-medium inline-flex items-center">
                    Review <ChevronRight className="w-4 h-4 ml-1" />
                  </button>
                </td>
              </tr>
            ))}
            {interviews.length === 0 && (
              <tr><td colSpan={5} className="p-8 text-center text-zinc-500">No interviews found. Create an invite to begin!</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Invite Modal Overlay */}
      {showInviteModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-zinc-900 border border-white/10 rounded-2xl p-6 w-full max-w-md shadow-2xl animate-fade-in relative">
            <h2 className="text-xl font-bold text-white mb-4 flex items-center"><LinkIcon className="w-5 h-5 mr-2 text-indigo-400"/> Generate Invite Link</h2>
            
            {!generatedLink ? (
              <form onSubmit={handleCreateInvite} className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">Candidate Name</label>
                    <input required type="text" value={inviteForm.candidate_name} onChange={e => setInviteForm({...inviteForm, candidate_name: e.target.value})} className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2 text-zinc-200 outline-none focus:border-indigo-500 transition-colors" placeholder="e.g. Jane Doe" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">Candidate Email</label>
                    <input required type="email" value={inviteForm.candidate_email} onChange={e => setInviteForm({...inviteForm, candidate_email: e.target.value})} className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2 text-zinc-200 outline-none focus:border-indigo-500 transition-colors" placeholder="jane@example.com" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">Job Title</label>
                  <input required type="text" value={inviteForm.position} onChange={e => setInviteForm({...inviteForm, position: e.target.value})} className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2 text-zinc-200 outline-none focus:border-indigo-500 transition-colors" placeholder="e.g. Senior Frontend Engineer" />
                </div>
                
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">Date (Next 7 Days)</label>
                    <input required type="date" min={minDate} max={maxDate} value={inviteForm.date} onChange={e => setInviteForm({...inviteForm, date: e.target.value})} className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-zinc-200 outline-none focus:border-indigo-500 transition-colors" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">Time</label>
                    <input required type="time" value={inviteForm.time} onChange={e => setInviteForm({...inviteForm, time: e.target.value})} className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-zinc-200 outline-none focus:border-indigo-500 transition-colors" />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">Type</label>
                    <select value={inviteForm.interview_type} onChange={e => setInviteForm({...inviteForm, interview_type: e.target.value})} className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-zinc-200 outline-none focus:border-indigo-500 transition-colors appearance-none cursor-pointer">
                      <option value="Technical">Technical</option>
                      <option value="Behavioral">Behavioral</option>
                      <option value="HR Screen">HR Screen</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">Difficulty</label>
                    <select value={inviteForm.difficulty} onChange={e => setInviteForm({...inviteForm, difficulty: e.target.value})} className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-zinc-200 outline-none focus:border-indigo-500 transition-colors appearance-none cursor-pointer">
                      <option value="Junior">Junior</option>
                      <option value="Medium">Medium</option>
                      <option value="Senior">Senior</option>
                    </select>
                  </div>
                </div>

                <div className="flex justify-end space-x-3 mt-6">
                  <button type="button" onClick={() => setShowInviteModal(false)} className="px-4 py-2 text-zinc-400 hover:text-white transition-colors">Cancel</button>
                  <button type="submit" disabled={isCreating} className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg transition-colors disabled:opacity-50 flex items-center">
                    {isCreating ? "Generating..." : "Generate Link"}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-6">
                <div className="bg-zinc-950 border border-emerald-500/30 rounded-xl p-4 text-center">
                  <p className="text-emerald-400 font-medium mb-3">Interview Created Successfully!</p>
                  <div className="flex items-center space-x-2 bg-zinc-900 border border-zinc-800 rounded-lg p-2">
                    <input readOnly value={generatedLink} className="flex-1 bg-transparent text-zinc-300 text-sm outline-none px-2" />
                    <button onClick={copyToClipboard} className="p-2 bg-zinc-800 hover:bg-zinc-700 rounded-md text-zinc-300 transition-colors">
                      {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button onClick={() => setShowInviteModal(false)} className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded-lg transition-colors">Close</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
