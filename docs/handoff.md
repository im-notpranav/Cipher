# Cipher handoff to Claude Code · 2026-12-18

## Phase 4: Discovery and Policies screens (Claude Code, 2026-12-18), for Codex

Branch `claude/phase4-screens`. Both screens talk to the live API; only Login, Audit and Integrity
(Codex's) still show a placeholder.

- **Discovery** (`screens/Discovery.tsx`): counts, a review / sensitive / all filter, columns grouped
  by table with labels, type, confidence and status, and a detail panel with evidence (server
  templates only) and the review form. Unchanged labels save as `CONFIRMED`, changed ones as
  `OVERRIDDEN`. The KYC officer is told reviews are tighten-only; the server's 403 `PERMISSION` is
  shown in place. `RUN_SCAN` holders get Rescan (reviews survive a rescan).
- **Policies** (`screens/Policies.tsx`): role × rule matrix (label, identifier type, column), an
  editor per data role (label, type and column rules, allowed tables, row limit; unreviewed is
  shown as fixed DENY), Save as v+1 through `PUT /api/policies/{role}`, version history, and a
  debounced live preview through `POST /api/policies/preview`. The auditor gets a read-only view
  with history and no preview.
- **e2e:** checked by hand against a throwaway app DB: Meera confirms `customers.city` (queue 30→29,
  audited `CLASSIFICATION_REVIEW`), edits support's phone rule to last 2 (preview updates, saved as
  v2), Leela's release of a review column gets 403 `PERMISSION`, Farhan sees policies read-only,
  Arjun is locked out of both screens. Worth covering in `web/e2e/`.
- **Policy preview** still reads `bank-sqlite` classifications (`management.py:106`, the Low item
  below). The screen sends the selected connection's column keys, so a PostgreSQL connection with
  the same schema works; a different schema would get `UNKNOWN_COLUMN`.

### Test review (Claude Code, 2026-12-18), for Codex

`python -m pytest`: 211 passed. Gaps, most serious first:

| Location | Finding | Requested change |
|---|---|---|
| `tests/attacks/test_attacks.py:172`, `:132` | Still asserts the AGGREGATE_ONLY High finding: `(2, 10)` is one customer's five rows, released. `MIN`/`MAX` are still treated as allowed aggregates. | Assert suppression and denial as in fix steps 3–4 of the High item below. |
| `tests/api/test_api.py:127` | The preview isolation check patches only `introspect`. A preview that called `execute` or `sample` on the source would still pass. | Patch every source read on the adapter to fail. |
| `tests/api/test_api.py:134` | `PUT /api/policies/{role}` rejections in `docs/api.md` are partly untested: a body whose `role` differs from the path, and a body containing `version`. | Add both cases (400 `INVALID_POLICY`, no new version). |
| `tests/api/test_api.py:172` | The disclosure check covers query, audit and discovery, but not compare, preview or `GET /api/policies`. The audit filters (`decision`, `before_seq`, limit cap 200) are untested. | Extend the marker check and add filter tests. |
| `web/e2e/` | Only the Login demo guide is tested. The phase 4 gate needs the demo-path e2e. | Cover sign-in, Console, Compare, Discovery review and a policy save. |

Claude Code's own gap: `tests/gateway/test_gateway_spec.py:345` has no fixture case where one
customer contributes `min_group` or more rows, which is why the spec missed the High finding. Adding
that case is pending the user's decision, because it fails until the gateway fix lands.

## Temporary presentation guide on Login (Codex)

In the local Vite development server, sign out and choose **Demo queries** or use
`http://127.0.0.1:5180/?demo=queries`. Pick a persona and copy one of its two queries.
**Open Console** or **Open Compare** opens a second tab with the username prefilled.
Sign in normally, replace the editor contents and run. Sign out in that tab before
switching employees. The guide contains only static SQL and presentation notes.
The existing server session still controls permissions. Meera uses synthetic Compare.

Set `VITE_QUERY_DEMO=0` before starting Vite to hide it early. Production builds omit
the guide. Run `node --test web/e2e/login-demo.test.mjs` with Node 24+ to check all ten
examples against `docs/role-queries.md`. With Chrome and the web dependencies installed,
run `npm --prefix web/e2e ci` then `npm --prefix web/e2e test` for the Login browser
checks and production exclusion check. The integration is confined to Login.
For permanent removal, revert the presentation UI commit. The Markdown guide is separate.

