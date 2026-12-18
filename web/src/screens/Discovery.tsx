import { useMemo, useState } from 'react'
import { ArrowsClockwiseIcon, CheckIcon, ListChecksIcon, LockSimpleIcon, MagnifyingGlassIcon } from '@phosphor-icons/react'
import { propose, type Proposal } from '../lib/autoReview'
import {
  Button, EmptyState, ErrorNote, FIELD, Glass, LabelChip, Loading, PageHeader, PanelTitle, Segmented, SourceTag, Toggle,
} from '../components/ui'
import {
  api, ApiFailure, PII_TYPES, reasonText, type ClassificationRecord, type Connection, type Label, type ReviewStatus,
} from '../lib/api'
import { cx } from '../lib/cx'
import { ENGINE_NAME, typeName } from '../lib/roles'
import { useLoad, useSession } from '../lib/session'

type Filter = 'review' | 'sensitive' | 'all'

const keyOf = (r: ClassificationRecord) => `${r.column.table}.${r.column.column}`
const pct = (n: number) => `${Math.round(n * 100)}%`
const LABELS: Label[] = ['PII_HIGH', 'FINANCIAL_CONFIDENTIAL']
const asFailure = (e: unknown) => (e instanceof ApiFailure ? e : new ApiFailure(0, { reason_code: 'ENGINE_ERROR', message: '' }))

const STATUS_STYLE: Record<ReviewStatus, { text: string; cls: string }> = {
  AUTO: { text: 'Auto', cls: 'text-ink-2 ring-fg/12' },
  NEEDS_REVIEW: { text: 'Needs review', cls: 'text-review ring-review/40 ring-dashed bg-review/8' },
  CONFIRMED: { text: 'Confirmed', cls: 'text-allowed ring-allowed/30' },
  OVERRIDDEN: { text: 'Overridden', cls: 'text-fin ring-fin/30' },
}

function StatusTag({ status }: { status: ReviewStatus }) {
  const s = STATUS_STYLE[status]
  return <span className={cx('inline-flex rounded-md px-2 py-0.5 text-[12px] whitespace-nowrap ring-1 ring-inset', s.cls)}>{s.text}</span>
}

