import { call, ApiFailure, reasonText, type MaskingResult, type MaskAction, type Cell } from './api'
export const monotonicTime = (): number => performance.now()
export interface Ticket {
  id: string
  category: string
  state: string
  at: number
  history: { note: string; at: number }[]
}
export interface Grant {
  id: string
  case_id: string
  requester: string
  reason: string
  fields: string
  status: string
  expires: number
  approver: string | null
  at: number
}
export interface Activity {
  seq: number
  at: string
  actor: string
  action: string
  decision: string
  detail: string | null
  version: number | null
  rules: MaskAction[]
}
export interface Workspace {
  sources: { id: string; paused: boolean }[]
  now: number
  cases: Ticket[]
  grants: Grant[]
  thresholds: { denials: number; requests: number; queries: number }
  events: Activity[]
  tasks: string[]
  model: string
  loaded: boolean
  employees: { username: string; display_name: string; role: string; technical: number; suspended: number }[]
}
export interface SearchResult extends MaskingResult {
  task: string
  route: string
}
export interface Sample {
  name: string
  action: MaskAction
  pii_type: string | null
  labels: string[]
  show_first: number | null
  show_last: number | null
  policy_version: number
  audit_seq: number
  rule_source: string
  min_group: number | null
  unreviewed_action: MaskAction
  example: Cell
  value: Cell
}
export const post = <T = unknown>(path: string, body: unknown) =>
  call<T>('/work/' + path, { method: 'POST', body })
export const message = (e: unknown) =>
  e instanceof ApiFailure ? reasonText(e.error) : 'Operation failed. Please retry.'
export const titles: Record<string, string> = {
  auto: 'Ask a question',
  contact: 'Contact details',
  tickets: 'Support tickets',
  transactions: 'Transaction lookup',
  accounts: 'Accounts',
  cards: 'Cards',
  identity: 'Verify identity',
  reviews: 'Review queue',
  duplicates: 'Possible duplicates',
  segments: 'Balances by segment',
  loans: 'Loan applications',
  balances: 'Account totals',
  volume: 'Monthly activity',
}
export const fields: Record<string, string> = {
  customer_id: 'Customer ID',
  cust_nm: 'Customer name',
  mob_no: 'Mobile',
  ticket_text: 'Ticket text',
  notes: 'Ticket notes',
  emailid: 'Email address',
  pan_no: 'PAN',
  aadhaar_no: 'Aadhaar',
  curr_bal: 'Balance',
  dob_dt: 'Date of birth',
  next_review_dt: 'Review due',
  txn_ts: 'Transaction time',
  amount_inr: 'Amount (INR)',
  txn_id: 'Transaction ID',
  created_ts: 'Created',
  acct_status: 'Account status',
}
export const label = (key: string) =>
  fields[key] ?? key.replaceAll('_', ' ').replace(/^./, (s) => s.toUpperCase())
export const when = (t: number) => new Date(t * 1000).toLocaleString()
/** What the employee should do on each case type, shown when choosing it and on the case card. */
export const guidance: Record<string, string> = {
  'Failed payment': 'Verify the caller, check the transaction reference and escalate missing settlements.',
  'Card issue': 'Check the masked card and confirm the replacement channel.',
  Dispute: 'Match the transaction date and reference before escalating.',
  Complaint: 'Check previous tickets and record the follow-up.',
  'Identity check': 'Verify the caller using permitted contact details.',
  'KYC review': 'Compare identity documents, check review dates and flag inconsistent values.',
}
export const SUPPORT_CASES = ['Failed payment', 'Card issue', 'Dispute', 'Complaint', 'Identity check']
/** The case just opened from the workspace, so the Cases screen can greet and highlight it. */
export const NEW_CASE_KEY = 'cipher.newCase'
export function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const techniques: Record<MaskAction, [string, string]> = {
  FULL: ['Full access', 'The role can read this field as supplied.'],
  PARTIAL: [
    'Partial masking',
    'Only approved characters remain visible. Short values may be hidden completely.',
  ],
  REDACT: [
    'Redaction',
    'A placeholder hides the entire value, even when other fields in the record are visible.',
  ],
  HASH: ['Keyed hash', 'A repeatable token lets you match equal inputs without seeing the original text.'],
  SCRUB: [
    'Text scrubbing',
    'Detected identifiers in free text are replaced with tags so the rest of the message stays readable.',
  ],
  AGGREGATE_ONLY: [
    'Group statistics',
    'Only approved group calculations can be released. Individual values stay hidden.',
  ],
  DENY: ['Access denied', 'The policy blocks access to this field. No value is returned.'],
}
export function decision(c: Pick<Sample, 'action' | 'show_first' | 'show_last'>) {
  const keep = [c.show_first && 'first ' + c.show_first, c.show_last && 'last ' + c.show_last]
    .filter(Boolean)
    .join(' and ')
  return c.action === 'PARTIAL' && keep
    ? 'You can see at most the ' + keep + ' characters. Short values may be fully masked.'
    : techniques[c.action][1]
}
export function classification(c: Pick<Sample, 'pii_type' | 'labels'>) {
  return (
    [c.pii_type, ...c.labels]
      .filter((t): t is string => !!t)
      .map((t) =>
        t === 'PII_HIGH'
          ? 'Highly sensitive personal data'
          : ['PAN', 'IFSC', 'GSTIN', 'DOB'].includes(t)
            ? t
            : label(t.toLowerCase()),
      )
      .join(' · ') || 'No sensitivity label returned'
  )
}
