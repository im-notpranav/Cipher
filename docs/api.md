# Cipher REST API (phase 3)

Maintained with the employee workspace and API implementation.
The web app (phase 4) is written against this document, so any change to a shape is made here
first. FastAPI, JSON only, every path under `/api`.

## Rules that apply to every endpoint

- **Identity comes from the server session only.** The `Principal` (user id, display name, role) is
  built from the session cookie. No endpoint reads a role, user id or permission from the body,
  query string or a header the client controls. `as_role` on compare is a *target*, checked against
  the caller's `COMPARE_ROLES` permission.
- **No raw values leave the server.** Data comes back only inside a `MaskingResult` produced by the
  gateway. Discovery returns classifications and evidence, never sampled values. Logs and error
  bodies never contain SQL literals or row data.
- **Errors** always have this body, and nothing else:

  ```json
  { "reason_code": "AGGREGATE_REQUIRED", "message": "safe text", "column": "accounts.balance", "audit_seq": 4813 }
  ```

  `column` and `audit_seq` are present only when known. The message is a fixed template per
  `reason_code`, never an engine message.

  | Cause | HTTP |
  |---|---|
  | not signed in, session expired | 401 `UNAUTHENTICATED` |
  | `PARSE_ERROR` | 400 |
  | any other `QueryDenied` reason, missing permission | 403 |
  | `AUDIT_UNAVAILABLE` | 503 (no data returned: fail-closed) |
  | `ENGINE_ERROR` | 502 |
  | `TIMEOUT` | 504 |
  | request validation (FastAPI 422) | 422, with field names only, never the submitted values |

- **Sessions:** opaque random id (32 bytes, urlsafe) in cookie `cipher_session`: `HttpOnly`,
  `SameSite=Strict`, `Secure` unless `CIPHER_DEV=1`, `Path=/`. Server-side session table in the app
  DB with an 8-hour absolute and 30-minute idle expiry. Logout deletes the row.
- **CSRF:** every non-GET request must carry header `X-Cipher-CSRF` equal to the `cipher_csrf`
  cookie (not HttpOnly). Mismatch: 403 `CSRF`. Login is a non-GET request too, so a client first
  calls `GET /api/auth/me`: with no session it returns 401 **and** sets an initial `cipher_csrf`
  cookie. Login then rotates both cookies; use the new `cipher_csrf` value from then on.
- **Login throttling:** 5 failed attempts per username per 10 minutes, then 429 `RATE_LIMITED`.
  Failed logins are audited as `LOGIN_FAILED` with the attempted username only if it exists.
- **Secrets from the environment:** `CIPHER_HMAC_KEY` (required, at least 32 bytes; the app refuses
  to start without it), `CIPHER_APP_DB` (default `cipher_app.db`), `CIPHER_SQLITE_PATH` (default
  `data/saffron_bank.sqlite` when `data/load_saffron.py` has installed it, else `data/bank.sqlite`), `CIPHER_PG_DSN` (optional, read-only role).
- **Read-only:** source databases are opened only through `cipher/adapters`. Users, sessions,
  policies, classifications and audit live in the app DB.

## Roles and demo users

`cipher seed-users` creates one user per role with an argon2id hash. Passwords come from
`CIPHER_DEMO_PASSWORD`, or are generated and printed once by the command. They are never stored in
the repository.

| Username | Name | Role | Permissions |
|---|---|---|---|
| `arjun` | Arjun Menon | `support` | QUERY_DATA |
| `kavya` | Kavya Rao | `analyst` | QUERY_DATA |
| `farhan` | Farhan Qureshi | `auditor` | QUERY_DATA, VIEW_AUDIT, VIEW_INTEGRITY |
| `leela` | Leela D'Souza | `kyc_officer` | QUERY_DATA, REVIEW_CLASSIFICATION |
| `meera` | Meera Iyer | `security_admin` | COMPARE_ROLES, VIEW_AUDIT, EDIT_POLICIES, REVIEW_CLASSIFICATION, RUN_SCAN, VIEW_INTEGRITY |

`security_admin` has no QUERY_DATA: they write policies but cannot read customer data (separation of
duties). Default policies are seeded from `cipher/api/seed_policies.py`, matching the role
comparison screen: support sees names and the last 4 of a mobile; analyst sees hashed names and
balances only as totals over groups of 5 or more; auditor sees partial names and PANs and full
balances by column rule; KYC officer sees identity fields but not balances.

## Shapes

