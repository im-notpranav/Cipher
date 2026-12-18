import { useMemo, useRef, useState } from 'react'
import { ArrowsClockwiseIcon, CheckIcon, LockSimpleIcon, MagnifyingGlassIcon } from '@phosphor-icons/react'
import { Impact } from '../components/Impact'
import { post, label } from '../lib/work'
import { group, propose } from '../lib/autoReview'
import {
  Button,
  EmptyState,
  ErrorNote,
  FIELD,
  Glass,
  LabelChip,
  Loading,
  PageHeader,
  PanelTitle,
  Segmented,
  SourceTag,
  Toggle,
} from '../components/ui'
import {
  api,
  ApiFailure,
  PII_TYPES,
  reasonText,
  type ClassificationRecord,
  type Connection,
  type Label,
  type ReviewStatus,
} from '../lib/api'
import { cx } from '../lib/cx'
import { ENGINE_NAME, typeName } from '../lib/roles'
import { useLoad, useSession } from '../lib/session'

type Filter = 'review' | 'sensitive' | 'all'

const keyOf = (r: ClassificationRecord) => `${r.column.table}.${r.column.column}`
const pct = (n: number) => `${Math.round(n * 100)}%`
const LABELS: Label[] = ['PII_HIGH', 'FINANCIAL_CONFIDENTIAL']
const asFailure = (e: unknown) =>
  e instanceof ApiFailure ? e : new ApiFailure(0, { reason_code: 'ENGINE_ERROR', message: '' })

const STATUS_STYLE: Record<ReviewStatus, { text: string; cls: string }> = {
  AUTO: { text: 'Auto', cls: 'text-ink-2 ring-fg/12' },
  NEEDS_REVIEW: { text: 'Needs review', cls: 'text-review ring-review/40 ring-dashed bg-review/8' },
  CONFIRMED: { text: 'Confirmed', cls: 'text-allowed ring-allowed/30' },
  OVERRIDDEN: { text: 'Overridden', cls: 'text-fin ring-fin/30' },
}

function StatusTag({ status }: { status: ReviewStatus }) {
  const s = STATUS_STYLE[status]
  return (
    <span
      className={cx(
        'inline-flex rounded-md px-2 py-0.5 text-[12px] whitespace-nowrap ring-1 ring-inset',
        s.cls,
      )}
    >
      {s.text}
    </span>
  )
}

