import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ArrowCounterClockwiseIcon,
  FloppyDiskIcon,
  LockSimpleIcon,
  PlusIcon,
  ShieldCheckIcon,
  XIcon,
} from '@phosphor-icons/react'
import { Impact } from '../components/Impact'
import { post, message } from '../lib/work'
import { call } from '../lib/api'
import { MaskedValue } from '../components/MaskedValue'
import {
  ActionTag,
  Button,
  EmptyState,
  ErrorNote,
  FIELD,
  Glass,
  Loading,
  PageHeader,
  PanelTitle,
  Segmented,
  SourceTag,
  Toggle,
} from '../components/ui'
import {
  api,
  ApiFailure,
  PII_TYPES,
  reasonText,
  type Cell,
  type Connection,
  type Label,
  type MaskAction,
  type MaskRule,
  type PolicyDraft,
  type ResultColumn,
  type RoleId,
  type RolePolicy,
} from '../lib/api'
import { cx } from '../lib/cx'
import { ACTION_TEXT, DATA_ROLES, detail, ROLE_NAME, ruleDetail, typeName } from '../lib/roles'
import { useLoad, useSession } from '../lib/session'

const ACTIONS: MaskAction[] = ['FULL', 'SCRUB', 'PARTIAL', 'AGGREGATE_ONLY', 'HASH', 'REDACT', 'DENY']
const LABELS: Label[] = ['PII_HIGH', 'FINANCIAL_CONFIDENTIAL']
const LABEL_NAME: Record<Label, string> = { PII_HIGH: 'PII high', FINANCIAL_CONFIDENTIAL: 'Financial' }
const asFailure = (e: unknown) =>
  e instanceof ApiFailure ? e : new ApiFailure(0, { reason_code: 'ENGINE_ERROR', message: '' })

