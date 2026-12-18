import { useState } from 'react'
import { useSession, useLoad } from '../../lib/session'
import { call } from '../../lib/api'
import { download, post, label, message, type Workspace } from '../../lib/work'
import { DATA_ROLES, ROLE_NAME } from '../../lib/roles'
import { type Props } from './shared'

export function Activity({ work, refresh, adminPage }: Props & { adminPage: boolean }) {
  const { me } = useSession()
  const [filter, set] = useState(''),
    [error, fail] = useState('')
  const admin = me?.role === 'security_admin'
  const drift = useLoad('drift', () => call<Record<string, string[]>>('/work/drift'), admin)
  async function manage(path: string, body: unknown, question: string) {
    if (!window.confirm(question)) return
    fail('')
    try {
      await post(path, body)
      refresh()
    } catch (e) {
      fail(message(e))
    }
  }
  if (adminPage && admin)
    return (
      <div className="work stack">
        <section className="sheet">
          <h2>Employee permissions</h2>
          {error && <p role="alert">{error}</p>}
          {work.employees.map((u) => (
            <details key={u.username}>
              <summary>
                {u.display_name} · {u.suspended ? 'Suspended' : label(u.role)}
              </summary>
              {u.role !== 'security_admin' && (
                <div className="line">
                  <select
                    aria-label={'Role for ' + u.display_name}
                    value={u.role}
                    onChange={(e) =>
                      void manage(
                        'assignment',
                        { username: u.username, target: e.target.value },
                        'Assign ' +
                          label(e.target.value) +
                          ' to ' +
                          u.display_name +
                          '? Current sessions and grants will end.',
                      )
                    }
                  >
                    {DATA_ROLES.map((r) => (
                      <option value={r} key={r}>
                        {ROLE_NAME[r]}
                      </option>
                    ))}
                  </select>
                  {(u.suspended ? ['restore'] : [u.technical ? 'remove' : 'grant', 'suspend']).map((a) => (
                    <button
                      key={a}
                      onClick={() =>
                        void manage(
                          'employee',
                          { username: u.username, action: a },
                          label(a) +
                            ' ' +
                            (['grant', 'remove'].includes(a) ? 'SQL permission for ' : '') +
                            u.display_name +
                            '?',
                        )
                      }
                    >
                      {label(a)}
                      {['grant', 'remove'].includes(a) ? ' SQL access' : ''}
                    </button>
                  ))}
                </div>
              )}
            </details>
          ))}
        </section>
      </div>
    )
  const events = work.events.filter((e) =>
    [e.actor, e.action, e.detail, e.decision, String(e.seq)]
      .join(' ')
      .toLowerCase()
      .includes(filter.toLowerCase()),
  )
  const alerts = [...new Set(work.events.map((e) => e.actor))].flatMap((actor) => {
    const recent = work.events.filter((e) => e.actor === actor && Date.parse(e.at) > (work.now - 600) * 1000)
    return [
      recent.filter((e) => e.decision === 'DENIED').length >= work.thresholds.denials
        ? 'Repeated denials'
        : null,
      recent.filter((e) => e.action === 'ACCESS_REQUEST').length >= work.thresholds.requests
        ? 'Repeated access requests'
        : null,
      recent.filter((e) => e.action === 'QUERY').length >= work.thresholds.queries
        ? 'High query volume'
        : null,
    ]
      .filter(Boolean)
      .map((x) => actor + ' · ' + x)
  })
  return (
    <div className="work stack">
      <h1>Privacy timeline</h1>
      <p>
        Latest 100 events · Alerts use a rolling ten-minute window within these events. Limits ·{' '}
        {work.thresholds.denials} denials, {work.thresholds.requests} requests or {work.thresholds.queries}{' '}
        queries.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="duo">
        <section className="sheet">
          <h2>Investigate activity</h2>
          {alerts.map((a) => (
            <button key={a} onClick={() => set(a.split(' ·')[0])}>
              {a}
            </button>
          ))}
          {!alerts.length && <p>No alert thresholds reached.</p>}
          <div className="line">
            <input
              placeholder="Employee, event or decision"
              aria-label="Filter timeline"
              value={filter}
              onChange={(e) => set(e.target.value)}
            />
            <button
              onClick={async () => {
                fail('')
                try {
                  const rows = await post<Workspace['events']>('evidence', {})
                  download(
                    'cipher-evidence',
                    rows.filter((row) => events.some((e) => e.seq === row.seq)),
                  )
                  refresh()
                } catch (e) {
                  fail(message(e))
                }
              }}
            >
              Export evidence
            </button>
          </div>
          {events.map((e) => (
            <details key={e.seq}>
              <summary>
                #{e.seq} · {e.actor} · {label(e.action.toLowerCase())} · {e.decision}
              </summary>
              <p>
                {new Date(e.at).toLocaleString()} · {e.detail ?? 'No additional details'}
              </p>
              <p>
                {e.version && 'Policy v' + e.version + ' · '}
                {e.rules.map(label).join(' / ')}
              </p>
            </details>
          ))}
        </section>
        <div className="stack">
          <section className="sheet">
            <h2>Local search</h2>
            <p>
              {work.model === 'rules'
                ? 'Rules only'
                : 'Rules + ' + work.model + ' intent classifier · ' + (work.loaded ? 'Loaded' : 'On demand')}
            </p>
            <p>Requests stay on this server.</p>
          </section>
          {admin && (
            <>
              <section className="sheet">
                <h2>Source connections</h2>
                {work.sources.map((s) => (
                  <div className="pair" key={s.id}>
                    <span>
                      {s.id} · {s.paused ? 'Paused' : 'Read-only'}
                    </span>
                    <button
                      onClick={() =>
                        void manage(
                          'connection',
                          { connection: s.id, paused: !s.paused },
                          s.paused
                            ? 'Resume employee queries?'
                            : 'Pause employee queries and revoke associated approvals?',
                        )
                      }
                    >
                      {s.paused ? 'Resume' : 'Pause reads'}
                    </button>
                  </div>
                ))}
                <h2>Schema changes</h2>
                {drift.error ? (
                  <p>Check unavailable</p>
                ) : (
                  Object.entries(drift.data ?? {}).map(([k, v]) => (
                    <p key={k}>
                      {label(k)} · {v.length} {v.join(', ')}
                    </p>
                  ))
                )}
                <a href="#/discovery">Review classifications</a>
              </section>
              <a href="#/employees">Employee permissions</a>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
