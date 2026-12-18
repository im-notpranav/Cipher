import { useState } from 'react'
import { LockSimpleIcon, PlayIcon } from '@phosphor-icons/react'
import { AuditReceipt, DeniedPanel, ResultTable, WhyList } from '../components/Results'
import {
  ActionTag,
  Button,
  EmptyState,
  ErrorNote,
  Glass,
  LabelChip,
  Loading,
  PageHeader,
  PanelTitle,
  Segmented,
  SourceTag,
  SqlEditor,
} from '../components/ui'
import { api, isError, reasonText, type Connection, type MaskingResult, type RoleId } from '../lib/api'
import { label } from '../lib/work'
import { cx } from '../lib/cx'
import { DATA_ROLES, detail, ENGINE_NAME, ROLE_NAME } from '../lib/roles'
import { useLoad, useSession } from '../lib/session'

const DEFAULT_SQL = `SELECT cust_nm, mob_no, emailid FROM customers ORDER BY customer_id LIMIT 3`
const BALANCE_SQL = `SELECT c.cust_nm, c.mob_no, k.pan_no, a.curr_bal
FROM customers c
JOIN kyc_records k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
ORDER BY c.customer_id LIMIT 6`

export function Compare({ connection }: { connection?: Connection }) {
  const { can, me, signOut } = useSession()
  const [sql, setSql] = useState(DEFAULT_SQL)
  const [role, setRole] = useState<RoleId>('support')
  // The query actually submitted; a new submission number re-runs even the same text.
  const [request, setRequest] = useState({ sql: DEFAULT_SQL, n: 0 })
  const allowed = can('COMPARE_ROLES')
  const compare = useLoad(
    `compare:${connection?.id}:${request.n}`,
    () => api.compare(request.sql, connection!.id, DATA_ROLES),
    allowed && !!connection,
  )
  const results = compare.data
  const failure = compare.error?.error
  const busy = compare.loading
  const run = (text: string) => setRequest((r) => ({ sql: text, n: r.n + 1 }))

  if (!allowed) {
    return (
      <Glass>
        <EmptyState
          icon={<LockSimpleIcon size={20} />}
          title="Role comparison is for security admins"
          body={`You are signed in as ${me?.display_name} (${me?.role_name}). Comparing roles runs one query under several policies, so only a security admin can do it, and every run is audited.`}
          action={
            <Button variant="ghost" onClick={() => void signOut()}>
              Sign out and sign in as Meera Iyer
            </Button>
          }
        />
      </Glass>
    )
  }

  const result = results?.[role]
  const reference = results && Object.values(results).find((r): r is MaskingResult => !isError(r))

  return (
    <>
      <PageHeader
        kicker="Role comparison"
        title={
          <>
            One query, <em>four</em> clearances.
          </>
        }
        deck="Each view is exactly what the gateway returns for that role. Comparison runs on server-generated example rows, so a security admin never sees a real customer."
        aside={<SourceTag text="Synthetic example rows" synthetic />}
      />

      <div className="work mb-5 line">
        {[
          [DEFAULT_SQL, 'Contact details'],
          [BALANCE_SQL, 'Include balance'],
        ].map(([query, caption]) => (
          <button
            key={caption}
            disabled={busy || !connection}
            aria-pressed={request.sql === query}
            onClick={() => {
              setSql(query)
              run(query)
            }}
          >
            {caption}
          </button>
        ))}
        <small>First returned row per role · Select a card for the full result</small>
      </div>
      {results && (
        <div aria-label="Role outcomes" className="work mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4">
          {DATA_ROLES.map((id) => {
            const out = results[id]
            return (
              <button
                key={id}
                className="flex min-w-0 flex-col gap-3 text-left"
                aria-pressed={id === role}
                onClick={() => setRole(id)}
              >
                <b>{ROLE_NAME[id]}</b>
                {!out ? (
                  'Unavailable'
                ) : isError(out) ? (
                  <>
                    <span className="text-denied">Denied</span>
                    <small>
                      {out.reason_code === 'AGGREGATE_REQUIRED'
                        ? 'Individual balances are restricted. Use totals by segment.'
                        : reasonText(out)}
                    </small>
                  </>
                ) : !out.rows.length ? (
                  <small>No matching rows</small>
                ) : (
                  out.columns.slice(0, 5).map((col, i) => (
                    <span className="block w-full break-words" key={i}>
                      <small>
                        {label(col.name)} · {detail(col) || label(col.action.toLowerCase())}
                      </small>
                      <span className="font-mono text-[13px] break-all">
                        {col.action === 'REDACT'
                          ? 'Hidden'
                          : col.name === 'curr_bal' && typeof out.rows[0][i] === 'number'
                            ? Number(out.rows[0][i]).toLocaleString('en-IN', {
                                style: 'currency',
                                currency: 'INR',
                              })
                            : String(out.rows[0][i] ?? 'Unavailable')}
                      </span>
                    </span>
                  ))
                )}
                {out?.audit_seq && <small className="mt-auto">Audit #{out.audit_seq}</small>}
              </button>
            )
          })}
        </div>
      )}
      <Glass className="mb-6 overflow-hidden">
        <PanelTitle
          aside={
            <div className="flex items-center gap-3">
              <span className="hidden text-[12px] text-ink-3 sm:inline">
                Schema from{' '}
                <span className="text-ink-2">{connection ? ENGINE_NAME[connection.engine] : '…'}</span>, 4
                policies
              </span>
              <Button onClick={() => run(sql)} disabled={busy || !connection}>
                <PlayIcon size={14} weight="fill" /> {busy ? 'Running…' : 'Compare'}
              </Button>
            </div>
          }
        >
          {sql === request.sql ? 'Query' : 'Draft · Run Compare to update results'}
        </PanelTitle>
        <SqlEditor label="SQL to compare" value={sql} onChange={setSql} onRun={() => run(sql)} rows={5} />
      </Glass>

      {failure ? (
        <Glass>
          <ErrorNote code={failure.reason_code} text={reasonText(failure)} />
        </Glass>
      ) : !results || !result ? (
        <Glass>
          <Loading rows={6} label="Running comparison" />
        </Glass>
      ) : (
        <>
          <div className="grid gap-6 xl:grid-cols-12">
            <Glass className="overflow-hidden xl:col-span-8">
              <div className="flex flex-col gap-3 border-b hairline px-5 py-4 md:flex-row md:items-center md:justify-between">
                <Segmented
                  id="compare-role"
                  label="View results as"
                  value={role}
                  onChange={setRole}
                  options={DATA_ROLES.map((r) => ({ value: r, label: ROLE_NAME[r] }))}
                />
                {!isError(result) && (
                  <p className="text-[12px] text-ink-3">
                    Policy{' '}
                    <span className="text-ink-2">
                      {result.role} v{result.policy_version}
                    </span>
                  </p>
                )}
              </div>
              {isError(result) ? (
                <DeniedPanel error={result} />
              ) : (
                <ResultTable result={result} animateKey={role} />
              )}
            </Glass>

            <Glass className="overflow-hidden xl:col-span-4">
              <PanelTitle>Why it looks like this</PanelTitle>
              <WhyList result={result} />
              <AuditReceipt result={result} />
            </Glass>
          </div>

          {reference && (
            <Glass className="mt-6 overflow-hidden">
              <PanelTitle aside={<span className="text-[12px] text-ink-3">From this run, per role</span>}>
                Policy matrix
              </PanelTitle>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] border-collapse text-left">
                  <thead>
                    <tr className="text-[12px] text-ink-3">
                      <th scope="col" className="px-5 py-3 font-normal">
                        Column
                      </th>
                      {DATA_ROLES.map((r) => (
                        <th
                          key={r}
                          scope="col"
                          className={cx('px-4 py-3 font-normal', r === role && 'bg-fg/[0.04]')}
                        >
                          <button
                            onClick={() => setRole(r)}
                            aria-pressed={r === role}
                            className={cx(
                              'rounded-md transition-colors',
                              r === role ? 'text-ink-1' : 'hover:text-ink-1',
                            )}
                          >
                            {ROLE_NAME[r]}
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {reference.columns.map((col, i) => (
                      <tr key={i} className="border-t hairline">
                        <th scope="row" className="px-5 py-3 font-normal">
                          <span className="mr-2.5 font-mono text-[12.5px] text-ink-1">
                            {col.source ?? col.name}
                          </span>
                          {col.labels.map((l) => (
                            <LabelChip key={l} label={l} />
                          ))}
                        </th>
                        {DATA_ROLES.map((r) => {
                          const out = results[r]
                          const c = out && !isError(out) ? out.columns[i] : undefined
                          return (
                            <td key={r} className={cx('px-4 py-3', r === role && 'bg-fg/[0.04]')}>
                              {c ? (
                                <ActionTag action={c.action} detail={detail(c)} />
                              ) : (
                                <span className="font-mono text-[11.5px] text-denied/90">
                                  {out && isError(out) ? out.reason_code : '—'}
                                </span>
                              )}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Glass>
          )}
        </>
      )}
    </>
  )
}
