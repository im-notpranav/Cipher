import type { ReactNode } from 'react'
import { CheckCircleIcon, LockSimpleIcon, WarningCircleIcon } from '@phosphor-icons/react'
import { motion, useReducedMotion } from 'motion/react'
import { DecisionBadge, ErrorNote, Glass, Loading, PageHeader, PanelTitle, SourceTag } from '../components/ui'
import {
  api,
  reasonText,
  type AuditEvent,
  type ClassificationRecord,
  type Connection,
  type Overview as OverviewData,
} from '../lib/api'
import { ENGINE_NAME } from '../lib/roles'
import { useLoad, useSession } from '../lib/session'

const n = (v: number) => v.toLocaleString('en-IN')

export function Overview({ connection }: { connection?: Connection }) {
  const { can } = useSession()
  const overview = useLoad('overview', api.overview)
  const o = overview.data

  return (
    <>
      <PageHeader
        kicker="Overview"
        title={
          <>
            Security <em>overview</em>
          </>
        }
        deck="What discovery found in the bank database, what employees asked for today, and what the gateway refused."
        aside={<SourceTag text="Live, from the audit log" />}
      />

      <Glass className="mb-6 grid grid-cols-2 lg:grid-cols-4">
        {overview.error ? (
          <div className="col-span-full">
            <ErrorNote code={overview.error.error.reason_code} text={reasonText(overview.error.error)} />
          </div>
        ) : !o ? (
          <div className="col-span-full">
            <Loading rows={2} />
          </div>
        ) : (
          <>
            <Stat label="Sensitive columns" value={n(o.sensitive)} suffix={`of ${o.columns_scanned}`}>
              <span className="text-pii">{o.pii_high} PII high</span>,{' '}
              <span className="text-fin">{o.financial} financial</span>,{' '}
              <span className="text-review">{o.needs_review} to review</span>
            </Stat>
            <Stat label="Queries today" value={n(o.queries_today)}>
              Queries and role comparisons, both engines
            </Stat>
            <Stat label="Returned masked" value={n(o.masked_today)}>
              {o.queries_today
                ? `${Math.round((o.masked_today / o.queries_today) * 1000) / 10}% had a column masked`
                : 'No queries yet today'}
            </Stat>
            <Stat label="Denied" value={n(o.denied_today)} tone="denied">
              Writes, unapproved tables, unreviewed columns
            </Stat>
          </>
        )}
      </Glass>

      <div className="grid gap-6 lg:grid-cols-12">
        <Glass className="overflow-hidden lg:col-span-8">
          <PanelTitle aside={<Legend />}>Decisions today (UTC hours)</PanelTitle>
          {o ? <ActivityChart activity={o.activity} /> : <Loading rows={5} />}
        </Glass>

        <Glass className="overflow-hidden lg:col-span-4">
          <PanelTitle>Source integrity</PanelTitle>
          {o ? (
            <Integrity ok={o.integrity_ok} chainOk={o.chain_ok} detailed={can('VIEW_INTEGRITY')} />
          ) : (
            <Loading rows={3} />
          )}
        </Glass>

        <Glass className="overflow-hidden lg:col-span-7">
          <PanelTitle
            aside={
              connection && <span className="text-[12px] text-ink-3">{ENGINE_NAME[connection.engine]}</span>
            }
          >
            Discovery coverage
          </PanelTitle>
          {can('REVIEW_CLASSIFICATION') || can('EDIT_POLICIES') ? (
            connection ? (
              <Coverage connection={connection.id} />
            ) : (
              <Loading rows={6} />
            )
          ) : (
            <Locked>Column classifications are visible to the KYC officer and the security admin.</Locked>
          )}
        </Glass>

        <Glass className="overflow-hidden lg:col-span-5">
          <PanelTitle
            aside={
              o && (
                <span className="text-[12px] text-ink-3">
                  {o.chain_ok ? 'Chain verified' : 'Chain broken'}
                </span>
              )
            }
          >
            Latest audit events
          </PanelTitle>
          {can('VIEW_AUDIT') ? (
            <RecentEvents />
          ) : (
            <Locked>The audit log is visible to auditors and the security admin.</Locked>
          )}
        </Glass>
      </div>
    </>
  )
}

function Locked({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-3 px-5 py-6 text-[13px] leading-relaxed text-ink-3">
      <LockSimpleIcon size={16} className="mt-0.5 shrink-0" /> <span>{children}</span>
    </p>
  )
}

