import { useEffect, useRef, useState } from 'react'
import { useSession } from '../../lib/session'
import { type MaskingResult } from '../../lib/api'
import {
  post,
  label,
  when,
  message,
  monotonicTime,
  type Grant,
  type Ticket,
  guidance,
  NEW_CASE_KEY,
} from '../../lib/work'
import { type Props } from './shared'

export function RequestCard({ g, now, refresh }: { g: Grant; now: number; refresh: () => void }) {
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
export function RequestSteps({ g, active }: { g: Grant; active: boolean }) {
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

export function CaseCard({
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
