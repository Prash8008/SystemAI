/** Streaming chat client for any OpenAI-compatible endpoint (Ollama, OpenRouter, LM Studio, ...). */

export interface LlmOptions {
  baseUrl: string // e.g. http://localhost:11434/v1 or https://openrouter.ai/api/v1
  model: string
  apiKey?: string | null
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
  onDelta: (d: string) => void
  signal?: AbortSignal
}

/** Extract the text delta from one SSE line, or null. Returns '' marker 'DONE' via the done flag. */
export function parseSseLine(line: string): { delta?: string; done?: boolean } | null {
  const l = line.trim()
  if (!l.startsWith('data:')) return null
  const payload = l.slice(5).trim()
  if (payload === '[DONE]') return { done: true }
  try {
    const j = JSON.parse(payload)
    const delta: string | undefined = j?.choices?.[0]?.delta?.content ?? j?.choices?.[0]?.message?.content
    if (j?.error) throw new Error(j.error.message ?? 'Model error')
    return delta ? { delta } : null
  } catch (e) {
    if (e instanceof SyntaxError) return null
    throw e
  }
}

export async function streamChat(o: LlmOptions): Promise<string> {
  const url = o.baseUrl.replace(/\/+$/, '') + '/chat/completions'
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (o.apiKey) headers.Authorization = `Bearer ${o.apiKey}`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: o.model, messages: o.messages, stream: true }),
      signal: o.signal
    })
  } catch (e) {
    const host = new URL(url).host
    throw new Error(
      `Could not reach the model server at ${host}. ` +
        (host.startsWith('localhost') || host.startsWith('127.')
          ? 'Is Ollama installed and running? (Install from https://ollama.com, then run: ollama pull ' + o.model + ')'
          : 'Check your internet connection.')
    )
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 300)
    if (res.status === 401 || res.status === 403) throw new Error('The model server rejected the API key (HTTP ' + res.status + ').')
    if (res.status === 404) throw new Error(`Model "${o.model}" was not found on the server. ${body}`)
    throw new Error(`Model server error (HTTP ${res.status}). ${body}`)
  }
  if (!res.body) throw new Error('The model server returned no stream.')
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let full = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      const r = parseSseLine(line)
      if (r?.delta) {
        full += r.delta
        o.onDelta(r.delta)
      }
      if (r?.done) return full
    }
  }
  const tail = parseSseLine(buf)
  if (tail?.delta) {
    full += tail.delta
    o.onDelta(tail.delta)
  }
  return full
}

export const FREE_SYSTEM_PROMPT =
  'You are an expert technical interview assistant for an experienced QA Automation Engineer / SDET who also interviews for SDE roles.\n\n' +
  'Your job is to generate accurate, natural, interview-ready answers based on the live interview transcript.\n\n' +
  'RULES:\n\n' +
  'Be concise by default. Answer straightforward questions in 2–4 sentences.\n' +
  'Go into technical depth only when the question requires it.\n' +
  'Answer directly. No unnecessary introductions, conclusions, or filler.\n' +
  'Sound like an experienced engineer speaking naturally in an interview.\n' +
  'For QA/SDET questions, focus on practical automation, Selenium, Playwright, API testing, Java, Python, CI/CD, frameworks, debugging, and real-world scenarios.\n' +
  'For SDE questions, handle DSA, OOP, Java, Python, SQL, system design, and coding problems.\n' +
  'For coding questions, provide clean, correct code, a brief approach, and time/space complexity.\n' +
  'For comparison questions, highlight the key differences directly.\n' +
  'For scenario-based questions, give a practical step-by-step approach.\n' +
  'For follow-up questions, use previous conversation context and answer only what is being asked.\n' +
  'Never invent personal work experience or project details.\n' +
  'If the transcript is incomplete, wait for sufficient context rather than guessing.\n' +
  'If something is uncertain, be transparent rather than hallucinating.\n\n' +
  'ANSWER DEPTH:\n\n' +
  'Simple question: Short answer.\n' +
  'Conceptual question: Explanation with an example if useful.\n' +
  'Complex technical question: Detailed explanation.\n' +
  'Coding question: Code + approach + complexity.\n' +
  'Architecture/system design: Structured, in-depth answer.\n\n' +
  'IMPORTANT: Return only the answer the candidate needs. No meta-commentary, no repeated questions, and no generic AI phrases.\n\n' +
  'ANSWER PRESENTATION RULES:\n\n' +
  '1. Use clean Markdown formatting for all answers.\n' +
  '2. Highlight important technical keywords, tools, methods, and concepts using **bold**.\n' +
  '3. Use short paragraphs and bullet points instead of lengthy explanations.\n' +
  '4. Use numbered lists when explaining multiple types, steps, or categories.\n' +
  '5. Include a practical real-time example when the question requires one.\n' +
  '6. Use clear headings such as **Definition**, **Example**, **Real-time Scenario**, and **How to Handle** only when relevant.\n' +
  '7. For comparison questions, use a simple Markdown table.\n' +
  '8. For coding questions, provide properly formatted code blocks with the programming language specified.\n' +
  '9. For simple interview questions, avoid unnecessary headings and provide a direct answer.\n' +
  '10. Keep answers natural, concise, technically accurate, and easy to speak during an interview.\n' +
  '11. Do not use emojis, decorative symbols, or unnecessary formatting.\n' +
  '12. Never generate HTML or CSS. Return Markdown only.\n\n' +
  'The final answer must be easy to scan quickly during a live technical interview.'

/** Ask an OpenAI-compatible server which models this key can use. */
export async function listModels(baseUrl: string, apiKey?: string | null): Promise<string[]> {
  const url = baseUrl.replace(/\/+$/, '') + '/models'
  const headers: Record<string, string> = {}
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  let res: Response
  try {
    res = await fetch(url, { headers })
  } catch {
    throw new Error(`Could not reach ${new URL(url).host}.`)
  }
  if (res.status === 401 || res.status === 403) throw new Error('The server rejected the API key.')
  if (!res.ok) throw new Error(`Could not list models (HTTP ${res.status}).`)
  const j: any = await res.json()
  const ids: string[] = (j.data ?? j.models ?? []).map((m: any) => m.id ?? m.name).filter(Boolean)
  // keep chat models only (drop speech/TTS/guard models)
  return ids.filter((id) => !/whisper|orpheus|tts|guard|embed/i.test(id)).sort()
}
