import { CopyIcon, ShieldWarningIcon } from '@phosphor-icons/react'
import { decisionOf, reasonText, type ApiError, type MaskingResult } from '../lib/api'
import { explain } from '../lib/roles'
import { MaskedValue } from './MaskedValue'
import { ActionTag, Button, DecisionBadge, LabelChip, SqlBlock } from './ui'

/** Exactly the rows the gateway released. Masked cells are drawn from the server string only. */
export function ResultTable({
  result,
  animateKey,
  wide = false,
}: {
  result: MaskingResult
  animateKey?: string
  wide?: boolean
}) {
  const masked = result.columns.filter((c) => c.action !== 'FULL').length
  return (
    <div className="overflow-x-auto">
      {result.rows.length === 0 ? (
        <p className="px-5 py-8 text-[13px] text-ink-3">
          No rows
          {result.suppressed_groups
            ? `: ${result.suppressed_groups} group${result.suppressed_groups > 1 ? 's were' : ' was'} too small to release`
            : ''}
          .
        </p>
      ) : (
        <table
          className={
            wide
              ? 'w-full min-w-[760px] border-collapse text-left'
              : 'w-full min-w-[560px] border-collapse text-left'
          }
        >
          <thead>
            <tr>
              {result.columns.map((c, i) => (
                <th key={i} scope="col" className="px-5 py-3 align-bottom font-normal">
                  <span className="block font-mono text-[12px] text-ink-2">{c.name}</span>
                  {c.labels.length > 0 && (
                    <span className="mt-1.5 flex gap-1">
                      {c.labels.map((l) => (
                        <LabelChip key={l} label={l} />
                      ))}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="text-[13.5px]">
            {result.rows.map((row, ri) => (
              <tr key={ri} className="border-t hairline align-top">
                {row.map((cell, ci) => {
                  const c = result.columns[ci]
                  return (
                    <td
                      key={ci}
                      className={
                        c.action === 'SCRUB' ? 'min-w-[320px] px-5 py-3 leading-relaxed' : 'px-5 py-3'
                      }
                    >
                      <MaskedValue
                        value={cell}
                        action={c.action}
                        currency={
                          !c.name.startsWith('Count') &&
                          c.labels.includes('FINANCIAL_CONFIDENTIAL') &&
                          typeof cell === 'number'
                        }
                        animateKey={animateKey}
                        delay={Math.min(ci * 18 + ri * 6, 200)}
                      />
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="border-t hairline px-5 py-3 text-[12px] text-ink-3">
        {result.row_count} row{result.row_count === 1 ? '' : 's'} in {Math.round(result.elapsed_ms)} ms.{' '}
        {masked} of {result.columns.length} columns masked.
        {result.truncated && ' Truncated at the role’s row limit.'}
        {result.suppressed_groups > 0 &&
          result.rows.length > 0 &&
          ` ${result.suppressed_groups} small groups suppressed.`}
      </p>
    </div>
  )
}

const HINT: Record<string, string> = {
  AGGREGATE_REQUIRED: `SELECT c.segment, COUNT(*) AS accounts, SUM(a.curr_bal) AS total
FROM customers c JOIN accounts a ON a.customer_id = c.customer_id
GROUP BY c.segment`,
}

export function DeniedPanel({ error }: { error: ApiError }) {
  const hint = HINT[error.reason_code]
  return (
    <div className="px-5 py-8 md:px-8">
      <div className="flex items-start gap-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-denied/10 text-denied ring-1 ring-denied/25 ring-inset">
          <ShieldWarningIcon size={20} />
        </span>
        <div className="min-w-0">
          <p className="font-mono text-[12px] tracking-[0.08em] text-denied">
            {decisionOf(error)} {error.reason_code}
            {error.column && <span className="text-ink-3"> · {error.column}</span>}
          </p>
          <p className="mt-2 max-w-[58ch] font-display text-[22px] leading-snug text-ink-1">
            {reasonText(error)}
          </p>
        </div>
      </div>
      {hint && (
        <div className="mt-7 rounded-2xl bg-sink/25 ring-1 ring-fg/8 ring-inset">
          <div className="flex items-center justify-between border-b hairline px-4 py-2.5">
            <span className="text-[12px] text-ink-3">A query this role can run</span>
            <Button
              variant="ghost"
              className="px-2.5 py-1 text-[12px]"
              onClick={() => void navigator.clipboard?.writeText(hint)}
            >
              <CopyIcon size={14} /> Copy
            </Button>
          </div>
          <SqlBlock sql={hint} className="px-4 py-3" />
        </div>
      )}
    </div>
  )
}

export function WhyList({ result }: { result: MaskingResult | ApiError }) {
  if ('reason_code' in result) {
    return (
      <p className="px-5 py-4 text-[13px] leading-relaxed text-ink-2">
        No rows were returned. The gateway stopped the query before releasing anything, and recorded why.
      </p>
    )
  }
  return (
    <ul className="divide-y divide-fg/6">
      {result.columns.map((c, i) => (
        <li key={i} className="px-5 py-3.5">
          <div className="flex items-center justify-between gap-3">
            <span className="truncate font-mono text-[12.5px] text-ink-1">{c.source ?? c.name}</span>
            <ActionTag action={c.action} />
          </div>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3">{explain(c)}</p>
        </li>
      ))}
    </ul>
  )
}

export function AuditReceipt({ result }: { result: MaskingResult | ApiError }) {
  const seq = result.audit_seq
  return (
    <div className="border-t hairline px-5 py-4">
      <p className="kicker">Audit receipt</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[12.5px]">
        <dt className="text-ink-3">Event</dt>
        <dd className="font-mono text-ink-1">{seq ? `#${seq}` : 'not recorded'}</dd>
        <dt className="text-ink-3">Decision</dt>
        <dd>
          <DecisionBadge decision={decisionOf(result)} />
        </dd>
        {'audit_hash' in result && (
          <>
            <dt className="text-ink-3">Chain hash</dt>
            <dd className="font-mono text-ink-2">{result.audit_hash}</dd>
          </>
        )}
      </dl>
      <p className="mt-3 text-[12px] leading-relaxed text-ink-3">
        Stored without values: the log keeps the query shape and the rules applied.
      </p>
    </div>
  )
}
