import { useState } from 'react'
import { motion } from 'motion/react'
import { CheckIcon, MinusIcon, XIcon } from '@phosphor-icons/react'
import type { ApiError, MaskAction, MaskingResult } from '../lib/api'
import { cx } from '../lib/cx'
import { ACTION_TEXT, ENGINE_NAME } from '../lib/roles'
import { PanelTitle, Segmented, SqlBlock } from './ui'

/**
 * The gateway pipeline for the last console query: parse, allow-list, policy, rewrite, mask and
 * audit. Everything shown comes from the server's response; the rewritten SQL holds masking
 * expressions only, and the caller's literals arrive as ?.
 */

const STAGES = ['Parse', 'Allow-list', 'Policy', 'Rewrite and run', 'Mask and audit'] as const

/** Which stage stopped a denied query. */
const STOPPED_AT: Record<string, number> = {
  PARSE_ERROR: 0,
  NOT_SELECT: 0,
  MULTIPLE_STATEMENTS: 0,
  PERMISSION: 1,
  TABLE_NOT_ALLOWED: 1,
  UNKNOWN_TABLE: 1,
  FUNCTION_NOT_ALLOWED: 1,
  UNKNOWN_COLUMN: 2,
  COLUMN_DENIED: 2,
  UNREVIEWED_COLUMN: 2,
  HASH_COLUMN_MISUSE: 2,
  AGGREGATE_REQUIRED: 2,
  ENGINE_ERROR: 3,
  TIMEOUT: 3,
  AUDIT_UNAVAILABLE: 4,
}

type State = 'done' | 'stopped' | 'skipped'

/** Every source table the query touched: each one is a masked subquery's FROM in the rewritten SQL. */
function tablesOf(result: MaskingResult): string[] {
  const fromSql = [...(result.rewritten_sql ?? '').matchAll(/FROM\s+(?:"public"\.)?"([^"]+)"/g)].map(
    (m) => m[1],
  )
  const fromColumns = result.columns.flatMap((c) => (c.source ? [c.source.split('.')[0]] : []))
  return [...new Set(fromSql.length ? fromSql : fromColumns)]
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function successDetail(result: MaskingResult): string[] {
  const tables = tablesOf(result)
  const counts = new Map<MaskAction, number>()
  for (const c of result.columns) counts.set(c.action, (counts.get(c.action) ?? 0) + 1)
  const actions = [...counts].map(([a, n]) => `${n} ${ACTION_TEXT[a].toLowerCase()}`).join(', ')
  const labelled = result.columns.filter((c) => c.labels.length > 0).length
  const onServer = result.columns.filter((c) => c.action === 'HASH' || c.action === 'SCRUB').length
  return [
    `One read-only SELECT, parsed with SQLGlot in the ${ENGINE_NAME[result.engine]} dialect.`,
    tables.length
      ? `${plural(tables.length, 'approved table')}: ${tables.join(', ')}.`
      : 'Every table and function is on the approved list.',
    `Policy v${result.policy_version} for ${result.role}. Output columns: ${actions}. ${plural(labelled, 'column')} ${labelled === 1 ? 'carries' : 'carry'} a sensitivity label.`,
    `Each table was swapped for a masked subquery, so WHERE, JOIN and ORDER BY see masked values only. ${plural(result.row_count, 'row')} in ${Math.round(result.elapsed_ms)} ms.`,
    [
      onServer
        ? `${plural(onServer, 'column')} hashed or scrubbed on the server.`
        : 'Masks were applied inside the database query.',
      result.suppressed_groups ? `${plural(result.suppressed_groups, 'small group')} suppressed.` : '',
      `Audit event #${result.audit_seq}, chain ${result.audit_hash}.`,
    ]
      .filter(Boolean)
      .join(' '),
  ]
}

