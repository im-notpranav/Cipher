# Cipher handoff to Claude Code · 2026-12-18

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
