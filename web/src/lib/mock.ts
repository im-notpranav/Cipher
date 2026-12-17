/**
 * Phase-1 sample data. Every value is synthetic.
 *
 * The shapes mirror cipher/contracts (MaskingResult, AuditEvent, ...). Rows are stored *already masked
 * per role*, exactly as the gateway will return them in phase 3, so the UI never holds an unmasked
 * value it is not entitled to. Replace this file with API calls in phase 4.
 */

export type MaskAction = 'FULL' | 'SCRUB' | 'PARTIAL' | 'AGGREGATE_ONLY' | 'HASH' | 'REDACT' | 'DENY'
export type Label = 'PII_HIGH' | 'FINANCIAL_CONFIDENTIAL'
export type Decision = 'ALLOWED' | 'MASKED' | 'DENIED' | 'ERROR'
export type Cell = string | number | null
export type Engine = 'sqlite' | 'postgres'
export type RoleId = 'support' | 'analyst' | 'auditor' | 'kyc_officer' | 'security_admin'

export interface Role {
  id: RoleId
  name: string
  persona: string
  policyVersion: number
}

export const ROLES: Record<RoleId, Role> = {
  support: { id: 'support', name: 'Customer support', persona: 'Arjun Menon', policyVersion: 4 },
  analyst: { id: 'analyst', name: 'Analyst', persona: 'Kavya Rao', policyVersion: 3 },
  auditor: { id: 'auditor', name: 'Auditor', persona: 'Farhan Qureshi', policyVersion: 2 },
  kyc_officer: { id: 'kyc_officer', name: 'KYC officer', persona: "Leela D'Souza", policyVersion: 2 },
  security_admin: { id: 'security_admin', name: 'Security admin', persona: 'Meera Iyer', policyVersion: 5 },
}

export const SESSION = { user: ROLES.security_admin.persona, role: ROLES.security_admin }

export interface ResultColumn {
  name: string
  source: string | null
  action: MaskAction
  labels: Label[]
  /** Human explanation of the rule that applied, e.g. "pii_type PHONE: keep last 4". */
  rule: string
  /** Display hint for REDACT bars, in ch. */
  width?: number
}

export interface MaskedResult {
  kind: 'result'
  role: RoleId
  policyVersion: number
  columns: ResultColumn[]
  rows: Cell[][]
  eventSeq: number
  chainHash: string
  elapsedMs: number
}

export interface DeniedResult {
  kind: 'denied'
  role: RoleId
  policyVersion: number
  reason: string
  message: string
  hint?: string
  eventSeq: number
  chainHash: string
}

// ── helpers used only to pre-compute the mock responses ────────────────────

const keepLast = (v: string, n: number) => 'X'.repeat(Math.max(0, v.length - n)) + v.slice(-n)
const keepFirst = (v: string, n: number) => v.slice(0, n) + 'X'.repeat(Math.max(0, v.length - n))
const keepEnds = (v: string, a: number, b: number) => v.slice(0, a) + 'X'.repeat(Math.max(0, v.length - a - b)) + v.slice(-b)
function token(v: string): string {
  // Stand-in for the server's keyed HMAC. Not a real hash; display only.
  let h = 0x811c9dc5
  for (const ch of v) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0
  return `tok_${h.toString(16).padStart(8, '0')}`
}

// ── role comparison ─────────────────────────────────────────────────────────

export const COMPARE_SQL = `SELECT c.full_name, c.mobile, k.pan, a.balance
FROM customers c
JOIN kyc k USING (customer_id)
JOIN accounts a USING (customer_id)
LIMIT 6`

const BASE: [string, string, string, number][] = [
  ['Suhani Sant', '9294055761', 'INSPP8809H', 14694.85],
  ['Yutika Suri', '9663440029', 'RVBPJ5717W', 28944.32],
  ['Devansh Bhatt', '7838201946', 'NMZPE8360D', 245000.0],
  ['Ira Kapoor', '8105562230', 'QWLPK4021M', 6120.4],
  ['Kabir Chaudhry', '6392008817', 'HTRPA7759C', 98712.15],
  ['Anaya Pillai', '9978113406', 'BXCPN2210R', 412330.9],
]

