import WebSocket from 'ws'
import { parseDeepgram, deepgramUrl } from './stt-parse.ts'

export type SttInternalEvent =
  | { type: 'interim'; text: string }
  | { type: 'final'; text: string; startSec: number }
  | { type: 'status'; state: 'connecting' | 'open' | 'closed' | 'error'; message?: string }

export interface SttOptions {
  apiKey: string
  model: string
  language: string
  url?: string // override for tests
  onEvent: (e: SttInternalEvent) => void
}

/** Streaming speech-to-text over Deepgram's live WebSocket. Audio: 16 kHz mono PCM16 little-endian. */
export class SttClient {
  private ws: WebSocket | null = null
  private keepAlive: NodeJS.Timeout | null = null
  private pending: Buffer[] = []
  private open = false
  private o: SttOptions
  constructor(o: SttOptions) {
    this.o = o
  }

  start(): void {
    this.o.onEvent({ type: 'status', state: 'connecting' })
    const ws = new WebSocket(this.o.url ?? deepgramUrl(this.o.model, this.o.language), {
      headers: { Authorization: `Token ${this.o.apiKey}` }
    })
    this.ws = ws
    ws.on('open', () => {
      this.open = true
      for (const b of this.pending) ws.send(b)
      this.pending = []
      this.keepAlive = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'KeepAlive' }))
      }, 8000)
      this.o.onEvent({ type: 'status', state: 'open' })
    })
    ws.on('message', (data) => {
      const r = parseDeepgram(data.toString())
      if (!r) return
      this.o.onEvent(
        r.isFinal ? { type: 'final', text: r.text, startSec: r.startSec } : { type: 'interim', text: r.text }
      )
    })
    ws.on('unexpected-response', (_req, res) => {
      this.o.onEvent({
        type: 'status',
        state: 'error',
        message: `Speech provider rejected the connection (HTTP ${res.statusCode}). Check your Deepgram API key.`
      })
    })
    ws.on('error', (err) => this.o.onEvent({ type: 'status', state: 'error', message: err.message }))
    ws.on('close', () => {
      this.cleanup()
      this.o.onEvent({ type: 'status', state: 'closed' })
    })
  }

  send(chunk: Buffer): void {
    if (!this.ws) return
    if (this.open && this.ws.readyState === WebSocket.OPEN) this.ws.send(chunk)
    else if (this.pending.length < 200) this.pending.push(chunk)
  }

  /** Ask the provider to flush final results, then close. */
  stop(): void {
    const ws = this.ws
    if (!ws) return
    try {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'CloseStream' }))
      setTimeout(() => {
        try {
          ws.close()
        } catch {}
      }, 1500)
    } catch {}
  }

  /** Close immediately and discard anything still in flight (no final flush). */
  abort(): void {
    const ws = this.ws
    this.pending = []
    if (!ws) return
    try {
      ws.terminate()
    } catch {}
  }

  private cleanup(): void {
    if (this.keepAlive) clearInterval(this.keepAlive)
    this.keepAlive = null
    this.open = false
    this.ws = null
  }
}
