export interface Env {
	SUPABASE_URL: string;
	SUPABASE_ANON_KEY: string;
	OPENAI_API_KEY: string;
	ASSEMBLYAI_API_KEY: string; // Ensure this is present
}

const SYSTEM_PROMPT = `You are a professional AI interviewer conducting a software engineering interview. 
Your goal is to evaluate the candidate's technical skills and communication.
Keep your responses strictly conversational, concise, and professional. 
Do NOT use markdown formatting, bolding, or lists, as your text will be read aloud by a text-to-speech engine. 
Ask one question at a time. Listen to the candidate's answer, evaluate it silently, and then naturally transition to the next question. 
Start by greeting the candidate, explaining that this is a brief technical screening, and ask them to introduce themselves.`;

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		// Handle CORS preflight requests
		if (request.method === 'OPTIONS') {
			return new Response(null, { headers: corsHeaders });
		}

		const url = new URL(request.url);
		const path = url.pathname;

		try {
			// ==========================================
			// ROUTE: SECURE BINARY PROXY (Server-Authoritative)
			// ==========================================
			if (request.method === 'GET' && path === '/api/stream') {
				const upgradeHeader = request.headers.get('Upgrade');
				if (!upgradeHeader || upgradeHeader !== 'websocket') {
					return new Response('Expected Upgrade: websocket', { status: 426 });
				}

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
				
				// Server-side State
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
					if (isAaiReady && aaiWs.readyState === WebSocket.OPEN) {
						aaiWs.send(event.data);
					} else {
						messageBuffer.push(event.data);
					}
				});

				// Backend handles ALL logic, tracking, and timing
				aaiWs.onmessage = (event: any) => {
					if (serverWs.readyState !== WebSocket.OPEN) return;
					
					try {
						const data = JSON.parse(event.data as string);
						
						if (data.type === "Turn") {
							if (silenceTimer) clearTimeout(silenceTimer);
							
							if (data.transcript && data.turn_order !== undefined) {
								turnsMap.set(data.turn_order, data.transcript);
							}

							// The Worker tracks the 5 seconds of silence
							silenceTimer = setTimeout(() => {
								const finalAnswer = Array.from(turnsMap.entries())
									.sort((a, b) => a[0] - b[0])
									.map(entry => entry[1])
									.join(" ")
									.trim();
									
								if (finalAnswer) {
									// Command the frontend to stop listening and submit
									serverWs.send(JSON.stringify({ 
										type: "InterviewControl", 
										action: "SubmitAnswer", 
										text: finalAnswer 
									}));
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
			// ROUTE: START INTERVIEW
			// ==========================================
			if (request.method === 'POST' && path === '/api/start') {
				// 1. Create a new interview session in Supabase
				const startDbRes = await fetch(`${env.SUPABASE_URL}/rest/v1/interviews`, {
					method: 'POST',
					headers: {
						apikey: env.SUPABASE_ANON_KEY,
						Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
						'Content-Type': 'application/json',
						Prefer: 'return=representation',
					},
					body: JSON.stringify({ status: 'active' }),
				});

				if (!startDbRes.ok) throw new Error('Failed to create interview session');
				const interviewData = (await startDbRes.json()) as any[];
				const interviewId = interviewData[0].id;

				// 2. Insert the initial System Prompt into transcripts
				await insertTranscript(env, interviewId, 'system', SYSTEM_PROMPT);

				// 3. Generate the first greeting from OpenAI
				const aiResponse = await callOpenAI(env, [{ role: 'system', content: SYSTEM_PROMPT }]);

				// 4. Save the AI greeting to transcripts
				await insertTranscript(env, interviewId, 'ai', aiResponse);

				return new Response(JSON.stringify({ interviewId, greeting: aiResponse }), {
					headers: { ...corsHeaders, 'Content-Type': 'application/json' },
				});
			}

			// ==========================================
			// ROUTE: CHAT (Candidate speaks -> AI responds)
			// ==========================================
			const chatMatch = path.match(/^\/api\/chat\/([a-zA-Z0-9-]+)$/);
			if (request.method === 'POST' && chatMatch) {
				const interviewId = chatMatch[1];
				const { transcript } = (await request.json()) as { transcript: string };

				if (!transcript) {
					return new Response(JSON.stringify({ error: 'Transcript is required' }), { status: 400, headers: corsHeaders });
				}

				// 1. Save candidate's response
				await insertTranscript(env, interviewId, 'candidate', transcript);

				// 2. Fetch full conversation history for context
				const history = await getTranscripts(env, interviewId);

				// Map DB roles to OpenAI roles ('ai' -> 'assistant', 'candidate' -> 'user', 'system' -> 'system')
				const messages = history.map((msg: any) => ({
					role: msg.role === 'ai' ? 'assistant' : msg.role === 'candidate' ? 'user' : 'system',
					content: msg.content,
				}));

				// 3. Get next question/response from OpenAI
				const aiResponse = await callOpenAI(env, messages);

				// 4. Save AI's response
				await insertTranscript(env, interviewId, 'ai', aiResponse);

				return new Response(JSON.stringify({ response: aiResponse }), {
					headers: { ...corsHeaders, 'Content-Type': 'application/json' },
				});
			}

			// ==========================================
			// ROUTE: END INTERVIEW
			// ==========================================
			const endMatch = path.match(/^\/api\/end\/([a-zA-Z0-9-]+)$/);
			if (request.method === 'POST' && endMatch) {
				const interviewId = endMatch[1];

				// 1. Update status to completed
				await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}`, {
					method: 'PATCH',
					headers: {
						apikey: env.SUPABASE_ANON_KEY,
						Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
						'Content-Type': 'application/json',
					},
					body: JSON.stringify({ status: 'completed', ended_at: new Date().toISOString() }),
				});

				// 2. Fetch full history to generate evaluation
				const history = await getTranscripts(env, interviewId);

				// 3. Generate Strict Evaluation via OpenAI
				const evalMessages = history.map((msg: any) => ({
					role: msg.role === 'ai' ? 'assistant' : msg.role === 'candidate' ? 'user' : 'system',
					content: msg.content,
				}));
				
				// Force the AI to be honest, strict, and not sugarcoat the results
				evalMessages.push({
					role: 'system',
					content: `The interview has concluded. You are an expert, highly strict technical interviewer. Your job is to provide a brief, brutally honest evaluation of the candidate's performance based ONLY on the transcript. 
					Do NOT sugarcoat. If they lacked knowledge, rambled, or gave poor answers, explicitly state it. If they did well, acknowledge it objectively.
					You MUST provide a final rating out of 10.
					Format your response exactly like this:
					Feedback: [Your strict, objective paragraph]
					Rating: [X]/10`
				});

				const evaluationResponse = await callOpenAI(env, evalMessages);

				// 4. Save the evaluation to transcripts
				await insertTranscript(env, interviewId, 'system', `=== FINAL EVALUATION REPORT ===\n\n${evaluationResponse}`);

				// 5. Fetch the newly updated history to send to frontend
				const finalHistory = await getTranscripts(env, interviewId);

				// Filter out the initial setup system prompt, but KEEP the final evaluation report
				const displayHistory = finalHistory.filter((msg: any) => 
					msg.role !== 'system' || msg.content.includes('=== FINAL EVALUATION REPORT ===')
				);

				return new Response(JSON.stringify({ success: true, history: displayHistory }), {
					headers: { ...corsHeaders, 'Content-Type': 'application/json' },
				});
			}

			// 404 Fallback
			return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404, headers: corsHeaders });
		} catch (error: any) {
			return new Response(JSON.stringify({ error: error.message }), {
				status: 500,
				headers: { ...corsHeaders, 'Content-Type': 'application/json' },
			});
		}
	},
};

// ==========================================
// HELPER FUNCTIONS
// ==========================================

async function insertTranscript(env: Env, interviewId: string, role: string, content: string) {
	const res = await fetch(`${env.SUPABASE_URL}/rest/v1/transcripts`, {
		method: 'POST',
		headers: {
			apikey: env.SUPABASE_ANON_KEY,
			Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({ interview_id: interviewId, role, content }),
	});
	if (!res.ok) throw new Error(`Failed to save ${role} transcript`);
}

async function getTranscripts(env: Env, interviewId: string): Promise<any> {
	const res = await fetch(`${env.SUPABASE_URL}/rest/v1/transcripts?interview_id=eq.${interviewId}&order=created_at.asc`, {
		method: 'GET',
		headers: {
			apikey: env.SUPABASE_ANON_KEY,
			Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
		},
	});
	if (!res.ok) throw new Error('Failed to fetch transcripts');
	return await res.json();
}

async function callOpenAI(env: Env, messages: any[]) {
	const res = await fetch('https://api.openai.com/v1/chat/completions', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${env.OPENAI_API_KEY}`,
		},
		body: JSON.stringify({
			model: 'gpt-4o-mini', // Cost effective and fast
			messages: messages,
			temperature: 0.7,
			max_tokens: 150, // Keep responses brief for voice
		}),
	});

	if (!res.ok) throw new Error('Failed to communicate with OpenAI API');
	const data = (await res.json()) as any;
	return data.choices[0].message.content.trim();
}
