import { contextBridge, ipcRenderer } from 'electron'
import type { Api, SttEvent } from '../shared/types.ts'

const api: Api = {
  armCapture: () => ipcRenderer.invoke('capture:arm'),
  armMic: () => ipcRenderer.invoke('capture:armMic'),
  disarmCapture: () => ipcRenderer.invoke('capture:disarm'),
  startSession: (t, src) => ipcRenderer.invoke('session:start', t, src),
  endSession: () => ipcRenderer.invoke('session:end'),
  sendAudio: (b) => ipcRenderer.send('audio:chunk', b),
  onStt: (cb) => {
    const h = (_: unknown, e: SttEvent) => cb(e)
    ipcRenderer.on('stt:event', h)
    return () => ipcRenderer.removeListener('stt:event', h)
  },
  listSessions: () => ipcRenderer.invoke('db:sessions'),
  getSegments: (id) => ipcRenderer.invoke('db:segments', id),
  getMessages: (id) => ipcRenderer.invoke('db:messages', id),
  deleteSession: (id) => ipcRenderer.invoke('db:delete', id),
  search: (q) => ipcRenderer.invoke('db:search', q),
  exportSession: (id) => ipcRenderer.invoke('db:export', id),
  summarize: (id) => ipcRenderer.invoke('ai:summarize', id),
  ask: (id, q, sid) => ipcRenderer.invoke('ai:ask', id, q, sid),
  onAskChunk: (cb) => {
    const h = (_: unknown, sid: string, d: string, done: boolean, err?: string) => cb(sid, d, done, err)
    ipcRenderer.on('ai:chunk', h)
    return () => ipcRenderer.removeListener('ai:chunk', h)
  },
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  keyStatus: () => ipcRenderer.invoke('keys:status'),
  setKey: (w, v) => ipcRenderer.invoke('keys:set', w, v),
  clearKey: (w) => ipcRenderer.invoke('keys:clear', w),
  winMinimize: () => ipcRenderer.invoke('win:minimize'),
  winClose: () => ipcRenderer.invoke('win:close'),
  winGetBounds: () => ipcRenderer.invoke('win:getBounds'),
  winSetBounds: (b) => ipcRenderer.invoke('win:setBounds', b),
  setOpacity: (o) => ipcRenderer.invoke('win:opacity', o),
  setFloat: (on) => ipcRenderer.invoke('win:float', on),
  freeModels: (u) => ipcRenderer.invoke('free:models', u),
  askFree: (q, t, sid) => ipcRenderer.invoke('free:ask', q, t, sid),
  onFreeChunk: (cb) => {
    const h = (_: unknown, sid: string, d: string, done: boolean, err?: string) => cb(sid, d, done, err)
    ipcRenderer.on('free:chunk', h)
    return () => ipcRenderer.removeListener('free:chunk', h)
  },
  copyText: (t) => ipcRenderer.invoke('clipboard:write', t),
  isSelfTest: () => ipcRenderer.invoke('selftest:is'),
  reportSelfTest: (r) => ipcRenderer.send('selftest:report', r)
}

contextBridge.exposeInMainWorld('api', api)