```ts
type Cell = string | number | boolean | null

interface ResultColumn {
  name: string
  source: string | null          // "table.column"
  action: "FULL" | "SCRUB" | "PARTIAL" | "AGGREGATE_ONLY" | "HASH" | "REDACT" | "DENY"
  labels: ("PII_HIGH" | "FINANCIAL_CONFIDENTIAL")[]
  pii_type: string | null
  show_first: number | null      // PARTIAL only: how many leading characters are real
  show_last: number | null       // PARTIAL only
}

interface MaskingResult {
  query_id: string
  engine: "sqlite" | "postgres" | "mysql"
  connection: string
  role: string
  policy_version: number
  columns: ResultColumn[]
  rows: Cell[][]
  row_count: number
  truncated: boolean
  suppressed_groups: number
  elapsed_ms: number
  audit_seq: number
  audit_hash: string             // first 12 hex characters are enough for the UI
  rewritten_sql?: string         // only on POST /api/query and POST /api/compare, see below
}

interface ApiError { reason_code: string; message: string; column?: string; audit_seq?: number }
```

**`rewritten_sql`** is the SQL the gateway sent to the source database after every table reference
was replaced by its masked subquery, in that engine's dialect. The caller's literals are shown as
`?` (numbers in `LIMIT` / `OFFSET` stay), so a value typed into a `WHERE` clause is never echoed
back. It holds masking expressions only, never stored values. It is returned only where the caller
wrote the query (`/api/query`, `/api/compare`); server-built queries (`/work/search`, `/work/reveal`)
never include it. It is never written to the audit, which keeps the literal-free normalised query.
The console's "Under the hood" panel shows it next to the query as typed.

## Endpoints

### Session

| Method and path | Body | Returns | Notes |
|---|---|---|---|
| `POST /api/auth/login` | `{ username, password }` | `Me` | Sets both cookies. Audited `LOGIN` / `LOGIN_FAILED`. |
| `POST /api/auth/logout` | none | 204 | |
| `GET /api/auth/me` | | `Me` = `{ user_id, username, display_name, role, role_name, permissions[] }` | 401 if no session |

### Data

| Method and path | Permission | Body | Returns |
|---|---|---|---|
| `GET /api/connections` | signed in | | `[{ id, engine, label, tables: [{ name, row_count }] }]`, only tables the caller's role may query |
| `POST /api/query` | QUERY_DATA | `{ sql, connection }` (sql at most 10,000 chars) | `MaskingResult` |
| `POST /api/compare` | COMPARE_ROLES | `{ sql, connection, roles: string[] }` (2 to 4 roles) | `{ results: { [role]: MaskingResult \| ApiError } }` |

Compare calls `gateway.run(admin, sql, connection=…, as_role=role)` once per role, so each run is a
separate `COMPARE` audit event with the admin as actor. A denial for one role is returned in place,
not as an HTTP error. `roles` may contain only `support`, `analyst`, `auditor` and `kyc_officer`,
each at most once.

**Compare never reads the source database.** `security_admin` has no QUERY_DATA, so comparing on
real rows would let them read customer data by proxy. The selected `connection` supplies only the
schema and classifications. The server builds a temporary **synthetic** SQLite database of example
rows for those columns (`cipher/api/preview_samples.py`), and every role runs against it. Each
result's `connection`, and its audit event, is `synthetic-<connection>`. The masks per role are
exactly the ones the real query would get; only the underlying values are invented. To see real
masked rows for a role, sign in as that role's user and use `POST /api/query`.

### Discovery

| Method and path | Permission | Body | Returns |
|---|---|---|---|
| `GET /api/discovery?connection=` | REVIEW_CLASSIFICATION or EDIT_POLICIES | | `{ scanned_at, classifier_version, columns: ClassificationRecord[] }` with evidence details as fixed templates, never sampled values. `connection` is **required** (422 without it). |
| `POST /api/discovery/scan` | RUN_SCAN | `{ connection }` | the same shape; audited `SCAN` |
| `PATCH /api/discovery/{table}/{column}?connection=` | REVIEW_CLASSIFICATION | `{ labels, pii_type, status: "CONFIRMED" \| "OVERRIDDEN" }` | the updated record; audited `CLASSIFICATION_REVIEW` with old and new labels in `detail`. `connection` is optional, default `bank-sqlite`. |

A reviewer **without** EDIT_POLICIES (the KYC officer) may only make a column stricter: if the
review would change any querying role's effective rule to anything other than `DENY`, it is
rejected with 403 `PERMISSION`. Only `security_admin` can release a `NEEDS_REVIEW` column. This
stops a role that reads data from reclassifying a column to read more of it.

### Policies

| Method and path | Permission | Body | Returns |
|---|---|---|---|
| `GET /api/policies` | EDIT_POLICIES or VIEW_AUDIT | | `RolePolicy[]` (current versions) |
| `GET /api/policies/{role}/versions` | EDIT_POLICIES or VIEW_AUDIT | | `[{ version, changed_at, changed_by }]` |
| `PUT /api/policies/{role}` | EDIT_POLICIES | `RolePolicy` without `version` | the stored policy with `version + 1`; audited `POLICY_CHANGE`, detail `"support v4 -> v5"`. Rejected with 400 `INVALID_POLICY` if `unreviewed_rule` is not DENY, if `role` differs from the path, or if `permissions` differ from the stored ones (permissions are fixed per role so no one can grant themselves more). |
| `POST /api/policies/preview` | EDIT_POLICIES | `{ policy: RolePolicy, columns: string[] }` | `{ columns: ResultColumn[], rows: Cell[][] }` |

