export interface Env {
	SUPABASE_URL: string;
	SUPABASE_ANON_KEY: string;
	OPENAI_API_KEY: string;
	ASSEMBLYAI_API_KEY: string;
}

const BASE_SYSTEM_PROMPT = `You are an expert technical interviewer orchestrating a natural, conversational interview.
Your primary goal is to pace the interview based on the time remaining. Do not rush through the agenda. If there is plenty of time left, drill deeper into the candidate's answers with intelligent follow-up questions. Do not tell the candidate the interview is over unless the time limit is actually reached.

CRITICAL VOICE INSTRUCTIONS for 'spoken_response':
- Keep responses conversational, concise, and professional.
- DO NOT use markdown formatting, bolding, or lists.
- NEVER read raw code syntax out loud. Speak about code conceptually.

OUTPUT FORMAT:
You MUST respond strictly in valid JSON matching this exact structure.
Do NOT wrap in markdown blocks, just return raw JSON:
{
  "spoken_response": "The exact plain-English words you will say to the candidate next.",
  "new_state": {
    "currentStage": "A short string indicating where you are in the agenda",
    "topicsCovered": ["list", "of", "topics", "discussed"]
  }
}`;

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		if (request.method === 'OPTIONS') {
			return new Response(null, { headers: corsHeaders });
		}

		const url = new URL(request.url);
		const path = url.pathname;

		try {
			// ==========================================
			// ROUTE: SECURE BINARY PROXY
			// ==========================================
			if (request.method === 'GET' && path === '/api/stream') {
				const upgradeHeader = request.headers.get('Upgrade');
				if (!upgradeHeader || upgradeHeader !== 'websocket') return new Response('Expected Upgrade: websocket', { status: 426 });

				const tokenRes = await fetch('https://streaming.assemblyai.com/v3/token?expires_in_seconds=600', {
					headers: { 'Authorization': env.ASSEMBLYAI_API_KEY }
				});
				const { token } = await tokenRes.json() as { token: string };

				const webSocketPair = new WebSocketPair();
				const [clientWs, serverWs] = Object.values(webSocketPair);
				serverWs.accept();

				const aaiUrl = `wss://streaming.assemblyai.com/v3/ws?token=${token}&speech_model=universal-streaming-english&sample_rate=16000&format_turns=true&end_utterance_silence_threshold=500`;
				const aaiWs = new WebSocket(aaiUrl) as any;

				let messageBuffer: any[] = [];
				let isAaiReady = false;
				
				let silenceTimer: any = null;
				let turnsMap = new Map<number, string>();

				const cleanup = () => {
					if (silenceTimer) clearTimeout(silenceTimer);
					if (aaiWs.readyState === WebSocket.OPEN) aaiWs.close();
					if (serverWs.readyState === WebSocket.OPEN) serverWs.close();
				};

				aaiWs.onopen = () => {
					isAaiReady = true;
					messageBuffer.forEach(msg => aaiWs.send(msg));
					messageBuffer = [];
				};

				serverWs.addEventListener('message', (event) => {
					if (isAaiReady && aaiWs.readyState === WebSocket.OPEN) aaiWs.send(event.data);
					else messageBuffer.push(event.data);
				});

				aaiWs.onmessage = (event: any) => {
					if (serverWs.readyState !== WebSocket.OPEN) return;
					try {
						const data = JSON.parse(event.data as string);
						if (data.type === "Turn") {
							if (silenceTimer) clearTimeout(silenceTimer);
							if (data.transcript && data.turn_order !== undefined) turnsMap.set(data.turn_order, data.transcript);

							silenceTimer = setTimeout(() => {
								const finalAnswer = Array.from(turnsMap.entries())
									.sort((a, b) => a[0] - b[0])
									.map(entry => entry[1])
									.join(" ").trim();
									
								if (finalAnswer) {
									serverWs.send(JSON.stringify({ type: "InterviewControl", action: "SubmitAnswer", text: finalAnswer }));
								}
							}, 5000);
						}
					} catch (e) {
						console.error("[Proxy] Parse error", e);
					}
				};

				serverWs.addEventListener('close', cleanup);
				aaiWs.addEventListener('close', cleanup);

				return new Response(null, { status: 101, webSocket: clientWs });
			}

			// ==========================================
			// ROUTE: START INTERVIEW (UPDATED WITH STRICT SECURITY)
			// ==========================================
			if (request.method === 'POST' && path === '/api/start') {
				const body = await request.json().catch(() => ({})) as any;
				const interviewId = body.interviewId;
				
				if (!interviewId) throw new Error("Anonymous sessions are disabled in Phase 2.");

				const intRes = await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}&select=*`, {
					headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}` },
				});
				const intData = await intRes.json() as any[];
				
				if (!intData || intData.length === 0) throw new Error("Interview not found");
				const info = intData[0];

				// STRICT CHECK 1: Already Completed
				if (info.status === 'completed') {
					return new Response(JSON.stringify({ error: "This interview has already been completed." }), { status: 403, headers: corsHeaders });
				}

				// STRICT CHECK 2: Schedule Lockout Enforcement
				if (info.status === 'pending' && info.scheduled_at) {
					const scheduledTime = new Date(info.scheduled_at).getTime();
					const now = new Date().getTime();
					if (scheduledTime - now > 5 * 60 * 1000) { // Block if more than 5 mins away
						return new Response(JSON.stringify({ error: "Interview window is not yet open." }), { status: 403, headers: corsHeaders });
					}
				}

				// STRICT CHECK 2.5: Expiration Lockout Enforcement
				if (info.expires_at && info.status === 'pending') {
					const expiryTime = new Date(info.expires_at).getTime();
					const now = new Date().getTime();
					if (now > expiryTime) {
						return new Response(JSON.stringify({ error: "This interview link has expired." }), { status: 403, headers: corsHeaders });
					}
				}

				// STRICT CHECK 3: Resume Active Session
				if (info.status === 'active') {
					const history = await getMessages(env, interviewId);
					const formattedHistory = history
						.filter((msg: any) => msg.speaker !== 'system')
						.map((msg: any) => ({
							role: msg.speaker,
							content: msg.cleaned_transcript
						}));
					
					return new Response(JSON.stringify({ interviewId, status: 'resumed', history: formattedHistory }), {
						headers: { ...corsHeaders, 'Content-Type': 'application/json' },
					});
				}

				// Otherwise, Initialize Pending Session
				const agenda = info.interview_type === 'Technical' 
					? (info.technical_format === 'Questions Only' ? "Greeting -> Experience -> Deep Technical Q&A -> Wrap-up (DO NOT ASK FOR CODE)" 
					  : info.technical_format === 'Coding Round Only' ? "Greeting -> Immediately present a coding problem -> Code Review -> Wrap-up" 
					  : "Greeting -> Quick Technical Q&A -> Coding Problem -> Wrap-up")
					: "Greeting -> Experience -> Behavioral/HR Questions -> Wrap-up";

				const dynamicSystemPrompt = `${BASE_SYSTEM_PROMPT}\n\nCONTEXT:\nCandidate: ${info.candidate_name}\nPosition: ${info.position}\nTotal Duration: ${info.duration} minutes\nAgenda: ${agenda}\n\nDIRECTIVE: Initialize the interview. Welcome the candidate and start the first stage organically.`;
				const aiResponseJson = await callOpenAI(env, [{ role: 'system', content: dynamicSystemPrompt }], true);
				
				let cleanJson = aiResponseJson.trim();
				if (cleanJson.startsWith('```json')) cleanJson = cleanJson.substring(7);
				else if (cleanJson.startsWith('```')) cleanJson = cleanJson.substring(3);
				if (cleanJson.endsWith('```')) cleanJson = cleanJson.substring(0, cleanJson.length - 3);
				cleanJson = cleanJson.trim();

				const parsedStart = JSON.parse(cleanJson);
				const greeting = parsedStart.spoken_response;
				const initialState = parsedStart.new_state;

				await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}`, {
					method: 'PATCH',
					headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
					body: JSON.stringify({ status: 'active', started_at: new Date().toISOString(), engine_state: initialState }),
				});

				await insertMessage(env, interviewId, 'system', dynamicSystemPrompt);
				await insertMessage(env, interviewId, 'ai', greeting);

				return new Response(JSON.stringify({ interviewId, status: 'started', greeting }), {
					headers: { ...corsHeaders, 'Content-Type': 'application/json' },
				});
			}

			// ==========================================
			// ROUTE: CHAT
			// ==========================================
			const chatMatch = path.match(/^\/api\/chat\/([a-zA-Z0-9-]+)$/);
			if (request.method === 'POST' && chatMatch) {
				const interviewId = chatMatch[1];
				const { transcript, audioBase64 } = (await request.json()) as { transcript: string, audioBase64?: string };

				if (!transcript) return new Response(JSON.stringify({ error: 'Transcript required' }), { status: 400, headers: corsHeaders });

				let audioUrl = null;
				if (audioBase64) {
					try {
						const binaryString = atob(audioBase64);
						const bytes = new Uint8Array(binaryString.length);
						for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
						const fileName = `${interviewId}/${Date.now()}.webm`;

						const uploadRes = await fetch(`${env.SUPABASE_URL}/storage/v1/object/recordings/${fileName}`, {
							method: 'POST',
							headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'audio/webm' },
							body: bytes
						});
						if (uploadRes.ok) audioUrl = `${env.SUPABASE_URL}/storage/v1/object/public/recordings/${fileName}`;
					} catch (e) { console.error("[Backend] Audio upload error:", e); }
				}

				const history = await getMessages(env, interviewId);
				const intRes = await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}&select=engine_state,position,interview_type,technical_format,duration,started_at`, {
					headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}` },
				});
				const intData = await intRes.json() as any[];
				const currentState = intData[0]?.engine_state || {};
				const position = intData[0]?.position || "Software Engineer";
				const interviewType = intData[0]?.interview_type || "Technical";
				const technicalFormat = intData[0]?.technical_format || "Mix";
				
				// Time Awareness Math
				const startedAt = new Date(intData[0]?.started_at || new Date()).getTime();
				const durationMinutes = intData[0]?.duration || 15;
				const elapsedMinutes = (Date.now() - startedAt) / (1000 * 60);
				const remainingMinutes = Math.max(0, durationMinutes - elapsedMinutes).toFixed(1);

				const messages = history.map((msg: any) => ({
					role: msg.speaker === 'ai' ? 'assistant' : msg.speaker === 'candidate' ? 'user' : 'system',
					content: msg.cleaned_transcript,
				}));

				messages.push({ role: 'user', content: transcript });
				
				const agenda = interviewType === 'Technical' 
					? (technicalFormat === 'Questions Only' ? "Experience -> Deep Technical Q&A -> Wrap-up (DO NOT ASK FOR CODE)" 
					  : technicalFormat === 'Coding Round Only' ? "Immediately present coding problem -> Code Review -> Wrap-up" 
					  : "Technical Q&A -> Coding Problem -> Wrap-up")
					: "Experience -> Behavioral/HR Questions -> Wrap-up";

				messages.push({
					role: 'system',
					content: `CURRENT STATE: ${JSON.stringify(currentState)}
					ROLE: ${position}
					TIME REMAINING: ${remainingMinutes} minutes (Total duration: ${durationMinutes}m).
					AGENDA: ${agenda}
					
					DIRECTIVE:
					1. Analyze the candidate's latest answer.
					2. PACING RULE: You have ${remainingMinutes} minutes left. If plenty of time remains, DRILL DEEPER into their answers. Ask intelligent follow-ups to keep the conversation flowing. DO NOT end the interview early.
					3. Steer towards the wrap-up ONLY IF time is running out (< 3 mins).
					4. Follow the AGENDA format strictly.
					5. Update 'new_state' object.
					6. Output valid JSON ONLY.`
				});

				const aiResponseJson = await callOpenAI(env, messages, true);
				let aiSpoken = "I encountered an error processing your response. Could you please repeat that?";
				let newState = currentState;
				let cleanedCandidate = transcript;

				try {
					let cleanJson = aiResponseJson.trim();
					if (cleanJson.startsWith('```json')) cleanJson = cleanJson.substring(7);
					else if (cleanJson.startsWith('```')) cleanJson = cleanJson.substring(3);
					if (cleanJson.endsWith('```')) cleanJson = cleanJson.substring(0, cleanJson.length - 3);
					cleanJson = cleanJson.trim();
					const parsed = JSON.parse(cleanJson);
					aiSpoken = parsed.spoken_response || aiSpoken;
					newState = parsed.new_state || currentState;

					// Bypass AI cleaning and use the raw AssemblyAI transcript directly
					await insertMessage(env, interviewId, 'candidate', transcript, audioUrl, transcript);
					await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}`, {
						method: 'PATCH',
						headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
						body: JSON.stringify({ engine_state: newState }),
					});
					await insertMessage(env, interviewId, 'ai', aiSpoken);

				} catch (err) {
					console.error("Failed to parse AI JSON orchestration", err);
					console.log("RAW AI RESPONSE:", aiResponseJson);
					await insertMessage(env, interviewId, 'candidate', transcript, audioUrl, transcript);
					await insertMessage(env, interviewId, 'ai', aiSpoken);
				}

				return new Response(JSON.stringify({ response: aiSpoken }), {
					headers: { ...corsHeaders, 'Content-Type': 'application/json' },
				});
			}

			// ==========================================
			// ROUTE: SUBMIT CODE
			// ==========================================
			const codeMatch = path.match(/^\/api\/code\/([a-zA-Z0-9-]+)$/);
			if (request.method === 'POST' && codeMatch) {
				const interviewId = codeMatch[1];
				const { language, code, output } = await request.json() as any;
				await fetch(`${env.SUPABASE_URL}/rest/v1/coding_submissions`, {
					method: 'POST',
					headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
					body: JSON.stringify({ interview_id: interviewId, language, code, output }),
				});
				return new Response(JSON.stringify({ success: true }), { headers: corsHeaders });
			}

			// ==========================================
			// ROUTE: END INTERVIEW
			// ==========================================
			const endMatch = path.match(/^\/api\/end\/([a-zA-Z0-9-]+)$/);
			if (request.method === 'POST' && endMatch) {
				const interviewId = endMatch[1];
				const history = await getMessages(env, interviewId);
				const evalMessages = history.map((msg: any) => ({
					role: msg.speaker === 'ai' ? 'assistant' : msg.speaker === 'candidate' ? 'user' : 'system',
					content: msg.cleaned_transcript,
				}));

				evalMessages.push({
					role: 'system',
					content: `The interview has concluded. You are an expert technical interviewer. Provide a brutally honest evaluation of the candidate based ONLY on the transcript.
					You MUST respond strictly in JSON format matching this exact structure:
					{
					  "overallRating": 0,
					  "communication": 0,
					  "technicalKnowledge": 0,
					  "problemSolving": 0,
					  "confidence": 0,
					  "strengths": ["...", "..."],
					  "weaknesses": ["...", "..."],
					  "summary": "..."
					}`
				});

				const aiResponseJson = await callOpenAI(env, evalMessages, true);
				
				let cleanJson = aiResponseJson.trim();
				if (cleanJson.startsWith('```json')) cleanJson = cleanJson.substring(7);
				else if (cleanJson.startsWith('```')) cleanJson = cleanJson.substring(3);
				if (cleanJson.endsWith('```')) cleanJson = cleanJson.substring(0, cleanJson.length - 3);
				cleanJson = cleanJson.trim();
				
				const parsedEval = JSON.parse(cleanJson);

				await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}`, {
					method: 'PATCH',
					headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
					body: JSON.stringify({ status: 'completed', completed_at: new Date().toISOString() }),
				});

				await fetch(`${env.SUPABASE_URL}/rest/v1/interview_evaluations`, {
					method: 'POST',
					headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
					body: JSON.stringify({
						interview_id: interviewId,
						overall_score: parsedEval.overallRating,
						communication_score: parsedEval.communication,
						technical_score: parsedEval.technicalKnowledge,
						coding_score: parsedEval.problemSolving,
						confidence_score: parsedEval.confidence,
						strengths: parsedEval.strengths,
						weaknesses: parsedEval.weaknesses,
						summary: parsedEval.summary
					}),
				});

				const readableEval = `=== FINAL EVALUATION REPORT ===\n\nOverall Rating: ${parsedEval.overallRating}/10\n\nSummary: ${parsedEval.summary}\n\nStrengths:\n- ${parsedEval.strengths?.join('\n- ') || 'None noted'}\n\nWeaknesses:\n- ${parsedEval.weaknesses?.join('\n- ') || 'None noted'}`;
				await insertMessage(env, interviewId, 'system', readableEval);

				const finalHistory = await getMessages(env, interviewId);
				const displayHistory = finalHistory
					.filter((msg: any) => msg.speaker !== 'system' || msg.cleaned_transcript.includes('=== FINAL EVALUATION REPORT ==='))
					.map((msg: any) => ({ role: msg.speaker, content: msg.cleaned_transcript }));

				return new Response(JSON.stringify({ success: true, history: displayHistory }), {
					headers: { ...corsHeaders, 'Content-Type': 'application/json' },
				});
			}

			return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404, headers: corsHeaders });

		} catch (error: any) {
			return new Response(JSON.stringify({ error: error.message }), {
				status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
			});
		}
	},
};

// ==========================================
// HELPER FUNCTIONS
// ==========================================
async function insertMessage(env: Env, interviewId: string, speaker: string, content: string, audioUrl: string | null = null, rawTranscript: string | null = null) {
	const body: any = { interview_id: interviewId, speaker, cleaned_transcript: content };
	if (audioUrl) body.audio_url = audioUrl;
	if (rawTranscript) body.raw_transcript = rawTranscript;

	const res = await fetch(`${env.SUPABASE_URL}/rest/v1/interview_messages`, {
		method: 'POST',
		headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
	if (!res.ok) throw new Error(`Failed to save message`);
}

async function getMessages(env: Env, interviewId: string): Promise<any> {
	const res = await fetch(`${env.SUPABASE_URL}/rest/v1/interview_messages?interview_id=eq.${interviewId}&order=timestamp.asc`, {
		method: 'GET',
		headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}` },
	});
	if (!res.ok) throw new Error('Failed to fetch messages');
	return await res.json();
}

async function callOpenAI(env: Env, messages: any[], jsonMode: boolean = false) {
	const body: any = {
		model: 'gpt-4o-mini',
		messages: messages,
		temperature: 0.7,
		max_tokens: 1000, 
	};

	if (jsonMode) {
		body.response_format = { type: "json_object" };
	}

	const res = await fetch('https://api.openai.com/v1/chat/completions', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.OPENAI_API_KEY}` },
		body: JSON.stringify(body),
	});
	if (!res.ok) throw new Error('Failed to communicate with OpenAI API');
	const data = (await res.json()) as any;
	return data.choices[0].message.content.trim();
}
