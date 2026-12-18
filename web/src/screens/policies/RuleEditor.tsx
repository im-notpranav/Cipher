import { useState, type ReactNode } from 'react'
import { PlusIcon, XIcon } from '@phosphor-icons/react'
import { Button, FIELD } from '../../components/ui'
import { type MaskAction, type MaskRule } from '../../lib/api'
import { cx } from '../../lib/cx'
import { ACTION_TEXT } from '../../lib/roles'
import { ACTIONS, withAction } from './shared'

export function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="border-b hairline pb-3 last:border-b-0">
      <header className="px-5 pt-4 pb-2">
        <h3 className="text-[13px] font-medium text-ink-1">{title}</h3>
        <p className="mt-0.5 text-[12px] text-ink-3">{note}</p>
      </header>
      {children}
    </section>
  )
}

export function Row({
  name,
  hint,
  mono,
  children,
  onRemove,
}: {
  name: string
  hint?: string
  mono?: boolean
  children: ReactNode
  onRemove?: () => void
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-2">
      <div className="min-w-0">
        <p className={cx('text-[13px] text-ink-1', mono && 'font-mono text-[12.5px]')}>{name}</p>
        {hint && <p className="text-[11.5px] text-ink-3">{hint}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove the rule for ${name}`}
            className="grid h-7 w-7 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-fg/6 hover:text-ink-1"
          >
            <XIcon size={13} />
          </button>
        )}
      </div>
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-5 py-2 text-[12.5px] text-ink-3">{children}</p>
}

export function RuleRow({
  name,
  hint,
  mono,
  rule,
  unset,
  disabled,
  onChange,
  onRemove,
}: {
  name: string
  hint?: string
  mono?: boolean
  rule?: MaskRule
  unset?: string
  disabled: boolean
  onChange: (r: MaskRule | undefined) => void
  onRemove?: () => void
}) {
  return (
    <Row name={name} hint={hint} mono={mono} onRemove={onRemove}>
      <select
        aria-label={`Rule for ${name}`}
        value={rule?.action ?? ''}
        disabled={disabled}
        className={FIELD}
        onChange={(e) =>
          onChange(e.target.value ? withAction(rule, e.target.value as MaskAction) : undefined)
        }
      >
        {unset && <option value="">{unset}</option>}
        {ACTIONS.map((a) => (
          <option key={a} value={a}>
            {ACTION_TEXT[a]}
          </option>
        ))}
      </select>
      {rule?.action === 'PARTIAL' && (
        <>
          <NumberField
            label={`${name}: characters shown at the start`}
            prefix="first"
            value={rule.show_first}
            min={0}
            max={8}
            disabled={disabled}
            onChange={(n) => onChange({ ...rule, show_first: n })}
          />
          <NumberField
            label={`${name}: characters shown at the end`}
            prefix="last"
            value={rule.show_last}
            min={0}
            max={8}
            disabled={disabled}
            onChange={(n) => onChange({ ...rule, show_last: n })}
          />
        </>
      )}
      {rule?.action === 'AGGREGATE_ONLY' && (
        <NumberField
          label={`${name}: smallest group released`}
          prefix="groups ≥"
          value={rule.min_group}
          min={2}
          max={1000}
          disabled={disabled}
          onChange={(n) => onChange({ ...rule, min_group: n })}
        />
      )}
    </Row>
  )
}

export function NumberField({
  label,
  prefix,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  label: string
  prefix?: string
  value: number
  min: number
  max: number
  disabled?: boolean
  onChange: (n: number) => void
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3">
      {prefix}
      <input
        type="number"
        aria-label={label}
        value={value}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Math.round(Number(e.target.value) || min))))}
        className={cx(FIELD, 'w-[4.5rem] font-mono')}
      />
    </span>
  )
}

export function AddRow({
  label,
  options,
  onAdd,
}: {
  label: string
  options: { value: string; label: string }[]
  onAdd: (v: string) => void
}) {
  const [value, setValue] = useState('')
  if (options.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-2 px-5 pt-1 pb-2">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className={cx(FIELD, 'min-w-0 flex-1 sm:flex-none')}
      >
        <option value="">{label}…</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Button
        variant="ghost"
        disabled={!value}
        onClick={() => {
          onAdd(value)
          setValue('')
        }}
      >
        <PlusIcon size={14} /> Add
      </Button>
    </div>
  )
}
