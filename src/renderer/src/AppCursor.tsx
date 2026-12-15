import { useEffect, useRef } from 'react'

type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']
const MIN_W = 360
const MIN_H = 420

/**
 * In-app cursor. The OS cursor is hidden over this window (CSS `cursor: none`) and a single arrow is drawn
 * instead, so its shape never changes while clicking, dragging or resizing. Outside the window the normal
 * OS cursor is used. Window move/resize is handled here too (the native drag/resize areas would make the OS
 * draw its own cursor).
 */
export function AppCursor() {
  const el = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const cur = el.current!
    const show = (v: boolean) => {
      cur.style.opacity = v ? '1' : '0'
    }
    const move = (e: PointerEvent | MouseEvent) => {
      cur.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`
    }

    let op: { edge: Edge | 'move'; sx: number; sy: number; b: { x: number; y: number; width: number; height: number } } | null = null
    let pending: { x: number; y: number; width: number; height: number } | null = null
    let sending = false
    const flush = async () => {
      if (sending) return
      sending = true
      while (pending) {
        const b = pending
        pending = null
        await window.api.winSetBounds(b)
      }
      sending = false
    }

    const onMove = (e: PointerEvent) => {
      move(e)
      show(true)
      if (!op) return
      const dx = e.screenX - op.sx
      const dy = e.screenY - op.sy
      const b = { ...op.b }
      if (op.edge === 'move') {
        b.x += dx
        b.y += dy
      } else {
        if (op.edge.includes('e')) b.width = Math.max(MIN_W, op.b.width + dx)
        if (op.edge.includes('s')) b.height = Math.max(MIN_H, op.b.height + dy)
        if (op.edge.includes('w')) {
          b.width = Math.max(MIN_W, op.b.width - dx)
          b.x = op.b.x + op.b.width - b.width
        }
        if (op.edge.includes('n')) {
          b.height = Math.max(MIN_H, op.b.height - dy)
          b.y = op.b.y + op.b.height - b.height
        }
      }
      pending = b
      void flush()
    }

    const begin = async (edge: Edge | 'move', e: PointerEvent) => {
      const sx = e.screenX
      const sy = e.screenY
      op = { edge, sx, sy, b: { x: 0, y: 0, width: 0, height: 0 } }
      const mine = op
      const b = await window.api.winGetBounds()
      if (op === mine) mine.b = b
    }
    const end = () => {
      op = null
    }

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      const t = e.target as HTMLElement
      const edge = t.closest<HTMLElement>('[data-resize]')?.dataset.resize as Edge | undefined
      if (edge) {
        e.preventDefault()
        document.documentElement.setPointerCapture?.(e.pointerId)
        void begin(edge, e)
        return
      }
      if (t.closest('.drag-zone') && !t.closest('button, input, textarea, select, a, .seg-tabs, .winctl')) {
        e.preventDefault()
        document.documentElement.setPointerCapture?.(e.pointerId)
        void begin('move', e)
      }
    }

    const onLeave = () => show(false)
    const onEnter = (e: MouseEvent) => {
      move(e)
      show(true)
    }

    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
    document.addEventListener('mouseleave', onLeave)
    document.addEventListener('mouseenter', onEnter)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', end, true)
      document.removeEventListener('mouseleave', onLeave)
      document.removeEventListener('mouseenter', onEnter)
      window.removeEventListener('blur', end)
    }
  }, [])

  return (
    <>
      {EDGES.map((d) => (
        <div key={d} className={'rz rz-' + d} data-resize={d} />
      ))}
      <div ref={el} className="app-cursor" aria-hidden>
        <svg width="20" height="24" viewBox="0 0 20 24">
          <path d="M2 1 L2 18 L6.5 14 L9.5 21 L12.5 19.700 L9.500 13 L16 13 Z" fill="#fff" stroke="#000" strokeWidth="1.300" strokeLinejoin="round" />
        </svg>
      </div>
    </>
  )
}
