import { useState } from 'react'
import { Impact } from '../../components/Impact'
import { post, label } from '../../lib/work'
import { group, propose } from '../../lib/autoReview'
import { Button } from '../../components/ui'
import { api, reasonText, type ClassificationRecord, type Connection } from '../../lib/api'
import { useLoad } from '../../lib/session'
import { keyOf, pct, asFailure } from './shared'

export function BulkReview({
  pending,
  connection,
  stamp,
  onDone,
  onInspect,
}: {
  pending: ClassificationRecord[]
  connection: Connection
  stamp: string
  onDone: (s: string) => void
  onInspect: (key: string) => void
}) {
  const [category, set] = useState('Protect personal or financial fields')
  const [picked, select] = useState<string[]>([])
  const [busy, wait] = useState(false)
  const [problem, fail] = useState('')
  const groups = [
    'Protect personal or financial fields',
    'Check operational categories',
    'Investigate individually',
  ]
  const rows = pending.filter((r) => group(r) === category)
  const eligible = category !== groups[2]
  const chosen = rows.filter((r) => picked.includes(keyOf(r)))
  const proposals = Object.fromEntries(
    chosen.map((r) => {
      const { labels, pii_type, status } = propose(r)
      return [keyOf(r), { labels, pii_type, status }]
    }),
  )
  const preview = useLoad(
    JSON.stringify(proposals),
    () =>
      post<React.ComponentProps<typeof Impact>['changes']>('impact', {
        connection: connection.id,
        proposals,
      }),
    eligible && chosen.length > 0,
  )
  async function apply() {
    wait(true)
    fail('')
    let done = 0
    try {
      for (const r of chosen) {
        await api.review(connection.id, r.column.table, r.column.column, proposals[keyOf(r)], stamp)
        done++
      }
    } catch (e) {
      fail(reasonText(asFailure(e).error))
    } finally {
      wait(false)
      select([])
      onDone('Reviewed ' + done + ' of ' + chosen.length + ' fields. Remaining fields need review.')
    }
  }
  return (
    <section className="work sheet mb-6">
      <h2>Guided review</h2>
      <p>
        Choose a group, inspect the evidence and preview who gains access. Each decision applies only to this
        source.
      </p>
      <div className="line">
        {groups.map((g) => (
          <button
            key={g}
            disabled={busy}
            aria-pressed={g === category}
            onClick={() => {
              set(g)
              select([])
            }}
          >
            {g} · {pending.filter((r) => group(r) === g).length}
          </button>
        ))}
      </div>
      {eligible && rows.length > 0 && (
        <button disabled={busy} onClick={() => select(picked.length === rows.length ? [] : rows.map(keyOf))}>
          {picked.length === rows.length ? 'Clear group' : 'Select this group'}
        </button>
      )}
      <div className="max-h-72 overflow-auto">
        {!rows.length && <p>No fields waiting in this group.</p>}
        {rows.map((r) => (
          <div key={keyOf(r)} className="flex gap-3 border-t hairline py-3">
            {eligible && (
              <input
                type="checkbox"
                aria-label={'Select ' + keyOf(r)}
                checked={picked.includes(keyOf(r))}
                disabled={busy}
                onChange={(e) =>
                  select(e.target.checked ? [...picked, keyOf(r)] : picked.filter((k) => k !== keyOf(r)))
                }
              />
            )}
            <span>
              <strong>
                {label(r.column.column)} · {r.column.table}
              </strong>{' '}
              · {pct(r.confidence)} confidence
              <small>
                {eligible ? propose(r).reason : 'Keep blocked. Use the individual reviewer below.'}
              </small>
              <small>
                {r.sample_size} samples · {r.evidence.map((e) => e.detail).join(' · ')}
              </small>
              {!eligible && (
                <Button variant="ghost" onClick={() => onInspect(keyOf(r))}>
                  Review field
                </Button>
              )}
            </span>
          </div>
        ))}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {chosen.length > 0 &&
        (preview.error ? (
          <p>Impact unavailable. Refresh before approving.</p>
        ) : preview.loading || !preview.data ? (
          <p>Checking role impact…</p>
        ) : (
          <>
            <Impact changes={preview.data} />
            <button className="primary" disabled={busy || !stamp} onClick={() => void apply()}>
              Approve {chosen.length} selected fields
            </button>
          </>
        ))}
    </section>
  )
}
