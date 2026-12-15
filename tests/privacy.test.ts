import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

function walk(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

test('microphone code is confined to capture.ts (startMic) and never enumerates devices', () => {
  const offenders = walk('src')
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .filter((f) => !f.endsWith('selftest.ts')) // self-test deliberately calls getUserMedia to prove it is blocked
    .filter((f) => !f.endsWith('capture.ts')) // the only place the user's mic (startMic) is opened, after the mic click
    .filter((f) => /getUserMedia|enumerateDevices|webkitGetUserMedia/.test(readFileSync(f, 'utf8')))
  assert.deepEqual(offenders, [])
  assert.doesNotMatch(readFileSync('src/renderer/src/capture.ts', 'utf8'), /enumerateDevices/)
})

test('microphone permission is granted only while the mic button has armed it, and never for video', () => {
  const m = readFileSync('src/main/index.ts', 'utf8')
  assert.match(m, /micArmed && /)
  assert.match(m, /every\(\(t\) => t === 'audio'\)/)
  assert.match(m, /ipcMain\.handle\('capture:armMic'/)
})

test('main process only grants display-capture permission and uses loopback audio', () => {
  const m = readFileSync('src/main/index.ts', 'utf8')
  assert.match(m, /permission === 'display-capture'/)
  assert.match(m, /audio: 'loopback'/)
  assert.doesNotMatch(m, /audio: 'loopbackWithMute'/)
  assert.doesNotMatch(m, /types: \['window'/)
})
