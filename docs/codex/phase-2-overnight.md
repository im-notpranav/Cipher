# Codex overnight brief: phases 2 and 3 (written 2026-12-18)

Paste this into Codex, in the `cipher-codex` working copy:

> Read `AGENTS.md`, `docs/PLAN.md`, `docs/api.md` and `docs/codex/phase-2-overnight.md`. First run
> `git merge main` (it brings the gateway spec, the API doc and these tasks). Then do tasks 1 to 7 in
> order, one commit per task, following the "Every task" rules. Stop and write in `docs/handoff.md`
> if something blocks you; do not work around a rule.

## Every task

1. Tests first where the task has no spec yet. `python -m pytest` must be green before each commit.
2. Never edit, skip, `xfail` or weaken a test you don't own (`tests/gateway/`, `tests/contracts/`
   except the additions task 1 asks for). If one looks wrong, explain it in `docs/handoff.md`.
3. AGENTS.md security rules hold throughout: source DBs read-only (two layers), role only from the
   server session, no raw values in responses, logs, audit records or exception text, fail-closed
   audit.
4. Review before committing. Run a fresh read-only review of your diff:

   ```powershell
   git diff main --stat; codex exec --sandbox read-only "Review the uncommitted diff in this repository against AGENTS.md and docs/api.md. Report only real defects: security (raw value leaks, role from client input, write access to the source DB, audit not fail-closed), correctness, and missing tests for new behaviour. For each give file:line, the failure scenario, and the fix. Say NO FINDINGS if there are none."
   ```

   Fix what it finds and run it again, at most 3 rounds per task. If `codex exec` is unavailable,
   do the same review yourself as a separate step and record the result in the commit message.
5. Commit message: `Phase 2 task N: <what>`, plus a short body. No secrets, no `.env`, no
   generated databases.

## Task 1: contract fixes (one-time exception to the freeze, approved by the user)

Fix the six high-severity items from your phase-0 review in `docs/handoff.md`, each with a
regression test in `tests/contracts/`. Decisions on the open questions:

- `unreviewed_rule` must be DENY: a validator rejects anything else. The admin escape hatch stays
  the explicit column rule.
- `resolve` rejects a record whose `column.key` doesn't match the key asked for. Policy keys
  (`column_rules`, `allowed_tables`) are normalised to lower case on load; ambiguous duplicates after
  normalising are rejected.
- Ties: when label rules share an action, the stricter parameters win (larger `min_group`; for
  PARTIAL keep only characters both rules show, and if nothing is left use REDACT).
- `normalise_query` is identifier-closed by default (unknown identifiers become `_idN`) and returns
  `UNPARSEABLE` for syntax it can't sanitise.
- `RawResult.__repr__` / `__str__` hide rows; `model_dump` / JSON serialisation of `RawResult` raises.
- SCRUB and HASH are post-fetch actions, so they are projection-only (the gateway spec already
  enforces this with `HASH_COLUMN_MISUSE`; document it in `policy.py`).

Additive changes the API needs (all optional fields, so existing code keeps working):

- `ResultColumn.show_first: int | None = None` and `show_last: int | None = None` (set for PARTIAL),
  so the UI never guesses from `X`.
- `MaskingResult.audit_seq: int | None = None` and `audit_hash: str | None = None`.
- `QueryDenied` gains a keyword `audit_seq: int | None = None`.
- `Gateway.run` gains keyword `as_role: str | None = None` (role comparison, see the spec).

Bump `CONTRACT_VERSION` to `1.1.0`. The medium-severity items and the integrity notes go to a
"phase 3" list in `docs/handoff.md` unless they're one-liners.

Ground truth (`tests/ground_truth.csv`), accepted as you recommended: `customers.pincode` becomes
PII_HIGH (pii_type ADDRESS, indirect identifier), `kyc.risk_rating` and `loans.interest_rate`
become FINANCIAL_CONFIDENTIAL. Names in ticket text stay a phase 5 NER item; until then the seeded
analyst and auditor policies REDACT `support_tickets.description`.

## Task 2: app DB, audit sink and the SQLite adapter