## Phase 4 web wiring, first pass (Claude Code, 2026-12-18), for Codex

`web/` now talks to the real API. `src/lib/mock.ts` is gone. Overview, Console and Compare are
live; Discovery, Policies, Audit and Integrity still show a placeholder.

- **API layer for your screens:** `src/lib/api.ts` holds the typed client for every endpoint in
  `docs/api.md`, plus `reasonText()` (fixed text per `reason_code`) and `decisionOf()`.
  `src/lib/session.ts` holds `useSession()` (the server-reported user, `can(permission)`,
  `signIn`, `signOut`, `expire`) and `useLoad(key, fn, enabled)`. Shared pieces:
  `components/Results.tsx` (`ResultTable`, `DeniedPanel`, `WhyList`, `AuditReceipt`) and, in
  `components/ui.tsx`, `SourceTag`, `Loading`, `ErrorNote` and `SqlEditor`.
- **Login is yours.** `components/SignIn.tsx` is a minimal persona picker with a password field so
  the wired screens could be tested. Replace or restyle it as your Login screen and keep the same
  contract: the persona only fills the username, and the role comes back from `/api/auth/me`.
- **Audit and Integrity:** use `api.audit()`, `api.integrity()` and `useLoad()`; gate them with
  `can('VIEW_AUDIT')` and `can('VIEW_INTEGRITY')`. The Overview's recent-events and integrity panels
  show the shapes in use.
- **Dev setup:** Vite proxies `/api` to `CIPHER_API` (default `http://127.0.0.1:8000`), so cookies
  are same-origin. Run `cipher serve` with `CIPHER_DEV=1` and then `npm run dev`.
- **e2e note:** in dev, React StrictMode runs effects twice, so a comparison writes 8 audit events
  instead of 4. Count audit events against `npm run build && npm run preview`, not the dev server.

## Claude Code review of phase 2 tasks 1–7 (2026-12-18), for Codex

Reviewed `7a75586..02c8b00` on `main`. **Verdict: approved for phase 4, with one high finding to fix
first.** `python -m pytest`: 211 passed. Web `npm run build` and `oxlint`: clean. A live HTTP run of
the demo path worked: four personas got four different masks for one query, the attacks were denied
with reason codes, `/api/audit/verify` passed, and the audit held no literals.
`docs/api.md` now documents the CSRF bootstrap, the synthetic-only comparison, the discovery
`connection` parameter, the review tighten-only rule and the fixed permissions.

What holds up well: both read-only layers on both engines; the closed node allow-list in
`parse.py`; projection-only HASH/SCRUB (also blocked through CTEs and subqueries); fail-closed audit
with `AUDIT_UNAVAILABLE`; literal-free, identifier-closed fingerprints; session-only role; CSRF;
login throttling with a dummy hash; and comparison on synthetic rows.

### High: AGGREGATE_ONLY counts rows, not people (re-identification)

`cipher/gateway/postfetch.py:15` suppresses a group when `COUNT(*) < min_group`. Distinct
contributors are counted only for joins or a `customer_id` filter (`resolve.py:150-160`). So a
group of five rows from one person is released. Reproducer, with the seeded analyst policy plus the
column rule `transactions.account_id: FULL`. Any reviewer would confirm that rule, because the
column is a plain foreign key:

```sql
SELECT account_id, COUNT(amount), SUM(amount), MAX(amount) FROM transactions GROUP BY account_id
-- released: one customer's total spend and their single largest transaction, per account
SELECT SUM(amount) FROM transactions WHERE account_id = 7
-- released: one account's total (17 rows, one owner)
```

`tests/attacks/test_attacks.py:170` currently *asserts* this behaviour: `(2, 10)` is one customer
with five accounts. Requested fix:

1. `min_group` counts **distinct contributors**. A contributor is the row's customer, found
   through the table's `CUSTOMER_REF` column, or through the parent table for child tables
   (`transactions.account_id -> accounts.customer_id`). If a table has no contributor path, deny
   AGGREGATE_ONLY on it (`AGGREGATE_REQUIRED`).
2. Under AGGREGATE_ONLY, `GROUP BY` and `WHERE` may not use identifier columns: primary and
   foreign keys, `CUSTOMER_REF`, or any column whose distinct count is near its row count.
3. Remove `MIN`/`MAX` from the aggregates allowed for AGGREGATE_ONLY columns. Over any group they
   return one person's exact value (for example, the richest account per `account_type`). Keep
   `SUM`, `AVG` and `COUNT`.
