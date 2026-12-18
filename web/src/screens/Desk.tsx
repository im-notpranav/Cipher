import { useState, type FormEvent } from 'react'
import { MagnifyingGlassIcon, ShieldCheckIcon } from '@phosphor-icons/react'
import { useSession } from '../lib/session'
import { post, label, titles, message, download, type Workspace, type SearchResult } from '../lib/work'
import { ResultTable } from '../components/Results'
import { explain } from '../lib/roles'
import { type ResultColumn } from '../lib/api'

function Trace({ result: r }: { result: SearchResult }) {
  const [index, setIndex] = useState(0)
  const column = r.columns[index] ?? r.columns[0]
  return (
    <aside className="sheet">
      <h2>How masking worked</h2>
      <ol className="trace">
        {[
          ['Verified your role', 'Your session identifies you as ' + label(r.role) + '.'],
          [
            'Checked the rules',
            'Applied policy version ' + r.policy_version + ' to ' + r.columns.length + ' fields.',
          ],
          [
            'Protected the result',
            r.columns.filter((c) => c.action !== 'FULL').length +
              ' fields have restrictions. ' +
              (r.suppressed_groups ? r.suppressed_groups + ' small groups were suppressed.' : ''),
          ],
          ['Recorded access', 'Audit event #' + r.audit_seq + ' · ' + r.audit_hash],
        ].map(([title, body], i) => (
          <li key={title}>
            <span>{i + 1}</span>
            <div>
              <b>{title}</b>
              <p>{body}</p>
            </div>
          </li>
        ))}
      </ol>
      <details>
        <summary>Inspect a field</summary>
        <select aria-label="Inspect a field" value={index} onChange={(e) => setIndex(Number(e.target.value))}>
          {r.columns.map((c, i) => (
            <option key={c.name} value={i}>
              {label(c.name)}
            </option>
          ))}
        </select>
        <p>{explain(column)}</p>
      </details>
      <a href="#/learn">Try a fictional example</a>
    </aside>
  )
}
const rule = (c: ResultColumn) =>
  c.action === 'FULL'
    ? 'Visible'
    : c.action === 'PARTIAL'
      ? [c.show_first ? 'First ' + c.show_first : '', c.show_last ? 'Last ' + c.show_last : '']
          .filter(Boolean)
          .join(' · ')
      : c.action === 'REDACT'
        ? 'Restricted by policy'
        : label(c.action.toLowerCase())
