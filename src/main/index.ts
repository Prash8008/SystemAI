import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, session, shell } from 'electron'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { Store } from './db.ts'
import { secrets } from './secrets.ts'
import { SttClient } from './stt.ts'
import { ClaudeClient } from './claude.ts'
import { buildContext } from './context.ts'
import { redDot } from './png.ts'
import { streamChat, listModels, FREE_SYSTEM_PROMPT } from './llm.ts'
import type { Settings } from '../shared/types.ts'

const SELFTEST = process.argv.some((a) => a.startsWith('--capture-selftest'))
// Keep audio capture + live transcription running at full speed when the window is covered or minimized.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
const selftestSecs = Number(process.argv.find((a) => a.startsWith('--capture-selftest='))?.split('=')[1] ?? 8)
const selftestOut = process.argv.find((a) => a.startsWith('--selftest-out='))?.split('=')[1]

if (SELFTEST) app.setPath('userData', join(app.getPath('temp'), 'saai-selftest'))

let win: BrowserWindow | null = null
let store: Store
let armed = false // set ONLY by an explicit user action (button click -> IPC); consumed by one capture request
let micArmed = false // set ONLY by clicking the mic button; the microphone permission is denied unless this is true
let current: { id: number; stt: SttClient | null; startedAt: number; source: 'system' | 'mic' } | null = null

const DEFAULTS: Settings = { claudeModel: 'claude-sonnet-5-5', sttModel: 'nova-3', language: 'en', freeBaseUrl: 'https://api.groq.com/openai/v1', freeModel: 'llama-3.1-8b-instant' }
const settingsPath = () => join(app.getPath('userData'), 'settings.json')
function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(readFileSync(settingsPath(), 'utf8')) }
  } catch {
    return DEFAULTS
  }
}

function setRecordingIndicators(on: boolean, mic = false): void {
  if (!win) return
  const what = mic ? 'MICROPHONE' : 'SYSTEM AUDIO'
  win.setTitle(on ? `● RECORDING ${what} — System Audio AI Assistant` : 'System Audio AI Assistant')
  win.setOverlayIcon(on ? nativeImage.createFromBuffer(redDot(16)) : null, on ? `Recording ${what.toLowerCase()}` : '')
}

function hardenSession(): void {
  const ses = session.defaultSession
  // Camera and every other device permission are never granted. display-capture (WASAPI loopback) is allowed via the
  // handler below. The microphone ('media' with audio only) is allowed only while the user's mic click has armed it.
  const micOk = (mediaTypes?: string[]) => micArmed && (!mediaTypes || (mediaTypes.length > 0 && mediaTypes.every((t) => t === 'audio')))
  ses.setPermissionRequestHandler((_wc, permission, cb, details) =>
    cb(permission === 'display-capture' || (permission === 'media' && micOk((details as { mediaTypes?: string[] }).mediaTypes)))
  )
  ses.setPermissionCheckHandler((_wc, permission, _origin, details) => permission === 'display-capture' || (permission === 'media' && micOk((details as { mediaType?: string }).mediaType ? [(details as { mediaType?: string }).mediaType as string] : undefined)))
  ses.setDisplayMediaRequestHandler(
    async (_req, callback) => {
      if (!armed && !SELFTEST) {
        callback({} as never) // deny: capture was not user-initiated
        return
      }
      armed = false
      try {
        // Chromium requires a video source in getDisplayMedia; the renderer stops/discards video tracks
        // immediately. Audio is the WASAPI system-playback loopback device — never the microphone.
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        callback({ video: sources[0], audio: 'loopback' })
      } catch {
        callback({} as never)
      }
    },
    { useSystemPicker: false }
  )
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 560,
    height: 760,
    minWidth: 360,
    minHeight: 420,
    resizable: false, // resizing is done by the in-app cursor so the OS never draws resize cursors
    show: !SELFTEST,
    title: 'System Audio AI Assistant',
    transparent: true,
    frame: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })
  // Exclude this window from screen sharing / recording / screenshots
  // (WDA_EXCLUDEFROMCAPTURE on Windows, NSWindowSharingNone on macOS).
  win.setContentProtection(true)
  // Hide from the taskbar (Windows) / Dock (macOS window list).
  win.setSkipTaskbar(true)
  // Stay above other windows when you click elsewhere; only Ctrl+Shift+Space minimizes/restores.
  win.setAlwaysOnTop(true, 'screen-saver')
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  const q = SELFTEST ? { search: `selftest=${selftestSecs}` } : {}
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL + (SELFTEST ? `?selftest=${selftestSecs}` : ''))
  else win.loadFile(join(__dirname, '../renderer/index.html'), q)
}

