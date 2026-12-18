import type { MaskAction, MaskRule, ResultColumn, RoleId } from './api'

export const ROLE_NAME: Record<RoleId, string> = {
  support: 'Customer support',
  analyst: 'Analyst',
  auditor: 'Auditor',
  kyc_officer: 'KYC officer',
  security_admin: 'Security admin',
}

/** The seeded demo users (docs/api.md). Passwords are never in the client. */
export const PERSONAS: { username: string; name: string; role: RoleId; sees: string }[] = [
  {
    username: 'arjun',
    name: 'Arjun Menon',
    role: 'support',
    sees: 'Names, last 4 of a mobile, scrubbed tickets',
  },
  {
    username: 'kavya',
    name: 'Kavya Rao',
    role: 'analyst',
    sees: 'Hashed names, balances only as group totals',
  },
  {
    username: 'farhan',
    name: 'Farhan Qureshi',
    role: 'auditor',
    sees: 'Partial names and PANs, full balances, the audit log',
  },
  {
    username: 'leela',
    name: "Leela D'Souza",
    role: 'kyc_officer',
    sees: 'Full identity fields, no balances',
  },
  {
    username: 'meera',
    name: 'Meera Iyer',
    role: 'security_admin',
    sees: 'Policies, review, audit. No customer data.',
  },
]

export const DATA_ROLES: RoleId[] = ['support', 'analyst', 'auditor', 'kyc_officer']

export const ENGINE_NAME: Record<string, string> = {
  sqlite: 'SQLite',
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
}

export const initials = (name: string) =>
  name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)

const TYPE_NAME = (t: string | null) => (t ? t.toLowerCase().replace(/_/g, ' ') : null)

/** One line explaining why a column looks the way it does, built only from the server's column metadata. */
export function explain(c: ResultColumn): string {
  const what =
    TYPE_NAME(c.pii_type) ??
    (c.labels.length
      ? c.labels.map((l) => (l === 'PII_HIGH' ? 'PII high' : 'financial')).join(' and ')
      : 'not sensitive')
  switch (c.action) {
    case 'FULL':
      return c.labels.length ? `${what}: shown in full for this role` : `${what}: shown in full`
    case 'PARTIAL': {
      const keep = [c.show_first ? `first ${c.show_first}` : '', c.show_last ? `last ${c.show_last}` : '']
        .filter(Boolean)
        .join(' and ')
      return `${what}: only the ${keep || 'approved part'} shown`
    }
    case 'REDACT':
      return `${what}: hidden for this role`
    case 'HASH':
      return `${what}: replaced by a keyed token, the same person always gets the same token`
    case 'SCRUB':
      return `${what}: identifiers inside the text replaced with tags`
    case 'AGGREGATE_ONLY':
      return `${what}: released only as a total over a large enough group`
    case 'DENY':
      return `${what}: denied`
  }
}

export const ACTION_TEXT: Record<MaskAction, string> = {
  FULL: 'Full',
  SCRUB: 'Scrub',
  PARTIAL: 'Partial',
  HASH: 'Hash',
  REDACT: 'Redact',
  AGGREGATE_ONLY: 'Totals only',
  DENY: 'Deny',
}

/** Short detail for a stored policy rule. */
export function ruleDetail(r: MaskRule): string | undefined {
  if (r.action === 'PARTIAL')
    return [r.show_first && `first ${r.show_first}`, r.show_last && `last ${r.show_last}`]
      .filter(Boolean)
      .join(', ')
  if (r.action === 'AGGREGATE_ONLY') return `groups ≥ ${r.min_group}`
  if (r.action === 'HASH') return 'keyed token'
  return undefined
}

export const typeName = (t: string) => t.toLowerCase().replace(/_/g, ' ')

/** Short matrix detail for an ActionTag. */
export function detail(c: ResultColumn): string | undefined {
  if (c.action === 'PARTIAL')
    return [c.show_first && `first ${c.show_first}`, c.show_last && `last ${c.show_last}`]
      .filter(Boolean)
      .join(', ')
  if (c.action === 'HASH') return 'keyed token'
  return undefined
}
