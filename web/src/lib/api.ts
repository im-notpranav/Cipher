/**
 * Typed client for the Cipher REST API (docs/api.md).
 *
 * The browser only ever receives what the gateway released: masked rows, classifications without
 * sampled values, and audit events without literals. The role is never sent; it comes from the
 * server session cookie.
 */

export type MaskAction = 'FULL' | 'SCRUB' | 'PARTIAL' | 'AGGREGATE_ONLY' | 'HASH' | 'REDACT' | 'DENY'
export type Label = 'PII_HIGH' | 'FINANCIAL_CONFIDENTIAL'
export type Decision = 'ALLOWED' | 'MASKED' | 'DENIED' | 'ERROR'
export type Cell = string | number | null
export type Engine = 'sqlite' | 'postgres' | 'mysql'
export type RoleId = 'support' | 'analyst' | 'auditor' | 'kyc_officer' | 'security_admin'
export type Permission =
  | 'QUERY_DATA'
  | 'COMPARE_ROLES'
  | 'VIEW_AUDIT'
  | 'EDIT_POLICIES'
  | 'REVIEW_CLASSIFICATION'
  | 'RUN_SCAN'
  | 'VIEW_INTEGRITY'

export interface Me {
  demo: boolean
  sql_enabled: boolean
  user_id: string
  username: string
  display_name: string
  role: RoleId
  role_name: string
  permissions: Permission[]
}

export interface ResultColumn {
  name: string
  source: string | null
  action: MaskAction
  labels: Label[]
  pii_type: string | null
  show_first: number | null
  show_last: number | null
}

export interface MaskingResult {
  query_id: string
  engine: Engine
  connection: string
  role: RoleId
  policy_version: number
  columns: ResultColumn[]
  rows: Cell[][]
  row_count: number
  truncated: boolean
  suppressed_groups: number
  elapsed_ms: number
  audit_seq: number
  audit_hash: string
  rewritten_sql?: string
}

export interface ApiError {
  reason_code: string
  message: string
  column?: string
  audit_seq?: number
}

export interface Connection {
  id: string
  engine: Engine
  label: string
  tables: { name: string; row_count: number }[]
}

export interface Overview {
  columns_scanned: number
  sensitive: number
  pii_high: number
  financial: number
  needs_review: number
  queries_today: number
  masked_today: number
  denied_today: number
  activity: { hour: number; allowed: number; masked: number; denied: number }[]
  chain_ok: boolean
  integrity_ok: boolean
}

export type ReviewStatus = 'AUTO' | 'NEEDS_REVIEW' | 'CONFIRMED' | 'OVERRIDDEN'

/** Evidence `detail` is a fixed server template, never a sampled value. */
export interface Evidence {
  source: 'name' | 'type' | 'values' | 'checksum' | 'manual'
  detail: string
  weight: number
}

export interface ClassificationRecord {
  column: { table: string; column: string }
  data_type: string
  labels: Label[]
  pii_type: string | null
  confidence: number
  status: ReviewStatus
  evidence: Evidence[]
  sample_size: number
  match_rate: number
  classifier_version: string
}

export interface Discovery {
  scanned_at: string | null
  classifier_version: string | null
  columns: ClassificationRecord[]
}

export const PII_TYPES = [
  'PERSON_NAME',
  'PHONE',
  'EMAIL',
  'ADDRESS',
  'DOB',
  'PAN',
  'AADHAAR',
  'PASSPORT',
  'VOTER_ID',
  'SSN',
  'ACCOUNT_NUMBER',
  'CARD_NUMBER',
  'UPI_ID',
  'BALANCE',
  'AMOUNT',
  'INCOME',
  'CREDIT_SCORE',
  'IFSC',
  'GSTIN',
  'CUSTOMER_REF',
  'FREE_TEXT',
  'OTHER_ID',
] as const

export interface MaskRule {
  action: MaskAction
  show_first: number
  show_last: number
  mask_char: string
  min_group: number
}

export interface RolePolicy {
  role: string
  display_name: string
  version: number
  permissions: Permission[]
  allowed_tables: string[]
  column_rules: Record<string, MaskRule>
  pii_type_rules: Record<string, MaskRule>
  sensitivity_rules: Partial<Record<Label, MaskRule>>
  unlabelled_rule: MaskRule
  unreviewed_rule: MaskRule
  max_rows: number
}

