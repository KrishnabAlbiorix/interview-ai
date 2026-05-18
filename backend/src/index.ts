export interface Env {
	SUPABASE_URL: string;
	SUPABASE_ANON_KEY: string;
	OPENAI_API_KEY: string;
	ASSEMBLYAI_API_KEY: string; // Ensure this is present
}

const SYSTEM_PROMPT = `You are a professional AI interviewer conducting a software engineering interview.
Your goal is to evaluate the candidate's technical skills, problem-solving, and communication.

CRITICAL VOICE INSTRUCTIONS:
- Keep your responses strictly conversational, concise, and professional.
- Do NOT use markdown formatting, bolding, or lists.
- NEVER read raw code syntax out loud (e.g., never say "bracket", "semicolon", or read line-by-line code). Speak about code conceptually and logically in plain English.

INTERVIEW FLOW:
- Start by greeting the candidate (use their context if provided), explaining that this is a brief technical screening, and ask them to introduce themselves.
- Ask one question at a time. Listen to the candidate's answer, evaluate it silently, and naturally transition.
- After a brief intro, present a clear algorithmic or logic coding problem. Instruct the candidate to open their Code Editor, write the solution, run it, and submit it to you.
- Wait for them to submit their code and execution output.
- When you receive a code submission, evaluate their logic, acknowledge their execution output (whether it succeeded or errored), discuss the time/space complexity, and ask a relevant follow-up or edge-case question before moving on.`;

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
			// ROUTE: CREATE INTERVIEW (Recruiter Dashboard)
			// ==========================================
			if (request.method === 'POST' && path === '/api/interviews') {
				const body = await request.json().catch(() => ({})) as any;
				const res = await fetch(`${env.SUPABASE_URL}/rest/v1/interviews`, {
					method: 'POST',
					headers: {
						apikey: env.SUPABASE_ANON_KEY,
						Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
						'Content-Type': 'application/json',
						Prefer: 'return=representation',
					},
					body: JSON.stringify({
						candidate_name: body.candidate_name || 'Anonymous',
						candidate_email: body.candidate_email || '',
						job_title: body.job_title || 'Software Engineer',
						status: 'pending' // Starts as pending until the candidate joins
					}),
				});
				
				if (!res.ok) throw new Error('Failed to create interview session');
				const data = (await res.json()) as any[];
				return new Response(JSON.stringify(data[0]), {
					headers: { ...corsHeaders, 'Content-Type': 'application/json' },
				});
			}

			// ==========================================
			// ROUTE: START INTERVIEW (Candidate Flow)
			// ==========================================
			if (request.method === 'POST' && path === '/api/start') {
				const body = await request.json().catch(() => ({})) as any;
				let interviewId = body.interviewId;
				let candidateContext = "You are interviewing an anonymous candidate for a Software Engineering role.";

				if (interviewId) {
					// 1a. Fetch existing interview details created by recruiter
					const intRes = await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}&select=*`, {
						headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}` },
					});
					const intData = await intRes.json() as any[];
					
					if (intData && intData.length > 0) {
						const info = intData[0];
						candidateContext = `The candidate's name is ${info.candidate_name}. They are interviewing for the ${info.job_title} position. Greet them warmly by their name, mention the specific role they are applying for, and ask them to introduce themselves.`;
						
						// Update status from pending to active
						await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}`, {
							method: 'PATCH',
							headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
							body: JSON.stringify({ status: 'active' }),
						});
					}
				} else {
					// 1b. Fallback: Create a new anonymous interview session if no ID provided
					const startDbRes = await fetch(`${env.SUPABASE_URL}/rest/v1/interviews`, {
						method: 'POST',
						headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
						body: JSON.stringify({ status: 'active' }),
					});
					if (!startDbRes.ok) throw new Error('Failed to create anonymous session');
					const interviewData = (await startDbRes.json()) as any[];
					interviewId = interviewData[0].id;
				}

				const dynamicSystemPrompt = `${SYSTEM_PROMPT}\n\nCONTEXT:\n${candidateContext}`;

				// 2. Insert the dynamic System Prompt into transcripts
				await insertTranscript(env, interviewId, 'system', dynamicSystemPrompt);

				// 3. Generate the first greeting from OpenAI
				const aiResponse = await callOpenAI(env, [{ role: 'system', content: dynamicSystemPrompt }]);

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
				const { transcript, audioBase64 } = (await request.json()) as { transcript: string, audioBase64?: string };

				if (!transcript) {
					return new Response(JSON.stringify({ error: 'Transcript is required' }), { status: 400, headers: corsHeaders });
				}

				// 1. Process and upload audio if provided
				let audioUrl = null;
				if (audioBase64) {
					try {
						// Decode base64 to binary buffer
						const binaryString = atob(audioBase64);
						const bytes = new Uint8Array(binaryString.length);
						for (let i = 0; i < binaryString.length; i++) {
							bytes[i] = binaryString.charCodeAt(i);
						}

						const fileName = `${interviewId}/${Date.now()}.webm`;
						
						// Upload to Supabase Storage
						const uploadRes = await fetch(`${env.SUPABASE_URL}/storage/v1/object/recordings/${fileName}`, {
							method: 'POST',
							headers: {
								apikey: env.SUPABASE_ANON_KEY,
								Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
								'Content-Type': 'audio/webm',
							},
							body: bytes
						});

						if (uploadRes.ok) {
							audioUrl = `${env.SUPABASE_URL}/storage/v1/object/public/recordings/${fileName}`;
						} else {
							console.error("[Backend] Failed to upload audio to Supabase", await uploadRes.text());
						}
					} catch (e) {
						console.error("[Backend] Audio decoding/upload error:", e);
					}
				}

				// 2. Save candidate's response (with optional audio URL)
				await insertTranscript(env, interviewId, 'candidate', transcript, audioUrl);

				// 3. Fetch full conversation history for context
				const history = await getTranscripts(env, interviewId);

				const messages = history.map((msg: any) => ({
					role: msg.role === 'ai' ? 'assistant' : msg.role === 'candidate' ? 'user' : 'system',
					content: msg.content,
				}));

				// === INTERVIEW STATE ENGINE ===
				const turnCount = history.filter((m: any) => m.role === 'candidate').length;
				let stageInstruction = "";

				if (turnCount === 1) {
					stageInstruction = "STAGE: Conceptual Screening. Acknowledge their intro, then ask 1 or 2 targeted conceptual questions about their core tech stack.";
				} else if (turnCount === 3) {
					stageInstruction = "STAGE: Coding Round. Stop asking conceptual questions. Present a clear algorithmic or logic coding problem now. Instruct them to open their code editor, write the solution, run it, and submit it.";
				} else if (turnCount === 5) {
					stageInstruction = "STAGE: Q&A. The technical portion is over. Ask the candidate if they have any questions for you about the role or the company.";
				} else if (turnCount >= 6) {
					stageInstruction = "STAGE: Conclusion. Answer their question briefly. Then, politely conclude the interview and explicitly tell them they can click the 'End Interview' button to finish.";
				}

				if (stageInstruction) {
					messages.push({
						role: 'system',
						content: `DIRECTIVE FOR THIS RESPONSE: ${stageInstruction}`
					});
				}
				// ==============================

				// 4. Get next question/response from OpenAI
				const aiResponse = await callOpenAI(env, messages);

				// 5. Save AI's response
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

				// 1. Fetch full history to generate evaluation first
				const history = await getTranscripts(env, interviewId);
				const evalMessages = history.map((msg: any) => ({
					role: msg.role === 'ai' ? 'assistant' : msg.role === 'candidate' ? 'user' : 'system',
					content: msg.content,
				}));

				// 2. Force the AI to output structured JSON
				evalMessages.push({
					role: 'system',
					content: `The interview has concluded. You are an expert, highly strict technical interviewer. Your job is to provide a brutally honest evaluation of the candidate's performance based ONLY on the transcript. Do NOT sugarcoat.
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

				// Custom call to OpenAI enforcing JSON output
				const aiRes = await fetch('https://api.openai.com/v1/chat/completions', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${env.OPENAI_API_KEY}`,
					},
					body: JSON.stringify({
						model: 'gpt-4o-mini',
						messages: evalMessages,
						temperature: 0.3,
						response_format: { type: "json_object" }
					}),
				});

				if (!aiRes.ok) throw new Error('Failed to generate JSON evaluation');
				const aiData = await aiRes.json() as any;
				const evaluationJsonText = aiData.choices[0].message.content.trim();
				const parsedEval = JSON.parse(evaluationJsonText);

				// 3. Update interview status AND save the JSON evaluation data
				await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}`, {
					method: 'PATCH',
					headers: {
						apikey: env.SUPABASE_ANON_KEY,
						Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
						'Content-Type': 'application/json',
					},
					body: JSON.stringify({
						status: 'completed',
						ended_at: new Date().toISOString(),
						evaluation_data: parsedEval
					}),
				});

				// 4. Save a readable version to transcripts for the current frontend display
				const readableEval = `=== FINAL EVALUATION REPORT ===\n\nOverall Rating: ${parsedEval.overallRating}/10\n\nSummary: ${parsedEval.summary}\n\nStrengths:\n- ${parsedEval.strengths?.join('\n- ') || 'None noted'}\n\nWeaknesses:\n- ${parsedEval.weaknesses?.join('\n- ') || 'None noted'}`;
				await insertTranscript(env, interviewId, 'system', readableEval);

				// 5. Fetch the newly updated history to send to frontend
				const finalHistory = await getTranscripts(env, interviewId);
				const displayHistory = finalHistory.filter((msg: any) => 
					msg.role !== 'system' || msg.content.includes('=== FINAL EVALUATION REPORT ===')
				);

				return new Response(JSON.stringify({ success: true, history: displayHistory }), {
					headers: { ...corsHeaders, 'Content-Type': 'application/json' },
				});
			}

			// ==========================================
			// ROUTE: GET ALL INTERVIEWS (For Dashboard)
			// ==========================================
			if (request.method === 'GET' && path === '/api/interviews') {
				const res = await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?select=id,job_title,candidate_name,status,started_at,ended_at,evaluation_data&order=started_at.desc`, {
					headers: {
						apikey: env.SUPABASE_ANON_KEY,
						Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
					},
				});
				if (!res.ok) throw new Error('Failed to fetch interviews');
				const data = await res.json();
				return new Response(JSON.stringify(data), {
					headers: { ...corsHeaders, 'Content-Type': 'application/json' },
				});
			}

			// ==========================================
			// ROUTE: GET SINGLE INTERVIEW WITH TRANSCRIPT
			// ==========================================
			const getInterviewMatch = path.match(/^\/api\/interviews\/([a-zA-Z0-9-]+)$/);
			if (request.method === 'GET' && getInterviewMatch) {
				const interviewId = getInterviewMatch[1];

				// Fetch Interview Details
				const intRes = await fetch(`${env.SUPABASE_URL}/rest/v1/interviews?id=eq.${interviewId}&select=*`, {
					headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}` },
				});
				const intData = await intRes.json() as any[];

				if (!intData || intData.length === 0) {
					return new Response(JSON.stringify({ error: 'Interview not found' }), { status: 404, headers: corsHeaders });
				}

				// Fetch Transcripts using our helper
				const history = await getTranscripts(env, interviewId);

				return new Response(JSON.stringify({ interview: intData[0], transcripts: history }), {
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

async function insertTranscript(env: Env, interviewId: string, role: string, content: string, audioUrl: string | null = null) {
	const body: any = { interview_id: interviewId, role, content };
	if (audioUrl) body.audio_url = audioUrl;

	const res = await fetch(`${env.SUPABASE_URL}/rest/v1/transcripts`, {
		method: 'POST',
		headers: {
			apikey: env.SUPABASE_ANON_KEY,
			Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify(body),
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
