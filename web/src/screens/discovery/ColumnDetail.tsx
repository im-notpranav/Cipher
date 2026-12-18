import { useState } from 'react'
import { CheckIcon } from '@phosphor-icons/react'

import { group } from '../../lib/autoReview'
import { Button, FIELD, Glass, PanelTitle, Toggle } from '../../components/ui'
import { api, ApiFailure, PII_TYPES, reasonText, type ClassificationRecord, type Label } from '../../lib/api'
import { cx } from '../../lib/cx'
import { typeName } from '../../lib/roles'
import { useSession } from '../../lib/session'
import { pct, LABELS, asFailure } from './shared'
import { StatusTag } from './StatusTag'

export function Confidence({ value }: { value: number }) {
  return (
    <span className="flex items-center gap-2" title={`Confidence ${pct(value)}`}>
      <span className="h-1 w-14 overflow-hidden rounded-full bg-fg/8" aria-hidden>
        <span
          className={cx(
            'block h-full rounded-full',
            value >= 0.8 ? 'bg-allowed' : value >= 0.5 ? 'bg-fin' : 'bg-review',
          )}
          style={{ width: pct(value) }}
        />
      </span>
      <span className="font-mono text-[11.5px] text-ink-2">{pct(value)}</span>
    </span>
  )
}

const SOURCE_TEXT: Record<string, string> = {
  name: 'Name',
  type: 'Type',
  values: 'Values',
  checksum: 'Checksum',
  manual: 'Review',
}

export function ColumnDetail({
  record,
  connection,
  onSaved,
}: {
  record: ClassificationRecord
  connection: string
  onSaved: () => void
}) {
  const { can, expire } = useSession()
  const reviewer = can('REVIEW_CLASSIFICATION')
  const tightenOnly = reviewer && !can('EDIT_POLICIES')
  const [labels, setLabels] = useState<Label[]>(record.labels)
  const [piiType, setPiiType] = useState<string | null>(record.pii_type)
  const [verified, verify] = useState(false)
  const [state, setState] = useState<{ busy: boolean; error?: ApiFailure }>({ busy: false })

  const changed =
    [...labels].sort().join() !== [...record.labels].sort().join() || piiType !== record.pii_type
  const status = changed ? 'OVERRIDDEN' : 'CONFIRMED'
  const needsVerification =
    record.status === 'NEEDS_REVIEW' &&
    group(record) === 'Investigate individually' &&
    !labels.length &&
    !piiType

  const save = async () => {
    setState({ busy: true })
    try {
      await api.review(connection, record.column.table, record.column.column, {
        labels,
        pii_type: piiType,
        status,
      })
      setState({ busy: false })
      onSaved()
    } catch (e) {
      const failure = asFailure(e)
      if (failure.status === 401) expire()
      setState({ busy: false, error: failure })
    }
  }

  return (
    <Glass className="overflow-hidden">
      <PanelTitle aside={<StatusTag status={record.status} />}>
        <span className="font-mono">
          {record.column.table}.<span className="text-accent">{record.column.column}</span>
        </span>
      </PanelTitle>

      <div className="grid grid-cols-3 border-b hairline text-[12px]">
        {[
          ['Confidence', pct(record.confidence)],
          ['Sampled', record.sample_size.toLocaleString()],
          ['Format match', record.sample_size ? pct(record.match_rate) : '—'],
        ].map(([k, v]) => (
          <div key={k} className="px-5 py-3">
            <p className="text-ink-3">{k}</p>
            <p className="mt-0.5 font-mono text-[14px] text-ink-1">{v}</p>
          </div>
        ))}
      </div>

      <div className="px-5 py-4">
        <h3 className="text-[12px] text-ink-3">Evidence</h3>
        {record.evidence.length === 0 ? (
          <p className="mt-2 text-[13px] text-ink-2">
            No signals. Nothing in the name, type or values pointed to sensitive data.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {record.evidence.map((e, i) => (
              <li key={i} className="flex items-start gap-3 text-[13px]">
                <span className="mt-0.5 w-16 shrink-0 font-mono text-[11px] tracking-[0.06em] text-ink-3 uppercase">
                  {SOURCE_TEXT[e.source] ?? e.source}
                </span>
                <span className="min-w-0 flex-1 leading-snug text-ink-1">{e.detail}</span>
                <span
                  className={cx(
                    'shrink-0 font-mono text-[11.5px]',
                    e.weight >= 0 ? 'text-allowed' : 'text-denied',
                  )}
                >
                  {e.weight >= 0 ? '+' : '−'}
                  {Math.abs(e.weight).toFixed(2)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {reviewer ? (
        <div className="border-t hairline px-5 py-4">
          <h3 className="text-[12px] text-ink-3">Your decision</h3>
          <div className="mt-2.5 flex flex-wrap gap-2" role="group" aria-label="Labels">
            {LABELS.map((l) => (
              <Toggle
                key={l}
                pressed={labels.includes(l)}
                disabled={state.busy}
                onChange={(on) => setLabels((ls) => (on ? [...ls, l] : ls.filter((x) => x !== l)))}
              >
                {l === 'PII_HIGH' ? 'PII high' : 'Financial'}
              </Toggle>
            ))}
          </div>
          <label className="mt-3 flex items-center gap-3 text-[12.5px] text-ink-2">
            Type
            <select
              value={piiType ?? ''}
              disabled={state.busy}
              onChange={(e) => setPiiType(e.target.value || null)}
              className={cx(FIELD, 'flex-1')}
            >
              <option value="">None</option>
              {PII_TYPES.map((t) => (
                <option key={t} value={t}>
                  {typeName(t)}
                </option>
              ))}
            </select>
          </label>
          {tightenOnly && (
            <p className="mt-3 text-[12px] leading-relaxed text-ink-3">
              As a KYC officer you can only make a column stricter. Releasing a column to more roles needs the
              security admin.
            </p>
          )}
          {needsVerification && (
            <label className="mt-3 flex items-start gap-2 text-[13px] text-ink-2">
              <input type="checkbox" checked={verified} onChange={(e) => verify(e.target.checked)} /> I
              verified this field contains no sensitive information.
            </label>
          )}
          {state.error && (
            <p role="alert" className="mt-3 text-[12.5px] leading-relaxed text-denied">
              {reasonText(state.error.error)}
            </p>
          )}
          <div className="mt-4 flex items-center justify-between gap-3">
            <span className="text-[12px] text-ink-3">
              {changed ? 'Saves as an override' : 'Agrees with the classifier'}
            </span>
            <Button onClick={() => void save()} disabled={state.busy || (needsVerification && !verified)}>
              <CheckIcon size={14} weight="bold" />{' '}
              {state.busy ? 'Saving…' : changed ? 'Save override' : 'Confirm'}
            </Button>
          </div>
        </div>
      ) : (
        <p className="border-t hairline px-5 py-4 text-[12.5px] text-ink-3">
          Your role can read classifications but not review them.
        </p>
      )}
    </Glass>
  )
}
