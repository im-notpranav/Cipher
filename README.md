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

Needs Python 3.13. Node 20+ only for the web app. Docker only for PostgreSQL.

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
.\.venv\Scripts\python data\generate.py      # builds data/bank.sqlite: 9 tables, ~100k transactions
.\.venv\Scripts\python -m pytest             # full test suite
```

Run the API and CLI with a local app database:

```powershell
$env:CIPHER_HMAC_KEY = .\.venv\Scripts\python -c "import secrets; print(secrets.token_hex(32))"
$env:CIPHER_DEV = "1"                         # allows non-HTTPS cookies on localhost
.\.venv\Scripts\cipher seed-users             # prints one generated password per demo user
.\.venv\Scripts\cipher scan --benchmark
.\.venv\Scripts\cipher integrity --baseline
.\.venv\Scripts\cipher query --as arjun "SELECT full_name, mobile FROM customers LIMIT 3"
.\.venv\Scripts\cipher serve --port 8000     # REST API on 127.0.0.1:8000
```

To test the API in Postman, import [docs/cipher.postman_collection.json](docs/cipher.postman_collection.json).
The endpoints are described in [docs/api.md](docs/api.md). The PostgreSQL setup is in
[docs/postgres.md](docs/postgres.md).

Web app (design preview, being wired to the API):

```powershell
cd web; npm install; npm run dev             # http://localhost:5180
```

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
