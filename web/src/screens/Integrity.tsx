import { useState } from 'react'
import {
  ArrowsClockwiseIcon,
  CheckCircleIcon,
  FingerprintIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import {
  Button,
  EmptyState,
  ErrorNote,
  Glass,
  Loading,
  PageHeader,
  PanelTitle,
  SourceTag,
} from '../components/ui'
import { api, ApiFailure, reasonText, type IntegrityReport } from '../lib/api'
import { ENGINE_NAME } from '../lib/roles'
import { useLoad, useSession } from '../lib/session'

const KIND: Record<string, string> = {
  missing: 'table missing',
  added: 'table added',
  row_count: 'row count changed',
  schema: 'schema changed',
  content: 'content changed',
}

/** Before/after fingerprints per source, and whether SQLite and PostgreSQL hold the same data. */
export function Integrity() {
  const { can } = useSession()
  const loaded = useLoad('integrity', api.integrity, can('VIEW_INTEGRITY'))
  const [fresh, setFresh] = useState<IntegrityReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const report = fresh ?? loaded.data
  const history = useLoad('integrity-history', () => api.audit(200), can('VIEW_AUDIT'))
  const last = history.data?.find((e) => e.action === 'INTEGRITY_CHECK')

  const check = async () => {
    setBusy(true)
    setFailed(null)
    try {
      setFresh(await api.integrityCheck())
      history.reload()
    } catch (e) {
      setFailed(e instanceof ApiFailure ? reasonText(e.error) : 'Check failed.')
    } finally {
      setBusy(false)
    }
  }

  if (!can('VIEW_INTEGRITY')) {
    return (
      <Glass className="mt-2">
        <EmptyState
          icon={<FingerprintIcon size={20} />}
          title="Integrity"
          body="Fingerprints are visible to auditors and the security admin. Switch employee in the top bar."
        />
      </Glass>
    )
  }

  return (
    <>
      <PageHeader
        kicker="Integrity"
        title={
          <>
            Source <em>integrity</em>
          </>
        }
        deck="Per table: a schema hash, the row count and an order-independent content hash. Identical data on two engines gives the same digest."
        aside={
          <Button onClick={() => void check()} disabled={busy}>
            <ArrowsClockwiseIcon size={16} className={busy ? 'animate-spin' : ''} /> Check now
          </Button>
        }
      />
      {failed && (
        <Glass className="mb-6">
          <ErrorNote code="INTEGRITY" text={failed} />
        </Glass>
      )}
      {failed ? (
        <p role="alert" className="text-denied">
          Check failed. Previous verification is stale.
        </p>
      ) : loaded.error && !fresh ? (
        <Glass>
          <ErrorNote code={loaded.error.error.reason_code} text={reasonText(loaded.error.error)} />
        </Glass>
      ) : !report ? (
        <Glass>
          <Loading rows={4} />
        </Glass>
      ) : (
        <>
          <Glass className="mb-6 flex flex-wrap items-center gap-x-8 gap-y-3 px-5 py-4 text-[13.5px]">
            {last && <span>Last successful check · {new Date(last.at).toLocaleString('en-IN')}</span>}
            {report.baseline_at && report.connections.length > 0 && (
              <Verdict
                ok={report.connections.every((c) => c.tables.length === 0)}
                yes="Unchanged since the baseline"
                no="Differs from the baseline"
              />
            )}
            {report.connections.length > 1 && (
              <Verdict ok={report.cross_engine_match} yes="SQLite and PostgreSQL match" no="Engines differ" />
            )}
            <SourceTag
              text={
                report.baseline_at
                  ? `Baseline ${new Date(report.baseline_at).toLocaleString('en-IN')}`
                  : 'No baseline yet: run cipher integrity --baseline'
              }
            />
          </Glass>
          {report.connections.length === 0 && (
            <Glass>
              <EmptyState
                icon={<FingerprintIcon size={20} />}
                title="No fingerprints yet"
                body="Press Check now to fingerprint every source table."
              />
            </Glass>
          )}
          <div className="grid gap-6 lg:grid-cols-2">
            {report.connections.map((c) => (
              <Glass key={c.id}>
                <PanelTitle aside={<span className="font-mono text-[11.5px] text-ink-3">{c.id}</span>}>
                  {ENGINE_NAME[c.engine] ?? c.engine}
                </PanelTitle>
                <div className="px-5 py-4">
                  <p className="kicker">Digest</p>
                  <p className="mt-1 font-mono text-[12.5px] break-all text-ink-1">{c.digest}</p>
                  {c.row_counts && (
                    <details className="mt-4">
                      <summary>
                        Rows by table ·{' '}
                        {Object.values(c.row_counts)
                          .reduce((a, b) => a + b, 0)
                          .toLocaleString('en-IN')}
                      </summary>
                      {Object.entries(c.row_counts).map(([name, n]) => (
                        <p className="flex justify-between py-1 text-sm" key={name}>
                          {name}
                          <span>{n.toLocaleString('en-IN')}</span>
                        </p>
                      ))}
                    </details>
                  )}
                  <p className="kicker mt-5">Differences</p>
                  {!report.baseline_at ? (
                    <p className="text-review">Baseline required</p>
                  ) : c.tables.length === 0 ? (
                    <p className="mt-1 text-[13px] text-allowed">
                      None. Every table matches its fingerprint.
                    </p>
                  ) : (
                    <ul className="mt-1 space-y-1 text-[13px]">
                      {c.tables.map((t) => (
                        <li key={t.table + t.kind}>
                          <span className="font-mono text-ink-1">{t.table}</span>{' '}
                          <span className="text-denied">{KIND[t.kind] ?? t.kind}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </Glass>
            ))}
          </div>
        </>
      )}
    </>
  )
}

function Verdict({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return ok ? (
    <span className="flex items-center gap-2 text-allowed">
      <CheckCircleIcon size={18} weight="fill" />
      {yes}
    </span>
  ) : (
    <span className="flex items-center gap-2 text-denied">
      <WarningCircleIcon size={18} weight="fill" />
      {no}
    </span>
  )
}
