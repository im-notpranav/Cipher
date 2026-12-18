import { useState } from 'react'
import { useSession, useLoad } from '../../lib/session'
import { post, label, message, type Sample, classification, decision, techniques } from '../../lib/work'
import { DATA_ROLES, ROLE_NAME } from '../../lib/roles'

export function SampleOutput({ field: f }: { field: Sample }) {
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

export function Scenarios({ fields }: { fields: Sample[] }) {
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
