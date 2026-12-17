import { useState } from 'react'
import { CopyIcon, LockSimpleIcon, ShieldWarningIcon } from '@phosphor-icons/react'
import { MaskedValue } from '../components/MaskedValue'
import { ActionTag, Button, DecisionBadge, EmptyState, Glass, LabelChip, PageHeader, PanelTitle, SampleTag, Segmented, SqlBlock } from '../components/ui'
import { cx } from '../lib/cx'
import { COMPARE_RESULTS, COMPARE_ROLES, COMPARE_SQL, POLICY_MATRIX, ROLES, type DeniedResult, type Engine, type MaskedResult, type Role, type RoleId } from '../lib/mock'

const ENGINE_NAME: Record<Engine, string> = { sqlite: 'SQLite', postgres: 'PostgreSQL' }

export function Compare({ engine, session, onSwitchPersona }: { engine: Engine; session: Role; onSwitchPersona: (r: RoleId) => void }) {
  const [role, setRole] = useState<RoleId>('support')

  if (session.id !== 'security_admin') {
    return (
      <Glass>
        <EmptyState
          icon={<LockSimpleIcon size={20} />}
          title="Role comparison is for security admins"
          body={`You are signed in as ${session.persona} (${session.name}). Comparing roles runs one query under several policies, so only a security admin can do it, and every run is audited.`}
          action={<Button variant="ghost" onClick={() => onSwitchPersona('security_admin')}>Sign in as Meera Iyer, Security admin</Button>}
        />
      </Glass>
    )
  }

  const result = COMPARE_RESULTS[role]

  return (
    <>
      <PageHeader
        kicker="Role comparison"
        title={<>One query, <em>four</em> clearances.</>}
        deck="Each view is exactly what the gateway returned for that role. Masking happens on the server, before any value reaches this page."
        aside={<SampleTag />}
      />

      <Glass className="mb-6 overflow-hidden">
        <PanelTitle
          aside={
            <span className="text-[12px] text-ink-3">
              Ran on <span className="text-ink-2">{ENGINE_NAME[engine]}</span> under 4 policies
            </span>
          }
        >
          Query
        </PanelTitle>
        <SqlBlock sql={COMPARE_SQL} className="px-5 py-4" />
      </Glass>

      <div className="grid gap-6 lg:grid-cols-12">
        <Glass className="overflow-hidden lg:col-span-8">
          <div className="flex flex-col gap-3 border-b hairline px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <Segmented
              id="compare-role"
              label="View results as"
              value={role}
              onChange={setRole}
              options={COMPARE_ROLES.map((r) => ({ value: r, label: ROLES[r].name }))}
            />
            <p className="text-[12px] text-ink-3">
              Policy <span className="text-ink-2">{ROLES[role].id} v{result.policyVersion}</span>
            </p>
          </div>
          {result.kind === 'result' ? <ResultTable result={result} /> : <DeniedPanel result={result} />}
        </Glass>

        <Glass className="overflow-hidden lg:col-span-4">
          <PanelTitle>Why it looks like this</PanelTitle>
          {result.kind === 'result' ? (
            <ul className="divide-y divide-white/6">
              {result.columns.map((c) => (
                <li key={c.name} className="px-5 py-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-mono text-[12.5px] text-ink-1">{c.source}</span>
                    <ActionTag action={c.action} />
                  </div>
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3">{c.rule}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-5 py-4 text-[13px] leading-relaxed text-ink-2">
              No rows were read. The gateway rejected the query before it reached the database, so nothing was masked.
            </p>
          )}
          <AuditReceipt result={result} />
        </Glass>
      </div>

      <Glass className="mt-6 overflow-hidden">
        <PanelTitle aside={<span className="text-[12px] text-ink-3">Select a role to switch the view</span>}>Policy matrix</PanelTitle>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr className="text-[12px] text-ink-3">
                <th scope="col" className="px-5 py-3 font-normal">Column</th>
                {COMPARE_ROLES.map((r) => (
                  <th key={r} scope="col" className={cx('px-4 py-3 font-normal', r === role && 'bg-white/[0.04]')}>
                    <button
                      onClick={() => setRole(r)}
                      aria-pressed={r === role}
                      className={cx('rounded-md transition-colors', r === role ? 'text-ink-1' : 'hover:text-ink-1')}
                    >
                      {ROLES[r].name}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {POLICY_MATRIX.map((row) => (
                <tr key={row.column} className="border-t hairline">
                  <th scope="row" className="px-5 py-3 font-normal">
                    <span className="mr-2.5 font-mono text-[12.5px] text-ink-1">{row.column}</span>
                    {row.labels.map((l) => <LabelChip key={l} label={l} />)}
                  </th>
                  {COMPARE_ROLES.map((r) => (
                    <td key={r} className={cx('px-4 py-3', r === role && 'bg-white/[0.04]')}>
                      <ActionTag action={row.cells[r].action} detail={row.cells[r].detail} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Glass>
    </>
  )
}

function ResultTable({ result }: { result: MaskedResult }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-left">
        <thead>
          <tr>
            {result.columns.map((c) => (
              <th key={c.name} scope="col" className="px-5 py-3 align-bottom font-normal">
                <span className="block font-mono text-[12px] text-ink-2">{c.name}</span>
                <span className="mt-1.5 flex gap-1">{c.labels.map((l) => <LabelChip key={l} label={l} />)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="text-[13.5px]">
          {result.rows.map((row, ri) => (
            <tr key={ri} className="border-t hairline">
              {row.map((cell, ci) => (
                <td key={ci} className="px-5 py-3">
                  <MaskedValue
                    value={cell}
                    action={result.columns[ci].action}
                    width={result.columns[ci].width}
                    currency={result.columns[ci].labels.includes('FINANCIAL_CONFIDENTIAL')}
                    animateKey={result.role}
                    delay={Math.min(ci * 18 + ri * 6, 200)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t hairline px-5 py-3 text-[12px] text-ink-3">
        {result.rows.length} rows in {result.elapsedMs} ms. {result.columns.filter((c) => c.action !== 'FULL').length} of {result.columns.length} columns masked.
      </p>
    </div>
  )
}

function DeniedPanel({ result }: { result: DeniedResult }) {
  return (
    <div className="px-5 py-8 md:px-8">
      <div className="flex items-start gap-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-denied/10 text-denied ring-1 ring-denied/25 ring-inset">
          <ShieldWarningIcon size={20} />
        </span>
        <div className="min-w-0">
          <p className="font-mono text-[12px] tracking-[0.08em] text-denied">DENIED {result.reason}</p>
          <p className="mt-2 max-w-[58ch] font-display text-[22px] leading-snug text-ink-1">{result.message}</p>
        </div>
      </div>
      {result.hint && (
        <div className="mt-7 rounded-2xl bg-black/25 ring-1 ring-white/8 ring-inset">
          <div className="flex items-center justify-between border-b hairline px-4 py-2.5">
            <span className="text-[12px] text-ink-3">A query this role can run</span>
            <Button variant="ghost" className="px-2.5 py-1 text-[12px]" onClick={() => navigator.clipboard?.writeText(result.hint!)}>
              <CopyIcon size={14} /> Copy
            </Button>
          </div>
          <SqlBlock sql={result.hint} className="px-4 py-3" />
        </div>
      )}
    </div>
  )
}

function AuditReceipt({ result }: { result: MaskedResult | DeniedResult }) {
  const decision = result.kind === 'denied' ? 'DENIED' : 'MASKED'
  return (
    <div className="border-t hairline px-5 py-4">
      <p className="kicker">Audit receipt</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[12.5px]">
        <dt className="text-ink-3">Event</dt>
        <dd className="font-mono text-ink-1">#{result.eventSeq}</dd>
        <dt className="text-ink-3">Decision</dt>
        <dd><DecisionBadge decision={decision} /></dd>
        <dt className="text-ink-3">Chain hash</dt>
        <dd className="font-mono text-ink-2">{result.chainHash}</dd>
      </dl>
      <p className="mt-3 text-[12px] leading-relaxed text-ink-3">Stored without values: the log keeps the query shape and the rules applied.</p>
    </div>
  )
}
