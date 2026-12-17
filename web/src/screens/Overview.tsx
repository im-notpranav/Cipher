import { CheckCircleIcon } from '@phosphor-icons/react'
import { motion, useReducedMotion } from 'motion/react'
import { DecisionBadge, Glass, PageHeader, PanelTitle, SampleTag } from '../components/ui'
import { ACTIVITY, OVERVIEW, RECENT_EVENTS, ROLES, TABLE_COVERAGE } from '../lib/mock'

const n = (v: number) => v.toLocaleString('en-IN')

export function Overview() {
  const o = OVERVIEW
  const maskedShare = Math.round((o.maskedToday / o.queriesToday) * 1000) / 10

  return (
    <>
      <PageHeader
        kicker="Overview"
        title={<>Nothing leaves <em>unmasked</em>.</>}
        deck="What discovery found in the bank database, what employees asked for today, and what the gateway refused."
        aside={<SampleTag />}
      />

      <Glass className="mb-6 grid grid-cols-2 lg:grid-cols-4">
        <Stat label="Sensitive columns" value={n(o.sensitive)} suffix={`of ${o.columnsScanned}`}>
          <span className="text-pii">{o.piiHigh} PII high</span>, <span className="text-fin">{o.financial} financial</span>, <span className="text-review">{o.needsReview} to review</span>
        </Stat>
        <Stat label="Queries today" value={n(o.queriesToday)}>Across 14 employees, both engines</Stat>
        <Stat label="Returned masked" value={n(o.maskedToday)}>{maskedShare}% of queries had a column masked</Stat>
        <Stat label="Denied" value={n(o.deniedToday)} tone="denied">Writes, unapproved tables, unreviewed columns</Stat>
      </Glass>

      <div className="grid gap-6 lg:grid-cols-12">
        <Glass className="overflow-hidden lg:col-span-8">
          <PanelTitle aside={<Legend />}>Decisions, last 24 hours</PanelTitle>
          <ActivityChart />
        </Glass>

        <Glass className="overflow-hidden lg:col-span-4">
          <PanelTitle>Source integrity</PanelTitle>
          <div className="px-5 py-5">
            <div className="flex items-center gap-3">
              <CheckCircleIcon size={28} weight="fill" className="text-allowed" />
              <p className="font-display text-[26px] leading-tight text-ink-1">Unchanged on both engines</p>
            </div>
            <dl className="mt-5 space-y-3 text-[12.5px]">
              {(['sqlite', 'postgres'] as const).map((e) => (
                <div key={e} className="flex items-center justify-between gap-3 border-t hairline pt-3">
                  <dt className="text-ink-2">{e === 'sqlite' ? 'SQLite' : 'PostgreSQL'}</dt>
                  <dd className="font-mono text-ink-1">{o.integrity[e]}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 text-[12px] leading-relaxed text-ink-3">
              Schema, row counts and content fingerprints of all 9 tables match the baseline and each other. Checked {o.integrity.checkedAt}.
            </p>
          </div>
        </Glass>

        <Glass className="overflow-hidden lg:col-span-7">
          <PanelTitle aside={<span className="text-[12px] text-ink-3">9 tables, {o.columnsScanned} columns</span>}>Discovery coverage</PanelTitle>
          <ul className="px-5 py-2">
            {TABLE_COVERAGE.map((t) => {
              const clean = t.columns - t.pii - t.fin - t.review
              return (
                <li key={t.table} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-4 py-2.5">
                  <span className="truncate font-mono text-[12.5px] text-ink-1">{t.table}</span>
                  <span className="flex h-2 gap-[3px]" aria-label={`${t.pii} PII high, ${t.fin} financial, ${t.review} to review, ${clean} not sensitive`}>
                    <Seg n={t.pii} total={t.columns} cls="bg-pii" />
                    <Seg n={t.fin} total={t.columns} cls="bg-fin" />
                    <Seg n={t.review} total={t.columns} cls="bg-review/70" />
                    <Seg n={clean} total={t.columns} cls="bg-white/10" />
                  </span>
                  <span className="w-14 text-right font-mono text-[12px] text-ink-3 tabular">
                    {t.pii + t.fin}/{t.columns}
                  </span>
                </li>
              )
            })}
          </ul>
        </Glass>

        <Glass className="overflow-hidden lg:col-span-5">
          <PanelTitle aside={<span className="text-[12px] text-ink-3">Chain verified</span>}>Latest audit events</PanelTitle>
          <ol className="divide-y divide-white/6">
            {RECENT_EVENTS.map((e) => (
              <li key={e.seq} className="grid grid-cols-[auto_1fr_auto] items-start gap-x-4 px-5 py-3">
                <span className="pt-0.5 font-mono text-[11.5px] text-ink-3">{e.at}</span>
                <div className="min-w-0">
                  <p className="truncate text-[13px] text-ink-1">{e.summary}</p>
                  <p className="mt-0.5 text-[12px] text-ink-3">
                    {e.actor}, {ROLES[e.role].name}
                  </p>
                </div>
                <DecisionBadge decision={e.decision} />
              </li>
            ))}
          </ol>
        </Glass>
      </div>
    </>
  )
}

function Stat({ label, value, suffix, tone, children }: { label: string; value: string; suffix?: string; tone?: 'denied'; children: React.ReactNode }) {
  return (
    <div className="border-white/8 px-5 py-5 not-first:border-l max-lg:nth-3:border-l-0 max-lg:nth-[n+3]:border-t md:px-6 md:py-6">
      <p className="text-[12.5px] text-ink-2">{label}</p>
      <p className="mt-2 flex items-baseline gap-2">
        <span className={`font-display text-[44px] leading-none tracking-[-0.02em] tabular md:text-[56px] ${tone === 'denied' ? 'text-denied' : 'text-ink-1'}`}>{value}</span>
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

function ActivityChart() {
  const reduce = useReducedMotion()
  const max = Math.max(...ACTIVITY.map((a) => a.allowed + a.masked + a.denied))
  const total = ACTIVITY.reduce((s, a) => s + a.allowed + a.masked + a.denied, 0)
  return (
    <div className="px-5 pt-6 pb-4">
      <div
        role="img"
        aria-label={`${total} queries in the last 24 hours, peaking around midday.`}
        className="flex h-[200px] items-end gap-[5px] border-b hairline"
      >
        {ACTIVITY.map((a, i) => {
          const h = ((a.allowed + a.masked + a.denied) / max) * 100
          return (
            <motion.div
              key={a.hour}
              title={`${String(a.hour).padStart(2, '0')}:00  allowed ${a.allowed}, masked ${a.masked}, denied ${a.denied}`}
              className="flex min-w-0 flex-1 origin-bottom flex-col-reverse overflow-hidden rounded-t-[4px]"
              style={{ height: `${Math.max(h, 2)}%` }}
              initial={reduce ? false : { scaleY: 0 }}
              animate={{ scaleY: 1 }}
              transition={{ duration: 0.5, delay: i * 0.015, ease: [0.2, 0.8, 0.2, 1] }}
            >
              <span className="bg-allowed/80" style={{ flexGrow: a.allowed }} />
              <span className="bg-accent" style={{ flexGrow: a.masked }} />
              <span className="bg-denied" style={{ flexGrow: a.denied, minHeight: 2 }} />
            </motion.div>
          )
        })}
      </div>
      <div className="mt-2 flex justify-between font-mono text-[11px] text-ink-3">
        <span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span>
      </div>
    </div>
  )
}