function deniedDetail(error: ApiError, at: number): string[] {
  return STAGES.map((_, i) => {
    if (i < at) return 'Passed.'
    if (i === at)
      return `Stopped: ${error.reason_code.replaceAll('_', ' ').toLowerCase()}${error.column ? ` on ${error.column}` : ''}. Nothing was read.`
    if (i === 4)
      return error.audit_seq ? `Denial recorded as audit event #${error.audit_seq}.` : 'Not reached.'
    return 'Not reached.'
  })
}

function Mark({ state }: { state: State }) {
  return (
    <span
      className={cx(
        'grid h-6 w-6 shrink-0 place-items-center rounded-full ring-1 ring-inset',
        state === 'done' && 'bg-allowed/12 text-allowed ring-allowed/35',
        state === 'stopped' && 'bg-denied/12 text-denied ring-denied/40',
        state === 'skipped' && 'text-ink-3 ring-fg/12',
      )}
      aria-hidden
    >
      {state === 'done' ? (
        <CheckIcon size={12} weight="bold" />
      ) : state === 'stopped' ? (
        <XIcon size={12} weight="bold" />
      ) : (
        <MinusIcon size={12} />
      )}
    </span>
  )
}

export function UnderTheHood({ sql, outcome }: { sql: string; outcome: MaskingResult | ApiError }) {
  const [view, setView] = useState<'sent' | 'typed'>('sent')
  const denied = 'reason_code' in outcome
  const at = denied ? (STOPPED_AT[outcome.reason_code] ?? 2) : -1
  const details = denied ? deniedDetail(outcome, at) : successDetail(outcome)
  const states: State[] = STAGES.map((_, i) => {
    if (!denied || i < at) return 'done'
    if (i === at) return 'stopped'
    return i === 4 && outcome.audit_seq ? 'done' : 'skipped'
  })
  const rewritten = !denied ? outcome.rewritten_sql : undefined

  return (
    <>
      <PanelTitle
        aside={!denied && <span className="text-[12px] text-ink-3">{ENGINE_NAME[outcome.engine]}</span>}
      >
        Under the hood
      </PanelTitle>
      <ol className="grid gap-px bg-fg/6 md:grid-cols-5" aria-label="Gateway pipeline">
        {STAGES.map((stage, i) => (
          <motion.li
            key={stage}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.06, duration: 0.25 }}
            className={cx(
              'flex gap-3 bg-panel/60 px-5 py-4 md:flex-col',
              states[i] === 'skipped' && 'opacity-60',
            )}
          >
            <Mark state={states[i]} />
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-ink-1">
                <span className="mr-1.5 font-mono text-[11px] text-ink-3">{i + 1}</span>
                {stage}
                <span className="sr-only">: {states[i]}</span>
              </p>
              <p
                className={cx(
                  'mt-1 text-[12px] leading-relaxed break-words',
                  states[i] === 'stopped' ? 'text-denied/90' : 'text-ink-3',
                )}
              >
                {details[i]}
              </p>
            </div>
          </motion.li>
        ))}
      </ol>
      {rewritten && (
        <div className="border-t hairline">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
            <Segmented
              id="hood-sql"
              label="Which SQL to show"
              value={view}
              onChange={setView}
              options={[
                { value: 'sent', label: 'Sent to database' },
                { value: 'typed', label: 'You wrote' },
              ]}
            />
            <span className="text-[12px] text-ink-3">The stored tables are never changed.</span>
          </div>
          <SqlBlock
            sql={view === 'sent' ? rewritten : sql}
            numbered
            className="max-h-[420px] overflow-y-auto bg-sink/20 px-5 py-4"
          />
          {view === 'sent' && (
            <p className="border-t hairline px-5 py-3 text-[12px] leading-relaxed text-ink-3">
              <span className="text-fin">?</span> stands for a value you typed: the database gets the real
              one, but it is never sent back. <span className="text-pii">_cipher_</span> columns are read only
              so the server can hash or aggregate them. They never reach your browser.
            </p>
          )}
        </div>
      )}
    </>
  )
}
