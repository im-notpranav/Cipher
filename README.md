# Cipher: smart data masking for PII protection

Cipher is a read-only security gateway between bank employees and the bank database. It was built
for **ZENITH 2K26, track BFSI-01 (Smart Data Masking System for PII Protection)**.

Cipher finds sensitive columns automatically. It masks every query result according to the
employee's role, and it never changes the source data. It writes a tamper-evident audit trail. It
proves on SQLite and PostgreSQL that the source is unchanged.

> **Submission ZIP layout.** The ZIP root holds this `README.md`, `.gitignore` and `FULL_CODE/`.
> All source code, tests and dependency files are in `FULL_CODE/`. Open a terminal in
> `FULL_CODE/` before you run any command below. Every path in this README is relative to that
> folder. BFSI-01 asks for no prediction files, so the ZIP has no `submission/` folder.

## Contents

1. [The problem and what Cipher does](#1-the-problem-and-what-cipher-does)
2. [How Cipher meets the requirements](#2-how-cipher-meets-the-requirements)
3. [Run it](#3-run-it)
4. [Run the tests and quality checks](#4-run-the-tests-and-quality-checks)
5. [Architecture](#5-architecture)
6. [Security model](#6-security-model)
7. [AI usage, reused code and licences](#7-ai-usage-reused-code-and-licences)
8. [Limitations and known issues](#8-limitations-and-known-issues)
9. [Further documents](#9-further-documents)

## 1. The problem and what Cipher does

A bank has one customer database and many employees. Each employee needs only part of the data.
A support agent needs a customer's name and the last four digits of the phone number. The agent
does not need the PAN or the balance. The original records must stay unchanged, and every access
must be recorded.

Cipher sits between the employee and the database:

1. **Discover.** Cipher reads the schema and a small sample of values. It labels each column
   `PII_HIGH`, `FINANCIAL_CONFIDENTIAL` or not sensitive. Uncertain columns go to a review queue
   and stay blocked until a person reviews them.
2. **Mask.** An employee signs in and asks a question. Cipher parses the query, rewrites it so
   every table becomes a masked subquery, and runs it on a read-only connection. Each role sees a
   different version of the same result: full, partial, redacted, keyed hash, totals only, or
   denied.
3. **Prove.** Every decision goes into a hash-chained audit log in a separate database. An
   integrity check compares schema, row counts and a content fingerprint before and after a
   session, on both engines.

## 2. How Cipher meets the requirements

| Expected outcome | What Cipher does | How to see it |
|---|---|---|
| 1. Automatic classification | Combines schema clues with sampled-value detectors for Indian identifiers: PAN, Aadhaar (Verhoeff check), IFSC, mobile, card (Luhn check), UPI, GSTIN, passport, voter ID, email and date of birth. Uncertain columns go to a review queue and are denied until reviewed. | `cipher scan --benchmark` scores the scan against hand-labelled ground truth (`tests/ground_truth.csv`, `tests/ground_truth_saffron.csv`). Results: [discovery report](docs/reports/discovery.md), [Saffron report](docs/reports/saffron.md), [validation report](docs/reports/validation.md). The badly named `kyc.field_04` is found as Aadhaar. |
| 2. Role-based masking | Parses each query with SQLGlot and replaces every table with a **masked subquery**. `WHERE`, `JOIN`, `ORDER BY` and `GROUP BY` therefore see only masked values. Actions: full, partial, redact, keyed hash (HMAC-SHA256), aggregate-only (groups of at least *k*), free-text scrub and deny. | The **Compare** screen runs one query as support, analyst, auditor and KYC officer side by side. The console's **Under the hood** panel shows each pipeline stage and the masked SQL sent to the database, with typed values shown as `?`. See [role queries](docs/role-queries.md). |
| 3. Two engines and integrity | SQLite (`mode=ro` and `PRAGMA query_only`) and PostgreSQL 17 (SELECT-only role and `default_transaction_read_only`). Per-table schema hash, row count and an order-independent content fingerprint that matches across engines. | `cipher integrity --baseline`, then `cipher integrity` after the session. `tests/postgres/live.py` compares both engines. |
| 4. Audit trail | Logs every query, comparison, sign-in, scan, review and policy change in a hash-chained table in a **separate** app database. The log stores the literal-free normalised query, never raw SQL, values or rows. If the audit write fails, no data is returned. | `cipher audit verify`, `GET /api/audit/verify` and the **Audit** screen. |

**Use of the provided dataset.** Cipher runs on the organisers' Saffron Bank pack: 9 tables and
about 100,000 transactions. `data/load_saffron.py` installs the pack's SQLite database and checks
every table's row count. `data/load_postgres.py` loads the pack's PostgreSQL scripts into a
disposable PostgreSQL 17 cluster. A generated stand-in bank (`data/generate.py`) with the same
shape lets the test suite run without the pack.

## 3. Run it

### Prerequisites

- Python 3.13 (3.12 or newer works)
- Node.js 24 or newer, for the web app
- Docker Desktop, only for the PostgreSQL engine
- The organisers' pack `B1_Smart_Data_Masking_PII.zip`. It is not in the repository. Put it in
  this folder or pass its path.

### Install

Windows PowerShell, from `FULL_CODE/` (or the repository root):

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements-lock.txt
.\.venv\Scripts\python -m pip install --no-deps -e .
npm ci --prefix web
```

`requirements-lock.txt` pins every Python package the team tested with.
`pyproject.toml` lists the direct dependencies. `web/package-lock.json` pins the web packages.

### Data location

| File | Made by | Used for |
|---|---|---|
| `data/saffron_bank.sqlite` | `python data\load_saffron.py --pack <zip>` | The organisers' dataset, opened read-only |
| `data/bank.sqlite` | `python data\generate.py` | Generated stand-in bank used by the tests |
| App database (`CIPHER_APP_DB`) | Created on first start | Users, sessions, policies, labels and audit |

```powershell
.\.venv\Scripts\python data\load_saffron.py --pack ".\B1_Smart_Data_Masking_PII.zip"
.\.venv\Scripts\python data\generate.py
```

**No pack?** Everything also runs on the generated stand-in bank. Use
`data\bank.sqlite` wherever this README says `data\saffron_bank.sqlite`. The stand-in has the
same nine-table shape, so the screens, masking, audit and integrity checks all work.

Git ignores all database files. The SQLite schema is in
[data/saffron_schema.sql](data/saffron_schema.sql). The app-database migration is in
[cipher/api/migrations/001_workspace.sql](cipher/api/migrations/001_workspace.sql).

### Environment variables

Set these in the server process. [.env.example](.env.example) lists them with safe defaults.
Cipher reads them from the process environment and does not load a `.env` file.

| Variable | Required | Meaning |
|---|---|---|
| `CIPHER_HMAC_KEY` | Yes | Key for keyed-hash masking and audit checkpoints. Empty means hashing fails closed. Keep it stable for the life of the app database. |
| `CIPHER_APP_DB` | Yes | Path of the separate app database |
| `CIPHER_SQLITE_PATH` | Yes | Path of the source SQLite bank, opened read-only |
| `CIPHER_PG_DSN` | No | Read-only PostgreSQL connection for the second engine |
| `CIPHER_DEMO`, `CIPHER_DEMO_PASSWORD` | Local demo only | Seed demo employees with one shared password |
| `CIPHER_DEV` | Local demo only | `1` allows cookies without HTTPS on loopback. Leave it unset in deployment. |
| `CIPHER_TOTP_<USERNAME>` | Production | Base32 TOTP secret per employee, at least 20 decoded bytes |
| `CIPHER_LOCAL_INTENT` | No | `0` selects rules-only task matching in the employee workspace |

### Start the demo

Terminal 1, the API:

```powershell
$env:CIPHER_HMAC_KEY = .\.venv\Scripts\python -c "import secrets; print(secrets.token_hex(32))"
$env:CIPHER_DEMO_PASSWORD = .\.venv\Scripts\python -c "import secrets; print(secrets.token_urlsafe(20))"
$env:CIPHER_DEMO = "1"
$env:CIPHER_DEV = "1"
$env:CIPHER_SQLITE_PATH = (Resolve-Path data\saffron_bank.sqlite).Path  # or data\bank.sqlite
$env:CIPHER_APP_DB = Join-Path (Get-Location) "cipher_saffron_app.db"
echo $env:CIPHER_DEMO_PASSWORD
.\.venv\Scripts\cipher seed-users
.\.venv\Scripts\cipher scan
.\.venv\Scripts\cipher integrity --baseline
.\.venv\Scripts\cipher serve --port 8000
```

Terminal 2, the web app:

```powershell
npm run dev --prefix web
```

Open http://localhost:5180 and sign in as a demo employee with the printed password. The API
binds to `127.0.0.1` only. Vite forwards `/api` to it, so the browser talks to one origin.

To add PostgreSQL as the second engine, follow [docs/postgres.md](docs/postgres.md). It starts a
disposable in-memory PostgreSQL 17 on loopback, loads the pack and sets `CIPHER_PG_DSN`.

Other ways in: the `cipher` CLI (`scan`, `query`, `integrity`, `audit verify`, `postman`,
`serve`) and the Postman collection
[docs/cipher.postman_collection.json](docs/cipher.postman_collection.json). The REST API is
described in [docs/api.md](docs/api.md).

### Demo users

| User | Role | Sees |
|---|---|---|
| `arjun` | support | Full names, last 4 digits of mobile, free text with identifiers scrubbed |
| `kavya` | analyst | Hashed names. Balances and amounts only as totals over groups of 5 or more. |
| `farhan` | auditor | Partial names and PANs, full balances, the audit log and integrity |
| `leela` | kyc_officer | Full identity fields, no balances |
| `meera` | security_admin | Policies, discovery review, audit and comparison. **Never raw customer data** (separation of duties). |

### Suggested demonstration order

1. **Discovery:** scan the database and review the detected `PII_HIGH` and
   `FINANCIAL_CONFIDENTIAL` columns.
2. **Compare:** run one query as support and as auditor.
3. Run a denied request, for example a filter on a hashed column. The gateway refuses it with a
   reason code, and **Under the hood** shows the stage that stopped it.
4. Repeat the query on the PostgreSQL connection.
5. **Audit** and **Integrity:** show the audit chain and the before-and-after fingerprints.

## 4. Run the tests and quality checks

```powershell
.\.venv\Scripts\python -m pytest
.\.venv\Scripts\ruff check .
.\.venv\Scripts\ruff format --check .
npm run format:check --prefix web
npm run lint --prefix web
npm run build --prefix web
```

The ruff rules live in `pyproject.toml`, so every machine runs the same checks. The whole
repository passes them. GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml))
runs the lint, format, test and web build steps on every push to `main`.

The Python suite has 256 tests: contract tests, the gateway specification, an attack catalogue
([tests/attacks/CATALOGUE.md](tests/attacks/CATALOGUE.md)), API, discovery, migrations and
packaging. On a fresh clone without the official pack, 226 pass and the 30 tests that need the
pack are skipped. Load the pack with `data/load_saffron.py` to run them.

Further checks:

- `python -m pytest tests/postgres/live.py` runs the gateway tests on a live PostgreSQL in Docker.
- `python data\evaluate.py` measures discovery and masking accuracy and writes
  [docs/reports/validation.md](docs/reports/validation.md). The report holds counts only, never
  values.
- `python web/e2e/employee.py` runs the browser check against a production build.
- `python scripts/verify_submission.py --pack <zip>` runs every check on the official dataset and
  writes `docs/reports/submission.*`.

## 5. Architecture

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

| Layer | Folder | Responsibility |
|---|---|---|
| Interface | `web/` | React and Vite dashboard. It draws masks from server output only. See [docs/design.md](docs/design.md). |
| Interface | `cipher/api/` | FastAPI routes, sessions, CSRF and rate limits, request validation |
| Interface | `cipher/cli/` | Typer CLI |
| Core logic | `cipher/gateway/` | Parse, resolve, rewrite, mask, aggregate checks, audit draft |
| Core logic | `cipher/discovery/` | Detectors, classifier, free-text scrubber |
| Data | `cipher/adapters/` | Read-only SQLite and PostgreSQL adapters, integrity fingerprints |
| Data | `cipher/audit/` | Hash-chained audit sink and verifier |
| Shared | `cipher/contracts/` | Pydantic types and `Protocol` interfaces. Modules depend on each other only through these. |
| Tests | `tests/` | Contracts, gateway spec, attacks, API, discovery, live PostgreSQL |
| Tools | `data/`, `scripts/` | Dataset loaders, evaluation, submission checks and packaging |

The core logic and data layers import no web framework. The gateway tests run them against
in-memory fakes of the contracts.

## 6. Security model

**Data protection**

- **The source is read-only, enforced twice.** The connection itself cannot write. The SQLGlot
  allow-list accepts exactly one `SELECT` that uses only approved syntax and functions.
- **No filtering on raw values.** Predicates run on masked subqueries, so
  `WHERE pan LIKE 'A%'` cannot probe hidden values. Hashed and scrubbed columns may appear only as
  plain output columns.
- **Fail-closed.** Unclassified or under-review columns are denied for every role. If the audit
  write fails, no data is returned.
- **No PII in logs, errors or audit records.** Errors carry a reason code and a fixed message.
  The audit stores the query with literals replaced by `?` and unknown identifiers by `_idN`.
- **Unmasked values never reach the browser.** Role comparison for the security admin runs on a
  server-built synthetic dataset.

**Access**

- The role comes from the server session, never from the request body or a client header.
  Hiding a button in the UI is never the access check.
- Passwords are hashed with Argon2. Production sign-in also needs a TOTP code.
- Session cookies are `HttpOnly`, `SameSite=Strict` and `Secure` unless `CIPHER_DEV=1`.
  State-changing requests need a CSRF token. Repeated failed sign-ins get HTTP 429.
- The API adds no CORS headers, so browsers refuse cross-origin calls. The web app reaches the
  API through the same origin.
- Debug surfaces are off: no interactive API docs, no OpenAPI schema, no access log. The server
  binds to `127.0.0.1`.
- The PostgreSQL demo binds to loopback and logs no statements. For a remote database, put
  `sslmode=verify-full` in `CIPHER_PG_DSN`.

**Inputs and execution**

- Pydantic models check the type, length, range and allowed values of every request field.
- User SQL is never run as written. It is parsed, checked against the allow-list and rebuilt.
  Other SQL uses bound parameters or catalogue identifiers quoted by the driver.
- No user input or model output reaches `eval`, `exec`, a shell or unsafe deserialisation.
  Helper scripts start `git`, `docker` and `npm` with fixed argument lists, never through a
  shell.

**Secrets**

- Secrets come from environment variables only. `.env.example` holds safe placeholders.
  `.env` and `.env.*` are ignored by Git.
- A scan of the tracked files and the Git history found no committed password, key, token,
  `.env` file or database file.

## 7. AI usage, reused code and licences

**AI coding assistants.** The team used two AI coding agents during the hackathon:

- **Claude Code** (Anthropic, Claude Opus models) wrote the gateway specification tests, the API
  document, the web interface, documentation and reviews.
- **OpenAI Codex** (CLI agent; mainly GPT-6.3 Astra `gpt-6.3-astra`, and GPT-6 Luna `gpt-6-luna`
  in later sessions) implemented the gateway, API, CLI, discovery, adapters and audit modules
  against those tests. It also contributed to the web interface, testing and code reviews.

The agents' working rules are in [AGENTS.md](AGENTS.md). Their handoff notes are in
[docs/handoff.md](docs/handoff.md) and [docs/codex/](docs/codex/). The team members directed the
work, reviewed the changes and merged them.

**AI in the product.** Cipher calls no AI model or external AI API at run time. Discovery uses
regular expressions, checksum validation and schema clues, which the problem statement allows.
The employee workspace matches plain-English requests to approved tasks with a small local
vocabulary. Bank rows are never sent to any model.

**Licence.** Cipher is released under the [MIT licence](LICENSE).

**Reused code and templates.** The web app started from the official Vite React and TypeScript
template (MIT). Everything else was written for this hackathon. Open-source libraries are listed
with versions and licences in [docs/dependencies.md](docs/dependencies.md). Main licences: MIT,
BSD-3-Clause and Apache-2.0. `psycopg` is LGPL-3.0 and is used unmodified as a library. The fonts
are OFL-1.1.

**Dataset.** The organisers supplied the synthetic Saffron Bank dataset. It is not redistributed
in this repository.

**Originality declaration.** The team declares that the application code was written for
ZENITH 2K26. It contains no application code from past projects, other hackathons or other teams.

## 8. Limitations and known issues

- Discovery samples values, so it can miss rare formats. Ambiguous columns stay blocked until an
  administrator reviews them.
- Free-text scrubbing finds structured identifiers reliably. It can miss personal names inside
  free text.
- Cipher supports SQLite and PostgreSQL. MySQL is not supported.
- The query language is an allow-listed subset of `SELECT`. Syntax outside the allow-list is
  refused by design.
- The app offers no authenticator enrollment or password recovery. An operator provisions TOTP
  secrets.
- Demo mode (`CIPHER_DEMO=1`) gives every demo user one shared password. Use it only on a local
  machine.
- The Policies, Discovery and Operations screens are split into sub-components under
  `web/src/screens/policies/`, `discovery/` and `operations/`. The main `Policies.tsx` and
  `Desk.tsx` components are still over 500 lines and could be split further.

## 9. Further documents

| Document | Contents |
|---|---|
| [docs/PLAN.md](docs/PLAN.md) | Full design and build plan |
| [docs/problem-statement.pdf](docs/problem-statement.pdf) | The BFSI-01 problem statement |
| [docs/api.md](docs/api.md) | REST API reference |
| [docs/postgres.md](docs/postgres.md) | Two-engine PostgreSQL setup |
| [docs/role-queries.md](docs/role-queries.md) | Example queries per role |
| [docs/employee-roadmap.md](docs/employee-roadmap.md) | Employee rollout plan |
| [docs/demo-qa.md](docs/demo-qa.md) | Demo script and jury questions |
| [docs/dependencies.md](docs/dependencies.md) | Dependencies and licences |
| [web/README.md](web/README.md) | Web app checks |

### Audit checkpoints

Keep audit checkpoints in a separate trusted location. With the server HMAC key set, run
`python scripts/audit_checkpoint.py create <new-file>` and
`python scripts/audit_checkpoint.py verify <file>`. Verification detects removed or altered
events up to the checkpoint. Protect the key and the checkpoint separately from the app database.

### Build the submission ZIP

Commit all work first. Then run:

```powershell
.\.venv\Scripts\python scripts\package_submission.py --team-id <TEAM_ID>
```

The script clones the repository fresh and writes `dist_submission/<TEAM_ID>_BFSI01.zip`. It puts
`README.md` and `.gitignore` at the ZIP root and everything else in `FULL_CODE/`. It refuses to
build if the clone holds a database, an `.env` file, installed dependencies, build output or
anything that looks like a credential.