export type PolicyDraft = Omit<RolePolicy, 'version'>

export interface PolicyVersion {
  version: number
  changed_at: string
  changed_by: string
}

export interface AuditEvent {
  seq: number
  at: string
  policy_version?: number | null
  query_fingerprint?: string | null
  actor_id: string
  role: string
  action: string
  decision: Decision
  connection: string | null
  tables: string[]
  rules: { column: { table: string; column: string }; action: MaskAction }[]
  row_count: number | null
  deny_reason: string | null
  detail: string | null
}

export interface IntegrityReport {
  baseline_at: string | null
  connections: {
    id: string
    engine: Engine
    digest: string
    row_counts?: Record<string, number>
    tables: { table: string; kind: string }[]
  }[]
  cross_engine_match: boolean
}

export interface ChainReport {
  ok: boolean
  checked: number
  first_bad_seq: number | null
  reason: string | null
}

/** A failed call. `status` 0 means the server could not be reached. */
export class ApiFailure extends Error {
  readonly status: number
  readonly error: ApiError
  constructor(status: number, error: ApiError) {
    super(error.message)
    this.status = status
    this.error = error
  }
}

const csrf = () =>
  document.cookie
    .split('; ')
    .find((c) => c.startsWith('cipher_csrf='))
    ?.slice(12) ?? ''

const cell = (v: unknown): Cell => (typeof v === 'boolean' ? String(v) : (v as Cell))

export async function call<T>(
  path: string,
  init: { method?: string; body?: unknown; version?: number | string } = {},
): Promise<T> {
  const method = init.method ?? 'GET'
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(init.version && { 'If-Match': String(init.version) }),
        ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
        ...(method !== 'GET' && { 'X-Cipher-CSRF': decodeURIComponent(csrf()) }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })
  } catch {
    throw new ApiFailure(0, { reason_code: 'OFFLINE', message: 'The Cipher server is not reachable.' })
  }
  if (response.status === 204) return undefined as T
  const data = await response
    .json()
    .catch(() => ({ reason_code: 'ENGINE_ERROR', message: 'Unexpected response' }))
  if (!response.ok) throw new ApiFailure(response.status, data as ApiError)
  return data as T
}

const masked = (r: MaskingResult): MaskingResult => ({ ...r, rows: r.rows.map((row) => row.map(cell)) })

