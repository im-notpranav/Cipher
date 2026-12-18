import { useMemo, useState } from 'react'
import { ArrowCounterClockwiseIcon, FloppyDiskIcon, LockSimpleIcon } from '@phosphor-icons/react'
import { Impact } from '../components/Impact'
import { post, message } from '../lib/work'
import { call } from '../lib/api'
import {
  ActionTag,
  Button,
  EmptyState,
  ErrorNote,
  Glass,
  Loading,
  PageHeader,
  PanelTitle,
  SourceTag,
  Toggle,
} from '../components/ui'
import {
  api,
  ApiFailure,
  PII_TYPES,
  reasonText,
  type Connection,
  type MaskAction,
  type PolicyDraft,
  type RoleId,
  type RolePolicy,
} from '../lib/api'
import { ACTION_TEXT, DATA_ROLES, ROLE_NAME, typeName } from '../lib/roles'
import { useLoad, useSession } from '../lib/session'
import {
  ACTIONS,
  LABELS,
  LABEL_NAME,
  asFailure,
  stable,
  strip,
  withAction,
  draftValid,
  omit,
} from './policies/shared'
import { Matrix } from './policies/Matrix'
import { Section, Row, Empty, RuleRow, NumberField, AddRow } from './policies/RuleEditor'
import { Preview } from './policies/Preview'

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
                  Check their impact before publishing.{' '}
                  {discovery.data &&
                    Object.keys(draft.column_rules).some((k) => !columnKeys.includes(k)) &&
                    'Some exceptions are inactive on this source. Check the column list before publishing.'}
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
                <h2>Rules for {ROLE_NAME[role]}</h2>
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
                  connection={connection?.id}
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
