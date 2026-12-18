import { useMemo, useRef, useState } from 'react'
import { ArrowsClockwiseIcon, CheckIcon, LockSimpleIcon, MagnifyingGlassIcon } from '@phosphor-icons/react'
import { label } from '../lib/work'
import {
  Button,
  EmptyState,
  ErrorNote,
  FIELD,
  Glass,
  LabelChip,
  Loading,
  PageHeader,
  Segmented,
  SourceTag,
} from '../components/ui'
import { api, ApiFailure, reasonText, type ClassificationRecord, type Connection } from '../lib/api'
import { cx } from '../lib/cx'
import { ENGINE_NAME, typeName } from '../lib/roles'
import { useLoad, useSession } from '../lib/session'
import { type Filter, keyOf, asFailure } from './discovery/shared'
import { StatusTag } from './discovery/StatusTag'
import { BulkReview } from './discovery/BulkReview'
import { Confidence, ColumnDetail } from './discovery/ColumnDetail'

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