- `cipher/audit/`: `SqliteAuditSink` over the app DB (not the source DB) implementing `AuditSink`:
  atomic append with the chained hash, `verify`, `list` with filters. Concurrency-safe (one writer,
  `BEGIN IMMEDIATE`). Raises `AuditWriteError` on any failure.
- `cipher/adapters/sqlite.py`: `DatabaseAdapter` with `mode=ro` URI + `PRAGMA query_only=ON`,
  `execute` with `max_rows + 1` fetch and a timeout (progress handler), `introspect`, `sample`,
  `fingerprint` via `fingerprint_rows`. Errors never carry SQL or values.
- Tests: a write through the adapter fails at the connection layer even if handed raw SQL; the
  source file's bytes are unchanged after a full test run; chain tamper detection on the real sink.

## Task 3: the gateway (to `tests/gateway/`)

Implement `cipher/gateway/` so `python -m pytest tests/gateway` passes **unchanged**. The construction
API and the exact mask formats are at the top of `tests/gateway/gateway_fixtures.py` and
`test_gateway_spec.py`. Design (from `docs/PLAN.md`):

- Parse with SQLGlot in the adapter's dialect; exactly one SELECT (CTEs, subqueries, UNION allowed);
  allow-listed functions only.
- Resolve every column reference (qualify, expand `*`) to `table.column`, then `RolePolicy.resolve`.
- Replace every source table reference with a **masked subquery** that computes FULL / PARTIAL /
  REDACT in SQL, so `WHERE`, `JOIN`, `ORDER BY` and `GROUP BY` only see masked values. HASH and SCRUB
  are applied in Python after fetch, so those columns may only be plain output columns.
- AGGREGATE_ONLY: only inside SUM / AVG / COUNT / MIN / MAX; add a hidden `COUNT(*)` per group and
  drop groups below `min_group` (count them in `suppressed_groups`).
- Transpile to the target dialect, execute through the adapter, mask, audit, return. Exactly one
  audit event per call; if the audit write fails, raise `AUDIT_UNAVAILABLE` and return nothing.
- One module per responsibility: `parse.py`, `resolve.py`, `rewrite.py`, `masking.py`, `postfetch.py`,
  `aggregate.py`, `audit_draft.py`, `gateway.py`.

Then convert `tests/attacks/CATALOGUE.md` into `tests/attacks/test_attacks.py` against the real
gateway + SQLite adapter + `data/bank.sqlite`. Every attack must be blocked or return only masked
values. If an attack gets through, fix the gateway, never the attack.

Claude Code reviews this task's diff once in the morning, so leave a short design note at the top of
`cipher/gateway/__init__.py`.

## Task 4: classifier end to end

`cipher scan` path: classify every column of `data/bank.sqlite`, store records in the app DB, write
`docs/reports/discovery.md` with per-label precision and recall against `tests/ground_truth.csv`.
Target: at least 0.9 on both. Evidence details are fixed templates, never sampled values.

## Task 5: API and CLI (to `docs/api.md`)

`cipher/api/` (FastAPI) and `cipher/cli/` (Typer, entry point `cipher = cipher.cli.main:app`),
exactly as `docs/api.md` describes, including its "Tests the implementation must include" list
(`tests/api/`). Seed policies in `cipher/api/seed_policies.py` matching the role table in the doc and
the comparison screen (`web/src/lib/mock.ts` shows the intended masks). Preview samples are synthetic.

## Task 6: integrity baseline

`cipher integrity --baseline` stores per-table fingerprints for each connection in the app DB;
`cipher integrity` compares and reports. Test: running the whole query suite leaves every
fingerprint identical.

## Task 7: PostgreSQL (only if `docker info` works; otherwise note it in handoff and stop)

`docker-compose.yml` with PostgreSQL 17, a loader from `data/bank.sqlite`, a SELECT-only role with
`default_transaction_read_only=on`, and `cipher/adapters/postgres.py`. Tests: the same masked
results for the gateway spec queries on both engines, and the same integrity digest on both.

## Phase 4 (later, not tonight)

Login, Audit and Integrity screens in `web/` using the existing components (`web/src/components/`)
and `docs/design.md`, plus the Playwright e2e for the demo path in `web/e2e/`. Claude Code builds
Compare, Console, Overview, Policies and Discovery.