Preview never touches source data. It masks the built-in **synthetic** example row for each
column's `pii_type` (`cipher/api/preview_samples.py`), using the same masking functions as the
gateway, so a security admin can see the effect of a draft without seeing anyone's data.

### Audit and integrity

| Method and path | Permission | Returns |
|---|---|---|
| `GET /api/audit?limit=&before_seq=&decision=&actor_id=` | VIEW_AUDIT | `AuditEvent[]`, newest first, limit at most 200 |
| `GET /api/audit/verify` | VIEW_AUDIT | `ChainReport` |
| `GET /api/integrity` | VIEW_INTEGRITY | `{ baseline_at, connections: [{ id, engine, digest, tables: TableDiff[] }], cross_engine_match: boolean }` |
| `POST /api/integrity/check` | VIEW_INTEGRITY | the same shape, freshly computed; audited `INTEGRITY_CHECK` |
| `GET /api/overview` | signed in | `{ columns_scanned, sensitive, pii_high, financial, needs_review, queries_today, masked_today, denied_today, activity: [{ hour, allowed, masked, denied }], chain_ok, integrity_ok }` |

## CLI (`cipher`)

`cipher seed-users`, `cipher scan [--connection]`, `cipher query --as USERNAME "SQL"` (prompts for
the password; prints the masked table), `cipher audit verify`, `cipher integrity [--baseline]`,
`cipher serve [--port 8000]`, `cipher postman` (writes `docs/cipher.postman_collection.json`).

## Tests the implementation must include

- Every endpoint: 401 without a session, 403 without the permission.
- A body containing `role`, `user_id` or `permissions` changes nothing.
- CSRF: a non-GET without the header gets 403.
- No raw value from `tests/gateway` fixtures appears in any response body or captured log line.
- `AUDIT_UNAVAILABLE` returns 503 with no rows.
- Separation of duties: `meera` gets 403 on `POST /api/query`.

## Employee workspace

All routes use the session and existing CSRF checks. Login accepts an additional six-digit code outside explicit demo mode. Me includes demo and sql_enabled. POST /query additionally requires a per-employee technical grant.

- POST /work/search accepts text and task. Returns a Saffron MaskingResult with the selected task and route. No user SQL.
- GET /work returns scoped cases, requests, recent events, local search status and admin controls.
- POST /work/case opens a case with a customer reference and category. POST /work/note adds a structured action.
- POST /work/request accepts a case ID, allowlisted fields and a business reason. POST /work/decide approves, rejects or revokes. POST /work/reveal requires the requester password and production code. Grant lifetime is at most 900 seconds. Only a fixed single-customer projection can use it.
- POST /work/employee manages per-user technical access and suspension. GET /work/drift reports schema changes. GET /policies/{role}/versions/{version} retrieves a previous draft for review. PUT /policies/{role} accepts an optional If-Match version.
- POST /work/simulate evaluates a synthetic example under a named policy. Employees can use their own role. Security admins and auditors can compare roles. It cannot query the bank. Each fictional example includes the resolved action, pii_type, labels, rule_source, show_first, show_last, min_group (for aggregates), policy_version, unreviewed_action and audit_seq. These describe the preview only. The target never changes session permissions. All mutations are audited. Case identifiers here are random application references.
- POST /work/impact accepts a role policy draft or a list of proposed classifications for the selected connection. A security admin sees effective before and after rules by role and column. No source values are fetched. A classification PATCH can pass If-Match with the last scan timestamp and requires a pending record in that mode.
- POST /work/assignment changes a different employee to an existing data role. It clears SQL grants, sessions and open approvals. Security administrators cannot be assigned or modified here.
- POST /work/connection pauses or resumes employee reads for an existing configured source. No connection strings are accepted. Monitoring, scans and synthetic comparisons remain available to authorised staff.

## Submission updates

Authenticated access denials before the gateway produce ACCESS_DENIED with a server-defined operation and reason. Case, grant, employee, source and export events have their own actions. No query text or input values are attached to early denials. Existing gateway denials retain their original receipts.

- POST /work/search accepts optional connection (default bank-sqlite). Cases and temporary grants remain bound to the SQLite customer source. Reports accept optional start and end dates for monthly activity.
- POST /work/export accepts the same report parameters. Analysts receive UTF-8 CSV generated from a fresh, policy-checked report, with X-Cipher-Audit identifying the export event. No client-supplied rows are accepted.
- GET /work includes alert thresholds. GET /integrity and POST /integrity/check include per-connection row_counts for fresh reports. The latest INTEGRITY_CHECK event supplies the time.

- POST /policies/preview accepts an optional connection for selecting the scanned schema. POST /work/impact includes employee usernames per changed role for authorised administrators.
- POST /work/evidence returns the current authorised timeline and logs an EXPORT event. It accepts no client-supplied events.
