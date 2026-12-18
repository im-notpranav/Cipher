import { useId } from 'react'
import { cx } from '../lib/cx'

/**
 * The Cipher mark: a steel C, an orbit and a database, from the brand logo.
 * Drawn with theme tokens, so the steel turns to dark ink on the light theme.
 * The same geometry is in public/favicon.svg and the boot loader in index.html.
 */
export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  const id = useId()
  const steel = `${id}-steel`
  const db = `${id}-db`
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      aria-hidden
      className={cx('shrink-0 overflow-visible', className)}
    >
      <defs>
        <linearGradient id={steel} x1="0.15" y1="0" x2="0.85" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--color-ink-1)' }} />
          <stop offset="0.55" style={{ stopColor: 'var(--color-ink-3)' }} />
          <stop offset="1" style={{ stopColor: 'var(--color-ink-2)' }} />
        </linearGradient>
        <linearGradient id={db} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'color-mix(in oklab, var(--color-accent), white 35%)' }} />
          <stop
            offset="1"
            style={{ stopColor: 'color-mix(in oklab, var(--color-accent), var(--color-sink) 35%)' }}
          />
        </linearGradient>
      </defs>
      <path
        transform="rotate(-24 32 32)"
        d="M4 32 A28 10 0 0 1 60 32"
        fill="none"
        className="stroke-accent"
        strokeWidth="2.6"
        strokeLinecap="round"
        opacity="0.45"
      />
      <path d="M44.97 20.3 A19 19 0 1 0 44.97 43.7" fill="none" stroke={`url(#${steel})`} strokeWidth="9" />
      <g fill={`url(#${db})`}>
        <rect x="22" y="23.6" width="16" height="4.8" rx="2.4" />
        <rect x="22" y="29.6" width="16" height="4.8" rx="2.4" />
        <rect x="22" y="35.6" width="16" height="4.8" rx="2.4" />
      </g>
      <path
        transform="rotate(-24 32 32)"
        d="M60 32 A28 10 0 0 1 4 32"
        fill="none"
        className="stroke-accent"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** CIPHER in wide caps; the E is three cyan bars, as in the logo. */
export function LogoType({ className }: { className?: string }) {
  return (
    <span
      className={cx(
        'inline-flex items-center font-sans text-[17px] leading-none font-semibold tracking-[0.2em] text-ink-1',
        className,
      )}
    >
      CIPH
      <span aria-hidden className="mr-[0.2em] inline-flex h-[0.72em] w-[0.62em] flex-col justify-between">
        <span className="h-[0.16em] rounded-[1px] bg-accent" />
        <span className="h-[0.16em] w-[85%] rounded-[1px] bg-accent" />
        <span className="h-[0.16em] rounded-[1px] bg-accent" />
      </span>
      <span className="sr-only">E</span>R
    </span>
  )
}