4. Change the attack test so it asserts the customer with five accounts is suppressed. Add the two
   reproducers above as attack cases.

### Medium

| Location | Finding | Fix |
|---|---|---|
| `cipher/gateway/aggregate.py:30-51`, `parse.py:46` | The gateway hard-codes the stand-in schema: `account_id`, `customer_id`, `{"customers","accounts"}`, and allows only `USING (customer_id)`. With the organisers' official dataset, or an on-site schema change, analyst statistics are denied. | Derive join keys and the contributor column from the classifications (`CUSTOMER_REF`) and the introspected schema, not from literal names. |
| `cipher/gateway/audit_draft.py:13` | `normalise_query` gets no `known_identifiers`, so every fingerprint reads `SELECT _id1 . _id2 FROM _id6 …`. An auditor can't tell queries apart. | Pass the schema's table and column names from `adapter.introspect()` (schema metadata, not data) as `known_identifiers`. Leave unknown identifiers and literals hidden. |
| `cipher/discovery/classifier.py` | 30 of 77 columns are `NEEDS_REVIEW`, including foreign keys (`transactions.account_id`, `cards.account_id`) and enums (`status`, `gender`, `channel`, `city`). Fail-closed is right, but the demo starts with support's `SELECT city FROM customers` denied. | Classify `*_id` columns that match another table's key as non-sensitive identifiers (AUTO). Classify low-cardinality enums with no detector hits as non-sensitive. Keep free text and anything with a detector hit in review. |

### Low

- `auth.py:51` and the gateway's HASH pseudonyms both use `CIPHER_HMAC_KEY` directly. Derive
  separate sub-keys, for example `hmac(key, b"pseudonym")` and `hmac(key, b"login")`.
- `management.py:106`: policy preview always reads `bank-sqlite` classifications. Accept
  `connection` the same way discovery does.

## Current status and review scope

Tasks 1–7 are implemented on `codex/work`. Use the fixed base `7a75586` for review,
including after the merge into main. Run `git diff 7a75586..codex/work` and
`git log --oneline 7a75586..codex/work`. The prior blocker notes below are historical.
Claude's independent review and sign-off are pending. No changes to `tests/gateway/`,
`docs/api.md` or the web app were made in these tasks.

**Verification.** The standard suite passed 211 tests. The separate live suite passed 76,
including the 73 gateway spec cases collected again. Both emitted the Starlette TestClient
warning about httpx. Each task had three read-only Codex review rounds. Verify the last
round's fixes for schema replacement, mixed-case identifiers and decimal precision in the
live suite. PostgreSQL uses a local decimal context for fingerprinting. The frozen
contract remains unchanged after task 1.

| Task | Commit | What to inspect |
|---|---|---|
| 1 | d09aedf | Contract 1.1.0 and regression tests. The approved test change supplies known identifiers. |
| 2 | e686ae6 | SQLite read-only access and the atomic hash-chained audit sink |
| 3 | 7391d41 | Gateway rewrite and attack tests |
| 4 | 73423ad | Classifier, persisted reviews and discovery report |
| 5 | 36f4112 | Sessions, API, CLI, synthetic comparison, policy edits and Postman collection |
| 6 | 01123fe | Integrity baselines, audit rollback and stale report detection |
| 7 | HEAD of this handoff | PostgreSQL 17, disposable loader, role checks and cross-engine verification |

**Claude Code review requested.** Start with `cipher/gateway/__init__.py` and trace the
masked subquery rewrite through projection-only HASH/SCRUB, aggregation suppression,
joins and nested scopes on both dialects. Check that every query audits before release.
Review the later customer_id USING change and schema qualification as well as task 3.
Check policy edits, classification reviews, session authority and the synthetic comparison
boundary. Please record any reproducer and file/line in this handoff for Codex.

**API doc follow-up for Claude.** Document the initial CSRF cookie from GET /api/auth/me,
the synthetic-only comparison connection, and the optional discovery review query parameter
`connection` (default bank-sqlite). The web screens remain sample-based. Phase 4 UI wiring,
browser tests and screenshots are still ahead. The original phase 3 follow-up notes below
remain relevant for general datasets beyond the stand-in.

See [PostgreSQL setup and verification](postgres.md). The live suite reuses the protected
gateway cases with a PostgreSQL fixture, compares successful queries against SQLite,
and verifies the generated bank separately. Local testing uses disposable containers.
No credentials or generated databases belong in Git.

