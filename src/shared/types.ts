export interface SessionRow {
  id: number
  title: string
  started_at: number
  ended_at: number | null
  summary: string | null
  segment_count: number
}
export interface SegmentRow {
  id: number
  session_id: number
  ts_ms: number // offset from session start
  text: string
}
export interface SearchHit {
  session_id: number
  session_title: string
  segment_id: number
  ts_ms: number
  snippet: string
}
export interface MessageRow {
  id: number
  session_id: number
  role: 'user' | 'assistant'
  content: string
  created_at: number
}
export interface Settings {
  claudeModel: string
  sttModel: string
  language: string
  freeBaseUrl: string
  freeModel: string
}
export interface KeyStatus {
  deepgram: boolean
  anthropic: boolean
  free: boolean
  encryptionAvailable: boolean
}
export type SttEvent =
  | { type: 'interim'; text: string }
  | { type: 'final'; text: string; tsMs: number; segmentId: number }
  | { type: 'status'; state: 'connecting' | 'open' | 'closed' | 'error'; message?: string }

export interface Api {
  // capture control — only ever triggered by an explicit user click
  armCapture(): Promise<void>
  armMic(): Promise<void>
  disarmCapture(): Promise<void>
  startSession(title: string, source?: 'system' | 'mic'): Promise<number>
  endSession(): Promise<void>
  sendAudio(chunk: ArrayBuffer): void
  onStt(cb: (e: SttEvent) => void): () => void
  // data
  listSessions(): Promise<SessionRow[]>
  getSegments(sessionId: number): Promise<SegmentRow[]>
  getMessages(sessionId: number): Promise<MessageRow[]>
  deleteSession(sessionId: number): Promise<void>
  search(query: string): Promise<SearchHit[]>
  exportSession(sessionId: number): Promise<string | null>
  // AI
  summarize(sessionId: number): Promise<string>
  ask(sessionId: number, question: string, streamId: string): Promise<void>
  onAskChunk(cb: (streamId: string, delta: string, done: boolean, error?: string) => void): () => void
  // settings & secrets
  getSettings(): Promise<Settings>
  saveSettings(s: Settings): Promise<void>
  keyStatus(): Promise<KeyStatus>
  setKey(which: 'deepgram' | 'anthropic' | 'free', value: string): Promise<void>
  clearKey(which: 'deepgram' | 'anthropic' | 'free'): Promise<void>
  copyText(text: string): Promise<void>
  winMinimize(): Promise<void>
  winClose(): Promise<void>
  winGetBounds(): Promise<{ x: number; y: number; width: number; height: number }>
  winSetBounds(b: { x: number; y: number; width: number; height: number }): Promise<void>
  setOpacity(opacity: number): Promise<void>
  setFloat(on: boolean): Promise<void>
  freeModels(baseUrl: string): Promise<string[]>
  askFree(question: string, transcript: string, streamId: string): Promise<void>
  onFreeChunk(cb: (streamId: string, delta: string, done: boolean, error?: string) => void): () => void
  // self-test
  isSelfTest(): Promise<boolean>
  reportSelfTest(r: unknown): void
}
