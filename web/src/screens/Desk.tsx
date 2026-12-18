import { useState, useRef, type FormEvent } from 'react'
import { MagnifyingGlassIcon, ShieldCheckIcon } from '@phosphor-icons/react'
import { useSession } from '../lib/session'
import {
  classification,
  decision,
  techniques,
  post,
  label,
  titles,
  message,
  guidance,
  NEW_CASE_KEY,
  SUPPORT_CASES,
  type Workspace,
  type SearchResult,
} from '../lib/work'
import { ResultTable } from '../components/Results'
import { ROLE_NAME, explain } from '../lib/roles'
import { api, type ResultColumn } from '../lib/api'

function Trace({ result: r, columnName }: { result: SearchResult; columnName: (key: string) => string }) {
  const firstProtected = Math.max(
    0,
    r.columns.findIndex((field) => field.action !== 'FULL'),
  )
  const counts = new Map<ResultColumn['action'], number>()
  for (const c of r.columns) counts.set(c.action, (counts.get(c.action) ?? 0) + 1)
  return (
    <aside className="sheet decisions">
      <div>
        <h2>Why you see this data</h2>
        <p>
          {ROLE_NAME[r.role]} · Policy v{r.policy_version}
        </p>
      </div>
      <div className="line">
        {Array.from(counts, ([action, n]) => (
          <span className="mask-tag" key={action}>
            {n} · {techniques[action][0]}
          </span>
        ))}
      </div>
      {r.suppressed_groups > 0 && (
        <p>
          {r.suppressed_groups} small {r.suppressed_groups === 1 ? 'group' : 'groups'} withheld to protect
          individual records.
        </p>
      )}
      <div>
        {r.columns.map((c, i) => (
          <details name="result-field" key={i} open={i === firstProtected}>
            <summary>
              {columnName(c.name)} <small>{techniques[c.action][0]}</small>
            </summary>
            <small>{classification(c)}</small>
            <p>{decision(c)}</p>
            {c.action === 'PARTIAL' && c.name === 'mob_no' && (
              <p>Use the visible digits to confirm a number supplied by the caller.</p>
            )}
          </details>
        ))}
      </div>
      <details>
        <summary>Audit evidence</summary>
        <p>
          Event #{r.audit_seq} · Policy v{r.policy_version}
        </p>
        <small>Event hash</small>
        <code>{r.audit_hash}</code>
        <small>Query ID · {r.query_id}</small>
      </details>
      <a href="#/learn">Try a fictional example →</a>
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
const amount = (n: number) => n.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })
function Chart({ r, money }: { r: SearchResult; money: boolean }) {
  const [filter, setFilter] = useState('')
  const peak = Math.max(...r.rows.map((row) => Number(row.at(-1))), 1)
  return (
    <div className="stack">
      <input
        aria-label="Filter report"
        placeholder="Filter chart only"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {r.rows
        .filter((row) => String(row[0]).toLowerCase().includes(filter.toLowerCase()))
        .map((row, i) => (
          <div key={i} className="bar">
            <b>{row[0]}</b>
            <span className="track">
              <span style={{ width: Math.max(0, (100 * Number(row.at(-1))) / peak) + '%' }} />
            </span>
            <span>{money ? amount(Number(row.at(-1))) : Number(row.at(-1)).toLocaleString('en-IN')}</span>
          </div>
        ))}
    </div>
  )
}
export function Desk({
  work,
  refresh,
  connection,
}: {
  work: Workspace
  refresh: () => void
  connection: string
}) {
  const { me, expire } = useSession()
  const role = me!.role,
    analyst = role === 'analyst',
    kyc = role === 'kyc_officer'
  const [task, pick] = useState('auto'),
    [text, setText] = useState(''),
    [metric, setMetric] = useState('SUM'),
    [from, setFrom] = useState(''),
    [until, setUntil] = useState('')
  const revision = useRef(0)
  const [receipt, setReceipt] = useState('')
  const fixed = ['segments', 'balances', 'loans', 'volume', 'reviews', 'duplicates'].includes(task)
  const payload = {
    text: fixed ? '' : text,
    task,
    metric,
    connection,
    start: (task === 'volume' && from) || null,
    end: (task === 'volume' && until) || null,
  }
  const reset = () => {
    revision.current++
    setResult(undefined)
    fail('')
    setReceipt('')
    choose(kyc ? 'KYC review' : '')
  }
  function change(k: string) {
    reset()
    pick(k)
    setText(text.match(/\b(?:CIF|TKT)-[A-Z0-9]{8}\b/i)?.[0] ?? '')
  }
  const [r, setResult] = useState<SearchResult>(),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(false)
  const [category, choose] = useState(kyc ? 'KYC review' : '')
  async function run(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    reset()
    const ticket = revision.current
    setBusy(true)
    try {
      const result = await post<SearchResult>('search', payload)
      if (ticket !== revision.current) return
      setResult(result)
      refresh()
    } catch (e) {
      if ((e as { status?: number }).status === 401) expire()
      else if (ticket === revision.current) fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  const ref = r?.columns.findIndex((c) => c.name === 'customer_id') ?? -1
  const customer = r?.rows[0]?.[ref]
  async function start() {
    setBusy(true)
    try {
      const { id } = await post<{ id: string }>('case', { customer, category })
      sessionStorage.setItem(NEW_CASE_KEY, id)
      refresh()
      location.hash = '/cases'
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function saveReport() {
    setBusy(true)
    const ticket = revision.current
    try {
      const { file, seq } = await api.exportReport(payload)
      if (ticket !== revision.current) return
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = 'cipher-report-' + seq + '.csv'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setReceipt('Export recorded · Audit #' + seq)
      refresh()
    } catch (e) {
      if (ticket === revision.current) fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  const money = metric !== 'COUNT' && r?.task !== 'volume'
  const measure =
    (metric === 'COUNT' ? 'Count' : metric === 'AVG' ? 'Average' : 'Total') +
    (r?.task === 'loans' ? ' requested' : ' balance') +
    (money ? ' (₹)' : '')
  const columnName = (key: string) => (key === 'measure' ? measure : label(key))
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
              : role === 'auditor'
                ? 'Inspect an account by customer ID, enter a 16-digit transaction ID or run a totals report.'
                : 'Enter a customer ID, ticket number or transaction reference. You can also ask a question.'}
        </p>
      </div>
      <form className="stack" onSubmit={run}>
        <select
          aria-label="Choose task"
          className="md:hidden"
          value={task}
          onChange={(e) => change(e.target.value)}
        >
          {['auto', ...work.tasks].map((k) => (
            <option key={k} value={k}>
              {titles[k]}
            </option>
          ))}
        </select>
        <div className="search">
          {fixed ? (
            <strong className="flex-1">{titles[task]}</strong>
          ) : (
            <>
              <MagnifyingGlassIcon size={23} />
              <input
                aria-label="Search Saffron Bank"
                maxLength={250}
                placeholder={
                  analyst
                    ? 'Show balances by segment'
                    : task === 'transactions'
                      ? '16-digit transaction reference'
                      : role === 'auditor'
                        ? 'Customer ID or transaction ID'
                        : kyc
                          ? 'Enter a customer ID'
                          : 'Customer ID, ticket or question'
                }
                value={text}
                onChange={(e) => {
                  reset()
                  setText(e.target.value)
                }}
              />
            </>
          )}
          <button className="primary" disabled={busy}>
            {busy ? 'Checking…' : analyst ? 'Run report' : 'Search'}
          </button>
        </div>
        {!fixed && !analyst && (
          <small>
            {task === 'transactions'
              ? 'Enter 16 digits.'
              : 'IDs start with CIF- or TKT- followed by eight letters or digits.'}
          </small>
        )}
        <div className="line desktop-tasks">
          {['auto', ...work.tasks].map((k) => (
            <button type="button" key={k} aria-pressed={task === k} onClick={() => change(k)}>
              {titles[k]}
            </button>
          ))}
        </div>
        {(analyst || task === 'volume') && (
          <div className="line">
            {task !== 'volume' ? (
              <label>
                Measure{' '}
                <select
                  value={metric}
                  onChange={(e) => {
                    reset()
                    setMetric(e.target.value)
                  }}
                >
                  <option value="SUM">Total</option>
                  <option value="AVG">Average</option>
                  <option value="COUNT">Count</option>
                </select>
              </label>
            ) : (
              <>
                <label>
                  From{' '}
                  <input
                    type="date"
                    value={from}
                    max={until || undefined}
                    onChange={(e) => {
                      reset()
                      setFrom(e.target.value)
                    }}
                  />
                </label>
                <label>
                  Through{' '}
                  <input
                    type="date"
                    value={until}
                    min={from || undefined}
                    onChange={(e) => {
                      reset()
                      setUntil(e.target.value)
                    }}
                  />
                </label>
                <small>Monthly transaction counts · up to 24 months</small>
              </>
            )}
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
                  : role === 'auditor'
                    ? 'Choose Account totals, then Search. No customer reference is needed.'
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
                  <span>{columnName(c.name)}</span>
                  <strong>
                    {c.action === 'REDACT'
                      ? 'Hidden'
                      : typeof r.rows[0][i] === 'number'
                        ? (c.name === 'measure' && money) || ['amount_inr', 'curr_bal'].includes(c.name)
                          ? amount(Number(r.rows[0][i]))
                          : Number(r.rows[0][i]).toLocaleString('en-IN')
                        : String(r.rows[0][i] ?? 'Unavailable')}
                  </strong>
                  {c.action === 'FULL' ? (
                    <small>Visible</small>
                  ) : (
                    <details>
                      <summary>{rule(c)}</summary>
                      <p>{explain(c)}</p>
                      {role === 'support' &&
                        ['mob_no', 'emailid'].includes(c.name) &&
                        connection === 'bank-sqlite' && (
                          <small>Open a case below to request temporary access.</small>
                        )}
                    </details>
                  )}
                </div>
              ))
            ) : (
              <>
                {analyst && <Chart r={r} money={money} />}
                <ResultTable
                  result={{ ...r, columns: r.columns.map((c) => ({ ...c, name: columnName(c.name) })) }}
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
            {analyst && r.rows.length > 0 && (
              <>
                <button onClick={() => void saveReport()} disabled={busy}>
                  Download full report as CSV
                </button>
                <small role="status">
                  {receipt ||
                    'Runs the report again under the current policy. Chart filters apply only to the chart.'}
                </small>
              </>
            )}
            {connection === 'bank-sqlite' &&
              customer &&
              (role === 'support' || kyc) &&
              (single || r.task === 'identity') && (
                <div className="stack case-start">
                  <div>
                    <h3>{kyc ? 'Record a verification' : 'Need to investigate or request access?'}</h3>
                    <small>
                      Case for {customer}.{' '}
                      {kyc
                        ? 'A case keeps your verification notes together in the audit log.'
                        : 'A case lets you record notes and ask an administrator for 15 minutes of access to contact details.'}
                    </small>
                  </div>
                  {!kyc && (
                    <div className="line" role="group" aria-label="Case type">
                      {SUPPORT_CASES.map((v) => (
                        <button type="button" key={v} aria-pressed={category === v} onClick={() => choose(v)}>
                          {v}
                        </button>
                      ))}
                    </div>
                  )}
                  <p className="case-next" aria-live="polite">
                    {category ? (
                      <>
                        <b>Next steps</b> · {guidance[category]}
                      </>
                    ) : (
                      'Choose the case type that matches the request to continue.'
                    )}
                  </p>
                  <div className="line">
                    <button className="primary" disabled={busy || !category} onClick={start}>
                      {busy ? 'Opening…' : category ? `Open ${category.toLowerCase()} case` : 'Open case'}
                    </button>
                    <small>Recorded in the audit log.</small>
                  </div>
                </div>
              )}
          </section>
          <Trace key={r.query_id} result={r} columnName={columnName} />
        </div>
      )}
    </div>
  )
}
