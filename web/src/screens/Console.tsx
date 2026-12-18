import { useState } from 'react'
import { PlayIcon, UserSwitchIcon } from '@phosphor-icons/react'
import { AuditReceipt, DeniedPanel, ResultTable, WhyList } from '../components/Results'
import { UnderTheHood } from '../components/UnderTheHood'
import {
  Button,
  DecisionBadge,
  EmptyState,
  Glass,
  Loading,
  PageHeader,
  PanelTitle,
  SourceTag,
  SqlEditor,
} from '../components/ui'
import { api, ApiFailure, decisionOf, type ApiError, type Connection, type MaskingResult } from '../lib/api'
import { ENGINE_NAME } from '../lib/roles'
import { useSession } from '../lib/session'

const PRESETS: { label: string; sql: string }[] = [
  {
    label: 'Customers',
    sql: 'SELECT c.cust_nm, c.mob_no, k.pan_no\nFROM customers c\nJOIN kyc_records k ON k.customer_id = c.customer_id\nLIMIT 8',
  },
  { label: 'Tickets', sql: 'SELECT ticket_id, customer_id, ticket_text\nFROM support_tickets\nLIMIT 8' },
  {
    label: 'Totals by segment',
    sql: 'SELECT c.segment, COUNT(*) AS customers, SUM(a.curr_bal) AS total\nFROM customers c\nJOIN accounts a ON a.customer_id = c.customer_id\nGROUP BY c.segment',
  },
  {
    label: 'NRI customers',
    sql: 'SELECT c.cust_nm, i.ssn, i.us_phone\nFROM international_customers i\nJOIN customers c ON c.customer_id = i.customer_id\nLIMIT 8',
  },
  {
    label: 'Probe a hidden value',
    sql: "SELECT c.cust_nm\nFROM customers c\nJOIN kyc_records k ON k.customer_id = c.customer_id\nWHERE k.pan_no LIKE 'A%'\nLIMIT 5",
  },
  { label: 'Try a write', sql: "UPDATE customers SET mob_no = '0000000000'" },
]

interface Run {
  at: string
  sql: string
  outcome: MaskingResult | ApiError
}

export function Console({ connection }: { connection?: Connection }) {
  const { can, me, signOut, expire } = useSession()
  const [sql, setSql] = useState(PRESETS[0].sql)
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState<Run[]>([])
  const last = history[0]

  const header = (
    <PageHeader
      kicker="Query console"
      title={
        <>
          Write SQL. See <em>only</em> your share.
        </>
      }
      deck="Queries run as the signed-in employee. The gateway checks the role, rewrites the query and masks every result before it leaves the server."
      aside={connection && <SourceTag text={`Live, ${ENGINE_NAME[connection.engine]}, read-only`} />}
    />
  )

  if (!can('QUERY_DATA')) {
    return (
      <>
        {header}
        <Glass>
          <EmptyState
            icon={<UserSwitchIcon size={20} />}
            title={`${me?.role_name ?? 'This role'} can't read customer data`}
            body="Separation of duties: a security admin writes the policies and reads the audit log, but cannot query the bank's data. Sign in as a data role to use the console."
            action={
              <Button variant="ghost" onClick={() => void signOut()}>
                Sign out and switch employee
              </Button>
            }
          />
        </Glass>
      </>
    )
  }

  const run = async () => {
    if (!connection || busy || !sql.trim()) return
    setBusy(true)
    let outcome: MaskingResult | ApiError
    try {
      outcome = await api.query(sql, connection.id)
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 401) {
        expire()
        return
      }
      outcome = e instanceof ApiFailure ? e.error : { reason_code: 'ENGINE_ERROR', message: 'Failed' }
    } finally {
      setBusy(false)
    }
    const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    setHistory((h) => [{ at, sql, outcome }, ...h].slice(0, 12))
  }

  return (
    <>
      {header}
      <div className="grid gap-6 xl:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-6 xl:col-span-8">
          <Glass className="overflow-hidden">
            <PanelTitle
              aside={
                <div className="flex items-center gap-3">
                  <span className="hidden text-[12px] text-ink-3 sm:inline">Ctrl Enter</span>
                  <Button onClick={() => void run()} disabled={busy || !connection}>
                    <PlayIcon size={14} weight="fill" /> {busy ? 'Running…' : 'Run'}
                  </Button>
                </div>
              }
            >
              <span className="text-ink-3">Editor</span>
              <span className="ml-2 text-[12px] font-normal text-ink-3">
                as {me?.display_name}, {me?.role_name}
              </span>
            </PanelTitle>
            <SqlEditor label="SQL query" value={sql} onChange={setSql} onRun={() => void run()} rows={6} />
            <div className="flex flex-wrap gap-2 border-t hairline px-5 py-3">
              {PRESETS.map((p) => (
                <button
                  key={p.label}
                  onClick={() => setSql(p.sql)}
                  className="rounded-lg px-2.5 py-1 text-[12px] text-ink-2 ring-1 ring-fg/10 transition-colors ring-inset hover:bg-fg/6 hover:text-ink-1"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </Glass>

          <Glass className="overflow-hidden">
            <PanelTitle aside={last && <DecisionBadge decision={decisionOf(last.outcome)} />}>
              Result
            </PanelTitle>
            {busy ? (
              <Loading rows={5} label="Running query" />
            ) : !last ? (
              <p className="px-5 py-8 text-[13px] text-ink-3">
                Run a query to see what your role is allowed to read.
              </p>
            ) : 'reason_code' in last.outcome ? (
              <DeniedPanel error={last.outcome} />
            ) : (
              <ResultTable result={last.outcome} wide />
            )}
          </Glass>

          {last && !busy && (
            <Glass className="overflow-hidden">
              <UnderTheHood key={last.at + last.sql} sql={last.sql} outcome={last.outcome} />
            </Glass>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-6 xl:col-span-4">
          {last && (
            <Glass className="overflow-hidden">
              <PanelTitle>Why it looks like this</PanelTitle>
              <WhyList result={last.outcome} />
              <AuditReceipt result={last.outcome} />
            </Glass>
          )}
          <Glass className="overflow-hidden">
            <PanelTitle>This session</PanelTitle>
            {history.length === 0 ? (
              <p className="px-5 py-5 text-[13px] text-ink-3">
                Your queries will appear here. Every one is also written to the audit log.
              </p>
            ) : (
              <ol className="divide-y divide-fg/6">
                {history.map((h, i) => (
                  <li key={i}>
                    <button
                      onClick={() => setSql(h.sql)}
                      className="block w-full px-5 py-4 text-left transition-colors hover:bg-fg/[0.03]"
                    >
                      <span className="flex items-center justify-between gap-3">
                        <DecisionBadge decision={decisionOf(h.outcome)} />
                        <span className="font-mono text-[11.5px] text-ink-3">
                          {h.at}
                          {h.outcome.audit_seq ? ` · #${h.outcome.audit_seq}` : ''}
                        </span>
                      </span>
                      <span className="mt-2 line-clamp-2 block font-mono text-[12px] leading-relaxed break-words text-ink-2">
                        {h.sql}
                      </span>
                      <span className="mt-1.5 block text-[12px] text-ink-3">
                        {'reason_code' in h.outcome ? (
                          <span className="text-denied/90">{h.outcome.reason_code}</span>
                        ) : (
                          `${h.outcome.row_count} rows`
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </Glass>
        </div>
      </div>
    </>
  )
}