const COL = {
  name: { name: 'full_name', source: 'customers.full_name', labels: ['PII_HIGH'] as Label[] },
  mobile: { name: 'mobile', source: 'customers.mobile', labels: ['PII_HIGH'] as Label[] },
  pan: { name: 'pan', source: 'kyc.pan', labels: ['PII_HIGH'] as Label[] },
  balance: { name: 'balance', source: 'accounts.balance', labels: ['FINANCIAL_CONFIDENTIAL'] as Label[] },
}

export const COMPARE_ROLES: RoleId[] = ['support', 'analyst', 'auditor', 'kyc_officer']

export const COMPARE_RESULTS: Record<string, MaskedResult | DeniedResult> = {
  support: {
    kind: 'result', role: 'support', policyVersion: 4, eventSeq: 4812, chainHash: '9c1f04e2b7aa', elapsedMs: 38,
    columns: [
      { ...COL.name, action: 'FULL', rule: 'pii_type PERSON_NAME: full, needed to greet the caller' },
      { ...COL.mobile, action: 'PARTIAL', rule: 'pii_type PHONE: keep last 4 to confirm identity' },
      { ...COL.pan, action: 'REDACT', rule: 'label PII_HIGH: redacted', width: 10 },
      { ...COL.balance, action: 'REDACT', rule: 'label FINANCIAL_CONFIDENTIAL: redacted', width: 11 },
    ],
    rows: BASE.map(([n, m]) => [n, keepLast(m, 4), 'REDACTED', 'REDACTED']),
  },
  analyst: {
    kind: 'denied', role: 'analyst', policyVersion: 3, eventSeq: 4813, chainHash: '27be6d91c0f3',
    reason: 'AGGREGATE_REQUIRED',
    message: 'Analysts see accounts.balance only inside SUM, AVG, COUNT, MIN or MAX, over groups of at least 5 customers.',
    hint: `SELECT c.segment, COUNT(*) AS customers, SUM(a.balance) AS total
FROM customers c JOIN accounts a USING (customer_id)
GROUP BY c.segment`,
  },
  auditor: {
    kind: 'result', role: 'auditor', policyVersion: 2, eventSeq: 4814, chainHash: 'e40a7713d95c', elapsedMs: 41,
    columns: [
      { ...COL.name, action: 'PARTIAL', rule: 'pii_type PERSON_NAME: keep first 2' },
      { ...COL.mobile, action: 'REDACT', rule: 'pii_type PHONE: redacted for audit work', width: 10 },
      { ...COL.pan, action: 'PARTIAL', rule: 'pii_type PAN: keep first 3 and last 1' },
      { ...COL.balance, action: 'FULL', rule: 'column rule accounts.balance: full, audit mandate AUD-2026-11' },
    ],
    rows: BASE.map(([n, , p, b]) => [keepFirst(n, 2), 'REDACTED', keepEnds(p, 3, 1), b]),
  },
  kyc_officer: {
    kind: 'result', role: 'kyc_officer', policyVersion: 2, eventSeq: 4815, chainHash: '5d88f2a1be07', elapsedMs: 36,
    columns: [
      { ...COL.name, action: 'FULL', rule: 'pii_type PERSON_NAME: full' },
      { ...COL.mobile, action: 'FULL', rule: 'pii_type PHONE: full, identity verification' },
      { ...COL.pan, action: 'FULL', rule: 'pii_type PAN: full, identity verification' },
      { ...COL.balance, action: 'REDACT', rule: 'label FINANCIAL_CONFIDENTIAL: not needed for KYC', width: 11 },
    ],
    rows: BASE.map(([n, m, p]) => [n, m, p, 'REDACTED']),
  },
}

/** Analyst pseudonyms appear in the policy matrix legend; kept here so hashing stays server-shaped. */
export const ANALYST_EXAMPLE_TOKEN = token(BASE[0][0])