export function Discovery({ connection }: { connection?: Connection }) {
  const { can, me, signOut, expire } = useSession()
  const allowed = can('REVIEW_CLASSIFICATION') || can('EDIT_POLICIES')
  const load = useLoad(`discovery:${connection?.id}`, () => api.discovery(connection!.id), allowed && !!connection)
  const [filter, setFilter] = useState<Filter>('review')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [scan, setScan] = useState<{ busy: boolean; error?: ApiFailure }>({ busy: false })
  const [notice, setNotice] = useState<string | null>(null)

  const columns = useMemo(() => load.data?.columns ?? [], [load.data])
  const counts = useMemo(() => ({
    review: columns.filter((c) => c.status === 'NEEDS_REVIEW').length,
    sensitive: columns.filter((c) => c.labels.length > 0).length,
    auto: columns.filter((c) => c.status === 'AUTO').length,
    all: columns.length,
  }), [columns])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return columns.filter((c) =>
      (filter === 'all' || (filter === 'review' ? c.status === 'NEEDS_REVIEW' : c.labels.length > 0))
      && (!q || keyOf(c).includes(q) || (c.pii_type ?? '').toLowerCase().includes(q)))
  }, [columns, filter, search])

  const groups = useMemo(() => {
    const map = new Map<string, ClassificationRecord[]>()
    for (const c of shown) map.set(c.column.table, [...(map.get(c.column.table) ?? []), c])
    return [...map.entries()]
  }, [shown])

  const record = columns.find((c) => keyOf(c) === selected) ?? shown[0]

  if (!allowed) {
    return (
      <Glass>
        <EmptyState
          icon={<LockSimpleIcon size={20} />}
          title="Discovery is for reviewers"
          body={`You are signed in as ${me?.display_name} (${me?.role_name}). The classification queue is open to the KYC officer and the security admin, who decide what counts as sensitive.`}
          action={<Button variant="ghost" onClick={() => void signOut()}>Sign out</Button>}
        />
      </Glass>
    )
  }

  const rescan = async () => {
    if (!connection) return
    setScan({ busy: true })
    try {
      await api.scan(connection.id)
      setScan({ busy: false })
      load.reload()
    } catch (e) {
      const failure = asFailure(e)
      if (failure.status === 401) expire()
      setScan({ busy: false, error: failure })
    }
  }

  const scannedAt = load.data?.scanned_at ? new Date(load.data.scanned_at) : null
  const STATS: [string, number, string][] = [
    ['Columns', counts.all, 'text-ink-1'],
    ['Sensitive', counts.sensitive, 'text-pii'],
    ['Waiting for review', counts.review, 'text-review'],
    ['Auto-approved', counts.auto, 'text-allowed'],
  ]

  return (
    <>
      <PageHeader
        kicker="Discovery"
        title={<>Every column, <em>accounted</em> for.</>}
        deck="Cipher reads the schema and a sample of values, then labels each column with its evidence. Anything it is unsure of waits here, and stays denied for every role until a person decides."
        aside={<SourceTag text={connection ? `${ENGINE_NAME[connection.engine]} · evidence and counts, no values` : 'No connection'} />}
      />

      {load.error && !load.data ? (
        <Glass>
          <ErrorNote code={load.error.error.reason_code} text={reasonText(load.error.error)}
            action={<Button variant="ghost" onClick={load.reload}>Try again</Button>} />
        </Glass>
      ) : !load.data ? (
        <Glass><Loading rows={8} label="Loading classifications" /></Glass>
      ) : columns.length === 0 ? (
        <Glass>
          <EmptyState
            icon={<MagnifyingGlassIcon size={20} />}
            title="Not scanned yet"
            body="No classifications are stored for this connection. Run a scan to label every column."
            action={can('RUN_SCAN') ? <Button onClick={() => void rescan()} disabled={scan.busy}>{scan.busy ? 'Scanning…' : 'Run scan'}</Button> : undefined}
          />
        </Glass>
      ) : (
        <>
          <dl className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
            {STATS.map(([label, n, cls]) => (
              <div key={label} className="glass px-5 py-4">
                <dt className="text-[12px] text-ink-3">{label}</dt>
                <dd className={cx('mt-1 font-display text-[40px] leading-none', cls)}>{n}</dd>
              </div>
            ))}
          </dl>

          {can('EDIT_POLICIES') && counts.review > 0 && connection && (
            <BulkReview pending={columns.filter((c) => c.status === 'NEEDS_REVIEW')} connection={connection}
              onDone={(summary) => { setNotice(summary); load.reload() }} />
          )}
          {notice && (
            <p role="status" className="mb-6 flex items-center gap-2 text-[13px] text-ink-2">
              <CheckIcon size={15} weight="bold" className="text-allowed" /> {notice}
            </p>
          )}

          <div className="grid items-start gap-6 xl:grid-cols-12">
            <Glass className="min-w-0 overflow-hidden xl:col-span-8">
              <div className="flex flex-col gap-3 border-b hairline px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
                <Segmented
                  id="discovery-filter"
                  label="Show"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: 'review', label: `Review · ${counts.review}` },
                    { value: 'sensitive', label: `Sensitive · ${counts.sensitive}` },
                    { value: 'all', label: `All · ${counts.all}` },
                  ]}
                />
                <div className="flex items-center gap-2">
                  <input
                    type="search"
                    aria-label="Filter columns"
                    placeholder="Filter columns"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className={cx(FIELD, 'w-full lg:w-48')}
                  />
                  {can('RUN_SCAN') && (
                    <Button variant="ghost" onClick={() => void rescan()} disabled={scan.busy || !connection} title="A rescan keeps human reviews">
                      <ArrowsClockwiseIcon size={15} className={cx(scan.busy && 'animate-spin motion-reduce:animate-none')} />
                      {scan.busy ? 'Scanning…' : 'Rescan'}
                    </Button>
                  )}
                </div>
              </div>
              {scan.error && <ErrorNote code={scan.error.error.reason_code} text={reasonText(scan.error.error)} />}

              {groups.length === 0 ? (
                <EmptyState
                  icon={<CheckIcon size={20} />}
                  title={filter === 'review' && !search ? 'Nothing waiting' : 'No matching columns'}
                  body={filter === 'review' && !search
                    ? 'Every column has a decision. New columns from the next scan will appear here.'
                    : 'Try another filter or clear the search.'}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-left">
                    <thead>
                      <tr className="text-[12px] text-ink-3">
                        <th scope="col" className="px-5 py-3 font-normal">Column</th>
                        <th scope="col" className="px-3 py-3 font-normal">Labels</th>
                        <th scope="col" className="px-3 py-3 font-normal">Type</th>
                        <th scope="col" className="px-3 py-3 font-normal">Confidence</th>
                        <th scope="col" className="px-5 py-3 font-normal">Status</th>
                      </tr>
                    </thead>
                    {groups.map(([table, rows]) => (
                      <tbody key={table}>
                        <tr className="border-t hairline">
                          <th colSpan={5} scope="colgroup" className="bg-fg/[0.02] px-5 py-2 text-left font-mono text-[11.5px] font-normal tracking-[0.08em] text-ink-3 uppercase">
                            {table}
                          </th>
                        </tr>
                        {rows.map((c) => {
                          const key = keyOf(c)
                          const active = !!record && keyOf(record) === key
                          return (
                            <tr key={key} onClick={() => setSelected(key)}
                              className={cx('cursor-pointer border-t hairline transition-colors', active ? 'bg-accent/[0.06]' : 'hover:bg-fg/[0.03]')}>
                              <td className="px-5 py-2.5">
                                <button type="button" aria-pressed={active} onClick={(e) => { e.stopPropagation(); setSelected(key) }}
                                  className="rounded font-mono text-[13px] text-ink-1">
                                  {c.column.column}
                                </button>
                                <span className="ml-2 font-mono text-[11px] text-ink-3">{c.data_type.toLowerCase()}</span>
                              </td>
                              <td className="px-3 py-2.5">
                                <span className="flex gap-1">
                                  {c.labels.length ? c.labels.map((l) => <LabelChip key={l} label={l} />) : <span className="text-[12px] text-ink-3">none</span>}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-[12.5px] text-ink-2">{c.pii_type ? typeName(c.pii_type) : '—'}</td>
                              <td className="px-3 py-2.5"><Confidence value={c.confidence} /></td>
                              <td className="px-5 py-2.5"><StatusTag status={c.status} /></td>
                            </tr>
                          )
                        })}
                      </tbody>
                    ))}
                  </table>
                </div>
              )}
              <p className="border-t hairline px-5 py-3 text-[12px] text-ink-3">
                {scannedAt ? `Scanned ${scannedAt.toLocaleString()}` : 'Scan time unknown'}
                {load.data.classifier_version && ` · classifier ${load.data.classifier_version}`}
                {load.loading && ' · refreshing…'}
              </p>
            </Glass>

            <div className="xl:sticky xl:top-6 xl:col-span-4">
              {record && connection ? (
                <ColumnDetail key={`${keyOf(record)}|${record.status}|${record.labels.join()}|${record.pii_type}`}
                  record={record} connection={connection.id} onSaved={load.reload} />
              ) : (
                <Glass><EmptyState icon={<MagnifyingGlassIcon size={20} />} title="Pick a column" body="Its evidence and review controls appear here." /></Glass>
              )}
            </div>
          </div>
        </>
      )}
    </>
  )
}

