# Cipher: PII masking gateway (ZENITH 2K26, BFSI-01)

Read `docs/PLAN.md` first. The problem statement is `docs/problem-statement.pdf`.
Two agents build this repository: **Claude Code** and **Codex**. Each works in its own git worktree
and branch, and the user merges.

## Security rules (never break)

- Source bank databases are **read-only**. Never alter their schema or data, and never install
  extensions, create views or create temp tables in them. Policies, labels, users and audit go in the
  separate app DB.
- Read-only has two layers: the adapter connection (SQLite `mode=ro` + `PRAGMA query_only`,
  PostgreSQL SELECT-only role + `default_transaction_read_only`) **and** the SQLGlot allow-list.
  Never remove either one.
- Every user query is parsed with SQLGlot. Allowed: exactly one `SELECT` (CTEs and subqueries
  allowed), on approved tables, using approved functions. Everything else is denied.
- Each source table reference is replaced by a **masked subquery** before execution, so `WHERE`,
  `JOIN`, `ORDER BY` and `GROUP BY` only ever see masked values.
- `HASH` columns may appear only as plain output columns. `AGGREGATE_ONLY` columns may appear only
  inside approved aggregates, and groups smaller than `min_group` are suppressed.
- Columns that are unclassified or `NEEDS_REVIEW` are denied for every role (`RolePolicy.unreviewed_rule`)
  until a human reviews them, unless an admin set an explicit column rule.
- The role comes from the server session, never from the request body or a header the client
  controls.
- Raw PII never appears in API responses (beyond what the policy allows), logs, audit records,
  exceptions or error messages. The audit stores the **literal-free normalised query**
  (`cipher.contracts.audit.normalise_query`), never raw SQL.
- If the audit write fails, return no data (fail-closed).
- Unmasked values never reach the browser. The web app draws masks from server output only.

## Ownership

| Agent | Owns |
|---|---|
| Claude Code | `tests/gateway/` (the gateway spec), `docs/api.md`, `web/` (except `web/e2e/` and the screens listed for Codex) |
| Codex | `cipher/gateway/`, `cipher/api/`, `cipher/cli/`, `cipher/discovery/`, `cipher/adapters/`, `cipher/audit/`, `tests/attacks/`, `web/e2e/`, and in phase 4 the Login, Audit and Integrity screens |
| Shared | `data/`, `docs/`, `tests/contracts/` |

Split agreed on 2026-12-17 to save Claude budget: Claude writes specs (tests, API doc) and the
design-heavy UI and reviews the gateway once; Codex implements to those specs and runs every other
review with `codex exec`. Duet does not run on native Windows, so it is not used.

- `tests/gateway/` is the gateway's specification. Codex implements `cipher/gateway/` to pass it and
  must not edit, skip or weaken those tests. A test that looks wrong goes in `docs/handoff.md`.
- `cipher/api/` follows `docs/api.md`. A change to an endpoint's shape is agreed in the doc first.
- `cipher/contracts/` is **frozen** after phase 0. Ask the user before changing it, and explain why.
  Exception, approved by the user: Codex may change it once, for the fixes listed in
  `docs/codex/phase-2-overnight.md` task 1, each with a regression test in `tests/contracts/`.
- Do not edit the other agent's folders. Write the problem in `docs/handoff.md` (who, file, what,
  failing test) instead.
- Each module depends on the other modules **only through `cipher/contracts/`**. Tests may use
  in-memory fakes of the contracts.

## Code style

- Python 3.13, type hints everywhere, Pydantic v2 for data, `Protocol` for interfaces.
- No print debugging left in. Errors raised to the API carry a `reason_code` and a safe message only.
- Keep modules small: one responsibility per file.

## Design

- `web/` follows `docs/design.md`. Reuse its tokens and components; never hard-code colours.

## Done means

- `python -m pytest` passes, and every new behaviour has a test.
- Never weaken, skip or delete a test to make it pass. If a test is wrong, say so in `docs/handoff.md`.
- For the web: screenshots at desktop and phone width, and the checklist in `docs/PLAN.md` §8.

## Commands

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
.\.venv\Scripts\python data\generate.py            # builds data/bank.sqlite (stand-in dataset, used by tests)
.\.venv\Scripts\python data\load_saffron.py --pack <B1_Smart_Data_Masking_PII.zip>  # organisers' Saffron Bank data
.\.venv\Scripts\python -m pytest
```
