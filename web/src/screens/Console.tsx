import { PlayIcon, UserSwitchIcon } from '@phosphor-icons/react'
import { MaskedValue } from '../components/MaskedValue'
import { Button, DecisionBadge, EmptyState, Glass, LabelChip, PageHeader, PanelTitle, SampleTag, SqlBlock } from '../components/ui'
import { CONSOLE_HISTORY, CONSOLE_RESULT, CONSOLE_SQL, type Engine, type Role, type RoleId } from '../lib/mock'

export function Console({ engine, session, onSwitchPersona }: { engine: Engine; session: Role; onSwitchPersona: (r: RoleId) => void }) {
  if (session.id === 'security_admin') {
    return (
      <>
        <PageHeader
          kicker="Query console"
          title={<>Write SQL. See <em>only</em> your share.</>}
          deck="Queries run as the signed-in employee. The gateway checks the role, rewrites the query and masks every result before it leaves the server."
        />
        <Glass>
          <EmptyState
            icon={<UserSwitchIcon size={20} />}
            title="Security admins can't read customer data"
            body="Separation of duties: a security admin writes the policies and reads the audit log, but cannot query the bank's data. Sign in as a data role to use the console."
            action={<Button variant="ghost" onClick={() => onSwitchPersona('support')}>Sign in as Arjun Menon, Customer support</Button>}
          />
        </Glass>
      </>
    )
  }

  const r = CONSOLE_RESULT
  const masked = r.columns.filter((c) => c.action !== 'FULL').length

  return (
    <>
      <PageHeader
        kicker="Query console"
        title={<>Write SQL. See <em>only</em> your share.</>}
        deck="Queries run as the signed-in employee. The gateway checks the role, rewrites the query and masks every result before it leaves the server."
        aside={<SampleTag />}
      />

      <div className="grid gap-6 xl:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-6 xl:col-span-8">
          <Glass className="overflow-hidden">
            <PanelTitle
              aside={
                <div className="flex items-center gap-3">
                  <span className="hidden text-[12px] text-ink-3 sm:inline">Ctrl Enter</span>
                  <Button><PlayIcon size={14} weight="fill" /> Run</Button>
                </div>
              }
            >
              <span className="text-ink-3">Editor</span>
              <span className="ml-2 text-[12px] font-normal text-ink-3">{engine === 'sqlite' ? 'SQLite' : 'PostgreSQL'}, read-only</span>
            </PanelTitle>
            <SqlBlock sql={CONSOLE_SQL} numbered className="min-h-[168px] bg-black/20 px-4 py-4" />
          </Glass>

          <Glass className="overflow-hidden">
            <PanelTitle aside={<DecisionBadge decision="MASKED" />}>Result</PanelTitle>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead>
                  <tr>
                    {r.columns.map((c) => (
                      <th key={c.name} scope="col" className="px-4 py-3 align-bottom font-normal">
                        <span className="block font-mono text-[12px] text-ink-2">{c.name}</span>
                        {c.labels.length > 0 && <span className="mt-1.5 flex gap-1">{c.labels.map((l) => <LabelChip key={l} label={l} />)}</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="text-[13.5px]">
                  {r.rows.map((row, ri) => (
                    <tr key={ri} className="border-t hairline align-top">
                      {row.map((cell, ci) => (
                        <td key={ci} className={ci === 3 ? 'min-w-[340px] px-4 py-3 leading-relaxed' : 'px-4 py-3'}>
                          <MaskedValue value={cell} action={r.columns[ci].action} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="border-t hairline px-5 py-3 text-[12px] text-ink-3">
              {r.rows.length} rows in {r.elapsedMs} ms. {masked} column scrubbed for embedded PII. Audit event #{r.eventSeq}.
            </p>
          </Glass>
        </div>

        <Glass className="overflow-hidden xl:col-span-4">
          <PanelTitle>Recent queries</PanelTitle>
          <ol className="divide-y divide-white/6">
            {CONSOLE_HISTORY.map((h, i) => (
              <li key={i} className="px-5 py-4">
                <div className="flex items-center justify-between gap-3">
                  <DecisionBadge decision={h.decision} />
                  <span className="font-mono text-[11.5px] text-ink-3">{h.at}</span>
                </div>
                <p className="mt-2 line-clamp-3 font-mono text-[12px] leading-relaxed break-words text-ink-2">{h.fingerprint}</p>
                <p className="mt-1.5 text-[12px] text-ink-3">
                  {h.decision === 'DENIED' ? <span className="text-denied/90">{h.reason}</span> : `${h.rows} rows`}
                </p>
              </li>
            ))}
          </ol>
          <p className="border-t hairline px-5 py-3.5 text-[12px] leading-relaxed text-ink-3">
            Shown as the audit log stores them: every literal value is replaced with <span className="font-mono text-ink-2">?</span>.
          </p>
        </Glass>
      </div>
    </>
  )
}