export function Discovery({ connection }: { connection?: Connection }) {
  const { can, me, signOut, expire } = useSession()
  const allowed = can('REVIEW_CLASSIFICATION') || can('EDIT_POLICIES')
  const load = useLoad(
    `discovery:${connection?.id}`,
    () => api.discovery(connection!.id),
    allowed && !!connection,
  )
  const [filter, setFilter] = useState<Filter>('review')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [visibleCount, setVisibleCount] = useState(12)
  const detail = useRef<HTMLDivElement>(null)
  function inspect(key: string) {
    setSelected(key)
    if (window.matchMedia('(max-width: 1279px)').matches) {
      detail.current?.focus({ preventScroll: true })
      detail.current?.scrollIntoView({
        block: 'start',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      })
    }
  }
  const [scan, setScan] = useState<{ busy: boolean; error?: ApiFailure }>({ busy: false })
  const [notice, setNotice] = useState<string | null>(null)

  const columns = useMemo(() => {
    const priority = (r: ClassificationRecord) =>
      r.status === 'NEEDS_REVIEW' ? (r.labels.length ? 0 : 1) : 2
    return [...(load.data?.columns ?? [])].sort((a, b) => priority(a) - priority(b))
  }, [load.data])
  const counts = useMemo(
    () => ({
      review: columns.filter((c) => c.status === 'NEEDS_REVIEW').length,
      sensitive: columns.filter((c) => c.labels.length > 0).length,
      auto: columns.filter((c) => c.status === 'AUTO').length,
      all: columns.length,
    }),
    [columns],
  )

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return columns.filter(
      (c) =>
        (filter === 'all' || (filter === 'review' ? c.status === 'NEEDS_REVIEW' : c.labels.length > 0)) &&
        (!q || keyOf(c).includes(q) || (c.pii_type ?? '').toLowerCase().includes(q)),
    )
  }, [columns, filter, search])

  const groups = useMemo(() => {
    const map = new Map<string, ClassificationRecord[]>()
    for (const c of shown.slice(0, visibleCount))
      map.set(c.column.table, [...(map.get(c.column.table) ?? []), c])
    return [...map.entries()]
  }, [shown, visibleCount])

  const record = columns.find((c) => keyOf(c) === selected) ?? shown[0]

  if (!allowed) {
    return (
      <Glass>
        <EmptyState
          icon={<LockSimpleIcon size={20} />}
          title="Discovery is for reviewers"
          body={`You are signed in as ${me?.display_name} (${me?.role_name}). The classification queue is open to the KYC officer and the security admin, who decide what counts as sensitive.`}
          action={
            <Button variant="ghost" onClick={() => void signOut()}>
              Sign out
            </Button>
          }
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
        title={
          <>
            Every column, <em>accounted</em> for.
          </>
        }
        deck="Cipher reads the schema and a sample of values, then labels each column with its evidence. Review uncertain fields here. An explicit column rule can override a pending classification."
        aside={
          <SourceTag
            text={
              connection
                ? `${ENGINE_NAME[connection.engine]} · evidence and counts, no values`
                : 'No connection'
            }
          />
        }
      />

      {load.error && !load.data ? (
        <Glass>
          <ErrorNote
            code={load.error.error.reason_code}
            text={reasonText(load.error.error)}
            action={
              <Button variant="ghost" onClick={load.reload}>
                Try again
              </Button>
            }
          />
        </Glass>
      ) : !load.data ? (
        <Glass>
          <Loading rows={8} label="Loading classifications" />
        </Glass>
      ) : columns.length === 0 ? (
        <Glass>
          <EmptyState
            icon={<MagnifyingGlassIcon size={20} />}
            title="Not scanned yet"
            body="No classifications are stored for this connection. Run a scan to label every column."
            action={
              can('RUN_SCAN') ? (
                <Button onClick={() => void rescan()} disabled={scan.busy}>
                  {scan.busy ? 'Scanning…' : 'Run scan'}
                </Button>
              ) : undefined
            }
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
            <BulkReview
              stamp={load.data?.scanned_at ?? ''}
              key={connection.id + load.data?.scanned_at}
              pending={columns.filter((c) => c.status === 'NEEDS_REVIEW')}
              connection={connection}
              onInspect={inspect}
              onDone={(summary) => {
                setNotice(summary)
                load.reload()
              }}
            />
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
                  onChange={(value) => {
                    setFilter(value)
                    setSelected(null)
                    setVisibleCount(12)
                  }}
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
                    onChange={(e) => {
                      setSearch(e.target.value)
                      setSelected(null)
                      setVisibleCount(12)
                    }}
                    className={cx(FIELD, 'w-full lg:w-48')}
                  />
                  {can('RUN_SCAN') && (
                    <Button
                      variant="ghost"
                      onClick={() => void rescan()}
                      disabled={scan.busy || !connection}
                      title="A rescan keeps human reviews"
                    >
                      <ArrowsClockwiseIcon
                        size={15}
                        className={cx(scan.busy && 'animate-spin motion-reduce:animate-none')}
                      />
                      {scan.busy ? 'Scanning…' : 'Rescan'}
                    </Button>
                  )}
                </div>
              </div>
              {scan.error && (
                <ErrorNote code={scan.error.error.reason_code} text={reasonText(scan.error.error)} />
              )}

              {groups.length === 0 ? (
                <EmptyState
                  icon={<CheckIcon size={20} />}
                  title={filter === 'review' && !search ? 'Nothing waiting' : 'No matching columns'}
                  body={
                    filter === 'review' && !search
                      ? 'Every column has a decision. New columns from the next scan will appear here.'
                      : 'Try another filter or clear the search.'
                  }
                />
              ) : (
                <>
                  <ul aria-label="Fields" className="divide-y hairline md:hidden">
                    {shown.slice(0, visibleCount).map((c) => (
                      <li key={keyOf(c)}>
                        <button
                          type="button"
                          onClick={() => inspect(keyOf(c))}
                          className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left"
                        >
                          <span>
                            <strong className="block text-[14px] text-ink-1">
                              {c.pii_type ? typeName(c.pii_type) : label(c.column.column)}
                            </strong>
                            <small className="text-ink-3">{keyOf(c)}</small>
                          </span>
                          <StatusTag status={c.status} />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full min-w-[640px] border-collapse text-left">
                      <thead>
                        <tr className="text-[12px] text-ink-3">
                          <th scope="col" className="px-5 py-3 font-normal">
                            Column
                          </th>
                          <th scope="col" className="px-3 py-3 font-normal">
                            Labels
                          </th>
                          <th scope="col" className="px-3 py-3 font-normal">
                            Type
                          </th>
                          <th scope="col" className="px-3 py-3 font-normal">
                            Confidence
                          </th>
                          <th scope="col" className="px-5 py-3 font-normal">
                            Status
                          </th>
                        </tr>
                      </thead>
                      {groups.map(([table, rows]) => (
                        <tbody key={table}>
                          <tr className="border-t hairline">
                            <th
                              colSpan={5}
                              scope="colgroup"
                              className="bg-fg/[0.02] px-5 py-2 text-left font-mono text-[11.5px] font-normal tracking-[0.08em] text-ink-3 uppercase"
                            >
                              {table}
                            </th>
                          </tr>
                          {rows.map((c) => {
                            const key = keyOf(c)
                            const active = !!record && keyOf(record) === key
                            return (
                              <tr
                                key={key}
                                onClick={() => inspect(key)}
                                className={cx(
                                  'cursor-pointer border-t hairline transition-colors',
                                  active ? 'bg-accent/[0.06]' : 'hover:bg-fg/[0.03]',
                                )}
                              >
                                <td className="px-5 py-2.5">
                                  <button
                                    type="button"
                                    aria-pressed={active}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      inspect(key)
                                    }}
                                    className="rounded font-mono text-[13px] text-ink-1"
                                  >
                                    {c.column.column}
                                  </button>
                                  <span className="ml-2 font-mono text-[11px] text-ink-3">
                                    {c.data_type.toLowerCase()}
                                  </span>
                                </td>
                                <td className="px-3 py-2.5">
                                  <span className="flex gap-1">
                                    {c.labels.length ? (
                                      c.labels.map((l) => <LabelChip key={l} label={l} />)
                                    ) : (
                                      <span className="text-[12px] text-ink-3">none</span>
                                    )}
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 text-[12.5px] text-ink-2">
                                  {c.pii_type ? typeName(c.pii_type) : '—'}
                                </td>
                                <td className="px-3 py-2.5">
                                  <Confidence value={c.confidence} />
                                </td>
                                <td className="px-5 py-2.5">
                                  <StatusTag status={c.status} />
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      ))}
                    </table>
                  </div>
                  {visibleCount < shown.length && (
                    <div className="flex items-center justify-between gap-3 border-t hairline px-5 py-3">
                      <small className="text-ink-3">
                        Showing {visibleCount} of {shown.length}
                      </small>
                      <Button variant="ghost" onClick={() => setVisibleCount((n) => n + 12)}>
                        Show more
                      </Button>
                    </div>
                  )}
                </>
              )}
              <p className="border-t hairline px-5 py-3 text-[12px] text-ink-3">
                {scannedAt ? `Scanned ${scannedAt.toLocaleString()}` : 'Scan time unknown'}
                {load.data.classifier_version && ` · classifier ${load.data.classifier_version}`}
                {load.loading && ' · refreshing…'}
              </p>
            </Glass>

            <div
              ref={detail}
              data-field-detail
              tabIndex={-1}
              className="scroll-mt-4 outline-none xl:sticky xl:top-6 xl:col-span-4"
            >
              {record && connection ? (
                <ColumnDetail
                  key={`${keyOf(record)}|${record.status}|${record.labels.join()}|${record.pii_type}`}
                  record={record}
                  connection={connection.id}
                  onSaved={load.reload}
                />
              ) : (
                <Glass>
                  <EmptyState
                    icon={<MagnifyingGlassIcon size={20} />}
                    title="Pick a column"
                    body="Its evidence and review controls appear here."
                  />
                </Glass>
              )}
            </div>
          </div>
        </>
      )}
    </>
  )
}

function BulkReview({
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

function Confidence({ value }: { value: number }) {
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

function ColumnDetail({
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