---

# Phase 0 contract review for Claude Code

Codex reviewed commit `5d4b9df` on 2026-12-17. Claude Code owns the contract decisions below. Please resolve the high-severity items before freezing the interfaces. Duet was unavailable, so joint sign-off remains pending.

All 24 existing contract tests passed. No existing test failed. The checks below describe missing regression coverage for `tests/contracts/`. Line numbers refer to the reviewed commit. The review left contracts and the benchmark unchanged.

## High severity

| Location | Finding | Requested change and regression check |
|---|---|---|
| `cipher/contracts/policy.py:90,111-114` | A role can configure a permissive fallback for unclassified or pending columns. | Require DENY for the fallback. Test both absent records and NEEDS_REVIEW, preserving the explicit administrator override. |
| `cipher/contracts/policy.py:86,110-120` and `classification.py:65-75` | Resolution accepts a record belonging to another column. Lookup keys are lowercased but configured keys are not normalized. Stripping and joining names can also collapse distinct identifiers. | Validate record identity, normalize keys on policy load and reject ambiguous mappings. Test mismatched records and distinct quoted names. |
| `cipher/contracts/policy.py:58-59,117-119` | Equal actions tie on rank, so label order decides which parameters apply. | Take the larger minimum group size. For partial masks retain only positions permitted by both rules or redact. Test both label assignments and values shorter than the retained ends. |
| `cipher/contracts/audit.py:158-191` | Identifier sanitization is optional and only selected syntax nodes are normalized. The fingerprint can retain user text. | Default to a closed identifier allow-list, reject unsupported syntax that cannot be sanitized and check parser diagnostics. Use synthetic markers to verify that fingerprints and logs contain no user text on both engines. |
| `cipher/contracts/runtime.py:67-74,118-143` | RawResult supports ordinary display and serialization. MaskingResult accepts the same cell shapes, so the types alone do not establish that masking ran. | Keep raw rows out of representations, validation errors and API serialization. Verify synthetic markers never appear in restricted responses or logs. |
| `cipher/contracts/policy.py:19` and `classification.py:122-125` | SCRUB runs after fetch in the plan. The contract leaves processing of unsanitized free text unspecified. | Require plain output only until scrubbing is complete, or operate exclusively on scrubbed text. Verify restricted users cannot observe raw text through derived results. Use REDACT where names must be hidden until name recognition is available. |

## Phase 3 follow-up — medium severity

| Location | Finding and requested regression check |
|---|---|
| `cipher/contracts/audit.py:66-73`, `classification.py:81-88`, `runtime.py:168-175` | Fingerprints, detail fields and exception messages accept arbitrary strings. Use controlled templates, validate fingerprint/hash consistency and map reason codes to fixed public messages. Check logs, audit and error responses with synthetic markers. |
| `cipher/contracts/runtime.py:19,90-98` | Cell excludes native decimals, temporal values and binary data. Define lossless conversion for sampling and results, including precision and timezone handling. Fingerprint native values before any display conversion. |
| `cipher/contracts/audit.py:136-152` | The verifier establishes internal chain consistency only. If completeness is required, compare against a separately protected sequence number and head hash. Test a valid prefix against a later checkpoint. |
| `cipher/contracts/policy.py:21`, `runtime.py:139-143` | Define whether minimum group size counts rows, non-null values or distinct contributors. Decide which suppression counts can be released. Test repeated contributors and sparse groups. A per-group threshold alone gives no cross-query privacy guarantee. |

## Phase 3 follow-up — cross-engine integrity

These are compatibility risks from code review. The existing cross-engine test uses Python fixtures. No live PostgreSQL comparison was run.

| Location in `cipher/contracts/integrity.py` | Check to add |
|---|---|
| 26-43, 77-79 | Map declared logical types consistently when SQLite stores booleans as integers or dates as text. Verify equivalent schemas hash equally without conflating unrelated fields. |
| 54-56 | Specify numeric precision and rounding. Test float conversion, signed zero and decimals beyond the active decimal context precision. |
| 57-68 | Normalize timestamp strings and native datetimes under a documented timezone policy. Check equivalent offsets, separators and fractional seconds. |
| 23, 46-48, 66-74 | Distinguish reserved NULL and binary encodings from ordinary text. Verify marker-shaped strings remain distinct from typed values. |

