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
export function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