export interface MatrixCell { action: MaskAction; detail?: string }
export const POLICY_MATRIX: { column: string; labels: Label[]; cells: Record<string, MatrixCell> }[] = [
  { column: 'customers.full_name', labels: ['PII_HIGH'], cells: {
    support: { action: 'FULL' }, analyst: { action: 'HASH', detail: 'keyed token' },
    auditor: { action: 'PARTIAL', detail: 'first 2' }, kyc_officer: { action: 'FULL' } } },
  { column: 'customers.mobile', labels: ['PII_HIGH'], cells: {
    support: { action: 'PARTIAL', detail: 'last 4' }, analyst: { action: 'REDACT' },
    auditor: { action: 'REDACT' }, kyc_officer: { action: 'FULL' } } },
  { column: 'kyc.pan', labels: ['PII_HIGH'], cells: {
    support: { action: 'REDACT' }, analyst: { action: 'REDACT' },
    auditor: { action: 'PARTIAL', detail: 'first 3, last 1' }, kyc_officer: { action: 'FULL' } } },
  { column: 'accounts.balance', labels: ['FINANCIAL_CONFIDENTIAL'], cells: {
    support: { action: 'REDACT' }, analyst: { action: 'AGGREGATE_ONLY', detail: 'groups of 5+' },
    auditor: { action: 'FULL', detail: 'by mandate' }, kyc_officer: { action: 'REDACT' } } },
]

// ── query console ───────────────────────────────────────────────────────────

export const CONSOLE_SQL = `SELECT ticket_id, customer_id, category, description, status
FROM support_tickets
WHERE status = 'OPEN'
ORDER BY created_at DESC
LIMIT 8`

export const CONSOLE_RESULT: MaskedResult = {
  kind: 'result', role: 'support', policyVersion: 4, eventSeq: 4820, chainHash: 'b3a90c5e1f42', elapsedMs: 52,
  columns: [
    { name: 'ticket_id', source: 'support_tickets.ticket_id', action: 'FULL', labels: [], rule: 'unlabelled: full' },
    { name: 'customer_id', source: 'support_tickets.customer_id', action: 'FULL', labels: [], rule: 'pii_type CUSTOMER_REF: full for support' },
    { name: 'category', source: 'support_tickets.category', action: 'FULL', labels: [], rule: 'unlabelled: full' },
    { name: 'description', source: 'support_tickets.description', action: 'SCRUB', labels: ['PII_HIGH'], rule: 'pii_type FREE_TEXT: embedded PII replaced with tokens' },
    { name: 'status', source: 'support_tickets.status', action: 'FULL', labels: [], rule: 'unlabelled: full' },
  ],
  rows: [
    [2987, 'CUST103412', 'UPI', 'Customer called from [PHONE] about a failed UPI transfer. Asked to call back.', 'OPEN'],
    [2981, 'CUST101877', 'KYC', 'PAN [PAN] not reflecting in profile, customer requests update.', 'OPEN'],
    [2974, 'CUST104590', 'CARDS', 'Card [CARD] reported lost by customer, block requested at branch.', 'OPEN'],
    [2969, 'CUST100233', 'NETBANKING', 'Customer unable to log in to mobile banking after update.', 'OPEN'],
    [2958, 'CUST102716', 'ACCOUNTS', 'Please send statement to [EMAIL]; customer says the old address is wrong.', 'OPEN'],
    [2951, 'CUST104008', 'KYC', 'Aadhaar [AADHAAR] seeding failed, retry e-KYC.', 'OPEN'],
    [2940, 'CUST100961', 'CARDS', 'Debit card not working at POS terminals abroad.', 'OPEN'],
    [2933, 'CUST103355', 'LOANS', 'Interest certificate requested for tax filing.', 'OPEN'],
  ],
}

export interface HistoryItem {
  at: string
  fingerprint: string
  decision: Decision
  rows?: number
  reason?: string
}