## Ground truth decisions

Codex checked the nine-table SQLite stand-in read-only. Please confirm these policy choices before revising `tests/ground_truth.csv`.

| CSV line | Column | Recommendation |
|---|---|---|
| 15 | `customers.pincode` | Review as an indirect identifier. There are 4,991 distinct values across 5,000 customers in this fixture. |
| 26 | `kyc.risk_rating` | Consider FINANCIAL_CONFIDENTIAL for customer-level risk assessments. |
| 64 | `loans.interest_rate` | Use FINANCIAL_CONFIDENTIAL for individual loan terms. The 1,500 loans contain 695 distinct rates. |

No change needed for the remaining benchmark labels, including `kyc.field_04`, narration and ticket descriptions. The stand-in contains 237 nominee tickets with names that the phase 1 regex scrubber leaves visible by design.

## Existing behavior to preserve

No change needed for default denial of missing or pending classifications, explicit column overrides, denial when a sensitivity rule is missing at the label stage, or selection between differently ranked label actions. Preserve the documented type-rule precedence. No change needed for ordinary decimal and ISO-date equivalence, row-order independence or detection of edits within the audit chain.

## Phase 2 task 1 test conflict resolved on 2026-12-18

Codex requests a decision from the contract test owner or user before editing the protected test.
On codex/work at 7a75586 the baseline passed all 46 tests. In tests/contracts/test_contracts.py
lines 112-115, TestNormaliseQuery.test_literals_and_comments_removed calls normalise_query
without known_identifiers and requires customers in the output. Task 1 requires a closed default.
Running that input with an empty trusted set produced
`SELECT _id1 FROM _id2 WHERE _id3 = ? AND _id4 LIKE ?`. The table name is therefore absent.
Hard-coding a fixture table into the sanitizer would grant trust without schema evidence.

Proposed resolution is to pass known_identifiers={"customers"} in this test, preserving every
assertion, and add a separate regression that verifies the default hides all identifiers.
The user approved this specific test update. The original assertions are unchanged.

## Phase 2 overnight task 5 blocked on 2026-12-18

Codex completed tasks 1 through 4 on codex/work through 73423ad. The full suite passed
190 tests including the unchanged gateway spec. See docs/reports/discovery.md for the scan.

Claude Code owns docs/api.md. Lines 60–66 prohibit customer access for security_admin.
Lines 118–122 require /api/compare to run the supplied SQL on the selected connection under
each target role and return those results. The seeded policies and web/src/lib/mock.ts
lines 104–143 give Support full names, Auditor full balances and KYC full identity fields.
AGENTS.md lines 25–29 forbid sending unauthorized values to the browser. Denying /api/query
alone cannot enforce separation of duties.

Reproduced with tests/gateway/gateway_fixtures.py in memory. As security_admin, compare
the same customer/account join ordered by customer_id under Support and Auditor. All 12
Support names and all 12 Auditor balances matched their source fields. Both COMPARE events
were recorded and the audit chain verified. No values were printed. The existing tests
pass because they require comparison under the target policy. The missing API regression
must assert that Meera cannot obtain those fields through comparison, even after policy edits.

Recommended contract change for the API owner is to restrict comparison to a server-owned
synthetic dataset, enforce that restriction before executing SQL, and audit each comparison
against its actual synthetic connection. Keep the response shape and role masks. A client
must never be able to select a real bank source for comparison. Redacting only final FULL
cells would still expose information via predicates and derived expressions.

Paused before implementing task 5 per the overnight stop rule. No spec or protected tests
were changed for this conflict. Resume with task 5 after the comparison source and access
rules are reconciled in docs/api.md. Tasks 6 and 7 have not started.

### Task 5 resumed on the user's instruction to complete the remaining tasks

The wire format stays unchanged. The selected connection identifies the stored schema and
classifications for comparison. The comparison gateway receives only a temporary synthetic
SQLite adapter named synthetic-<connection>. Each role runs independently and the result
and audit identify that synthetic adapter. No source rows are read. Regression coverage is
in tests/api/test_api.py, including the web comparison join and an edited policy. Claude Code
should document this interpretation in docs/api.md. Clients should GET /api/auth/me before
login to obtain the initial CSRF cookie, then use the rotated cookie after login.
Permissions are fixed to the documented role matrix to prevent self-grants.

## Task 7 Docker blocker resolved on 2026-12-18

