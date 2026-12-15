import type { ReactNode } from 'react'

export function fmtTs(ms: number): string {
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`
}

export const fmtDate = (ms: number) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((p, i) => {
    if (p.length > 4 && p.startsWith('**') && p.endsWith('**')) return <b key={i} className="kw">{p.slice(2, -2)}</b>
    if (p.length > 2 && p.startsWith('`') && p.endsWith('`')) return <code key={i} className="ic">{p.slice(1, -1)}</code>
    return p
  })
}

const KEYWORDS = new Set(
  ('abstract async await boolean break case catch char class const continue def default do double elif else enum except export extends false final finally float for from function if implements import in instanceof int interface is lambda let long new None null package private protected public return self static super switch this throw throws true try typeof var void while with yield SELECT FROM WHERE JOIN INSERT UPDATE DELETE GROUP ORDER BY AND OR NOT NULL AS ON').split(' ')
)

/** Lightweight tokenizer: comments, strings, numbers, keywords. Pure React, no HTML injection. */
function highlight(code: string): ReactNode[] {
  const re = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g
  const out: ReactNode[] = []
  let last = 0, m: RegExpExecArray | null, k = 0
  while ((m = re.exec(code))) {
    if (m.index > last) out.push(code.slice(last, m.index))
    const cls = m[1] ? 'tk-c' : m[2] ? 'tk-s' : m[3] ? 'tk-n' : KEYWORDS.has(m[4]) ? 'tk-k' : ''
    out.push(cls ? <span key={k++} className={cls}>{m[0]}</span> : m[0])
    last = m.index + m[0].length
  }
  if (last < code.length) out.push(code.slice(last))
  return out
}

const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
const isSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('-')
const NOTE = /^(important|note|warning|caution|tip|avoid|pitfall)\b/i
const EXAMPLE = /^(example|real[- ]?time scenario|scenario|use case|sample)\b/i
const LI = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)/

/** Safe markdown renderer: headings, lists, bold, inline code, code blocks, tables. No HTML injection. */
export function Markdown({ text }: { text: string }) {
  const lines = text.split('\n')
  const out: ReactNode[] = []
  let i = 0
  const key = () => out.length
  while (i < lines.length) {
    const line = lines[i]
    // fenced code block (tolerates an unclosed fence while streaming)
    const fence = line.match(/^\s*```\s*([\w+#-]*)/)
    if (fence) {
      const buf: string[] = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++])
      i++
      out.push(
        <div key={key()} className="codeblock">
          {fence[1] && <div className="lang">{fence[1]}</div>}
          <pre><code>{highlight(buf.join('\n'))}</code></pre>
        </div>
      )
      continue
    }
    // table
    if (line.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]))
      out.push(
        <div key={key()} className="tablewrap">
          <table>
            <thead><tr>{head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r, j) => <tr key={j}>{r.map((c, n) => <td key={n}>{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )
      continue
    }
    // lists (bullets or numbered, consecutive items)
    const li = line.match(LI)
    if (li) {
      const ordered = !!li[2]
      const start = li[2] ? Number(li[2]) : 1
      const items: string[] = []
      while (i < lines.length) {
        const m = lines[i].match(LI)
        if (!m || !!m[2] !== ordered) break
        items.push(m[3]); i++
      }
      const lis = items.map((t, j) => {
        const pl = t.replace(/\*\*/g, '')
        return <li key={j} className={EXAMPLE.test(pl) ? 'ex' : NOTE.test(pl) ? 'note' : undefined}>{inline(t)}</li>
      })
      out.push(ordered ? <ol key={key()} start={start}>{lis}</ol> : <ul key={key()}>{lis}</ul>)
      continue
    }
    i++
    if (!line.trim()) continue
    // # headings
    const h = line.match(/^(#{1,6})\s+(.*)/)
    if (h) {
      const pl = h[2].replace(/\*\*/g, '')
      const cls = EXAMPLE.test(pl) ? 'h-ex' : NOTE.test(pl) ? 'h-note' : h[1].length <= 2 ? 'h-main' : 'h-sub'
      out.push(<h4 key={key()} className={cls}>{inline(h[2])}</h4>)
      continue
    }
    // a line that is only bold text acts as a heading (numbered => subheading)
    const bo = line.match(/^\s*\*\*([^*]+)\*\*:?\s*$/)
    if (bo) {
      const t = bo[1].trim()
      const cls = EXAMPLE.test(t) ? 'h-ex' : NOTE.test(t) ? 'h-note' : /^\d+[.)]/.test(t) ? 'h-sub' : 'h-main'
      out.push(<h4 key={key()} className={cls}>{t}</h4>)
      continue
    }
    const pl = line.replace(/^\s*\*\*/, '')
    out.push(<p key={key()} className={NOTE.test(pl) ? 'note' : EXAMPLE.test(pl) ? 'ex' : undefined}>{inline(line)}</p>)
  }
  return <div className="md">{out}</div>
}

const svg = (d: string, size = 24) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d={d} />
  </svg>
)
export const Icon = {
  Ear: () =>
    svg(
      'M17 20c-.29 0-.56-.06-.76-.15-.71-.37-1.21-.88-1.71-2.38-.51-1.56-1.47-2.29-2.39-3-.79-.61-1.61-1.24-2.32-2.53C9.29 10.98 9 9.93 9 9c0-2.8 2.2-5 5-5s5 2.2 5 5h2c0-3.93-3.07-7-7-7S7 5.07 7 9c0 1.26.38 2.65 1.07 3.9.91 1.65 1.98 2.48 2.85 3.15.81.62 1.39 1.07 1.71 2.05.6 1.82 1.37 2.84 2.73 3.55.51.23 1.07.35 1.64.35 2.21 0 4-1.79 4-4h-2c0 1.1-.9 2-2 2zM7.64 2.64L6.22 1.22C4.23 3.21 3 5.96 3 9s1.23 5.79 3.22 7.78l1.41-1.41C6.01 13.74 5 11.49 5 9s1.01-4.74 2.64-6.36zM11.5 9c0 1.38 1.12 2.5 2.5 2.5s2.5-1.12 2.5-2.5-1.12-2.5-2.5-2.5-2.5 1.12-2.5 2.5z',
      22
    ),
  Send: () => svg('M12 4l-7 7 1.4 1.4L11 7.8V20h2V7.8l4.6 4.6L19 11z', 20),
  Mic: () => svg('M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11z', 18),
  Stop: () => svg('M6 6h12v12H6z', 18),
  Chat: () => svg('M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z', 22),
  Gear: () =>
    svg(
      'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
      22
    )
}
