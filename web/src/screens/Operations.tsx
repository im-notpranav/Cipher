import { useEffect, useState } from 'react'
import { useSession, useLoad } from '../lib/session'
import { call, type MaskingResult } from '../lib/api'
import {
  download,
  post,
  label,
  when,
  message,
  monotonicTime,
  type Workspace,
  type Grant,
  type Ticket,
  type Sample,
} from '../lib/work'
import { DATA_ROLES, ROLE_NAME } from '../lib/roles'
type Props = { work: Workspace; refresh: () => void }
function RequestCard({ g, now, refresh }: { g: Grant; now: number; refresh: () => void }) {
  const { me } = useSession()
  const [secret, show] = useState<{ result: MaskingResult; until: number }>(),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(false)
  const active = g.status === 'active' && g.expires > now
  const seconds = Math.max(0, g.expires - now)
  useEffect(() => {
    const clear = () => show(undefined)
    window.addEventListener('blur', clear)
    document.addEventListener('visibilitychange', clear)
    const timer = secret
      ? window.setTimeout(clear, active ? Math.max(0, secret.until - monotonicTime()) : 0)
      : undefined
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('blur', clear)
      document.removeEventListener('visibilitychange', clear)
    }
  }, [active, secret])
  async function action(name: string, data?: FormData) {
    setBusy(true)
    fail('')
    show(undefined)
    try {
      if (data) {
        const started = monotonicTime()
        const out = await post<{ result: MaskingResult; expires: number; remaining_ms: number }>('reveal', {
          id: g.id,
          password: data.get('password'),
          code: data.get('code') ?? '',
        })
        const until = started + Math.min(30000, out.remaining_ms)
        if (
          out.expires === g.expires &&
          until > monotonicTime() &&
          document.visibilityState === 'visible' &&
          document.hasFocus()
        )
          show({ result: out.result, until })
      } else await post('decide', { id: g.id, action: name })
      refresh()
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <article className="sheet">
      <div className="line">
        <h3>{g.reason}</h3>
        <b>
          {active
            ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' remaining'
            : g.status === 'active'
              ? 'Expired'
              : label(g.status)}
        </b>
      </div>
      <p>
        {g.requester} · {g.fields.split(',').map(label).join(', ')} · Case {g.case_id}
      </p>
      <small>
        {when(g.at)} {g.approver && ' · Reviewed by ' + g.approver}
      </small>
      {me?.role === 'security_admin' && (
        <div className="line">
          {(g.status === 'pending' ? ['approve', 'reject'] : active ? ['revoke'] : []).map((a) => (
            <button key={a} disabled={busy} onClick={() => void action(a)}>
              {a === 'approve' ? 'Approve for 15 minutes' : label(a)}
            </button>
          ))}
        </div>
      )}
      {active &&
        me?.username === g.requester &&
        (secret ? (
          <div className="stack">
            {secret.result.columns.map((c, i) => (
              <strong key={c.name}>
                {label(c.name)} · {secret.result.rows[0]?.[i] ?? 'Unavailable'}
              </strong>
            ))}
            <button onClick={() => show(undefined)}>Hide now</button>
          </div>
        ) : (
          <form
            className="line"
            onSubmit={(e) => {
              e.preventDefault()
              const data = new FormData(e.currentTarget)
              e.currentTarget.reset()
              void action('reveal', data)
            }}
          >
            <input
              type="password"
              name="password"
              aria-label="Confirm password"
              placeholder="Confirm password"
              required
            />
            {!me.demo && (
              <input
                name="code"
                aria-label="Authenticator code"
                pattern="[0-9]{6}"
                required
                placeholder="Authenticator code"
              />
            )}
            <button disabled={busy}>Verify and reveal</button>
          </form>
        ))}
      {error && <p role="alert">{error}</p>}
    </article>
  )
}
const guidance: Record<string, string> = {
  'Failed payment': 'Verify the caller, check the transaction reference and escalate missing settlements.',
  'Card issue': 'Check the masked card and confirm the replacement channel.',
  Dispute: 'Match the transaction date and reference before escalating.',
  Complaint: 'Check previous tickets and record the follow-up.',
  'Identity check': 'Verify the caller using permitted contact details.',
  'KYC review': 'Compare identity documents, check review dates and flag inconsistent values.',
}
function CaseCard({ item, refresh, support }: { item: Ticket; refresh: () => void; support: boolean }) {
  const [error, fail] = useState(''),
    [busy, setBusy] = useState(false)
  async function save(path: string, data: Record<string, unknown>) {
    setBusy(true)
    fail('')
    try {
      await post(path, { id: item.id, ...data })
      refresh()
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <article className="sheet">
      <h3>
        {item.category} · {item.state}
      </h3>
      <small>
        Case {item.id} · {when(item.at)}
      </small>
      <p>{guidance[item.category]}</p>
      <details>
        <summary>Case history ({item.history.length})</summary>
        {item.history.map((h, i) => (
          <p key={i}>
            {when(h.at)} · {h.note}
          </p>
        ))}
      </details>
      {item.state !== 'Resolved' && (
        <>
          <form
            className="line"
            onSubmit={(e) => {
              e.preventDefault()
              void save('note', { note: new FormData(e.currentTarget).get('note') })
            }}
          >
            <select name="note" aria-label="Internal case note">
              {[
                'Evidence checked',
                'Caller verified',
                'Discrepancy found',
                'Follow-up needed',
                'Escalated',
                'Resolved',
              ].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <button disabled={busy}>Record note</button>
          </form>
          {support && (
            <details>
              <summary>Request temporary access</summary>
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  const f = new FormData(e.currentTarget)
                  void save('request', { fields: f.getAll('fields'), reason: f.get('reason') })
                }}
              >
                <p>Choose only the fields needed for this case. An independent administrator must approve.</p>
                <div className="line">
                  {['emailid', 'mob_no'].map((f) => (
                    <label key={f}>
                      <input type="checkbox" name="fields" value={f} /> {label(f)}
                    </label>
                  ))}
                </div>
                <select name="reason" aria-label="Business reason" required>
                  <option value="">Select a business reason</option>
                  {['Verify callback', 'Confirm delivery', 'Resolve dispute'].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
                <button disabled={busy} className="primary">
                  Send request
                </button>
              </form>
            </details>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  )
}
export function Cases({ work, refresh }: Props) {
  const { me } = useSession()
  const [now, tick] = useState(work.now)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(() => tick(work.now + Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [work])
  const manager = me?.role === 'security_admin' || me?.role === 'auditor'
  return (
    <div className="work stack">
      <h1>{manager ? 'Access reviews' : 'Cases and access'}</h1>
      <p>Requests last up to 15 minutes. Closing the case ends access.</p>
      <div className={manager ? 'stack' : 'duo'}>
        {!manager && (
          <div className="stack">
            <h2>My cases</h2>
            {!work.cases.length && <a href="#/desk">Find a customer to start a case</a>}
            {work.cases.map((c) => (
              <CaseCard key={c.id} item={c} refresh={refresh} support={me?.role === 'support'} />
            ))}
          </div>
        )}
        <div className="stack">
          <h2>Requests</h2>
          {!work.grants.length && <p>No requests yet.</p>}
          {work.grants.map((g) => (
            <RequestCard key={g.id} g={g} now={Math.max(now, work.now)} refresh={refresh} />
          ))}
        </div>
      </div>
    </div>
  )
}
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
export function Learn() {
  const { me } = useSession()
  const canCompare = me?.role === 'security_admin' || me?.role === 'auditor'
  const [target, set] = useState(canCompare ? 'support' : (me?.role ?? 'support')),
    [step, go] = useState(0),
    [playing, play] = useState(false)
  const preview = useLoad(target, () => post<Sample[]>('simulate', { target }))
  const stages = [
    'Check session',
    'Classify fields',
    'Apply role policy',
    'Mask on server',
    'Record the decision',
  ]
  useEffect(() => {
    if (!playing) return
    const id = setTimeout(() => {
      if (step === 4) play(false)
      else go(step + 1)
    }, 1550)
    return () => clearTimeout(id)
  }, [playing, step])
  return (
    <div className="work stack">
      <h1>Inside a protected search</h1>
      <p>Fictional data only. Switching the example role leaves your permissions unchanged.</p>
      <div className="line">
        {DATA_ROLES.filter((r) => canCompare || r === me?.role).map((r) => (
          <button key={r} aria-pressed={target === r} onClick={() => set(r)}>
            {ROLE_NAME[r]}
          </button>
        ))}
      </div>
      <div className="duo">
        <div className="sheet">
          <h2>Field simulator</h2>
          {preview.error ? (
            <p>Preview unavailable.</p>
          ) : preview.loading ? (
            <p>Checking rules…</p>
          ) : preview.data?.length ? (
            preview.data.map((r) => (
              <div key={r.name} className="pair">
                <span>
                  {label(r.name)}
                  <small>{r.example}</small>
                </span>
                <strong>{r.value ?? 'Withheld'}</strong>
                <small>{r.action}</small>
              </div>
            ))
          ) : (
            <p>Ask the administrator to scan Saffron first.</p>
          )}
        </div>
        <div className="sheet">
          <h2>{stages[step]}</h2>
          <p aria-live="polite">
            {
              [
                'Cipher reads the role from the signed-in session.',
                'Discovery supplies the reviewed field labels. Unknown fields stay blocked unless an explicit rule applies.',
                'A column rule takes priority, then a type rule, then the strictest applicable label.',
                'The gateway rewrites the query. Protected values are masked before delivery.',
                'Cipher records a safe decision. Audit failure blocks delivery.',
              ][step]
            }
          </p>
          {stages.map((s, i) => (
            <button
              key={s}
              aria-pressed={step === i}
              onClick={() => {
                play(false)
                go(i)
              }}
            >
              {i + 1}. {s}
            </button>
          ))}
          <button
            className="primary"
            onClick={() => {
              if (step === 4) go(0)
              play(!playing)
            }}
          >
            {playing ? 'Pause' : step === 4 ? 'Replay' : 'Play'}
          </button>
        </div>
      </div>
    </div>
  )
}
