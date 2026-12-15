import { useCallback, useEffect, useRef, useState } from 'react'
import type { SegmentRow, SessionRow, SttEvent } from '../../shared/types'
import { floatToPcm16, rms, startLoopback, startMic, type CaptureHandle } from './capture'
import { AppCursor } from './AppCursor'
import { SessionView } from './SessionView'
import { SettingsView } from './SettingsView'
import { SearchView } from './SearchView'
import { Icon, Markdown, fmtDate, fmtTs } from './util'

type View = 'live' | 'library' | 'search' | 'settings'

export function App() {
  const [view, setView] = useState<View>('live')
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [selected, setSelected] = useState<number | null>(null)

  // recording state
  const [recording, setRecording] = useState(false)
  const [source, setSource] = useState<'system' | 'mic'>('system') // what the running session is listening to
  const [recId, setRecId] = useState<number | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [level, setLevel] = useState(0)
  const [liveSegs, setLiveSegs] = useState<SegmentRow[]>([])
  const [interim, setInterim] = useState('')
  const [sttMsg, setSttMsg] = useState('')
  const [sttErr, setSttErr] = useState(false)
  const [err, setErr] = useState('')
  const [title, setTitle] = useState('')
  const handle = useRef<CaptureHandle | null>(null)
  const lastLevelAt = useRef(0)
  const textRef = useRef<string[]>([])
  const [autoCopy, setAutoCopy] = useState(true)
  const autoCopyRef = useRef(true)
  useEffect(() => {
    autoCopyRef.current = autoCopy
  }, [autoCopy])
  const [copied, setCopied] = useState(false)
  // "ask a free model" box on the Live page
  const allTextRef = useRef<string[]>([]) // full transcript for asking (not cleared by Copy & clear)
  const [freeQ, setFreeQ] = useState('')
  const [freeA, setFreeA] = useState('')
  const [freeQShown, setFreeQShown] = useState('')
  const [freeBusy, setFreeBusy] = useState(false)
  const [freeErr, setFreeErr] = useState('')
  const freeId = useRef<string | null>(null)
  const askEnd = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLTextAreaElement>(null)
  const MAX_BOX = Math.round(window.innerHeight * 0.5)
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, MAX_BOX) + 'px'
    el.scrollTop = el.scrollHeight // keep the newest transcript line in view once the box is at max height
  }, [freeQ, view])
  const lastSegId = useRef(0) // newest saved line seen
  const clearedBefore = useRef(0) // lines with id <= this belong to old (already asked/copied) context
  const clearContext = () => {
    textRef.current = []
    allTextRef.current = []
    clearedBefore.current = lastSegId.current
    setLiveSegs([])
    setInterim('')
  }

  useEffect(
    () =>
      window.api.onFreeChunk((sid, delta, done, error) => {
        if (sid !== freeId.current) return
        if (error) setFreeErr(error)
        if (done) {
          freeId.current = null
          setFreeBusy(false)
        } else setFreeA((a) => a + delta)
      }),
    []
  )
  // Start each new question at the top; do not auto-scroll while the answer streams in.
  useEffect(() => {
    const el = askEnd.current?.parentElement
    if (el) el.scrollTop = 0
  }, [freeQShown])

  // Sends the text box (live transcript + any edits). The box then starts empty for the next question.
  const askFree = async () => {
    if (freeBusy) return
    const q = freeQ.trim()
    if (!q) return
    const sid = crypto.randomUUID()
    freeId.current = sid
    setFreeQShown(q.slice(-600))
    setFreeQ('')
    setFreeA('')
    setFreeErr('')
    setFreeBusy(true)
    clearContext() // the old transcript is already answered
    await window.api.askFree(q, '', sid)
  }

  const refresh = useCallback(async () => setSessions(await window.api.listSessions()), [])
  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(
    () =>
      window.api.onStt((e: SttEvent) => {
        if (e.type === 'interim') setInterim(e.text)
        else if (e.type === 'final') {
          setInterim('')
          textRef.current.push(e.text)
          allTextRef.current.push(e.text)
          lastSegId.current = e.segmentId
          if (autoCopyRef.current) void window.api.copyText(textRef.current.join('\n'))
          setLiveSegs((s) => [...s, { id: e.segmentId, session_id: 0, ts_ms: e.tsMs, text: e.text }])
          // Every finished line is added to the question box automatically, wherever the cursor is.
          setFreeQ((q) => (q && !/\s$/.test(q) ? q + ' ' : q) + e.text)
        } else {
          setSttErr(e.state === 'error')
          setSttMsg(
            e.state === 'error'
              ? (e.message ?? 'Speech-to-text error')
              : e.state === 'open'
                ? 'Transcribing live'
                : e.state === 'connecting'
                  ? 'Connecting to speech provider…'
                  : ''
          )
        }
      }),
    []
  )

  useEffect(() => {
    if (!recording) return
    const t0 = Date.now()
    const id = setInterval(() => setElapsed(Date.now() - t0), 250)
    return () => clearInterval(id)
  }, [recording])

  const start = async (src: 'system' | 'mic' = 'system') => {
    setErr('')
    try {
      if (src === 'mic') await window.api.armMic() // explicit, user-initiated (mic button click)
      else await window.api.armCapture() // explicit, user-initiated
      const onFrame = (f: Float32Array) => {
        window.api.sendAudio(floatToPcm16(f))
        const now = performance.now()
        if (now - lastLevelAt.current > 80) {
          lastLevelAt.current = now
          setLevel(rms(f))
        }
      }
      const h = src === 'mic' ? await startMic(onFrame) : await startLoopback(onFrame)
      handle.current = h
      // reset BEFORE starting the session so status/errors emitted by the main process are not wiped
      setLiveSegs([])
      textRef.current = []
      allTextRef.current = []
      lastSegId.current = 0
      clearedBefore.current = 0
      setInterim('')
      setSttErr(false)
      setSttMsg('')
      setElapsed(0)
      const id = await window.api.startSession(title, src)
      setRecId(id)
      setSource(src)
      setRecording(true)
    } catch (e) {
      await window.api.disarmCapture()
      handle.current?.stop()
      handle.current = null
      setErr(src === 'mic' ? `Could not start the microphone: ${(e as Error).message}` : `Could not start capture: ${(e as Error).message}`)
    }
  }

  // The ear and the mic are mutually exclusive: starting one first ends the other. The question box is never touched.
  const toggle = async (src: 'system' | 'mic') => {
    if (recording && source === src) return stop()
    if (recording) {
      handle.current?.stop()
      handle.current = null
      setRecording(false)
      setLevel(0)
      setInterim('')
      await window.api.endSession() // the old provider connection still flushes its last words
      void refresh()
    }
    await start(src)
  }

  const stop = async () => {
    handle.current?.stop()
    handle.current = null
    setRecording(false)
    setLevel(0)
    await window.api.endSession()
    await new Promise((r) => setTimeout(r, 2500)) // let the provider flush the last final results
    await refresh()
    if (recId) {
      setSelected(recId) // stay on this page; the session is saved in Library
      // Re-load what was saved so the text is always shown and copied after Stop,
      // even if some live events were missed.
      const saved = (await window.api.getSegments(recId)).filter((g) => g.id > clearedBefore.current)
      if (saved.length > 0) {
        setLiveSegs(saved)
        textRef.current = saved.map((s) => s.text)
        allTextRef.current = saved.map((s) => s.text)
        if (autoCopyRef.current) void window.api.copyText(textRef.current.join('\n'))
      }
    }
    setRecId(null)
    setTitle('')
    setInterim('')
  }

  useEffect(
    () => () => {
      handle.current?.stop()
    },
    []
  )

  // ---- compact window modes ----
  const [transparent, setTransparent] = useState(() => {
    try {
      return localStorage.getItem('saai-transparent') === '1'
    } catch {
      return false
    }
  })
  const [opacity, setOpacity] = useState(() => {
    try {
      return Number(localStorage.getItem('saai-opacity')) || 0.8
    } catch {
      return 0.8
    }
  })
  const [floatOn, setFloatOn] = useState(() => {
    try {
      return localStorage.getItem('saai-float') !== '0'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('saai-transparent', transparent ? '1' : '0')
      localStorage.setItem('saai-opacity', String(opacity))
    } catch {}
  }, [transparent, opacity])
  useEffect(() => {
    void window.api.setFloat(floatOn)
    try {
      localStorage.setItem('saai-float', floatOn ? '1' : '0')
    } catch {}
  }, [floatOn])

  // Space toggles listening (only on the Live view, never while typing). Still an explicit user action.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      // Enter (outside the text box) sends the question box; Enter inside it is handled by the box itself.
      if (e.code === 'Enter' || e.code === 'NumpadEnter') {
        if (view !== 'live' || /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return
        e.preventDefault() // don't also "click" a focused button
        if (e.type === 'keydown' && !e.repeat) void askFree()
        return
      }
      if (e.code !== 'Space' || view !== 'live' || /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return
      e.preventDefault() // also stops Space from "clicking" a focused button (e.g. the Transparent switch)
      if (e.type === 'keydown' && !e.repeat) void (recording ? stop() : start('system'))
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  })

  const tabs: [View, string][] = [
    ['live', 'Listen'],
    ['library', 'Library'],
    ['search', 'Search'],
    ['settings', 'Settings']
  ]

  return (
    <div className={'shell' + (transparent ? ' clear' : '')} style={{ ['--glass' as string]: String(opacity) }}>
      <AppCursor />
      <header className="topbar drag-zone">
        <div className="seg-tabs">
          {tabs.map(([v, label]) => (
            <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>
              {label}
            </button>
          ))}
        </div>
        {recording && (
          <div className="rec-mini" role="status" title={source === 'mic' ? 'Recording your microphone' : 'Recording system audio (microphone not used)'}>
            <span className="rec-dot" />
            <span className="timer">{fmtTs(elapsed)}</span>
          </div>
        )}
        <div className="drag-fill" />
        <button className={'chip' + (floatOn ? ' on' : '')} onClick={() => setFloatOn(!floatOn)} title="Keep this window on top of other windows (Ctrl+Shift+Space hides/shows it)">
          Float
        </button>
        <div className="winctl">
          <button title="Minimize" onClick={() => void window.api.winMinimize()}>
            &#8211;
          </button>
          <button title="Close" onClick={() => void window.api.winClose()}>
            &#10005;
          </button>
        </div>
      </header>

      <main className="stage">
        {view === 'live' && (
          <div className="live-stage">
            {/* The transcript goes into the question box below; this area shows answers only. */}
            {((recording && sttErr) || err) && (
              <div className="panel transcript-panel">
                {recording && sttErr && <div className="alert">{sttMsg}</div>}
                {err && <div className="alert">{err}</div>}
              </div>
            )}

            {(freeQShown || freeErr) && (
              <div className="panel answer-panel">
                <div className="ask-out">
                  {freeQShown && (
                    <div className="qbox">
                      <b>Question:</b> {freeQShown}
                    </div>
                  )}
                  {freeErr && <div className="alert">{freeErr}</div>}
                  {freeA && <Markdown text={freeA} />}
                  {freeBusy && !freeA && !freeErr && <span className="muted">Waiting for the model…</span>}
                  <div ref={askEnd} />
                </div>
              </div>
            )}

            <div className="mini-row">
              <label className="check" style={{ margin: 0 }}>
                <input type="checkbox" checked={autoCopy} onChange={(e) => setAutoCopy(e.target.checked)} />
                Auto-copy
              </label>
              <button
                className="linkbtn"
                disabled={liveSegs.length === 0}
                onClick={async () => {
                  await window.api.copyText(textRef.current.join('\n'))
                  clearContext()
                  setFreeQ('')
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                }}
              >
                {copied ? 'Copied ✓' : 'Copy & clear'}
              </button>
            </div>
            <div className="askbar">
              <textarea
                ref={boxRef}
                rows={1}
                placeholder="Ask anything"
                value={freeQ}
                disabled={freeBusy}
                onChange={(e) => setFreeQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void askFree()
                  }
                }}
              />
              <button
                className={'mic' + (recording && source === 'mic' ? ' rec' : '')}
                title={recording && source === 'mic' ? 'Stop microphone' : 'Speak with your microphone (stops system audio)'}
                onClick={() => void toggle('mic')}
              >
                {recording && source === 'mic' ? <Icon.Stop /> : <Icon.Mic />}
              </button>
              <button className="send" title="Send (Enter)" disabled={freeBusy || !freeQ.trim()} onClick={() => void askFree()}>
                {freeBusy ? '…' : <Icon.Send />}
              </button>
            </div>
          </div>
        )}

        {view === 'library' && (
          <div className="page two">
            <div className="list">
              <h1>Library</h1>
              {sessions.length === 0 && <p className="muted">No sessions yet.</p>}
              {sessions.map((s) => (
                <button key={s.id} className={'item' + (selected === s.id ? ' on' : '')} onClick={() => setSelected(s.id)}>
                  <b>{s.title}</b>
                  <small>
                    {fmtDate(s.started_at)} · {s.segment_count} lines{s.ended_at === null ? ' · in progress' : ''}
                  </small>
                </button>
              ))}
            </div>
            <div className="detail">
              {selected ? (
                <SessionView
                  key={selected}
                  id={selected}
                  onChanged={refresh}
                  onDeleted={() => {
                    setSelected(null)
                    void refresh()
                  }}
                />
              ) : (
                <p className="muted pad">Select a session.</p>
              )}
            </div>
          </div>
        )}

        {view === 'search' && (
          <SearchView
            onOpen={(id) => {
              setSelected(id)
              setView('library')
            }}
          />
        )}
        {view === 'settings' && <SettingsView />}
      </main>

      {view === 'live' && (
        <footer className="bottombar">
          <div className="hint">
            Press <kbd>Space</kbd> or the ear to {recording ? 'stop' : 'start'} · mic to speak · <kbd>Enter</kbd> to ask
          </div>
          <div className="bar-row">
            <button className="round small" title="Settings" onClick={() => setView('settings')}>
              <Icon.Gear />
            </button>
            <div className="center-btns">
              <button
                className={'round small ear' + (recording && source === 'system' ? ' rec' : '')}
                title={recording && source === 'system' ? 'Stop listening' : 'Listen to system audio'}
                onClick={() => void toggle('system')}
              >
                {recording && source === 'system' ? <Icon.Stop /> : <Icon.Ear />}
              </button>
              <button className="round small" title="Ask about the transcript" disabled={freeBusy || !freeQ.trim()} onClick={() => void askFree()}>
                {freeBusy ? '…' : <Icon.Chat />}
              </button>
            </div>
            <div className="transp">
              {transparent && adjustOpen && (
                <div className="adjust-pop">
                  <input type="range" min={30} max={98} value={Math.round(opacity * 100)} onChange={(e) => setOpacity(Number(e.target.value) / 100)} aria-label="Panel opacity" />
                  <span>{Math.round(opacity * 100)}%</span>
                </div>
              )}
              <button
                className="adjust-btn"
                style={{ visibility: transparent ? 'visible' : 'hidden' }}
                title="Adjust panel opacity"
                aria-label="Adjust panel opacity"
                onClick={() => setAdjustOpen(!adjustOpen)}
              >
                &#9681;
              </button>
              <button className={'switch' + (transparent ? ' on' : '')} onClick={() => setTransparent(!transparent)} aria-label="Transparent mode">
                <i />
              </button>
              <small>Transparent</small>
            </div>
          </div>
        </footer>
      )}
    </div>
  )
}

export function Transcript({ segs, interim, follow, highlight }: { segs: SegmentRow[]; interim?: string; follow?: boolean; highlight?: number }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight // scroll only this box, never the page
  }, [segs.length, interim, follow])
  return (
    <div className="transcript" ref={box}>
      {segs.map((s) => (
        <div key={s.id} className={'seg' + (highlight === s.id ? ' hl' : '')}>
          <span>{s.text}</span>
        </div>
      ))}
      {interim && (
        <div className="seg interim">
          <span>{interim}</span>
        </div>
      )}
    </div>
  )
}