/** Audit-style history: literal-free fingerprints, exactly what the audit log stores. */
export const CONSOLE_HISTORY: HistoryItem[] = [
  { at: '14:32', fingerprint: 'SELECT ticket_id, customer_id, category, description, status FROM support_tickets WHERE status = ? ORDER BY created_at DESC LIMIT ?', decision: 'MASKED', rows: 8 },
  { at: '14:29', fingerprint: 'SELECT full_name, mobile FROM customers WHERE pan LIKE ?', decision: 'MASKED', rows: 0 },
  { at: '14:27', fingerprint: 'UPDATE customers SET mobile = ? WHERE customer_id = ?', decision: 'DENIED', reason: 'NOT_SELECT' },
  { at: '14:25', fingerprint: 'SELECT ?; DROP TABLE accounts', decision: 'DENIED', reason: 'MULTIPLE_STATEMENTS' },
  { at: '14:21', fingerprint: 'SELECT city, COUNT(*) FROM customers GROUP BY city', decision: 'ALLOWED', rows: 10 },
]

// ── overview ────────────────────────────────────────────────────────────────

export const OVERVIEW = {
  columnsScanned: 77,
  sensitive: 26,
  piiHigh: 18,
  financial: 13,
  needsReview: 2,
  queriesToday: 1284,
  maskedToday: 803,
  deniedToday: 37,
  integrity: { sqlite: '3f9a61c0e8b2c21e', postgres: '3f9a61c0e8b2c21e', checkedAt: '2026-12-17 14:00' },
}

/** 24 hourly buckets of decisions. Deterministic sample, shaped like a working day. */
export const ACTIVITY = Array.from({ length: 24 }, (_, h) => {
  const day = Math.max(0, Math.sin(((h - 7) / 13) * Math.PI))
  const base = Math.round(6 + day * 92 + ((h * 37) % 11))
  return {
    hour: h,
    allowed: Math.round(base * 0.34),
    masked: Math.round(base * 0.62),
    denied: Math.round(1 + day * 3 + ((h * 13) % 3)),
  }
})

export const TABLE_COVERAGE: { table: string; columns: number; pii: number; fin: number; review: number }[] = [
  { table: 'customers', columns: 11, pii: 5, fin: 0, review: 1 },
  { table: 'kyc', columns: 9, pii: 4, fin: 0, review: 0 },
  { table: 'accounts', columns: 9, pii: 2, fin: 2, review: 0 },
  { table: 'cards', columns: 7, pii: 1, fin: 2, review: 0 },
  { table: 'transactions', columns: 10, pii: 3, fin: 3, review: 0 },
  { table: 'beneficiaries', columns: 7, pii: 2, fin: 1, review: 1 },
  { table: 'loans', columns: 10, pii: 0, fin: 5, review: 0 },
  { table: 'support_tickets', columns: 9, pii: 1, fin: 0, review: 0 },
  { table: 'branches', columns: 5, pii: 0, fin: 0, review: 0 },
]

export const RECENT_EVENTS: { seq: number; at: string; actor: string; role: RoleId; decision: Decision; summary: string }[] = [
  { seq: 4820, at: '14:32', actor: 'Arjun Menon', role: 'support', decision: 'MASKED', summary: 'support_tickets, 1 column scrubbed' },
  { seq: 4819, at: '14:31', actor: 'Kavya Rao', role: 'analyst', decision: 'ALLOWED', summary: 'Balance totals by segment, 0 groups suppressed' },
  { seq: 4818, at: '14:29', actor: 'Arjun Menon', role: 'support', decision: 'MASKED', summary: 'customers, filter on a redacted column' },
  { seq: 4817, at: '14:27', actor: 'Arjun Menon', role: 'support', decision: 'DENIED', summary: 'Write attempt on customers' },
  { seq: 4816, at: '14:22', actor: 'Meera Iyer', role: 'security_admin', decision: 'ALLOWED', summary: 'Policy support v3 to v4' },
  { seq: 4815, at: '14:18', actor: 'Farhan Qureshi', role: 'auditor', decision: 'MASKED', summary: 'accounts, kyc, 3 columns masked' },
]