type Job = { connection: string; record: ClassificationRecord; proposal: Proposal }
type Run = { done: number; total: number; failed: string[]; finished: boolean }

/**
 * Review every pending column in one pass. Each column gets a proposed decision (lib/autoReview.ts);
 * nothing changes until the admin applies it, and the server audits each column separately.
 * The same columns can be decided on every other connection too, each from its own record.
 */
function BulkReview({ pending, connection, onDone }: {
  pending: ClassificationRecord[]; connection: Connection; onDone: (summary: string) => void
}) {
  const { expire } = useSession()
  const connections = useLoad('connections', api.connections)
  const [open, setOpen] = useState(false)
  const [skip, setSkip] = useState<Set<string>>(() => new Set())
  const [everywhere, setEverywhere] = useState(true)
  const [run, setRun] = useState<Run | null>(null)

  const rows = useMemo(() => pending.map((record) => ({ record, proposal: propose(record) })), [pending])
  const others = (connections.data ?? []).filter((c) => c.id !== connection.id)
  const chosen = rows.filter((r) => !skip.has(keyOf(r.record)))
  const hidden = chosen.filter((r) => r.proposal.restricted).length
  const busy = !!run && !run.finished

  const apply = async () => {
    const picked = new Set(chosen.map((r) => keyOf(r.record)))
    const jobs: Job[] = chosen.map(({ record, proposal }) => ({ connection: connection.id, record, proposal }))
    setRun({ done: 0, total: jobs.length, failed: [], finished: false })
    try {
      if (everywhere) {
        for (const other of others) {
          const data = await api.discovery(other.id)
          for (const record of data.columns) {
            if (record.status === 'NEEDS_REVIEW' && picked.has(keyOf(record))) {
              jobs.push({ connection: other.id, record, proposal: propose(record) })
            }
          }
        }
      }
    } catch (e) {
      if (asFailure(e).status === 401) return expire()
    }
    const failed: string[] = []
    for (const [i, { connection: id, record, proposal }] of jobs.entries()) {
      try {
        await api.review(id, record.column.table, record.column.column,
          { labels: proposal.labels, pii_type: proposal.pii_type, status: proposal.status })
      } catch (e) {
        if (asFailure(e).status === 401) return expire()
        failed.push(`${id}: ${keyOf(record)}`)
      }
      setRun({ done: i + 1, total: jobs.length, failed: [...failed], finished: false })
    }
    setRun({ done: jobs.length, total: jobs.length, failed, finished: true })
    setOpen(false)
    const engines = new Set(jobs.map((j) => j.connection)).size
    onDone(`Reviewed ${jobs.length - failed.length} of ${jobs.length} columns on ${engines} ${engines === 1 ? 'database' : 'databases'}.`
      + (failed.length ? ` Failed: ${failed.join(', ')}.` : ' Each one is in the audit log.'))
  }

  const toggle = (key: string, on: boolean) =>
    setSkip((s) => { const n = new Set(s); if (on) n.delete(key); else n.add(key); return n })

  return (
    <Glass className="mb-6 overflow-hidden">
      <div className="flex flex-col gap-4 px-5 py-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-review/10 text-review ring-1 ring-review/30 ring-inset" aria-hidden>
            <ListChecksIcon size={18} />
          </span>
          <div>
            <p className="text-[14px] text-ink-1">{pending.length} columns are denied for every role until they are reviewed</p>
            <p className="mt-0.5 max-w-[68ch] text-[12.5px] leading-relaxed text-ink-3">
              Review all proposes a decision for each one from its name, type and sampled values. Columns that may hold a
              person's details stay hidden. Nothing changes until you apply, and every column is audited.
            </p>
          </div>
        </div>
        <Button variant={open ? 'ghost' : 'primary'} onClick={() => setOpen((o) => !o)} disabled={busy} aria-expanded={open}>
          {open ? 'Close' : 'Review all'}
        </Button>
      </div>

      {run && (
        <div className="border-t hairline px-5 py-3" role="status" aria-live="polite">
          <div className="h-1 overflow-hidden rounded-full bg-fg/8" aria-hidden>
            <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${run.total ? (run.done / run.total) * 100 : 100}%` }} />
          </div>
          <p className="mt-2 text-[12.5px] text-ink-2">
            {run.finished
              ? `Reviewed ${run.total - run.failed.length} of ${run.total} columns.${run.failed.length ? ` Failed: ${run.failed.join(', ')}.` : ''}`
              : `Reviewing ${run.done} of ${run.total}…`}
          </p>
        </div>
      )}

      {open && (
        <div className="border-t hairline">
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full min-w-[640px] border-collapse text-left">
              <thead className="sticky top-0 bg-panel/95 backdrop-blur">
                <tr className="text-[12px] text-ink-3">
                  <th scope="col" className="w-10 px-5 py-2.5 font-normal"><span className="sr-only">Include</span></th>
                  <th scope="col" className="px-3 py-2.5 font-normal">Column</th>
                  <th scope="col" className="px-3 py-2.5 font-normal">Decision</th>
                  <th scope="col" className="px-5 py-2.5 font-normal">Why</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ record, proposal }) => {
                  const key = keyOf(record)
                  const on = !skip.has(key)
                  return (
                    <tr key={key} className={cx('border-t hairline', !on && 'opacity-50')}>
                      <td className="px-5 py-2">
                        <input type="checkbox" checked={on} disabled={busy} onChange={(e) => toggle(key, e.target.checked)}
                          aria-label={`Include ${key}`} className="h-4 w-4 accent-[var(--color-accent)]" />
                      </td>
                      <td className="px-3 py-2 font-mono text-[12.5px] text-ink-1">{key}</td>
                      <td className="px-3 py-2">
                        <span className="flex flex-wrap items-center gap-1">
                          {proposal.labels.map((l) => <LabelChip key={l} label={l} />)}
                          {proposal.pii_type && <span className="text-[12px] text-ink-2">{typeName(proposal.pii_type)}</span>}
                          {!proposal.labels.length && !proposal.pii_type && <span className="text-[12px] text-allowed">not sensitive</span>}
                          {!proposal.labels.length && proposal.pii_type && <span className="text-[12px] text-allowed">· not sensitive</span>}
                        </span>
                      </td>
                      <td className="px-5 py-2 text-[12.5px] leading-snug text-ink-2">{proposal.reason}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col gap-3 border-t hairline px-5 py-4 md:flex-row md:items-center md:justify-between">
            <div className="text-[12.5px] text-ink-2">
              <p>{chosen.length} selected · {hidden} stay hidden · {chosen.length - hidden} released to the roles' normal rules</p>
              {others.length > 0 && (
                <label className="mt-2 flex items-center gap-2">
                  <input type="checkbox" checked={everywhere} disabled={busy} onChange={(e) => setEverywhere(e.target.checked)}
                    className="h-4 w-4 accent-[var(--color-accent)]" />
                  Also decide the same columns on {others.map((c) => ENGINE_NAME[c.engine] ?? c.id).join(', ')}
                </label>
              )}
            </div>
            <Button onClick={() => void apply()} disabled={busy || chosen.length === 0}>
              <CheckIcon size={14} weight="bold" /> Apply to {chosen.length} column{chosen.length === 1 ? '' : 's'}
            </Button>
          </div>
        </div>
      )}
    </Glass>
  )
}

function Confidence({ value }: { value: number }) {
  return (
    <span className="flex items-center gap-2" title={`Confidence ${pct(value)}`}>
      <span className="h-1 w-14 overflow-hidden rounded-full bg-fg/8" aria-hidden>
        <span className={cx('block h-full rounded-full', value >= 0.8 ? 'bg-allowed' : value >= 0.5 ? 'bg-fin' : 'bg-review')}
          style={{ width: pct(value) }} />
      </span>
      <span className="font-mono text-[11.5px] text-ink-2">{pct(value)}</span>
    </span>
  )
}

const SOURCE_TEXT: Record<string, string> = { name: 'Name', type: 'Type', values: 'Values', checksum: 'Checksum', manual: 'Review' }

function ColumnDetail({ record, connection, onSaved }: { record: ClassificationRecord; connection: string; onSaved: () => void }) {
  const { can, expire } = useSession()
  const reviewer = can('REVIEW_CLASSIFICATION')
  const tightenOnly = reviewer && !can('EDIT_POLICIES')
  const [labels, setLabels] = useState<Label[]>(record.labels)
  const [piiType, setPiiType] = useState<string | null>(record.pii_type)
  const [state, setState] = useState<{ busy: boolean; error?: ApiFailure }>({ busy: false })

  const changed = [...labels].sort().join() !== [...record.labels].sort().join() || piiType !== record.pii_type
  const status = changed ? 'OVERRIDDEN' : 'CONFIRMED'

  const save = async () => {
    setState({ busy: true })
    try {
      await api.review(connection, record.column.table, record.column.column, { labels, pii_type: piiType, status })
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
        <span className="font-mono">{record.column.table}.<span className="text-accent">{record.column.column}</span></span>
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
          <p className="mt-2 text-[13px] text-ink-2">No signals. Nothing in the name, type or values pointed to sensitive data.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {record.evidence.map((e, i) => (
              <li key={i} className="flex items-start gap-3 text-[13px]">
                <span className="mt-0.5 w-16 shrink-0 font-mono text-[11px] tracking-[0.06em] text-ink-3 uppercase">{SOURCE_TEXT[e.source] ?? e.source}</span>
                <span className="min-w-0 flex-1 leading-snug text-ink-1">{e.detail}</span>
                <span className={cx('shrink-0 font-mono text-[11.5px]', e.weight >= 0 ? 'text-allowed' : 'text-denied')}>
                  {e.weight >= 0 ? '+' : '−'}{Math.abs(e.weight).toFixed(2)}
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
              <Toggle key={l} pressed={labels.includes(l)} disabled={state.busy}
                onChange={(on) => setLabels((ls) => (on ? [...ls, l] : ls.filter((x) => x !== l)))}>
                {l === 'PII_HIGH' ? 'PII high' : 'Financial'}
              </Toggle>
            ))}
          </div>
          <label className="mt-3 flex items-center gap-3 text-[12.5px] text-ink-2">
            Type
            <select value={piiType ?? ''} disabled={state.busy} onChange={(e) => setPiiType(e.target.value || null)} className={cx(FIELD, 'flex-1')}>
              <option value="">None</option>
              {PII_TYPES.map((t) => <option key={t} value={t}>{typeName(t)}</option>)}
            </select>
          </label>
          {tightenOnly && (
            <p className="mt-3 text-[12px] leading-relaxed text-ink-3">
              As a KYC officer you can only make a column stricter. Releasing a column to more roles needs the security admin.
            </p>
          )}
          {state.error && (
            <p role="alert" className="mt-3 text-[12.5px] leading-relaxed text-denied">{reasonText(state.error.error)}</p>
          )}
          <div className="mt-4 flex items-center justify-between gap-3">
            <span className="text-[12px] text-ink-3">{changed ? 'Saves as an override' : 'Agrees with the classifier'}</span>
            <Button onClick={() => void save()} disabled={state.busy}>
              <CheckIcon size={14} weight="bold" /> {state.busy ? 'Saving…' : changed ? 'Save override' : 'Confirm'}
            </Button>
          </div>
        </div>
      ) : (
        <p className="border-t hairline px-5 py-4 text-[12.5px] text-ink-3">Your role can read classifications but not review them.</p>
      )}
    </Glass>
  )
}
