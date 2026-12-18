import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { motion } from 'motion/react'
import type { Decision, Label, MaskAction } from '../lib/api'

import { cx } from '../lib/cx'
import { ACTION_TEXT } from '../lib/roles'

export function Glass({ className, children, ...rest }: ComponentPropsWithoutRef<'section'>) {
  return (
    <section className={cx('glass', className)} {...rest}>
      {children}
    </section>
  )
}

export function PageHeader({
  kicker,
  title,
  deck,
  aside,
}: {
  kicker: string
  title: ReactNode
  deck: string
  aside?: ReactNode
}) {
  return (
    <header className="mb-8 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
      <div className="max-w-3xl">
        <p className="kicker">{kicker}</p>
        <h1 className="mt-3 pb-1 font-display text-[40px] leading-[1.08] font-normal tracking-[-0.015em] text-ink-1 md:text-[54px] [&_em]:text-accent">
          {title}
        </h1>
        <p className="mt-3 max-w-[62ch] text-[15px] leading-relaxed text-ink-2">{deck}</p>
      </div>
      {aside}
    </header>
  )
}

export function PanelTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b hairline px-5 py-3.5">
      <h2 className="text-[13px] font-medium text-ink-1">{children}</h2>
      {aside}
    </div>
  )
}

const LABEL_STYLE: Record<Label | 'REVIEW', { text: string; cls: string }> = {
  PII_HIGH: { text: 'PII high', cls: 'text-pii bg-pii/10 ring-pii/25' },
  FINANCIAL_CONFIDENTIAL: { text: 'Financial', cls: 'text-fin bg-fin/10 ring-fin/25' },
  REVIEW: { text: 'Review', cls: 'text-review bg-review/8 ring-review/40 ring-dashed' },
}

export function LabelChip({ label }: { label: Label | 'REVIEW' }) {
  const s = LABEL_STYLE[label]
  return (
    <span
      title={label}
      className={cx(
        'inline-flex items-center rounded-full px-2 py-0.5 font-mono text-[10.5px] tracking-[0.08em] uppercase ring-1 ring-inset',
        s.cls,
      )}
    >
      {s.text}
    </span>
  )
}

const DECISION_STYLE: Record<Decision, string> = {
  ALLOWED: 'text-allowed bg-allowed/10',
  MASKED: 'text-accent bg-accent/10',
  DENIED: 'text-denied bg-denied/10',
  ERROR: 'text-denied bg-denied/10',
}

export function DecisionBadge({ decision }: { decision: Decision }) {
  return (
    <span
      className={cx(
        'inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[10.5px] tracking-[0.08em]',
        DECISION_STYLE[decision],
      )}
    >
      {decision}
    </span>
  )
}

const ACTION_STYLE: Record<MaskAction, string> = {
  FULL: 'text-ink-2 ring-fg/12',
  SCRUB: 'text-accent ring-accent/30',
  PARTIAL: 'text-accent ring-accent/30',
  HASH: 'text-accent ring-accent/30',
  REDACT: 'text-accent ring-accent/30 bg-accent/8',
  AGGREGATE_ONLY: 'text-fin ring-fin/30',
  DENY: 'text-denied ring-denied/30 bg-denied/8',
}

export function ActionTag({ action, detail }: { action: MaskAction; detail?: string }) {
  return (
    <span
      className={cx(
        'inline-flex items-baseline gap-1.5 rounded-md px-2 py-0.5 text-[12px] ring-1 ring-inset',
        ACTION_STYLE[action],
      )}
    >
      <span className="font-medium">{ACTION_TEXT[action]}</span>
      {detail && <span className="text-ink-3">{detail}</span>}
    </span>
  )
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  id,
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
  label: string
  id: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="relative inline-flex flex-wrap gap-1 rounded-xl bg-sink/25 p-1 ring-1 ring-fg/8 ring-inset"
    >
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={cx(
              'relative rounded-lg px-3 py-1.5 text-[13px] transition-colors duration-200',
              active ? 'text-accent-ink' : 'text-ink-2 hover:text-ink-1',
            )}
          >
            {active && (
              <motion.span
                layoutId={`seg-${id}`}
                className="absolute inset-0 rounded-lg bg-accent"
                transition={{ type: 'spring', stiffness: 420, damping: 34 }}
              />
            )}
            <span className="relative font-medium">{o.label}</span>
          </button>
        )
      })}
    </div>
  )
}

/** Where the numbers on a screen came from. `synthetic` marks server-generated example rows. */
export function SourceTag({ text, synthetic = false }: { text: string; synthetic?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 self-start rounded-full px-3 py-1 text-[12px] text-ink-2 ring-1 ring-fg/10 ring-inset md:self-end">
      <span className={cx('h-1.5 w-1.5 rounded-full', synthetic ? 'bg-fin' : 'bg-allowed')} aria-hidden />
      {text}
    </span>
  )
}

/** Plain SQL editor. Ctrl/Cmd+Enter runs. The query text is the user's own input; the server never echoes it back. */
export function SqlEditor({
  value,
  onChange,
  onRun,
  label,
  rows = 6,
}: {
  value: string
  onChange: (v: string) => void
  onRun: () => void
  label: string
  rows?: number
}) {
  return (
    <textarea
      aria-label={label}
      value={value}
      rows={rows}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault()
          onRun()
        }
      }}
      className="block w-full resize-y bg-sink/20 px-5 py-4 font-mono text-[13px] leading-6 text-ink-1 outline-none placeholder:text-ink-3 focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-inset"
    />
  )
}

