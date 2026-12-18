import { useState } from 'react'
import { CheckCircleIcon, LinkIcon, WarningCircleIcon } from '@phosphor-icons/react'
import {
  Button,
  DecisionBadge,
  EmptyState,
  ErrorNote,
  Glass,
  Loading,
  PageHeader,
  PanelTitle,
  Segmented,
  SourceTag,
} from '../components/ui'
import { api, reasonText, type ChainReport, type Decision } from '../lib/api'
import { useLoad, useSession } from '../lib/session'

type Filter = 'ALL' | Decision
const time = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

/** Audit explorer: newest events first, filter by decision, verify the hash chain on the server. */
export function Audit() {
  const { can } = useSession()
  const [filter, setFilter] = useState<Filter>('ALL')
  const events = useLoad(
    `audit:${filter}`,
    () => api.audit(100, filter === 'ALL' ? undefined : filter),
    can('VIEW_AUDIT'),
  )
  const [chain, setChain] = useState<ChainReport | 'busy' | 'error' | null>(null)

  const verify = async () => {
    setChain('busy')
    try {
      setChain(await api.auditVerify())
    } catch {
      setChain('error')
    }
  }

  if (!can('VIEW_AUDIT')) {
    return (
      <Glass className="mt-2">
        <EmptyState
          icon={<LinkIcon size={20} />}
          title="Audit log"
          body="The audit log is visible to auditors and the security admin. Switch employee in the top bar."
        />
      </Glass>
    )
  }

  return (
    <>
      <PageHeader
        kicker="Audit"
        title={
          <>
            Every request, <em>chained</em>.
          </>
        }
        deck="Each event stores who asked, the decision and the rules applied. Queries are stored without literals, so the log never holds a customer value."
        aside={<SourceTag text="Hash-chained, append-only" />}
      />

      <Glass className="mb-6 flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex items-center gap-3 text-[13.5px]">
          {chain === null && (
            <span className="text-ink-2">Recompute every hash from the first event to the last.</span>
          )}
          {chain === 'busy' && <span className="text-ink-2">Verifying the chain…</span>}
          {chain === 'error' && <span className="text-denied">The chain could not be verified.</span>}
          {chain &&
            typeof chain === 'object' &&
            (chain.ok ? (
              <span className="flex items-center gap-2 text-allowed">
                <CheckCircleIcon size={18} weight="fill" /> Chain intact:{' '}
                {chain.checked.toLocaleString('en-IN')} events verified
              </span>
            ) : (
              <span className="flex items-center gap-2 text-denied">
                <WarningCircleIcon size={18} weight="fill" /> Broken at event {chain.first_bad_seq}:{' '}
                {chain.reason}
              </span>
            ))}
        </div>
        <Button onClick={() => void verify()} disabled={chain === 'busy'}>
          <LinkIcon size={16} /> Verify chain
        </Button>
      </Glass>

      <Glass>
        <PanelTitle
          aside={
            <Segmented
              id="decision"
              label="Decision"
              value={filter}
              onChange={setFilter}
              options={(['ALL', 'ALLOWED', 'MASKED', 'DENIED'] as Filter[]).map((v) => ({
                value: v,
                label: v === 'ALL' ? 'All' : v[0] + v.slice(1).toLowerCase(),
              }))}
            />
          }
        >
          Events
        </PanelTitle>
        {events.error ? (
          <ErrorNote code={events.error.error.reason_code} text={reasonText(events.error.error)} />
        ) : events.loading ? (
          <Loading rows={6} />
        ) : !events.data?.length ? (
          <EmptyState
            icon={<LinkIcon size={20} />}
            title="No events"
            body="Nothing matches this filter yet."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-[13px]">
              <thead className="kicker">
                <tr className="border-b hairline">
                  {['#', 'When', 'Who', 'Action', 'Decision', 'Tables', 'Rules / reason'].map((h) => (
                    <th key={h} className="px-5 py-3 font-normal">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-fg/6">
                {events.data.map((e) => (
                  <tr key={e.seq} className="align-top transition-colors hover:bg-fg/3">
                    <td className="tabular px-5 py-3 font-mono text-ink-3">{e.seq}</td>
                    <td className="tabular px-5 py-3 whitespace-nowrap text-ink-2">{time(e.at)}</td>
                    <td className="px-5 py-3">
                      <span className="block text-ink-1">{e.actor_id}</span>
                      <span className="text-[11.5px] text-ink-3">{e.role}</span>
                    </td>
                    <td className="px-5 py-3 font-mono text-[12px] text-ink-2">
                      {e.action.replaceAll('_', ' ')}
                      <span className="block">
                        {e.connection} {e.policy_version && '· v' + e.policy_version}
                      </span>
                      {e.query_fingerprint && (
                        <details className="max-w-72">
                          <summary>Normalized SQL</summary>
                          <code className="whitespace-pre-wrap break-all">{e.query_fingerprint}</code>
                        </details>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <DecisionBadge decision={e.decision} />
                    </td>
                    <td className="px-5 py-3 font-mono text-[12px] text-ink-2">
                      {e.tables.join(', ') || '—'}
                    </td>
                    <td className="px-5 py-3 text-[12px] text-ink-2">
                      {e.deny_reason ? (
                        <span className="text-denied">
                          {e.deny_reason} {e.detail}
                        </span>
                      ) : e.detail ? (
                        e.detail
                      ) : e.rules.length ? (
                        e.rules.map((r) => `${r.column.column}: ${r.action}`).join(' · ')
                      ) : e.row_count != null ? (
                        `${e.row_count} rows`
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Glass>
    </>
  )
}