/** JSON with sorted keys, so two equal policies always compare equal. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v)
}

const strip = ({ version: _version, ...rest }: RolePolicy): PolicyDraft => ({
  ...rest,
  allowed_tables: [...rest.allowed_tables].sort(),
})

const withAction = (prev: MaskRule | undefined, action: MaskAction): MaskRule => ({
  action,
  show_first: action === 'PARTIAL' ? (prev?.action === 'PARTIAL' ? prev.show_first : 0) : 0,
  show_last: action === 'PARTIAL' ? (prev?.action === 'PARTIAL' ? prev.show_last : 4) : 0,
  mask_char: prev?.mask_char ?? 'X',
  min_group: prev?.min_group ?? 5,
})

const ruleValid = (r: MaskRule) => r.action !== 'PARTIAL' || r.show_first + r.show_last > 0

function draftValid(d: PolicyDraft) {
  return [
    ...Object.values(d.column_rules),
    ...Object.values(d.pii_type_rules),
    ...Object.values(d.sensitivity_rules),
    d.unlabelled_rule,
  ].every((r) => !r || ruleValid(r))
}

const omit = <T,>(m: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(m).filter(([k]) => k !== key))

export function Policies({ connection }: { connection?: Connection }) {
  const { can, me, signOut, expire } = useSession()
  const editor = can('EDIT_POLICIES')
  const allowed = editor || can('VIEW_AUDIT')
  const policies = useLoad('policies', api.policies, allowed)
  const discovery = useLoad(
    `discovery:${connection?.id}`,
    () => api.discovery(connection!.id),
    editor && !!connection,
  )

  const [role, setRole] = useState<RoleId>('support')
  const [drafts, setDrafts] = useState<Record<string, PolicyDraft>>({})
  const [saved, setSaved] = useState<Record<string, RolePolicy>>({})
  const [save, setSave] = useState<{ busy: boolean; error?: ApiFailure; done?: string }>({ busy: false })

  const storedOf = (r: string) => saved[r] ?? policies.data?.find((p) => p.role === r)
  const stored = storedOf(role)
  const draftOf = (r: string): PolicyDraft | undefined => drafts[r] ?? (storedOf(r) && strip(storedOf(r)!))
  const draft = draftOf(role)
  const isDirty = (r: string) =>
    !!drafts[r] && !!storedOf(r) && stable(drafts[r]) !== stable(strip(storedOf(r)!))
  const dirty = isDirty(role)

  const update = (fn: (d: PolicyDraft) => PolicyDraft) => {
    setSave({ busy: false })
    setDrafts((ds) => ({ ...ds, [role]: fn(ds[role] ?? strip(stored!)) }))
  }

  const versions = useLoad(
    `versions:${role}:${stored?.version}`,
    () => api.policyVersions(role),
    allowed && !!stored,
  )

  const columnKeys = useMemo(
    () => (discovery.data?.columns ?? []).map((c) => `${c.column.table}.${c.column.column}`),
    [discovery.data],
  )
  const tables = useMemo(() => {
    const set = new Set<string>()
    for (const k of columnKeys) set.add(k.split('.')[0])
    for (const p of policies.data ?? []) for (const t of p.allowed_tables) set.add(t)
    return [...set].sort()
  }, [columnKeys, policies.data])

  const [simulation, simulate] = useState<{
    id: string
    changes: React.ComponentProps<typeof Impact>['changes']
  }>()
  const [problem, fail] = useState('')
  const simulationId = JSON.stringify([draft, stored?.version, connection?.id])
  const checked = simulation?.id === simulationId
  if (!allowed) {
    return (
      <Glass>
        <EmptyState
          icon={<LockSimpleIcon size={20} />}
          title="Policies are for the security admin"
          body={`You are signed in as ${me?.display_name} (${me?.role_name}). Only the security admin edits policies, and the auditor can inspect them. No one who reads customer data can change the rules.`}
          action={
            <Button variant="ghost" onClick={() => void signOut()}>
              Sign out
            </Button>
          }
        />
      </Glass>
    )
  }

  const onSave = async () => {
    if (!draft || !stored || !checked) return
    setSave({ busy: true })
    try {
      const next = await api.savePolicy(draft, stored.version)
      setSaved((m) => ({ ...m, [role]: next }))
      setDrafts((ds) => omit(ds, role))
      setSave({
        busy: false,
        done: `Saved as ${ROLE_NAME[role]} v${next.version}. The change is in the audit log.`,
      })
    } catch (e) {
      const failure = asFailure(e)
      if (failure.status === 401) expire()
      setSave({ busy: false, error: failure })
    }
  }

  const valid = !!draft && draftValid(draft)

  return (
    <>
      <PageHeader
        kicker="Policies"
        title={
          <>
            Who sees <em>what</em>, and how much.
          </>
        }
        deck="Specific column rules take priority over type and label rules. Compare roles, simulate a change and publish a new version."
        aside={
          <SourceTag
            text={editor ? 'Preview uses synthetic example values' : 'Read-only for your role'}
            synthetic={editor}
          />
        }
      />

      {policies.error && !policies.data ? (
        <Glass>
          <ErrorNote
            code={policies.error.error.reason_code}
            text={reasonText(policies.error.error)}
            action={
              <Button variant="ghost" onClick={policies.reload}>
                Try again
              </Button>
            }
          />
        </Glass>
      ) : !policies.data || !draft || !stored ? (
        <Glass>
          <Loading rows={8} label="Loading policies" />
        </Glass>
      ) : (
        <>
          <section className="work sheet mb-4">
            <h2>Role policies</h2>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {DATA_ROLES.map((r) => (
                <button
                  key={r}
                  aria-pressed={r === role}
                  className="text-left"
                  onClick={() => {
                    setRole(r)
                    setSave({ busy: false })
                  }}
                >
                  <strong className="block">{ROLE_NAME[r]}</strong>
                  <small>
                    {storedOf(r) ? 'Version ' + storedOf(r)!.version : 'No version'}
                    {isDirty(r) ? ' · Unsaved draft' : ''}
                  </small>
                </button>
              ))}
            </div>
          </section>
          <Matrix
            role={role}
            onPick={(r) => {
              setRole(r)
              setSave({ busy: false })
            }}
            draftOf={draftOf}
            storedOf={storedOf}
            isDirty={isDirty}
          />

          {editor && (
            <section className="work sheet mt-5">
              <h2>Test changes for {ROLE_NAME[role]}</h2>
              <p>
                Apply a template or drag a protection level onto a field. Selecting a level works with the
                keyboard.
              </p>
              <div className="line">
                {(['REDACT', 'PARTIAL', 'DENY'] as MaskAction[]).map((action) => (
                  <button
                    key={action}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', action)}
                    onClick={() =>
                      update((d) => ({
                        ...d,
                        pii_type_rules: {
                          ...d.pii_type_rules,
                          PHONE: withAction(undefined, action),
                          EMAIL: withAction(undefined, action),
                        },
                      }))
                    }
                  >
                    {ACTION_TEXT[action]} contact fields
                  </button>
                ))}
              </div>
              <div className="line">
                {['PHONE', 'EMAIL', 'PAN', 'AADHAAR'].map((key) => {
                  const change = (x: string) => {
                    if (!['REDACT', 'PARTIAL', 'DENY'].includes(x)) return
                    update((d) => ({
                      ...d,
                      pii_type_rules: { ...d.pii_type_rules, [key]: withAction(undefined, x as MaskAction) },
                    }))
                  }
                  return (
                    <label
                      key={key}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault()
                        change(e.dataTransfer.getData('text/plain'))
                      }}
                    >
                      {key}{' '}
                      <select
                        value={draft.pii_type_rules[key]?.action ?? ''}
                        onChange={(e) => change(e.target.value)}
                      >
                        <option disabled value="">
                          Inherited
                        </option>
                        {ACTIONS.map((a) => (
                          <option key={a} disabled={!['REDACT', 'PARTIAL', 'DENY'].includes(a)} value={a}>
                            {ACTION_TEXT[a]}
                          </option>
                        ))}
                      </select>
                    </label>
                  )
                })}
              </div>
              {Object.keys(draft.column_rules).length > 0 && (
                <small>
                  {Object.keys(draft.column_rules).length} explicit exceptions override type and label rules.
                  Check their impact before publishing.
                </small>
              )}
              <div className="line">
                <button
                  className="primary"
                  disabled={!valid || save.busy}
                  onClick={async () => {
                    fail('')
                    try {
                      const changes = await post<React.ComponentProps<typeof Impact>['changes']>('impact', {
                        policy: { ...draft, version: stored.version },
                        connection: connection?.id,
                      })
                      simulate({ id: simulationId, changes })
                    } catch (e) {
                      fail(message(e))
                    }
                  }}
                >
                  Simulate impact
                </button>
                <select
                  aria-label="Restore policy version"
                  value=""
                  onChange={async (e) => {
                    const v = e.target.value
                    try {
                      const old = await call<RolePolicy>('/policies/' + role + '/versions/' + v)
                      update(() => strip(old))
                    } catch (e) {
                      fail(message(e))
                    }
                  }}
                >
                  <option disabled value="">
                    Restore as draft
                  </option>
                  {versions.data
                    ?.filter((v) => v.version < stored.version)
                    .map((v) => (
                      <option value={v.version} key={v.version}>
                        Version {v.version}
                      </option>
                    ))}
                </select>
              </div>
              {checked && simulation && <Impact changes={simulation.changes} />}
              {problem && <p role="alert">{problem}</p>}
              {dirty && !checked && <p>Simulate this draft to enable saving.</p>}
            </section>
          )}
          <div className="mt-6 grid items-start gap-6 xl:grid-cols-12">
            <Glass className="min-w-0 overflow-hidden xl:col-span-7">
              <div className="flex flex-col gap-3 border-b hairline px-5 py-4 md:flex-row md:items-center md:justify-between">
                <Segmented
                  id="policy-role"
                  label="Edit the policy for"
                  value={role}
                  onChange={(r) => {
                    setRole(r)
                    setSave({ busy: false })
                  }}
                  options={DATA_ROLES.map((r) => ({
                    value: r,
                    label: isDirty(r) ? `${ROLE_NAME[r]} •` : ROLE_NAME[r],
                  }))}
                />
                <p className="text-[12px] text-ink-3">
                  <span className="text-ink-2">
                    {stored.role} v{stored.version}
                  </span>
                  {dirty && ' · unsaved draft'}
                </p>
              </div>

              <Section
                title="By label"
                note="Applies to any column with this label. With several labels, the stricter rule wins."
              >
                {LABELS.map((l) => (
                  <RuleRow
                    key={l}
                    name={LABEL_NAME[l]}
                    rule={draft.sensitivity_rules[l]}
                    unset="Not set · deny"
                    disabled={!editor}
                    onChange={(r) =>
                      update((d) => ({
                        ...d,
                        sensitivity_rules: r
                          ? { ...d.sensitivity_rules, [l]: r }
                          : omit(d.sensitivity_rules, l),
                      }))
                    }
                  />
                ))}
                <RuleRow
                  name="No label"
                  hint="Reviewed and not sensitive"
                  rule={draft.unlabelled_rule}
                  disabled={!editor}
                  onChange={(r) => r && update((d) => ({ ...d, unlabelled_rule: r }))}
                />
                <Row name="Not reviewed" hint="Fixed for every role">
                  <ActionTag action="DENY" detail="until a person reviews it" />
                </Row>
              </Section>

              <Section title="By identifier type" note="Overrides the label rule for columns of this type.">
                {Object.entries(draft.pii_type_rules).map(([t, rule]) => (
                  <RuleRow
                    key={t}
                    name={typeName(t)}
                    rule={rule}
                    disabled={!editor}
                    onChange={(r) =>
                      update((d) => ({
                        ...d,
                        pii_type_rules: r ? { ...d.pii_type_rules, [t]: r } : d.pii_type_rules,
                      }))
                    }
                    onRemove={
                      editor
                        ? () => update((d) => ({ ...d, pii_type_rules: omit(d.pii_type_rules, t) }))
                        : undefined
                    }
                  />
                ))}
                {editor && (
                  <AddRow
                    label="Add a type rule"
                    options={PII_TYPES.filter((t) => !(t in draft.pii_type_rules)).map((t) => ({
                      value: t,
                      label: typeName(t),
                    }))}
                    onAdd={(t) =>
                      update((d) => ({
                        ...d,
                        pii_type_rules: { ...d.pii_type_rules, [t]: withAction(undefined, 'REDACT') },
                      }))
                    }
                  />
                )}
                {!editor && Object.keys(draft.pii_type_rules).length === 0 && <Empty>No type rules.</Empty>}
              </Section>

              <Section
                title="By column"
                note="Highest precedence. Use for one column that needs an exception."
              >
                {Object.entries(draft.column_rules).map(([k, rule]) => (
                  <RuleRow
                    key={k}
                    name={k}
                    mono
                    rule={rule}
                    disabled={!editor}
                    onChange={(r) =>
                      update((d) => ({
                        ...d,
                        column_rules: r ? { ...d.column_rules, [k]: r } : d.column_rules,
                      }))
                    }
                    onRemove={
                      editor
                        ? () => update((d) => ({ ...d, column_rules: omit(d.column_rules, k) }))
                        : undefined
                    }
                  />
                ))}
                {editor && columnKeys.length > 0 && (
                  <AddRow
                    label="Add a column rule"
                    options={columnKeys
                      .filter((k) => !(k in draft.column_rules))
                      .map((k) => ({ value: k, label: k }))}
                    onAdd={(k) =>
                      update((d) => ({
                        ...d,
                        column_rules: { ...d.column_rules, [k]: withAction(undefined, 'REDACT') },
                      }))
                    }
                  />
                )}
                {!editor && Object.keys(draft.column_rules).length === 0 && <Empty>No column rules.</Empty>}
              </Section>

              <Section title="Tables and limits" note="A table that is not ticked cannot be queried at all.">
                <div className="flex flex-wrap gap-2 px-5 pb-1">
                  {tables.map((t) => (
                    <Toggle
                      key={t}
                      pressed={draft.allowed_tables.includes(t)}
                      disabled={!editor}
                      onChange={(on) =>
                        update((d) => ({
                          ...d,
                          allowed_tables: (on
                            ? [...d.allowed_tables, t]
                            : d.allowed_tables.filter((x) => x !== t)
                          ).sort(),
                        }))
                      }
                    >
                      <span className="font-mono">{t}</span>
                    </Toggle>
                  ))}
                </div>
                <Row name="Row limit" hint="Most rows one query returns">
                  <NumberField
                    label="Row limit"
                    value={draft.max_rows}
                    min={1}
                    max={10000}
                    disabled={!editor}
                    onChange={(n) => update((d) => ({ ...d, max_rows: n }))}
                  />
                </Row>
              </Section>

              {editor ? (
                <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t hairline bg-panel/80 px-5 py-3.5 backdrop-blur-xl">
                  <div className="min-w-0 text-[12.5px]">
                    {save.error ? (
                      <span role="alert" className="text-denied">
                        {reasonText(save.error.error)}
                      </span>
                    ) : save.done ? (
                      <span role="status" className="text-allowed">
                        {save.done}
                      </span>
                    ) : !valid ? (
                      <span className="text-denied">A partial rule must keep at least one character.</span>
                    ) : (
                      <span className="text-ink-3">
                        {dirty ? 'Draft not saved. The preview shows the draft.' : 'No changes.'}
                      </span>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="ghost"
                      disabled={!dirty || save.busy}
                      onClick={() => {
                        setDrafts((ds) => omit(ds, role))
                        setSave({ busy: false })
                      }}
                    >
                      <ArrowCounterClockwiseIcon size={14} /> Discard
                    </Button>
                    <Button
                      disabled={!dirty || !valid || save.busy || !checked}
                      onClick={() => void onSave()}
                    >
                      <FloppyDiskIcon size={14} /> {save.busy ? 'Saving…' : `Save as v${stored.version + 1}`}
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="border-t hairline px-5 py-3.5 text-[12.5px] text-ink-3">
                  Read-only. Auditors can inspect every policy and its history, but only the security admin
                  can change one.
                </p>
              )}
            </Glass>

            <div className="flex min-w-0 flex-col gap-6 xl:sticky xl:top-6 xl:col-span-5">
              {editor && (
                <Preview
                  draft={draft}
                  version={stored.version}
                  valid={valid}
                  columns={discovery.data?.columns
                    .filter((c) => c.labels.length > 0 || c.pii_type)
                    .map((c) => `${c.column.table}.${c.column.column}`)}
                  allColumns={columnKeys}
                  discoveryError={discovery.error?.error.reason_code}
                />
              )}
              <Glass className="overflow-hidden">
                <PanelTitle aside={<span className="text-[12px] text-ink-3">{ROLE_NAME[role]}</span>}>
                  Version history
                </PanelTitle>
                {versions.error ? (
                  <ErrorNote
                    code={versions.error.error.reason_code}
                    text={reasonText(versions.error.error)}
                  />
                ) : !versions.data ? (
                  <Loading rows={3} label="Loading versions" />
                ) : (
                  <ol className="divide-y divide-fg/[0.06]">
                    {versions.data.slice(0, 8).map((v) => (
                      <li
                        key={v.version}
                        className="flex items-baseline justify-between gap-3 px-5 py-2.5 text-[12.5px]"
                      >
                        <span className="font-mono text-ink-1">v{v.version}</span>
                        <span className="min-w-0 flex-1 truncate text-ink-2">
                          {['seed', 'system', ''].includes(v.changed_by ?? '')
                            ? 'Seeded default'
                            : `by ${v.changed_by}`}
                        </span>
                        <time className="shrink-0 text-ink-3" dateTime={v.changed_at}>
                          {new Date(v.changed_at).toLocaleString()}
                        </time>
                      </li>
                    ))}
                  </ol>
                )}
              </Glass>
            </div>
          </div>
        </>
      )}
    </>
  )
}

function Matrix({
  role,
  onPick,
  draftOf,
  storedOf,
  isDirty,
}: {
  role: RoleId
  onPick: (r: RoleId) => void
  draftOf: (r: string) => PolicyDraft | undefined
  storedOf: (r: string) => RolePolicy | undefined
  isDirty: (r: string) => boolean
}) {
  const types = [...new Set(DATA_ROLES.flatMap((r) => Object.keys(draftOf(r)?.pii_type_rules ?? {})))].sort()
  const cols = [...new Set(DATA_ROLES.flatMap((r) => Object.keys(draftOf(r)?.column_rules ?? {})))].sort()
  type Pick = (p: PolicyDraft | RolePolicy) => MaskRule | undefined
  const rows: { group?: string; name: ReactNode; pick: Pick; fallback: string }[] = [
    { group: 'Label', name: 'PII high', pick: (p) => p.sensitivity_rules.PII_HIGH, fallback: 'Deny' },
    { name: 'Financial', pick: (p) => p.sensitivity_rules.FINANCIAL_CONFIDENTIAL, fallback: 'Deny' },
    { name: 'No label', pick: (p) => p.unlabelled_rule, fallback: '' },
    ...types.map((t, i) => ({
      group: i === 0 ? 'Identifier type' : undefined,
      name: typeName(t),
      pick: ((p) => p.pii_type_rules[t]) as Pick,
      fallback: 'from label',
    })),
    ...cols.map((k, i) => ({
      group: i === 0 ? 'Column' : undefined,
      name: <span className="font-mono text-[12px]">{k}</span>,
      pick: ((p) => p.column_rules[k]) as Pick,
      fallback: '—',
    })),
  ]
  return (
    <details className="glass overflow-hidden">
      <summary className="cursor-pointer px-5 py-4 text-[14px] text-ink-1">Compare policy matrix</summary>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-left">
          <thead>
            <tr className="text-[12px] text-ink-3">
              <th scope="col" className="px-5 py-3 font-normal">
                Rule for
              </th>
              {DATA_ROLES.map((r) => (
                <th key={r} scope="col" className={cx('px-4 py-3 font-normal', r === role && 'bg-fg/[0.04]')}>
                  <button
                    onClick={() => onPick(r)}
                    aria-pressed={r === role}
                    className={cx(
                      'rounded-md transition-colors',
                      r === role ? 'text-ink-1' : 'hover:text-ink-1',
                    )}
                  >
                    {ROLE_NAME[r]}
                    {isDirty(r) && (
                      <span className="ml-1 text-accent" aria-label="unsaved changes">
                        •
                      </span>
                    )}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className="border-t hairline">
                <th scope="row" className="px-5 py-2.5 font-normal">
                  {row.group && (
                    <span className="mb-1 block font-mono text-[10.5px] tracking-[0.08em] text-ink-3 uppercase">
                      {row.group}
                    </span>
                  )}
                  <span className="text-[13px] text-ink-1">{row.name}</span>
                </th>
                {DATA_ROLES.map((r) => {
                  const d = draftOf(r)
                  const s = storedOf(r)
                  const rule = d && row.pick(d)
                  const changed = !!d && !!s && stable(rule) !== stable(row.pick(s))
                  return (
                    <td key={r} className={cx('px-4 py-2.5', r === role && 'bg-fg/[0.04]')}>
                      <span className="inline-flex items-center gap-1.5">
                        {rule ? (
                          <ActionTag action={rule.action} detail={ruleDetail(rule)} />
                        ) : (
                          <span
                            className={cx(
                              'text-[12px]',
                              row.fallback === 'Deny' ? 'text-denied/90' : 'text-ink-3',
                            )}
                          >
                            {row.fallback}
                          </span>
                        )}
                        {changed && (
                          <span className="h-1.5 w-1.5 rounded-full bg-accent" title="Changed in the draft" />
                        )}
                      </span>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="border-b hairline pb-3 last:border-b-0">
      <header className="px-5 pt-4 pb-2">
        <h3 className="text-[13px] font-medium text-ink-1">{title}</h3>
        <p className="mt-0.5 text-[12px] text-ink-3">{note}</p>
      </header>
      {children}
    </section>
  )
}

function Row({
  name,
  hint,
  mono,
  children,
  onRemove,
}: {
  name: string
  hint?: string
  mono?: boolean
  children: ReactNode
  onRemove?: () => void
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-2">
      <div className="min-w-0">
        <p className={cx('text-[13px] text-ink-1', mono && 'font-mono text-[12.5px]')}>{name}</p>
        {hint && <p className="text-[11.5px] text-ink-3">{hint}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove the rule for ${name}`}
            className="grid h-7 w-7 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-fg/6 hover:text-ink-1"
          >
            <XIcon size={13} />
          </button>
        )}
      </div>
    </div>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-5 py-2 text-[12.5px] text-ink-3">{children}</p>
}

function RuleRow({
  name,
  hint,
  mono,
  rule,
  unset,
  disabled,
  onChange,
  onRemove,
}: {
  name: string
  hint?: string
  mono?: boolean
  rule?: MaskRule
  unset?: string
  disabled: boolean
  onChange: (r: MaskRule | undefined) => void
  onRemove?: () => void
}) {
  return (
    <Row name={name} hint={hint} mono={mono} onRemove={onRemove}>
      <select
        aria-label={`Rule for ${name}`}
        value={rule?.action ?? ''}
        disabled={disabled}
        className={FIELD}
        onChange={(e) =>
          onChange(e.target.value ? withAction(rule, e.target.value as MaskAction) : undefined)
        }
      >
        {unset && <option value="">{unset}</option>}
        {ACTIONS.map((a) => (
          <option key={a} value={a}>
            {ACTION_TEXT[a]}
          </option>
        ))}
      </select>
      {rule?.action === 'PARTIAL' && (
        <>
          <NumberField
            label={`${name}: characters shown at the start`}
            prefix="first"
            value={rule.show_first}
            min={0}
            max={8}
            disabled={disabled}
            onChange={(n) => onChange({ ...rule, show_first: n })}
          />
          <NumberField
            label={`${name}: characters shown at the end`}
            prefix="last"
            value={rule.show_last}
            min={0}
            max={8}
            disabled={disabled}
            onChange={(n) => onChange({ ...rule, show_last: n })}
          />
        </>
      )}
      {rule?.action === 'AGGREGATE_ONLY' && (
        <NumberField
          label={`${name}: smallest group released`}
          prefix="groups ≥"
          value={rule.min_group}
          min={2}
          max={1000}
          disabled={disabled}
          onChange={(n) => onChange({ ...rule, min_group: n })}
        />
      )}
    </Row>
  )
}

function NumberField({
  label,
  prefix,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  label: string
  prefix?: string
  value: number
  min: number
  max: number
  disabled?: boolean
  onChange: (n: number) => void
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3">
      {prefix}
      <input
        type="number"
        aria-label={label}
        value={value}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Math.round(Number(e.target.value) || min))))}
        className={cx(FIELD, 'w-[4.5rem] font-mono')}
      />
    </span>
  )
}

function AddRow({
  label,
  options,
  onAdd,
}: {
  label: string
  options: { value: string; label: string }[]
  onAdd: (v: string) => void
}) {
  const [value, setValue] = useState('')
  if (options.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-2 px-5 pt-1 pb-2">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className={cx(FIELD, 'min-w-0 flex-1 sm:flex-none')}
      >
        <option value="">{label}…</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Button
        variant="ghost"
        disabled={!value}
        onClick={() => {
          onAdd(value)
          setValue('')
        }}
      >
        <PlusIcon size={14} /> Add
      </Button>
    </div>
  )
}

/** The draft applied to the server's synthetic example value for each column. Never real data. */
function Preview({
  draft,
  version,
  valid,
  columns,
  allColumns,
  discoveryError,
}: {
  draft: PolicyDraft
  version: number
  valid: boolean
  columns?: string[]
  allColumns: string[]
  discoveryError?: string
}) {
  const { expire } = useSession()
  const [all, setAll] = useState(false)
  const keys = useMemo(() => (all ? allColumns : (columns ?? [])).slice(0, 200), [all, allColumns, columns])
  const draftKey = stable(draft)
  const keysKey = keys.join(',')
  const [state, setState] = useState<{
    id: string
    data?: { columns: ResultColumn[]; rows: Cell[][] }
    error?: ApiFailure
  }>()
  const id = `${draftKey}|${keysKey}`

  useEffect(() => {
    if (!valid || keys.length === 0) return
    let live = true
    const timer = window.setTimeout(() => {
      api.previewPolicy({ ...draft, version }, keys).then(
        (data) => {
          if (live) setState({ id, data })
        },
        (e: unknown) => {
          if (!live) return
          const failure = asFailure(e)
          if (failure.status === 401) expire()
          setState({ id, error: failure })
        },
      )
    }, 250)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
    // draftKey and keysKey stand for draft and keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, valid, version, expire])

  const data = state?.data
  const stale = state?.id !== id

  return (
    <Glass className="overflow-hidden">
      <PanelTitle
        aside={
          <Segmented
            id="preview-scope"
            label="Preview columns"
            value={all ? 'all' : 'sensitive'}
            onChange={(v) => setAll(v === 'all')}
            options={[
              { value: 'sensitive', label: 'Sensitive' },
              { value: 'all', label: 'All' },
            ]}
          />
        }
      >
        Live preview
      </PanelTitle>
      {discoveryError ? (
        <ErrorNote
          code={discoveryError}
          text="The column list could not be loaded, so there is nothing to preview."
        />
      ) : !columns ? (
        <Loading rows={5} label="Loading columns" />
      ) : keys.length === 0 ? (
        <Empty>No columns to preview.</Empty>
      ) : state?.error && !stale ? (
        <ErrorNote code={state.error.error.reason_code} text={reasonText(state.error.error)} />
      ) : !data ? (
        <Loading rows={6} label="Rendering preview" />
      ) : (
        <div
          className={cx('max-h-[520px] overflow-y-auto transition-opacity', stale && 'opacity-60')}
          aria-busy={stale}
        >
          <table className="w-full border-collapse text-left">
            <tbody>
              {data.columns.map((c, i) => (
                <tr key={c.source ?? i} className="border-t hairline first:border-t-0 align-top">
                  <th scope="row" className="px-5 py-2 font-normal">
                    <span className="block font-mono text-[12px] text-ink-2">{c.source ?? c.name}</span>
                    <span className="mt-1 block">
                      <ActionTag action={c.action} detail={detail(c)} />
                    </span>
                  </th>
                  <td className="max-w-[260px] px-5 py-2 text-[13px] [overflow-wrap:anywhere]">
                    <MaskedValue
                      value={data.rows[0]?.[i] ?? null}
                      action={c.action}
                      currency={
                        c.labels.includes('FINANCIAL_CONFIDENTIAL') && typeof data.rows[0]?.[i] === 'number'
                      }
                      animateKey={`${c.action}${c.show_first}${c.show_last}`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="flex items-center gap-2 border-t hairline px-5 py-3 text-[12px] text-ink-3">
        <ShieldCheckIcon size={14} className="text-fin" /> Invented example values, masked with the draft.
        Nothing is saved until you save.
      </p>
    </Glass>
  )
}