function Integrity({ ok, chainOk, detailed }: { ok: boolean; chainOk: boolean; detailed: boolean }) {
  const report = useLoad('integrity', api.integrity, detailed)
  const ready = !!report.data?.baseline_at
  const Icon = ok && ready ? CheckCircleIcon : WarningCircleIcon
  return (
    <div className="px-5 py-5">
      <div className="flex items-center gap-3">
        <Icon size={28} weight="fill" className={ok ? 'text-allowed' : 'text-denied'} />
        <p className="font-display text-[26px] leading-tight text-ink-1">
          {report.error
            ? 'Check failed'
            : report.loading
              ? 'Checking integrity…'
              : !ready
                ? 'Baseline required'
                : ok
                  ? 'Unchanged since baseline'
                  : 'Differences detected'}
        </p>
      </div>
      {report.data && (
        <dl className="mt-5 space-y-3 text-[12.5px]">
          {report.data.connections.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-3 border-t hairline pt-3">
              <dt className="text-ink-2">{ENGINE_NAME[c.engine] ?? c.engine}</dt>
              <dd className="truncate font-mono text-ink-1" title={c.digest}>
                {c.digest.slice(0, 16)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <p className="mt-4 text-[12px] leading-relaxed text-ink-3">
        {report.data
          ? report.data.connections.length > 1
            ? report.data.cross_engine_match
              ? 'Both engines hold the same data: their fingerprints match.'
              : 'The engines hold different data.'
            : 'One engine connected. Start PostgreSQL to compare across engines.'
          : 'Schema, row counts and content fingerprints are compared with the recorded baseline.'}{' '}
        Audit chain {chainOk ? 'verifies' : 'does not verify'}.
      </p>
    </div>
  )
}

function Coverage({ connection }: { connection: string }) {
  const scan = useLoad(`discovery:${connection}`, () => api.discovery(connection))
  if (scan.error) return <ErrorNote code={scan.error.error.reason_code} text={reasonText(scan.error.error)} />
  if (!scan.data) return <Loading rows={6} />
  const tables = new Map<string, ClassificationRecord[]>()
  for (const r of scan.data.columns) tables.set(r.column.table, [...(tables.get(r.column.table) ?? []), r])
  return (
    <ul className="px-5 py-2">
      {[...tables].map(([table, cols]) => {
        const reviewed = cols.filter((c) => c.status !== 'NEEDS_REVIEW')
        const pii = reviewed.filter((c) => c.labels.includes('PII_HIGH')).length
        const fin = reviewed.filter(
          (c) => c.labels.includes('FINANCIAL_CONFIDENTIAL') && !c.labels.includes('PII_HIGH'),
        ).length
        const review = cols.filter((c) => c.status === 'NEEDS_REVIEW').length
        const clean = Math.max(0, cols.length - pii - fin - review)
        return (
          <li key={table} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-4 py-2.5">
            <span className="truncate font-mono text-[12.5px] text-ink-1">{table}</span>
            <span
              className="flex h-2 gap-[3px]"
              role="img"
              aria-label={`${pii} PII high, ${fin} financial, ${review} to review, ${clean} not sensitive`}
            >
              <Seg n={pii} total={cols.length} cls="bg-pii" />
              <Seg n={fin} total={cols.length} cls="bg-fin" />
              <Seg n={review} total={cols.length} cls="bg-review/70" />
              <Seg n={clean} total={cols.length} cls="bg-fg/10" />
            </span>
            <span className="w-14 text-right font-mono text-[12px] text-ink-3 tabular">
              {cols.filter((c) => c.labels.length).length}/{cols.length}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

const ACTION_TEXT: Record<string, string> = {
  ACCESS_DENIED: 'Access denied',
  CASE_OPEN: 'Case opened',
  CASE_UPDATE: 'Case updated',
  ACCESS_REQUEST: 'Access requested',
  ACCESS_APPROVE: 'Access approved',
  ACCESS_REJECT: 'Access rejected',
  ACCESS_REVOKE: 'Access revoked',
  ACCESS_USE: 'Temporary access used',
  EXPORT: 'Export',
  EMPLOYEE_CHANGE: 'Employee permissions',
  SOURCE_CHANGE: 'Source status',
  QUERY: 'Query',
  COMPARE: 'Role comparison',
  LOGIN: 'Signed in',
  LOGIN_FAILED: 'Failed sign-in',
  SCAN: 'Discovery scan',
  CLASSIFICATION_REVIEW: 'Classification reviewed',
  POLICY_CHANGE: 'Policy changed',
  INTEGRITY_CHECK: 'Integrity check',
}

function summary(e: AuditEvent): string {
  const what = ACTION_TEXT[e.action] ?? e.action
  if (e.deny_reason) return `${what} denied, ${e.deny_reason.toLowerCase().replace(/_/g, ' ')}`
  if (e.tables.length) {
    const masked = e.rules.filter((r) => r.action !== 'FULL').length
    return `${what} on ${e.tables.join(', ')}${masked ? `, ${masked} column${masked > 1 ? 's' : ''} masked` : ''}`
  }
  return e.detail ? `${what}: ${e.detail}` : what
}

function RecentEvents() {
  const events = useLoad('audit:6', () => api.audit(6))
  if (events.error)
    return <ErrorNote code={events.error.error.reason_code} text={reasonText(events.error.error)} />
  if (!events.data) return <Loading rows={6} />
  if (!events.data.length) return <p className="px-5 py-6 text-[13px] text-ink-3">No events yet.</p>
  return (
    <ol className="divide-y divide-fg/6">
      {events.data.map((e) => (
        <li key={e.seq} className="grid grid-cols-[auto_1fr_auto] items-start gap-x-4 px-5 py-3">
          <span className="pt-0.5 font-mono text-[11.5px] text-ink-3">
            {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
          <div className="min-w-0">
            <p className="line-clamp-2 text-[13px] text-ink-1">{summary(e)}</p>
            <p className="mt-0.5 text-[12px] text-ink-3">
              {e.actor_id}, {e.role.replace('_', ' ')} · #{e.seq}
            </p>
          </div>
          <DecisionBadge decision={e.decision} />
        </li>
      ))}
    </ol>
  )
}

function Stat({
  label,
  value,
  suffix,
  tone,
  children,
}: {
  label: string
  value: string
  suffix?: string
  tone?: 'denied'
  children: ReactNode
}) {
  return (
    <div className="border-fg/8 px-5 py-5 not-first:border-l max-lg:nth-3:border-l-0 max-lg:nth-[n+3]:border-t md:px-6 md:py-6">
      <p className="text-[12.5px] text-ink-2">{label}</p>
      <p className="mt-2 flex items-baseline gap-2">
        <span
          className={`font-display text-[44px] leading-none tracking-[-0.02em] tabular md:text-[56px] ${tone === 'denied' ? 'text-denied' : 'text-ink-1'}`}
        >
          {value}
        </span>
        {suffix && <span className="text-[13px] text-ink-3">{suffix}</span>}
      </p>
      <p className="mt-3 text-[12px] leading-relaxed text-ink-3">{children}</p>
    </div>
  )
}

function Seg({ n, total, cls }: { n: number; total: number; cls: string }) {
  if (!n) return null
  return <span className={`h-full rounded-full ${cls}`} style={{ flexGrow: n / total }} />
}

function Legend() {
  return (
    <span className="flex items-center gap-4 text-[12px] text-ink-3">
      <Key cls="bg-allowed/80" text="Allowed" />
      <Key cls="bg-accent" text="Masked" />
      <Key cls="bg-denied" text="Denied" />
    </span>
  )
}

const Key = ({ cls, text }: { cls: string; text: string }) => (
  <span className="flex items-center gap-1.5">
    <span className={`h-2 w-2 rounded-[3px] ${cls}`} aria-hidden />
    {text}
  </span>
)

function ActivityChart({ activity }: { activity: OverviewData['activity'] }) {
  const reduce = useReducedMotion()
  const max = Math.max(1, ...activity.map((a) => a.allowed + a.masked + a.denied))
  const total = activity.reduce((s, a) => s + a.allowed + a.masked + a.denied, 0)
  return (
    <div className="px-5 pt-6 pb-4">
      <div
        role="img"
        aria-label={`${total} queries so far today.`}
        className="flex h-[200px] items-end gap-[5px] border-b hairline"
      >
        {activity.map((a, i) => {
          const sum = a.allowed + a.masked + a.denied
          return (
            <motion.div
              key={a.hour}
              title={`${String(a.hour).padStart(2, '0')}:00 UTC  allowed ${a.allowed}, masked ${a.masked}, denied ${a.denied}`}
              className="flex min-w-0 flex-1 origin-bottom flex-col-reverse overflow-hidden rounded-t-[4px] bg-fg/[0.04]"
              style={{ height: `${Math.max((sum / max) * 100, 2)}%` }}
              initial={reduce ? false : { scaleY: 0 }}
              animate={{ scaleY: 1 }}
              transition={{ duration: 0.5, delay: i * 0.015, ease: [0.2, 0.8, 0.2, 1] }}
            >
              <span className="bg-allowed/80" style={{ flexGrow: a.allowed }} />
              <span className="bg-accent" style={{ flexGrow: a.masked }} />
              <span className="bg-denied" style={{ flexGrow: a.denied }} />
            </motion.div>
          )
        })}
      </div>
      <div className="mt-2 flex justify-between font-mono text-[11px] text-ink-3">
        <span>00:00</span>
        <span>06:00</span>
        <span>12:00</span>
        <span>18:00</span>
        <span>23:00</span>
      </div>
    </div>
  )
}