export const api = {
  exportReport: async (body: unknown) => {
    const response = await fetch('/api/work/export', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Cipher-CSRF': decodeURIComponent(csrf()) },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new ApiFailure(response.status, await response.json())
    const seq = response.headers.get('X-Cipher-Audit')
    if (!seq || !response.headers.get('Content-Type')?.startsWith('text/csv'))
      throw new Error('No export receipt')
    return { seq, file: await response.blob() }
  },
  me: () => call<Me>('/auth/me'),
  login: (username: string, password: string, code = '') =>
    call<Me>('/auth/login', { method: 'POST', body: { username, password, code } }),
  logout: () => call<void>('/auth/logout', { method: 'POST' }),
  connections: () => call<Connection[]>('/connections'),
  query: (sql: string, connection: string) =>
    call<MaskingResult>('/query', { method: 'POST', body: { sql, connection } }).then(masked),
  compare: (sql: string, connection: string, roles: RoleId[]) =>
    call<{ results: Record<string, MaskingResult | ApiError> }>('/compare', {
      method: 'POST',
      body: { sql, connection, roles },
    }).then(({ results }) =>
      Object.fromEntries(Object.entries(results).map(([k, v]) => [k, 'rows' in v ? masked(v) : v])),
    ),
  overview: () => call<Overview>('/overview'),
  discovery: (connection: string) =>
    call<Discovery>(`/discovery?connection=${encodeURIComponent(connection)}`),
  scan: (connection: string) => call<Discovery>('/discovery/scan', { method: 'POST', body: { connection } }),
  review: (
    connection: string,
    table: string,
    column: string,
    body: { labels: Label[]; pii_type: string | null; status: 'CONFIRMED' | 'OVERRIDDEN' },
    version?: string,
  ) =>
    call<ClassificationRecord>(
      `/discovery/${encodeURIComponent(table)}/${encodeURIComponent(column)}?connection=${encodeURIComponent(connection)}`,
      { method: 'PATCH', body, version },
    ),
  policies: () => call<RolePolicy[]>('/policies'),
  policyVersions: (role: string) => call<PolicyVersion[]>(`/policies/${encodeURIComponent(role)}/versions`),
  savePolicy: (draft: PolicyDraft, version: number) =>
    call<RolePolicy>(`/policies/${encodeURIComponent(draft.role)}`, { method: 'PUT', body: draft, version }),
  previewPolicy: (policy: RolePolicy, columns: string[], connection?: string) =>
    call<{ columns: ResultColumn[]; rows: Cell[][] }>('/policies/preview', {
      method: 'POST',
      body: { policy, columns, connection },
    }).then((r) => ({ ...r, rows: r.rows.map((row) => row.map(cell)) })),
  audit: (limit = 20, decision?: Decision, beforeSeq?: number) =>
    call<AuditEvent[]>(
      `/audit?limit=${limit}${decision ? `&decision=${decision}` : ''}${beforeSeq ? `&before_seq=${beforeSeq}` : ''}`,
    ),
  auditVerify: () => call<ChainReport>('/audit/verify'),
  integrity: () => call<IntegrityReport>('/integrity'),
  integrityCheck: () => call<IntegrityReport>('/integrity/check', { method: 'POST' }),
}

/** The audit decision a response stands for, as the server records it. */
export const decisionOf = (r: MaskingResult | ApiError): Decision =>
  'reason_code' in r
    ? r.reason_code === 'ENGINE_ERROR' || r.reason_code === 'TIMEOUT'
      ? 'ERROR'
      : 'DENIED'
    : r.columns.some((c) => c.action !== 'FULL')
      ? 'MASKED'
      : 'ALLOWED'

export const isError = (v: MaskingResult | ApiError): v is ApiError => 'reason_code' in v

/** Fixed, plain-language text per deny reason. Never derived from anything the server echoes. */
export const REASON_TEXT: Record<string, string> = {
  ONE_REFERENCE: 'Search for one reference at a time.',
  INVALID_RANGE: 'Choose an end date on or after the start date.',
  SOURCE_PAUSED: 'A security administrator has paused this source.',
  VERSION_CONFLICT: 'Another administrator changed this role. Reload before editing.',
  REFERENCE_REQUIRED: 'Use CIF- or TKT- followed by eight letters or digits.',
  TRANSACTION_REFERENCE_REQUIRED: 'Enter the 16-digit transaction reference.',
  CHOOSE_TASK: 'Choose a task below or try a different question.',
  REQUEST_EXISTS: 'This case already has a pending or active request.',
  ACCESS_EXPIRED: 'This request has ended or its policy changed.',
  NOT_SELECT: 'Only a single read-only SELECT is allowed. Writes, DDL and engine commands are blocked.',
  MULTIPLE_STATEMENTS: 'Run one statement at a time. Stacked statements are blocked.',
  PARSE_ERROR: 'The query could not be parsed.',
  TABLE_NOT_ALLOWED: 'Your role is not approved for one of these tables.',
  UNKNOWN_COLUMN: 'A column in this query does not exist, or is ambiguous.',
  COLUMN_DENIED: 'Your role may not read one of these columns.',
  UNREVIEWED_COLUMN:
    'This column has not been reviewed yet, so it is denied for every role until a person classifies it.',
  FUNCTION_NOT_ALLOWED: 'The query uses a function that is not on the approved list.',
  HASH_COLUMN_MISUSE:
    'Hashed and scrubbed columns may appear only as plain output columns, not in filters, joins, sorting or grouping.',
  AGGREGATE_REQUIRED:
    'This column is available to your role only as SUM, AVG or COUNT over groups large enough to hide individuals.',
  PERMISSION: 'Your role does not have permission for this.',
  INVALID_POLICY:
    'The policy was rejected. Unreviewed columns must stay denied, and permissions are fixed per role.',
  AUDIT_UNAVAILABLE: 'The audit log could not be written, so no data was returned.',
  ENGINE_ERROR: 'The database could not run this query.',
  TIMEOUT: 'The query took too long and was stopped.',
  UNAUTHENTICATED: 'Your session has ended. Sign in again.',
  CSRF: 'The request was rejected as a possible cross-site request. Reload the page.',
  RATE_LIMITED: 'Too many failed attempts. Wait 10 minutes and try again.',
  OFFLINE: 'The Cipher server is not reachable. Start it with `cipher serve`.',
}

export const reasonText = (e: ApiError) => REASON_TEXT[e.reason_code] ?? e.message