function endCurrent(): void {
  if (!current) return
  // System audio flushes its last words. The mic discards whatever was in flight, which is usually speaker bleed
  // (the interviewer's voice heard through the speakers) that Deepgram would otherwise finalize on stop.
  if (current.source === 'mic') current.stt?.abort()
  else current.stt?.stop()
  store.endSession(current.id)
  current = null
  armed = false
  micArmed = false
  setRecordingIndicators(false)
}

function registerIpc(): void {
  const send = (ch: string, ...a: unknown[]) => win?.webContents.send(ch, ...a)

  ipcMain.handle('capture:arm', () => {
    armed = true
  })
  ipcMain.handle('capture:armMic', () => {
    micArmed = true
  })
  ipcMain.handle('capture:disarm', () => {
    armed = false
    micArmed = false
    endCurrent()
  })

  ipcMain.handle('session:start', (_e, title: string, source?: 'system' | 'mic') => {
    const id = store.createSession((title || '').trim() || `Session ${new Date().toLocaleString()}`)
    const s = loadSettings()
    const key = secrets.get('deepgram')
    let stt: SttClient | null = null
    if (key) {
      stt = new SttClient({
        apiKey: key,
        model: s.sttModel,
        language: s.language,
        onEvent: (e) => {
          if (e.type === 'final') {
            const tsMs = Math.round(e.startSec * 1000)
            const segmentId = store.addSegment(id, tsMs, e.text)
            send('stt:event', { type: 'final', text: e.text, tsMs, segmentId })
          } else send('stt:event', e)
        }
      })
      stt.start()
    } else {
      send('stt:event', { type: 'status', state: 'error', message: 'No Deepgram API key set. Audio is being captured but not transcribed. Add a key in Settings.' })
    }
    current = { id, stt, startedAt: Date.now(), source: source === 'mic' ? 'mic' : 'system' }
    setRecordingIndicators(true, source === 'mic')
    return id
  })
  ipcMain.handle('session:end', () => endCurrent())
  ipcMain.on('audio:chunk', (_e, buf: ArrayBuffer) => current?.stt?.send(Buffer.from(buf)))

  ipcMain.handle('db:sessions', () => store.listSessions())
  ipcMain.handle('db:segments', (_e, id: number) => store.getSegments(id))
  ipcMain.handle('db:messages', (_e, id: number) => store.getMessages(id))
  ipcMain.handle('db:delete', (_e, id: number) => {
    if (current?.id === id) endCurrent()
    store.deleteSession(id)
  })
  ipcMain.handle('db:search', (_e, q: string) => store.search(q))
  ipcMain.handle('db:export', async (_e, id: number) => {
    const s = store.getSession(id)
    if (!s) return null
    const r = await dialog.showSaveDialog(win!, { defaultPath: `${s.title.replace(/[^\w\- ]+/g, '_')}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] })
    if (r.canceled || !r.filePath) return null
    const md = `# ${s.title}\n\n_${new Date(s.started_at).toLocaleString()}_\n\n${s.summary ? `## Summary\n\n${s.summary}\n\n` : ''}## Transcript\n\n${store.getSegments(id).map((g) => g.text).join('\n')}\n`
    writeFileSync(r.filePath, md, 'utf8')
    return r.filePath
  })

  const claude = (): ClaudeClient => {
    const key = secrets.get('anthropic')
    if (!key) throw new Error('No Anthropic API key set. Add one in Settings.')
    return new ClaudeClient(key, loadSettings().claudeModel)
  }

  ipcMain.handle('ai:summarize', async (_e, id: number) => {
    const s = store.getSession(id)
    if (!s) throw new Error('Session not found')
    const text = await claude().summarize(s.title, store.getSegments(id))
    store.setSummary(id, text)
    return text
  })

  ipcMain.handle('ai:ask', async (_e, id: number, question: string, streamId: string) => {
    try {
      const s = store.getSession(id)
      if (!s) throw new Error('Session not found')
      const segs = store.getSegments(id)
      const hits = store.search(question, id, 30).map((h) => h.segment_id)
      const ctx = buildContext(segs, hits)
      const history = store.getMessages(id).map((m) => ({ role: m.role, content: m.content }))
      store.addMessage(id, 'user', question)
      const answer = await claude().ask({
        title: s.title,
        context: ctx || '(empty transcript)',
        history,
        question,
        onDelta: (d) => send('ai:chunk', streamId, d, false)
      })
      store.addMessage(id, 'assistant', answer)
      send('ai:chunk', streamId, '', true)
    } catch (err) {
      send('ai:chunk', streamId, '', true, (err as Error).message)
    }
  })

  ipcMain.handle('win:minimize', () => win?.minimize())
  ipcMain.handle('win:close', () => win?.close())
  // Window move/resize is driven by the renderer (virtual cursor), not by native OS hit-testing.
  ipcMain.handle('win:getBounds', () => win?.getBounds() ?? { x: 0, y: 0, width: 560, height: 760 })
  ipcMain.handle('win:setBounds', (_e, b: { x: number; y: number; width: number; height: number }) => {
    if (!win) return
    const n = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d)
    const cur = win.getBounds()
    win.setBounds({
      x: n(b.x, cur.x),
      y: n(b.y, cur.y),
      width: Math.max(360, n(b.width, cur.width)),
      height: Math.max(420, n(b.height, cur.height))
    })
  })
  ipcMain.handle('win:opacity', (_e, o: number) => win?.setOpacity(Math.min(1, Math.max(0.3, Number(o) || 1))))
  // Always stay on top (the UI toggle no longer lets other windows cover the app).
  ipcMain.handle('win:float', () => win?.setAlwaysOnTop(true, 'screen-saver'))
  ipcMain.handle('free:models', (_e, baseUrl: string) => listModels(baseUrl, secrets.get('free')))
  ipcMain.handle('free:ask', async (_e, question: string, transcript: string, streamId: string) => {
    try {
      const s = loadSettings()
      if (!/localhost|127\.0\.0\.1/.test(s.freeBaseUrl) && !secrets.get('free')) {
        throw new Error('No API key set for the free model. Open Settings > Free AI model, paste your key and click Save.')
      }
      const text = String(transcript).slice(-100_000) // keep the most recent part if very long
      await streamChat({
        baseUrl: s.freeBaseUrl,
        model: s.freeModel,
        apiKey: secrets.get('free'),
        messages: [
          { role: 'system', content: FREE_SYSTEM_PROMPT },
          { role: 'user', content: text.trim() ? `<transcript>
${text}
</transcript>

Question: ${question}` : question }
        ],
        onDelta: (d) => send('free:chunk', streamId, d, false)
      })
      send('free:chunk', streamId, '', true)
    } catch (err) {
      send('free:chunk', streamId, '', true, (err as Error).message)
    }
  })
  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:save', (_e, s: Settings) => writeFileSync(settingsPath(), JSON.stringify(s, null, 2)))
  ipcMain.handle('keys:status', () => ({ deepgram: secrets.has('deepgram'), anthropic: secrets.has('anthropic'), free: secrets.has('free'), encryptionAvailable: secrets.available() }))
  ipcMain.handle('keys:set', (_e, w: 'deepgram' | 'anthropic' | 'free', v: string) => secrets.set(w, v))
  ipcMain.handle('keys:clear', (_e, w: 'deepgram' | 'anthropic' | 'free') => secrets.clear(w))

  ipcMain.handle('clipboard:write', (_e, t: string) => clipboard.writeText(String(t)))
  ipcMain.handle('selftest:is', () => SELFTEST)
  ipcMain.on('selftest:report', (_e, r) => {
    const out = JSON.stringify(r, null, 2)
    console.log('SELFTEST_RESULT ' + JSON.stringify(r))
    if (selftestOut) writeFileSync(selftestOut, out)
    app.exit(r?.ok ? 0 : 1)
  })
}

app.whenReady().then(() => {
  store = new Store(join(app.getPath('userData'), 'sessions.db'))
  hardenSession()
  registerIpc()
  createWindow()
  if (!SELFTEST) {
    // Ctrl+Shift+Space: minimize / restore. Minimizing (not hiding) keeps the taskbar button, so the
    // red "recording" overlay stays visible whenever capture is running.
    const ok = globalShortcut.register('CommandOrControl+Shift+Space', () => {
      if (!win) return
      if (win.isMinimized() || !win.isVisible()) {
        win.restore()
        win.show()
        win.focus()
      } else win.minimize()
    })
    if (!ok) console.warn('Could not register Ctrl+Shift+Space (already used by another app).')
  }
  if (SELFTEST) setTimeout(() => { console.log('SELFTEST_TIMEOUT'); app.exit(2) }, (selftestSecs + 25) * 1000)
})

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('before-quit', () => {
  globalShortcut.unregisterAll()
  endCurrent()
})
app.on('window-all-closed', () => {
  if (!SELFTEST) app.quit()
})