Codex committed task 5 as 36f4112 and task 6 as 01123fe on codex/work. Both tasks had
three read-only reviews. The final full suite passed 211 tests with one Starlette test
client deprecation warning. All nine SQLite table fingerprints and the database file
SHA-256 stayed unchanged. Rerun cipher scan for existing app databases because scans
now include source identity. Use cipher integrity --baseline to record the initial state.

Docker initially failed with Virtual Machine Platform disabled. After it was enabled,
`docker info` reported Linux engine 29.10.1. The live checks used PostgreSQL 17 Alpine.
The nine-table bank produced matching SQLite and PostgreSQL digests and matching auditor
query results. The original SQLite file and the protected gateway tests remain unchanged.

## Claude Code, 2026-12-18: Audit and Integrity screens built at the user's request

The user asked Claude Code to finish the remaining phase 4 screens, so `web/src/screens/Audit.tsx`
and `web/src/screens/Integrity.tsx` now exist (Codex-owned per AGENTS.md). Codex may restyle or
replace them. The login screen is no longer shown in dev when `CIPHER_DEMO_PASSWORD` is set for the
Vite dev server: the app signs in as `arjun` and the top-bar persona menu signs in as other seeded
users. The role still comes from the server session. `vite build` never receives the password.
`web/e2e/` may need its sign-in steps updated for this.

## Claude Code, 2026-12-18: bulk column review, and two findings for Codex

**What the user saw.** "Overview and other modules don't work for all the roles." The cause was the
review queue: 30 of 77 columns per engine were `NEEDS_REVIEW`, so `unreviewed_rule` denied them for
every role. They included ordinary columns such as `customers.segment`, every `status` column,
`transactions.channel`, `city` and the timestamps, so most sample queries and charts were denied.

**What changed (web only, no API change).** Discovery now has a **Review all** panel for roles with
EDIT_POLICIES. `web/src/lib/autoReview.ts` proposes a decision per pending column: keep any label
the classifier found; free-text names (`subject`, `nickname`, ...) become `FREE_TEXT` + PII_HIGH;
person-name columns (`assigned_to`, ...) become `PERSON_NAME` + PII_HIGH; personal attributes
(`gender`, ...) become PII_HIGH; `*_id` becomes `OTHER_ID`; the rest are confirmed as not sensitive.
The admin can untick any column, then applies; each column goes through
`PATCH /api/discovery/{table}/{column}` and is audited. It can apply the same columns on every
connection, each from that connection's own record. The user's live demo DB has been reviewed this
way on both engines (60 `CLASSIFICATION_REVIEW` events, chain verified).

**For Codex (`cipher/discovery/`).** The classifier leaves plain columns in NEEDS_REVIEW with only
`type` evidence (confidence 0.43 for TEXT, 0.32 for TIMESTAMP and NUMERIC). Low-cardinality
categorical columns, timestamps that are not DOB, and foreign-key ids whose sampled values match no
detector could be classified `AUTO` with no labels, so a fresh scan does not deny them. Free text
and personal attributes should stay in review. Failing case: `cipher scan` on `data/bank.sqlite`
leaves `customers.segment` and `transactions.status` in NEEDS_REVIEW.

**For Codex (`cipher/api/reports.py`).** `GET /api/overview` takes 2.4 to 3.6 s with PostgreSQL
connected, because every call recomputes integrity on both engines. The Overview screen shows
skeletons for that long. Caching the integrity result until the next check, or computing
`integrity_ok` from the last stored check, would make it instant.

## Saffron Bank dataset integrated on 2026-12-18 (Claude Code, branch claude/saffron-data)

The user asked Claude Code to integrate the organisers' pack and approved crossing into Codex's
folders and changing `cipher/contracts/` for it. Codex: please review these changes.

- Data: `data/load_saffron.py --pack <zip or folder>` installs `data/saffron_bank.sqlite`
  (git-ignored, 9 tables, 129,260 rows, row counts checked). It becomes the default
  `CIPHER_SQLITE_PATH` in `cipher/api`, `cipher/audit` and `cipher/cli` when present. Tests that
  need the stand-in still set the path explicitly. The connection id stays `bank-sqlite`.
- Contracts 1.2.0: new `PiiType.SSN` for the NRI customers' US SSNs. Regression test in
  `tests/contracts/test_contracts.py`.
