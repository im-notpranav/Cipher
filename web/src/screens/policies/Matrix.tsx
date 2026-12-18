import { type ReactNode } from 'react'
import { ActionTag } from '../../components/ui'
import { type MaskRule, type PolicyDraft, type RoleId, type RolePolicy } from '../../lib/api'
import { cx } from '../../lib/cx'
import { DATA_ROLES, ROLE_NAME, ruleDetail, typeName } from '../../lib/roles'
import { stable } from './shared'

export function Matrix({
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
