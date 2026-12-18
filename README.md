# Cipher

A read-only security gateway between bank employees and the bank database, built for
**ZENITH 2K26, track BFSI-01 (Smart Data Masking System for PII Protection)**.

Cipher finds sensitive columns automatically and masks every query result according to the
employee's role. It never changes the source data. It writes a tamper-evident audit trail, and it
proves on SQLite and PostgreSQL that the source is unchanged.

## How it meets the four expected outcomes

| Outcome | What Cipher does | Proof |
|---|---|---|
| 1. Automatic classification | Combines schema clues with sampled-value detectors for Indian identifiers (PAN, Aadhaar with Verhoeff, IFSC, mobile, card with Luhn, UPI, GSTIN, passport, voter ID, email, DOB). Labels columns `PII_HIGH` / `FINANCIAL_CONFIDENTIAL`. Columns it isn't sure about go to a review queue and are denied until a person reviews them. | `cipher scan --benchmark` scores against the hand-labelled `tests/ground_truth.csv`: precision and recall are 1.0 on the stand-in (see [docs/reports/discovery.md](docs/reports/discovery.md)). It finds the badly named `kyc.field_04` as Aadhaar. |
| 2. Role-based masking | Parses each query with SQLGlot, then replaces every table with a **masked subquery**, so `WHERE`, `JOIN`, `ORDER BY` and `GROUP BY` only ever see masked values. Actions: full, partial, redact, keyed hash (HMAC-SHA256), aggregate-only (groups of at least *k*), free-text scrub, deny. | One query returns different results for support, analyst, auditor and KYC officer. |
| 3. Two engines + integrity | SQLite (`mode=ro` + `PRAGMA query_only`) and PostgreSQL 17 (SELECT-only role + `default_transaction_read_only`). Per-table schema hash, row count and an order-independent content fingerprint that matches across engines. | `cipher integrity` before and after a session; `tests/postgres/live.py` compares both engines. |
| 4. Audit trail | Every query, comparison, login, scan, review and policy change is logged in a hash-chained table in a **separate** app database. The log stores the literal-free normalised query, never raw SQL, values or rows. If the audit write fails, no data is returned. | `cipher audit verify`, `GET /api/audit/verify`. |

## Quick start (Windows PowerShell)

Requires Python 3.13 and Node 24 or newer. Run from the repository root. The Saffron pack is supplied separately and stays outside Git.

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
.\.venv\Scripts\python data\load_saffron.py --pack ".\B1_Smart_Data_Masking_PII.zip"
.\.venv\Scripts\python data\generate.py  # separate fixture used by the original test suite
npm ci --prefix web
npm ci --prefix web/e2e
```

For a local demonstration, set these variables in the API terminal. Keep the generated HMAC key stable for the lifetime of the app database. Save the demo password securely for the sign-in screen.

```powershell
$env:CIPHER_HMAC_KEY = .\.venv\Scripts\python -c "import secrets; print(secrets.token_hex(32))"
$env:CIPHER_DEMO_PASSWORD = .\.venv\Scripts\python -c "import secrets; print(secrets.token_urlsafe(20))"
$env:CIPHER_DEMO = "1"
$env:CIPHER_DEV = "1"
$env:CIPHER_SQLITE_PATH = (Resolve-Path data\saffron_bank.sqlite).Path
$env:CIPHER_APP_DB = Join-Path (Get-Location) "cipher_saffron_app.db"
.\.venv\Scripts\cipher seed-users
.\.venv\Scripts\cipher scan
.\.venv\Scripts\cipher integrity --baseline
.\.venv\Scripts\cipher serve --port 8000
```

In a second terminal, run `npm run dev --prefix web` and open http://localhost:5180. Sign in as a seeded employee using the demo password. The workspace offers guided lookup and plain English. SQL requires a separate administrator grant.

For production, leave `CIPHER_DEMO` and `CIPHER_DEV` unset, use HTTPS, provision unique passwords and Base32 TOTP secrets through a trusted operator, and set `CIPHER_TOTP_<USERNAME>` per employee. Each secret must contain at least 20 decoded bytes. Demo seeding is for local use. The app does not provide authenticator enrollment or recovery. Keep secrets on the server and restrict access to the app database.

Run checks from the repository root. The Python lint command leaves the frozen gateway specification and contracts unchanged. A full-repository lint also reports existing findings in those files.

```powershell
.\.venv\Scripts\python -m pytest
.\.venv\Scripts\ruff check cipher tests data scripts web/e2e/employee.py --exclude "cipher/contracts,tests/gateway"
.\.venv\Scripts\ruff format --check cipher tests data scripts web/e2e/employee.py --exclude "cipher/contracts,tests/gateway"
npm run format:check --prefix web
npm run lint --prefix web
npm run build --prefix web
.\.venv\Scripts\python web/e2e/employee.py
.\.venv\Scripts\python scripts/benchmark_workspace.py
```

For full submission verification, build the official SQLite source first and run `python scripts/verify_submission.py --pack <official-zip>`. Docker, Node dependencies and Chrome are required. Results are saved under `docs/reports/submission.*`. Use `python scripts/benchmark_workspace.py --workers 4` for a concurrent local measurement.

The browser check uses Chrome, the local Saffron source read-only and a disposable application database. The optional `CIPHER_LOCAL_INTENT=0` setting selects rules-only task matching. The default local classifier uses a small vocabulary and can select only approved tasks.

See [API](docs/api.md), [employee rollout](docs/employee-roadmap.md), [web checks](web/README.md) and [PostgreSQL setup](docs/postgres.md).

Keep audit checkpoints in a separate trusted location. With the server HMAC key set, use `python scripts/audit_checkpoint.py create <new-file>` and `python scripts/audit_checkpoint.py verify <file>`. Verification detects removal or alteration of events through the checkpoint. Protect the key and checkpoint independently of the application database.

## Demo users

| User | Role | Sees |
|---|---|---|
| `arjun` | support | full names, last 4 digits of mobile, free text with identifiers scrubbed |
| `kavya` | analyst | hashed names; balances and amounts only as totals over groups of 5 or more |
| `farhan` | auditor | partial names and PANs, full balances; audit log and integrity |
| `leela` | kyc_officer | full identity fields, no balances |
| `meera` | security_admin | policies, discovery review, audit and comparison. **Never raw customer data** (separation of duties). |

## Architecture

```
Browser / CLI / Postman ──session cookie──► API (cipher/api)   role comes from the server session only
                                               │
                                               ▼
                                   Gateway (cipher/gateway)
            parse (SQLGlot, one SELECT, allow-listed nodes) → resolve columns against the policy →
            replace each table with a masked subquery → aggregate checks → transpile per engine
                                               │
                 ┌─────────────────────────────┼──────────────────────────────┐
                 ▼                             ▼                              ▼
     Adapters (cipher/adapters)     Post-fetch (cipher/gateway)     Audit (cipher/audit)
     SQLite ro · PostgreSQL ro      HMAC hash · scrub · k-suppress  hash chain, literal-free, fail-closed
                 │
                 ▼
     Source bank DB (never written)     App DB: users, sessions, policies, classifications, audit