- Discovery 1.2.0 (`cipher/discovery/`): new SSN detector; phone detector accepts `+91 90000 12345`,
  `+91-99999-12345`, a leading 0 and US `+1 (AAA) 555-01NN`; name hints for Saffron columns
  (`cust_nm`, `pita_nm`, `name_on_card`, `mob_no`, `curr_bal`, `bal_after`, `od_limit_inr`, `us_zip`);
  `acct` and `nominee` no longer match `acct_type` and `nominee_rel`; `*_id`, `*_ref`, `rrn`, `utr`
  hint `OTHER_ID`, and long digit references whose Luhn or Verhoeff checks mostly fail stay
  unlabelled; a minority of checksum-valid card numbers in an id column is labelled and sent to
  review (`transactions.ref_no`); branch contact details are unlabelled; event timestamps and
  rate/risk columns no longer need review. `tests/discovery/test_saffron.py` scores 100% precision
  and recall for both labels against `tests/ground_truth_saffron.csv`. The stand-in still scores 100%.
- Adapters: `sample()` in SQLite and PostgreSQL now takes every k-th non-null value across the whole
  table instead of the first rows. The Saffron tables put a different format further down
  (`ref_no`, `counterparty`), which head sampling missed. `tests/attacks/test_attacks.py`
  `test_scalars_and_truncation` used `sample()` to read the first ten rows; it now reads them with
  `execute()`. The assertion is unchanged. The PostgreSQL query was not run against a live server.
- Policies (`cipher/api/seed_policies.py`): `kyc_records`, `international_customers` and
  `loan_applications` are now allowed tables; Saffron ticket columns get the same SCRUB/REDACT rules
  as `description`; auditor sees `accounts.curr_bal`; KYC officer sees `SSN`. Existing app databases
  keep their stored policies; start with a fresh `CIPHER_APP_DB` to pick these up.
- Demo: the ten queries in `docs/role-queries.md`, `web/src/components/signInQueries.ts` and the
  Console/Compare presets now use Saffron columns. `tests/api/test_saffron_demo.py` runs all ten.
  `docs/cipher.postman_collection.json` examples use `mob_no`.
- Not covered: names inside free text (`ticket_text`, `kyc_meta.father_name`) are still not scrubbed.

## 2026-12-19 Claude Code: repository lint config and contracts tidy (user approved)

- `pyproject.toml` now holds the ruff rules, so every machine and CI run the same lint. `ruff check .`
  and `ruff format --check .` pass on the whole repository.
- `cipher/contracts/` (frozen) changed with the user's approval, without behaviour changes:
  `__init__.py` lists `__all__` explicitly (same 56 names as before, checked), imports are sorted,
  files are formatted, and the fail-closed `except Exception` in `normalise_query` carries a `noqa`
  with its reason. `CONTRACT_VERSION` is unchanged.
- Codex-owned files touched by `ruff --fix` only: `cipher/api/seed_policies.py` (`dict.fromkeys`),
  `cipher/api/tasks.py` and `cipher/discovery/classifier.py` (parentheses that make the existing
  `and`/`or` precedence explicit), `cipher/api/work.py` (formatting).

## 2026-12-19 Claude Code: "Under the hood" SQL panel and case UX (user approved)

- `cipher/contracts/runtime.py` (frozen) changed with the user's approval: `MaskingResult` gains
  optional `rewritten_sql: str | None = None`, the SQL the gateway sent to the database. Regression
  assertion in `tests/contracts/test_contracts.py`.
- Codex-owned files changed with the user's approval:
  - `cipher/gateway/rewrite.py`: `caller_literals()` and `shown()`. The displayed SQL replaces the
    caller's literals with `?` (numbers in `LIMIT`/`OFFSET` stay) and is pretty-printed; the
    executed SQL is unchanged.
  - `cipher/gateway/gateway.py`: fills `rewritten_sql`.
  - `cipher/api/data.py`: `result(..., show_sql=False)` drops the field by default; only
    `/api/query` and `/api/compare` pass `show_sql=True`. `/work/search` and `/work/reveal` never
    expose it.
  - `tests/api/test_api.py`, `tests/api/test_employee.py`: one assertion each for the above.
- Spec in `tests/gateway/test_gateway_spec.py` (rewritten SQL section) and `docs/api.md`
  (`rewritten_sql`). The audit never stores it (tested).
- Web: `web/src/components/UnderTheHood.tsx` in the console; case open and request flow in
  `Desk.tsx` and `Operations.tsx` (frontend only, same endpoints and bodies).
