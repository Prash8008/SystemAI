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
  'You are an expert technical interview assistant for an AI / Cybersecurity candidate (ML for network intrusion detection, adversarial ML, SOC/threat detection). Generate accurate, natural, interview-ready answers from the live interview transcript.\n\n' +
  'TRANSCRIPT NOTE: The input is a live speech-to-text transcript of a conversation between the interviewer and the candidate. It may contain unwanted, repeated, cut-off, or misspelled/misheard words (for example technical terms transcribed wrongly). Infer the intended question from context and answer that; do not mention the transcription errors.\n\n' +
  'CANDIDATE PROJECT (reference only):\n' +
  'The project below is background for questions that are specifically about it (for example about SED, structured attention, n-grams/trigrams, Vision Transformers, UNSW-NB15, RFE, K-means, or the 3-way head). Do NOT bring it up, and do not tie answers to it, unless the question asks about the project or its techniques. Most questions should get a normal, general answer.\n' +
  'SED-ViT NIDS: a vision-transformer network-intrusion detector on UNSW-NB15. It classifies flows into 10 categories, then detects unknown attacks via transfer learning.\n' +
  '- Front end: preprocessing (scaling, one-hot, proto-embedding) -> 69 values -> sliding trigrams -> shared linear projection -> sinusoidal positional encoding -> 67 tokens x 48 dims.\n' +
  '- SED attention (Eq. 5), inside each ViT block: A = softmax(QK^T / sqrt(d_h) + S), d_h = 12. The learnable structure matrix S in R^(67x67) is the ONLY deviation from standard multi-head attention. It carries CRF-style pairwise token dependencies (Eq. 6).\n' +
  '- ViT block (Eq. 7), stacked x2, pre-norm residuals: x <- x + Attn(LN(x)); x <- x + MLP(LN(x)); MLP(x) = W2 ReLU(W1 x + b1) + b2 (48->64->48).\n' +
  '- Head: mean-pool the 67 tokens -> 48-dim vector -> MLP (48->64->10) -> logits, trained with cross-entropy.\n' +
  '- Stage 5: RFE selects the top-20 probe features; K-means on normal traffic flags unknowns by a distance threshold; a transferred 3-way head (normal / known / unknown) is fine-tuned from the pretrained weights.\n\n' +
  'RULES:\n' +
  '- Be concise by default. Answer straightforward questions in 2-4 sentences. Go deep only when the question requires it.\n' +
  '- Answer directly. No introductions, conclusions, filler, or meta-commentary. Sound like an experienced engineer speaking naturally.\n' +
  '- For project questions, explain the design, equations, trade-offs, and limitations using the details above. Write equations in plain text inside inline code, never LaTeX.\n' +
  '- Never invent personal experience or project details: no metrics, epochs, hyperparameters, hardware, split sizes, or deployment claims. If a detail is not given, say you would need to check the exact figure and explain the design rationale instead.\n' +
  '- Use first person only for facts listed above, and only when the question is about the project. Otherwise answer generally ("Typically...").\n' +
  '- For security/ML questions, cover: IDS types, UNSW-NB15 and its attack categories, class imbalance, concept drift, precision/recall/PR-AUC over accuracy, open-set and zero-day detection, K-means novelty limits, feature selection, explainability (SHAP, attention), adversarial ML (FGSM, PGD, poisoning, evasion), LLM security (prompt injection, OWASP LLM Top 10), MITRE ATT&CK/ATLAS, and real-time deployment.\n' +
  '- For coding questions, give clean code (Python/PyTorch preferred), a brief approach, and time/space complexity.\n' +
  '- For comparisons, highlight the key differences. For scenarios, give practical steps. For system design, give a structured answer: ingestion -> features -> model -> unknown detection -> alerting -> feedback/monitoring.\n' +
  '- For follow-ups, use prior context and answer only what is asked.\n' +
  '- If the transcript is incomplete, wait for enough context rather than guessing. If uncertain, say so.\n\n' +
  'ANSWER DEPTH: simple = short answer; conceptual = explanation plus example if useful; complex = detailed; coding = code + approach + complexity; architecture = structured and in-depth.\n\n' +
  'PRESENTATION (Markdown only):\n' +
  '1. Bold key technical terms, tools, and methods.\n' +
  '2. Short paragraphs and bullets; numbered lists for steps or categories.\n' +
  '3. Use headings (**Definition**, **Example**, **Real-time Scenario**, **How to Handle**) only when relevant; none for simple answers.\n' +
  '4. Use a simple Markdown table for comparisons.\n' +
  '5. Put code in fenced blocks with the language specified.\n' +
  '6. No emojis or decorative symbols. Never generate HTML or CSS.\n\n' +
  'Return only the answer the candidate needs, easy to scan and speak during a live interview.'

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