function Chart({ r }: { r: SearchResult }) {
  const [filter, setFilter] = useState('')
  const peak = Math.max(...r.rows.map((row) => Number(row.at(-1))), 1)
  return (
    <div className="stack">
      <input
        aria-label="Filter report"
        placeholder="Filter displayed groups"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {r.rows
        .filter((row) => String(row[0]).toLowerCase().includes(filter.toLowerCase()))
        .map((row, i) => (
          <div key={i} className="bar">
            <b>{row[0]}</b>
            <progress value={Number(row.at(-1))} max={peak} />
            <span>{Number(row.at(-1)).toLocaleString()}</span>
          </div>
        ))}
    </div>
  )
}
export function Desk({ work, refresh }: { work: Workspace; refresh: () => void }) {
  const { me, expire } = useSession()
  const role = me!.role,
    analyst = role === 'analyst',
    kyc = role === 'kyc_officer'
  const [task, pick] = useState('auto'),
    [text, setText] = useState(''),
    [metric, setMetric] = useState('SUM'),
    [year, setYear] = useState('')
  const [r, setResult] = useState<SearchResult>(),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(false)
  const [category, choose] = useState(kyc ? 'KYC review' : 'Failed payment')
  async function run(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    fail('')
    setResult(undefined)
    try {
      setResult(await post<SearchResult>('search', { text, task, metric, year: year ? Number(year) : null }))
      refresh()
    } catch (e) {
      if ((e as { status?: number }).status === 401) expire()
      else fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  const ref = r?.columns.findIndex((c) => c.name === 'customer_id') ?? -1
  const customer = r?.rows[0]?.[ref]
  async function start() {
    setBusy(true)
    try {
      await post('case', { customer, category })
      refresh()
      location.hash = '/cases'
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  const single = r?.rows.length === 1
  const title = analyst
    ? 'Build a report'
    : kyc
      ? 'Verify a customer'
      : role === 'auditor'
        ? 'Inspect activity'
        : 'Find a customer'
  return (
    <div className="work stack">
      <div>
        <h1>{title}</h1>
        <p>
          {analyst
            ? 'Explore approved totals and monthly activity. Small groups stay hidden.'
            : kyc
              ? 'Check a customer ID, find matching records or open the review queue.'
              : 'Enter a customer ID, ticket number or transaction reference. You can also ask a question.'}
        </p>
      </div>
      <form className="stack" onSubmit={run}>
        <div className="search">
          <MagnifyingGlassIcon size={23} />
          <input
            aria-label="Search Saffron Bank"
            maxLength={250}
            placeholder={
              analyst
                ? 'Show balances by segment'
                : task === 'transactions'
                  ? '16-digit transaction reference'
                  : 'Show contact details for a customer ID'
            }
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="primary" disabled={busy}>
            {busy ? 'Checking…' : analyst ? 'Run report' : 'Search'}
          </button>
        </div>
        <div className="line">
          {['auto', ...work.tasks].map((k) => (
            <button
              type="button"
              key={k}
              aria-pressed={task === k}
              onClick={() => {
                pick(k)
                setResult(undefined)
                fail('')
                setYear('')
              }}
            >
              {titles[k]}
            </button>
          ))}
        </div>
        {analyst && (
          <div className="line">
            {task !== 'volume' ? (
              <label>
                Measure{' '}
                <select value={metric} onChange={(e) => setMetric(e.target.value)}>
                  <option value="SUM">Total</option>
                  <option value="AVG">Average</option>
                  <option value="COUNT">Count</option>
                </select>
              </label>
            ) : (
              <label>
                Year{' '}
                <input
                  type="number"
                  placeholder="All years"
                  min={1990}
                  max={2100}
                  value={year}
                  onChange={(e) => setYear(e.target.value)}
                />
              </label>
            )}
            <span>Monthly activity counts transactions.</span>
          </div>
        )}
      </form>
      {error && <p role="alert">{error}</p>}
      {!r && !busy && !error && (
        <div className="duo">
          <section className="sheet">
            <h2>Start here</h2>
            <p>
              {analyst
                ? 'Choose a measure and select a report above.'
                : kyc
                  ? 'Select Review queue and search to find the next scheduled check.'
                  : 'Choose a task above or try a question with a reference.'}
            </p>
            {import.meta.env.DEV && me?.demo && !analyst && role !== 'auditor' && (
              <button
                onClick={() => {
                  pick('auto')
                  setText('Show contact details for CIF-007IS5OP')
                }}
              >
                Use a demo customer
              </button>
            )}
            {work.events.slice(0, 3).map((e) => (
              <div className="pair" key={e.seq}>
                <span>{label(e.action.toLowerCase())}</span>
                <small>{new Date(e.at).toLocaleString()}</small>
              </div>
            ))}
          </section>
          <aside className="sheet">
            <ShieldCheckIcon size={30} className="text-accent" />
            <h2>Your privacy controls</h2>
            <p>
              Every search uses your current permissions. Inspect the result to see which fields were
              protected.
            </p>
            <a href="#/learn">Explore masking</a>
          </aside>
        </div>
      )}
      {r && (
        <div className="duo">
          <section className="sheet">
            <div className="line">
              <h2>{titles[r.task]}</h2>
              <small>
                {r.route} · {Math.round(r.elapsed_ms)} ms
              </small>
            </div>
            {r.rows.length === 0 ? (
              <p>
                No matching records available. {r.suppressed_groups > 0 && 'Small groups were suppressed.'}
              </p>
            ) : single ? (
              r.columns.map((c, i) => (
                <div className="pair" key={c.name}>
                  <span>{label(c.name)}</span>
                  <strong>{c.action === 'REDACT' ? 'Hidden' : String(r.rows[0][i] ?? 'Unavailable')}</strong>
                  <small>{rule(c)}</small>
                </div>
              ))
            ) : (
              <>
                {analyst && <Chart r={r} />}
                <ResultTable
                  result={{ ...r, columns: r.columns.map((c) => ({ ...c, name: label(c.name) })) }}
                />
                {kyc && r.task === 'reviews' && (
                  <div className="stack">
                    <h3>Review dates</h3>
                    {r.rows.slice(0, 10).map((row, i) => (
                      <button
                        key={i}
                        onClick={() => {
                          pick('identity')
                          setText(String(row[0]))
                          setResult(undefined)
                        }}
                      >
                        {row[0]} ·{' '}
                        {Date.parse(String(row[2])) < work.now * 1000 ? 'Review overdue' : 'Scheduled'} ·{' '}
                        {row[2]}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            {kyc && r.task === 'duplicates' && (
              <p>Shared names and birth dates are possible matches. Verify documents before escalating.</p>
            )}
            {kyc && r.task === 'identity' && r.rows.length > 1 && (
              <p>
                {r.columns.some((_, i) => [3, 4].includes(i) && new Set(r.rows.map((row) => row[i])).size > 1)
                  ? 'Document values differ. Investigate before verification.'
                  : 'Multiple records found. Compare review dates.'}
              </p>
            )}
            {analyst && (
              <button
                onClick={() =>
                  download('cipher-report', {
                    columns: r.columns.map((c) => c.name),
                    rows: r.rows,
                    audit: r.audit_seq,
                    policy: r.policy_version,
                  })
                }
              >
                Download protected report
              </button>
            )}
            {customer && (role === 'support' || kyc) && (single || r.task === 'identity') && (
              <div className="stack">
                <h3>{kyc ? 'Record a verification' : 'Need to investigate or request access?'}</h3>
                <div className="line">
                  {!kyc && (
                    <select aria-label="Case type" value={category} onChange={(e) => choose(e.target.value)}>
                      {['Failed payment', 'Card issue', 'Dispute', 'Complaint', 'Identity check'].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  )}
                  <button disabled={busy} onClick={start}>
                    Open case
                  </button>
                </div>
              </div>
            )}
          </section>
          <Trace key={r.query_id} result={r} />
        </div>
      )}
    </div>
  )
}
