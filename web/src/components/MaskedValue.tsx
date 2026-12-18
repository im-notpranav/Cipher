import { useEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'motion/react'
import type { Cell, MaskAction } from '../lib/api'

/**
 * Renders one value exactly as the server returned it, with hidden characters drawn as bars.
 *
 * The decrypt transition scrambles through RANDOM glyphs and settles on the server value. It never
 * derives anything from an unmasked value: the client only ever has the masked string.
 */

const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#%&*'
const MASK_CHAR = 'X'
const SCRUB_TOKEN = /\[(PHONE|PAN|EMAIL|CARD|AADHAAR|UPI|ACCOUNT|NAME|PRIVATE|SSN|GSTIN|PASSPORT|VOTER_ID)\]/g

const formatAmount = (v: number) =>
  '₹' + v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

type Glyph = { ch: string; masked: boolean }

const display = (v: string | number, currency: boolean) =>
  typeof v === 'number' ? (currency ? formatAmount(v) : String(v)) : v

function targetGlyphs(value: Cell, action: MaskAction, width: number, currency: boolean): Glyph[] {
  if (value === null) return [...'null'].map((ch) => ({ ch, masked: false }))
  if (action === 'REDACT') return Array.from({ length: width }, () => ({ ch: MASK_CHAR, masked: true }))
  const text = display(value, currency)
  return [...text].map((ch) => ({ ch, masked: action === 'PARTIAL' && ch === MASK_CHAR }))
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const randomGlyph = () => GLYPHS[(Math.random() * GLYPHS.length) | 0]
const BAR_1CH = '<span class="mask-bar" style="width:1ch;border-radius:2px"></span>'

interface Props {
  value: Cell
  action: MaskAction
  /** Width of a REDACT bar, in ch. */
  width?: number
  /** Changing this key plays the decrypt transition. */
  animateKey?: string
  /** Stagger offset in ms. */
  delay?: number
  /** Format numbers as rupee amounts (financial columns only). */
  currency?: boolean
}

export function MaskedValue({ value, action, width = 10, animateKey, delay = 0, currency = false }: Props) {
  const reduce = useReducedMotion()
  const overlay = useRef<HTMLSpanElement>(null)
  const [scrambling, setScrambling] = useState(false)
  const glyphs = targetGlyphs(value, action, width, currency)
  const animatable = action !== 'SCRUB' && glyphs.length <= 28

  useEffect(() => {
    if (reduce || !animatable || animateKey === undefined) return
    const el = overlay.current
    if (!el) return
    const duration = 280 + ((delay * 7) % 240)
    let raf = 0
    let start = 0
    const finish = () => {
      cancelAnimationFrame(raf)
      clearTimeout(safety)
      el.textContent = ''
      setScrambling(false)
    }
    // rAF stalls in hidden tabs: never leave the real value invisible.
    const safety = setTimeout(finish, delay + duration + 250)
    setScrambling(true)
    const tick = (t: number) => {
      if (!start) start = t
      const elapsed = t - start - delay
      const p = elapsed <= 0 ? 0 : Math.min(1, elapsed / duration)
      const settled = Math.floor(p * glyphs.length)
      el.innerHTML = glyphs
        .map((g, i) => {
          if (g.ch === ' ') return ' '
          if (i < settled) return g.masked ? BAR_1CH : esc(g.ch)
          return esc(randomGlyph())
        })
        .join('')
      if (p >= 1) return finish()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return finish
    // glyphs is derived from value/action; animateKey is the deliberate trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animateKey, reduce])

  return (
    <span className="relative inline-block whitespace-nowrap font-mono">
      <span className={scrambling ? 'invisible' : undefined}>
        <FinalValue value={value} action={action} width={width} currency={currency} />
      </span>
      <span
        ref={overlay}
        aria-hidden
        className={`absolute inset-0 overflow-hidden text-ink-2 ${scrambling ? '' : 'hidden'}`}
      />
    </span>
  )
}

function FinalValue({
  value,
  action,
  width,
  currency,
}: {
  value: Cell
  action: MaskAction
  width: number
  currency: boolean
}) {
  if (value === null) return <span className="text-ink-3">null</span>

  if (action === 'REDACT') {
    return (
      <span title="Redacted by policy" className="inline-flex items-center">
        <span className="mask-bar" style={{ width: `${width}ch` }} />
        <span className="sr-only">Redacted</span>
      </span>
    )
  }

  if (action === 'HASH') {
    return (
      <span
        title="Keyed pseudonym: stable per customer, not reversible"
        className="text-ink-2 underline decoration-dotted decoration-ink-3 underline-offset-4"
      >
        {String(value)}
      </span>
    )
  }

  if (action === 'SCRUB' && typeof value === 'string') {
    const parts = value.split(SCRUB_TOKEN)
    return (
      <span className="whitespace-normal font-sans text-ink-1">
        {parts.map((part, i) =>
          i % 2 === 1 ? (
            <span
              key={i}
              className="mx-0.5 inline-flex items-center rounded-md bg-pii/12 px-1.5 py-px font-mono text-[11px] tracking-wide text-pii ring-1 ring-pii/25 ring-inset"
            >
              {part}
            </span>
          ) : (
            <span key={i}>{part}</span>
          ),
        )}
      </span>
    )
  }

  if (action === 'PARTIAL' && typeof value === 'string') {
    const runs: { masked: boolean; text: string }[] = []
    for (const ch of value) {
      const masked = ch === MASK_CHAR
      const last = runs.at(-1)
      if (last && last.masked === masked) last.text += ch
      else runs.push({ masked, text: ch })
    }
    const hidden = runs.filter((r) => r.masked).reduce((n, r) => n + r.text.length, 0)
    return (
      <span
        aria-label={`${runs
          .filter((r) => !r.masked)
          .map((r) => r.text)
          .join(' ')}, ${hidden} characters hidden`}
      >
        {runs.map((r, i) =>
          r.masked ? (
            <span key={i} aria-hidden className="mask-bar" style={{ width: `${r.text.length}ch` }} />
          ) : (
            <span key={i} aria-hidden className="text-ink-1">
              {r.text}
            </span>
          ),
        )}
      </span>
    )
  }

  if (typeof value === 'number') return <span className="tabular text-ink-1">{display(value, currency)}</span>
  return <span className="text-ink-1">{value}</span>
}
