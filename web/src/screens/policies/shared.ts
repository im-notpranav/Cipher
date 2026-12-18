import {
  ApiFailure,
  type Label,
  type MaskAction,
  type MaskRule,
  type PolicyDraft,
  type RolePolicy,
} from '../../lib/api'

export const ACTIONS: MaskAction[] = ['FULL', 'SCRUB', 'PARTIAL', 'AGGREGATE_ONLY', 'HASH', 'REDACT', 'DENY']

export const LABELS: Label[] = ['PII_HIGH', 'FINANCIAL_CONFIDENTIAL']

export const LABEL_NAME: Record<Label, string> = { PII_HIGH: 'PII high', FINANCIAL_CONFIDENTIAL: 'Financial' }

export const asFailure = (e: unknown) =>
  e instanceof ApiFailure ? e : new ApiFailure(0, { reason_code: 'ENGINE_ERROR', message: '' })

/** JSON with sorted keys, so two equal policies always compare equal. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v)
}

export const strip = ({ version: _version, ...rest }: RolePolicy): PolicyDraft => ({
  ...rest,
  allowed_tables: [...rest.allowed_tables].sort(),
})

export const withAction = (prev: MaskRule | undefined, action: MaskAction): MaskRule => ({
  action,
  show_first: action === 'PARTIAL' ? (prev?.action === 'PARTIAL' ? prev.show_first : 0) : 0,
  show_last: action === 'PARTIAL' ? (prev?.action === 'PARTIAL' ? prev.show_last : 4) : 0,
  mask_char: prev?.mask_char ?? 'X',
  min_group: prev?.min_group ?? 5,
})

export const ruleValid = (r: MaskRule) => r.action !== 'PARTIAL' || r.show_first + r.show_last > 0

export function draftValid(d: PolicyDraft) {
  return [
    ...Object.values(d.column_rules),
    ...Object.values(d.pii_type_rules),
    ...Object.values(d.sensitivity_rules),
    d.unlabelled_rule,
  ].every((r) => !r || ruleValid(r))
}

export const omit = <T>(m: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(m).filter(([k]) => k !== key))