```

| Folder | Responsibility |
|---|---|
| `cipher/contracts/` | Shared types and interfaces. Every module depends on the others only through these. |
| `cipher/discovery/` | Detectors, classifier, free-text scrubber |
| `cipher/gateway/` | Parse, resolve, rewrite, mask, aggregate checks, audit draft |
| `cipher/adapters/` | Read-only SQLite and PostgreSQL adapters, integrity fingerprints |
| `cipher/audit/` | Hash-chained audit sink and verifier |
| `cipher/api/`, `cipher/cli/` | FastAPI app (sessions, CSRF, throttling) and Typer CLI |
| `tests/` | Contract tests, gateway spec, attack suite (`tests/attacks/CATALOGUE.md`), API, discovery, live PostgreSQL |
| `web/` | React + Vite dashboard ([docs/design.md](docs/design.md)) |

## Security model

- **The source is read-only, enforced twice.** The connection itself can't write. The SQLGlot
  allow-list accepts exactly one `SELECT` that uses only approved syntax and functions.
- **No filtering on raw values.** Predicates run on masked subqueries, so
  `WHERE pan LIKE 'A%'` can't be used to probe hidden values. Hashed and scrubbed columns may
  appear only as plain output columns.
- **Fail-closed.** Unclassified or under-review columns are denied for every role. If the audit
  write fails, no data is returned.
- **No PII in logs, errors or audit records.** Errors carry a reason code and a fixed message.
  The audit stores the query with literals replaced by `?` and unknown identifiers by `_idN`.
- **The role comes from the server session,** never from the request. Role comparison runs on a
  server-built synthetic dataset, so the security admin never sees real rows.

The full design and the plan are in [docs/PLAN.md](docs/PLAN.md). The problem statement is in
[docs/problem-statement.pdf](docs/problem-statement.pdf).

## Configuration and data

Set variables in the server process using [.env.example](.env.example) as a reference.
Use a fresh app database for Saffron so earlier demo policies cannot carry over.
Keep the generated HMAC key stable across restarts and out of the browser.
Only use development cookies on loopback. Use HTTPS in deployment.

The API prefers Saffron when present. The examples above use Saffron column names.
The [SQLite schema](data/saffron_schema.sql) contains only structure. The organisers supply the rows separately.
The [app migration](cipher/api/migrations/001_workspace.sql) stores users, policies and cases separately from the source. Migration checksums are tracked in the app database.
Run the scan before querying. Use cipher scan --benchmark to score the selected SQLite dataset against its own hand-labelled reference.
See [web checks](web/README.md) for the browser suite.

## Origin, tools and limitations

Cipher targets ZENITH 2K26 BFSI-01. The organisers supplied the Saffron Bank dataset.
The frontend started from the Vite React and TypeScript template. Claude Code and OpenAI Codex
assisted with code, tests, interface design and documentation. The masking path uses local
rules and SQL parsing. It does not send bank rows to a model.
See [direct dependencies and licences](docs/dependencies.md). Before submission, the team should
confirm the model versions used, any additional reused material and the originality declaration.

Discovery uses samples and may miss rare values. Review ambiguous fields individually.
Free-text scrubbing can miss personal names. Discovery proposes groups with evidence for an administrator to approve. Uncertain fields remain blocked.
Set CIPHER_SAFFRON_PACK to the official ZIP before starting the disposable PostgreSQL demo. See [the two-engine setup](docs/postgres.md). The official check loads the pinned PostgreSQL scripts in an empty cluster and verifies both engines against SQLite.