/** Placeholder rows while a panel loads. */
export function Loading({ rows = 4, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3 px-5 py-5">
      {Array.from({ length: rows }, (_, i) => (
        <span
          key={i}
          className="skeleton block h-3 rounded-full"
          style={{ width: `${92 - i * 11}%`, animationDelay: `${i * 90}ms` }}
        />
      ))}
    </div>
  )
}

/** A failed request, shown in place. Text is fixed per reason code, never an engine message. */
export function ErrorNote({ code, text, action }: { code: string; text: string; action?: ReactNode }) {
  return (
    <div role="alert" className="flex flex-wrap items-start justify-between gap-3 px-5 py-5">
      <div className="min-w-0">
        <p className="font-mono text-[11.5px] tracking-[0.08em] text-denied">{code}</p>
        <p className="mt-1.5 max-w-[60ch] text-[13px] leading-relaxed text-ink-2">{text}</p>
      </div>
      {action}
    </div>
  )
}

/** Shared look for inputs and selects on glass. */
export const FIELD =
  'rounded-lg bg-sink/25 px-2.5 py-1.5 text-[13px] text-ink-1 ring-1 ring-fg/10 ring-inset outline-none transition focus-visible:ring-2 focus-visible:ring-accent/50 disabled:opacity-50'

/** A pressed/unpressed chip, used for label and table toggles. */
export function Toggle({
  pressed,
  onChange,
  children,
  disabled,
  className,
}: {
  pressed: boolean
  onChange: (v: boolean) => void
  children: ReactNode
  disabled?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={() => onChange(!pressed)}
      className={cx(
        'rounded-lg px-2.5 py-1 text-[12.5px] ring-1 ring-inset transition-colors disabled:opacity-50',
        pressed ? 'bg-accent/12 text-ink-1 ring-accent/40' : 'text-ink-2 ring-fg/10 hover:text-ink-1',
        className,
      )}
    >
      {children}
    </button>
  )
}

export function Button({
  variant = 'primary',
  className,
  ...rest
}: ComponentPropsWithoutRef<'button'> & { variant?: 'primary' | 'ghost' }) {
  return (
    <button
      className={cx(
        'inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-[13px] font-medium whitespace-nowrap transition active:translate-y-px disabled:opacity-50',
        variant === 'primary'
          ? 'bg-accent text-accent-ink hover:bg-[color-mix(in_oklab,var(--color-accent),white_15%)]'
          : 'text-ink-1 ring-1 ring-fg/12 ring-inset hover:bg-fg/6',
        className,
      )}
      {...rest}
    />
  )
}

const SQL_KEYWORDS = new Set(
  'SELECT FROM WHERE JOIN INNER LEFT USING ON AND OR NOT LIMIT OFFSET ORDER BY GROUP HAVING AS DESC ASC COUNT SUM AVG MIN MAX LIKE IN IS NULL UNION UPDATE SET DROP TABLE CASE WHEN THEN ELSE END CAST TEXT SUBSTR LENGTH REPLACE PRINTF REPEAT'.split(
    ' ',
  ),
)

/** Lightweight SQL highlighter for display. The console's real editor arrives with CodeMirror in phase 4. */
export function SqlBlock({
  sql,
  numbered = false,
  className,
}: {
  sql: string
  numbered?: boolean
  className?: string
}) {
  const lines = sql.split('\n')
  return (
    <pre className={cx('overflow-x-auto font-mono text-[13px] leading-6', className)}>
      <code>
        {lines.map((line, li) => (
          <span key={li} className="block">
            {numbered && (
              <span className="mr-4 inline-block w-5 text-right text-ink-3 select-none">{li + 1}</span>
            )}
            {line.split(/('[^']*'|\?|\b\w+\b)/).map((tok, i) => {
              if (!tok) return null
              if (tok.startsWith('_cipher_'))
                return (
                  <span key={i} className="text-pii">
                    {tok}
                  </span>
                )
              if (tok.startsWith("'") || tok === '?')
                return (
                  <span key={i} className="text-fin">
                    {tok}
                  </span>
                )
              if (/^\d+$/.test(tok))
                return (
                  <span key={i} className="text-review">
                    {tok}
                  </span>
                )
              if (SQL_KEYWORDS.has(tok.toUpperCase()))
                return (
                  <span key={i} className="text-accent/90">
                    {tok}
                  </span>
                )
              return (
                <span key={i} className="text-ink-1">
                  {tok}
                </span>
              )
            })}
          </span>
        ))}
      </code>
    </pre>
  )
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode
  title: string
  body: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-start gap-4 px-6 py-14 md:px-10">
      <span className="grid h-11 w-11 place-items-center rounded-xl text-ink-2 ring-1 ring-fg/10 ring-inset">
        {icon}
      </span>
      <div>
        <h2 className="font-display text-[28px] leading-tight text-ink-1">{title}</h2>
        <p className="mt-2 max-w-[56ch] text-[14px] leading-relaxed text-ink-2">{body}</p>
      </div>
      {action}
    </div>
  )
}
