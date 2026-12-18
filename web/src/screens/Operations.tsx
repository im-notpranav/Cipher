import { useEffect, useRef, useState } from 'react'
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
  classification,
  decision,
  techniques,
  guidance,
  NEW_CASE_KEY,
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
        <b>{active ? clock(seconds) + ' remaining' : g.status === 'active' ? 'Expired' : label(g.status)}</b>
      </div>
      <p>
        {g.requester} · {g.fields.split(',').map(label).join(', ')} · Case {g.case_id}
      </p>
      <small>
        {when(g.at)} {g.approver && ' · Reviewed by ' + g.approver}
      </small>
      <RequestSteps g={g} active={active} />
      {g.status === 'pending' && me?.username === g.requester && (
        <small>Waiting for an independent security admin. This page updates when they decide.</small>
      )}
      {active && me?.username === g.requester && !secret && (
        <small>
          Confirm it is you to see the values. They hide after 30 seconds, or as soon as you leave this tab.
        </small>
      )}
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
const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
const NOTES = [
  'Evidence checked',
  'Caller verified',
  'Discrepancy found',
  'Follow-up needed',
  'Escalated',
  'Resolved',
]
const REASONS = ['Verify callback', 'Confirm delivery', 'Resolve dispute']
/** Where a request is in its life: asked, reviewed by an administrator, then the access window. */
function RequestSteps({ g, active }: { g: Grant; active: boolean }) {
  const reviewed = g.status !== 'pending'
  const rejected = g.status === 'rejected'
  const steps: [string, 'done' | 'current' | 'stopped' | 'todo'][] = [
    ['Requested', 'done'],
    [
      rejected ? 'Rejected' : reviewed ? 'Approved' : 'Awaiting approval',
      rejected ? 'stopped' : reviewed ? 'done' : 'current',
    ],
    [
      active ? 'Access open' : reviewed && !rejected ? 'Access ended' : 'Access window',
      active ? 'current' : reviewed && !rejected ? 'done' : 'todo',
    ],
  ]
  return (
    <ol className="steps" aria-label="Request progress">
      {steps.map(([name, state]) => (
        <li key={name} data-state={state}>
          {name}
          <span className="sr-only"> ({state})</span>
        </li>
      ))}
    </ol>
  )
}
function CaseCard({
  item,
  refresh,
  support,
  grants,
  now,
  fresh,
}: {
  item: Ticket
  refresh: () => void
  support: boolean
  grants: Grant[]
  now: number
  fresh: boolean
}) {
  const [error, fail] = useState(''),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState(NOTES[0]),
    [picked, setPicked] = useState<string[]>([]),
    [reason, setReason] = useState(''),
    [sent, setSent] = useState('')
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (fresh) card.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [fresh])
  const latest = grants[0]
  const live = latest?.status === 'active' && latest.expires > now
  const open = latest?.status === 'pending' || live
  async function save(path: string, data: Record<string, unknown>, done?: string) {
    setBusy(true)
    fail('')
    setSent('')
    try {
      await post(path, { id: item.id, ...data })
      if (done) setSent(done)
      refresh()
      return true
    } catch (e) {
      fail(message(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  return (
    <article className={fresh ? 'sheet fresh' : 'sheet'} ref={card}>
      {fresh && (
        <p className="case-next" role="status">
          <b>Case opened</b> · Record what you checked as you go
          {support ? ', or request temporary access below.' : '.'}
        </p>
      )}
      <div className="line">
        <h3 className="flex-1">{item.category}</h3>
        <span className="mask-tag">{item.state}</span>
      </div>
      <small>
        Case {item.id} · {when(item.at)}
      </small>
      <p>{guidance[item.category]}</p>
      {latest && (
        <div className="stack case-request">
          <small>
            Access request · {latest.fields.split(',').map(label).join(', ')} · {latest.reason}
          </small>
          <RequestSteps g={latest} active={live} />
          <small aria-live="polite">
            {latest.status === 'pending'
              ? 'Waiting for a security admin to review. You can keep working on the case.'
              : live
                ? `Approved · ${clock(latest.expires - now)} left. Reveal it under Requests.`
                : latest.status === 'rejected'
                  ? 'The last request was rejected. You can send a new one with a different reason.'
                  : 'The access window has ended.'}
          </small>
        </div>
      )}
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
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void save('note', { note }, note === 'Resolved' ? '' : `Note recorded · ${note}`)
            }}
          >
            <div className="line">
              <select
                name="note"
                aria-label="Internal case note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              >
                {NOTES.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <button disabled={busy} className={note === 'Resolved' ? 'primary' : undefined}>
                {note === 'Resolved' ? 'Resolve case' : 'Record note'}
              </button>
            </div>
            {note === 'Resolved' && (
              <small>Resolving closes the case and ends any temporary access at once.</small>
            )}
          </form>
          {support && !open && (
            <details open={fresh || undefined}>
              <summary>Request temporary access</summary>
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  void save(
                    'request',
                    { fields: picked, reason },
                    'Request sent. A security admin will review it.',
                  ).then((ok) => {
                    if (!ok) return
                    setPicked([])
                    setReason('')
                  })
                }}
              >
                <p>Choose only the fields needed for this case. An independent administrator must approve.</p>
                <div className="line" role="group" aria-label="Fields to request">
                  {['emailid', 'mob_no'].map((f) => (
                    <button
                      type="button"
                      key={f}
                      aria-pressed={picked.includes(f)}
                      onClick={() => setPicked((p) => (p.includes(f) ? p.filter((x) => x !== f) : [...p, f]))}
                    >
                      {label(f)}
                    </button>
                  ))}
                </div>
                <select
                  name="reason"
                  aria-label="Business reason"
                  required
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                >
                  <option value="">Select a business reason</option>
                  {REASONS.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
                <p className="case-next" aria-live="polite">
                  {picked.length && reason
                    ? `You are asking for ${picked.map(label).join(' and ')} to ${reason.toLowerCase()}. If approved, you can reveal it during a 15-minute window by confirming your password.`
                    : picked.length
                      ? 'Now choose a business reason.'
                      : 'Pick at least one field.'}
                </p>
                <button disabled={busy || !picked.length || !reason} className="primary">
                  {busy ? 'Sending…' : 'Send request'}
                </button>
              </form>
            </details>
          )}
        </>
      )}
      {sent && <small role="status">{sent}</small>}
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
  const [fresh] = useState(() => sessionStorage.getItem(NEW_CASE_KEY))
  useEffect(() => sessionStorage.removeItem(NEW_CASE_KEY), [])
  const manager = me?.role === 'security_admin' || me?.role === 'auditor'
  const pending = work.grants.filter((g) => g.status === 'pending').length
  const clockNow = Math.max(now, work.now)
  return (
    <div className="work stack">
      <h1>{manager ? 'Access reviews' : 'Cases and access'}</h1>
      <p>
        {manager
          ? pending
            ? `${pending} ${pending === 1 ? 'request is' : 'requests are'} waiting for your review. Approval opens access for 15 minutes.`
            : 'Nothing is waiting for review. Approval opens access for 15 minutes.'
          : 'Open a case from the workspace, record what you check, and request temporary access only when the case needs it. Resolving the case ends access.'}
      </p>
      <div className={manager ? 'stack' : 'duo'}>
        {!manager && (
          <div className="stack">
            <h2>My cases</h2>
            {!work.cases.length && (
              <section className="sheet">
                <p>No cases yet. Search for a customer in the workspace, then choose a case type.</p>
                <a href="#/desk">Go to the workspace</a>
              </section>
            )}
            {work.cases.map((c) => (
              <CaseCard
                key={c.id}
                item={c}
                refresh={refresh}
                support={me?.role === 'support'}
                grants={work.grants.filter((g) => g.case_id === c.id)}
                now={clockNow}
                fresh={c.id === fresh}
              />
            ))}
          </div>
        )}
        <div className="stack">
          <h2>Requests{pending > 0 && <span className="mask-tag ml-2">{pending} pending</span>}</h2>
          {!work.grants.length && (
            <p>{manager ? 'No requests yet.' : 'No requests yet. Ask for access from inside a case.'}</p>
          )}
          {work.grants.map((g) => (
            <RequestCard key={g.id} g={g} now={clockNow} refresh={refresh} />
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
function SampleOutput({ field: f }: { field: Sample }) {
  if (f.value == null) return <strong>{f.action === 'AGGREGATE_ONLY' ? 'Groups only' : 'Withheld'}</strong>
  if (f.action !== 'PARTIAL') return <strong>{String(f.value)}</strong>
  const value = String(f.value)
  const start = f.show_first || 0,
    end = value.length - (f.show_last || 0)
  const input = String(f.example)
  const short =
    value.slice(0, start) !== input.slice(0, start) || value.slice(end) !== input.slice(end) || end <= start
  return (
    <strong>
      {short ? (
        <mark>{value}</mark>
      ) : (
        <>
          {value.slice(0, start)}
          <mark>{value.slice(start, end)}</mark>
          {value.slice(end)}
        </>
      )}
    </strong>
  )
}

function Scenarios({ fields }: { fields: Sample[] }) {
  const [size, change] = useState(1)
  const balance = fields.find((f) => f.name === 'curr_bal')
  const limit = balance?.min_group
  return (
    <section className="sheet decisions">
      <h2>When is a result withheld?</h2>
      <p>
        Explore hypothetical requests under this policy. These examples do not run searches or interrupt
        auditing.
      </p>
      {balance && (
        <details>
          <summary>Request one customer’s balance</summary>
          <p>
            {techniques[balance.action][0]} · {decision(balance)}
          </p>
          {limit != null && (
            <div className="stack">
              <label>
                Group size · {size} rows
                <input
                  type="range"
                  min={1}
                  max={limit + 2}
                  value={size}
                  onChange={(e) => change(Number(e.target.value))}
                />
              </label>
              <p role="status">
                {size < limit
                  ? 'Suppressed. The minimum is ' + limit + ' rows.'
                  : 'Minimum of ' + limit + ' met. Other query checks still apply.'}
              </p>
            </div>
          )}
        </details>
      )}
      <details>
        <summary>Request an unclassified field without an override</summary>
        <p>
          {techniques[fields[0].unreviewed_action][0]} · An unknown field uses this role’s unreviewed rule
          until a reviewer classifies it or sets a specific rule.
        </p>
      </details>
      <details>
        <summary>What if the audit write fails?</summary>
        <p>
          Delivery stops for every role. Even a permitted result must have an audit record before Cipher can
          return it.
        </p>
      </details>
    </section>
  )
}

export function Learn() {
  const { me } = useSession()
  const canCompare = me?.role === 'security_admin' || me?.role === 'auditor'
  const [target, set] = useState(canCompare ? 'support' : (me?.role ?? 'support'))
  const [name, select] = useState('mob_no')
  const [compare, toggle] = useState(false)
  const preview = useLoad(compare ? 'all' : target, async () => {
    const roles = compare && canCompare ? DATA_ROLES : [target]
    return Promise.all(
      roles.map(async (role) => ({ role, fields: await post<Sample[]>('simulate', { target: role }) })),
    )
  })
  const fields = preview.data?.find((group) => group.role === target)?.fields ?? []
  const f = fields.find((field) => field.name === name) ?? fields[0]
  const steps = f
    ? [
        ['Classification', classification(f)],
        ['Role', ROLE_NAME[target] + ' · Policy v' + f.policy_version],
        ['Matching rule', f.rule_source + ' · ' + techniques[f.action][0]],
        ['Server output', decision(f) + (f.min_group ? ' Minimum group size: ' + f.min_group + '.' : '')],
        ['Audit', 'Preview recorded as event #' + f.audit_seq + '.'],
      ]
    : []
  return (
    <div className="work stack lab">
      <div>
        <h1>Masking Playground</h1>
        <p>See how the current policy handles fictional data. No customer records are read.</p>
      </div>
      <div className="line">
        {canCompare ? (
          DATA_ROLES.map((role) => (
            <button key={role} aria-pressed={role === target} onClick={() => set(role)}>
              {ROLE_NAME[role]}
            </button>
          ))
        ) : (
          <b>{ROLE_NAME[target]}</b>
        )}
        {canCompare && (
          <button aria-pressed={compare} onClick={() => toggle(!compare)}>
            Compare roles
          </button>
        )}
        <button onClick={preview.reload} disabled={preview.loading}>
          Refresh policy
        </button>
      </div>
      {preview.loading ? (
        <p role="status">Checking policies…</p>
      ) : preview.error ? (
        <p role="alert">{message(preview.error)} Refresh policy to retry.</p>
      ) : !f ? (
        <p>Ask an administrator to scan Saffron before previewing fields.</p>
      ) : (
        <>
          <div className="duo">
            <section className="sheet">
              <div>
                <h2>Field simulator</h2>
                <p>Select a field to see why its value changes.</p>
              </div>
              <div className="sample-grid">
                <small>Fictional input</small>
                <small>Policy v{f.policy_version}</small>
                <small>Protected output</small>
              </div>
              {fields.map((field) => (
                <button
                  key={field.name}
                  className="sample-grid"
                  aria-pressed={field.name === f.name}
                  onClick={() => select(field.name)}
                >
                  <span>
                    {label(field.name)}
                    <small>{String(field.example)}</small>
                  </span>
                  <span className="mask-tag">{techniques[field.action][0]}</span>
                  <SampleOutput field={field} />
                  {field.name === f.name && (
                    <small className="inline-decision">
                      {f.rule_source} · Policy v{f.policy_version}. {decision(f)}
                    </small>
                  )}
                </button>
              ))}
            </section>
            <section className="sheet" aria-live="polite">
              <h2>{label(f.name)} · Decision path</h2>
              <ol className="trace">
                {steps.map(([title, body], i) => (
                  <li key={title}>
                    <span>{i + 1}</span>
                    <div>
                      <b>{title}</b>
                      <p>{body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>
          {compare && canCompare && (
            <section className="sheet">
              <h2>{label(f.name)} across roles</h2>
              <p>Same fictional input · {String(f.example)}. Your own permissions stay unchanged.</p>
              {preview.data?.map((group) => {
                const field = group.fields.find((field) => field.name === f.name)
                return (
                  <div className="pair" key={group.role}>
                    <b>{ROLE_NAME[group.role]}</b>
                    {field ? (
                      <>
                        <span>
                          {techniques[field.action][0]} · v{field.policy_version}
                        </span>
                        <SampleOutput field={field} />
                      </>
                    ) : (
                      <span>Unavailable</span>
                    )}
                  </div>
                )
              })}
            </section>
          )}
          <div className="duo">
            <Scenarios key={f.audit_seq} fields={fields} />
            <section className="sheet decisions">
              <h2>Masking techniques</h2>
              {Object.values(techniques).map(([title, body]) => (
                <details key={title} name="technique">
                  <summary>{title}</summary>
                  <p>{body}</p>
                  <small>
                    {fields
                      .filter((field) => techniques[field.action][0] === title)
                      .map((field) => label(field.name))
                      .join(' · ') || 'No matching field in this preview'}
                  </small>
                </details>
              ))}
            </section>
          </div>
        </>
      )}
    </div>
  )
}
