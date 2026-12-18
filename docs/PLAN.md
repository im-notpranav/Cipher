# Cipher: build plan (BFSI-01, Claude Code + Codex)

Revised 17 Dec 2026. This replaces `BFSI-01 build plan Claude Code + Codex.pdf`. The problem
statement is in `docs/problem-statement.pdf`.

**Cipher** is a security gateway between bank employees and the bank database. It finds sensitive
columns automatically, masks query results by role, and never changes the source data. It also
writes a tamper-evident audit trail and proves on two database engines that the source is unchanged.

---

## 1. Review of the original plan

### What it gets right (kept)

| Decision | Why it is right |
|---|---|
| A SQLGlot gateway that replaces each table with a masked subquery | Filtering, sorting and joining then act on *masked* values, so `WHERE pan LIKE 'A%'` cannot be used as an oracle. This is the strongest design choice in the plan. |
| Keyed-hash columns allowed only as plain output columns | The source DB has no portable HMAC, and adding `pgcrypto` would alter the source. Python does the hashing after the fetch, so those columns cannot be filtered on. |
| Unclassified columns denied; audit failure returns no data | Fail-closed is what a bank judge expects. |
| The agent that attacks the gateway is not the one that wrote it | It finds real leaks. |
| Frozen contracts, separate folders per agent, worktrees | Two agents can work in parallel without merge conflicts. |
| Hand-labelled ground truth with precision/recall | It proves outcome 1 ("check classifications against known data"). |

### Gaps and risks (fixed in this plan)

| # | Problem in the original | Fix |
|---|---|---|
| 1 | **The analyst policy cannot work.** The problem statement shows analysts get *approved totals / statistics* of balances. The plan has no masking action for this, and `SUM()` over a redacted column returns nothing. | New action **`AGGREGATE_ONLY(min_group=5)`**: the raw column may appear only inside `SUM/AVG/COUNT/MIN/MAX`, and groups smaller than k are suppressed. This prevents `GROUP BY customer_id` from re-identifying one person. |
| 2 | **The audit log can leak PII.** The plan stores "the query", but `WHERE pan='ABCDE1234F'` puts a PAN into the log, which the rules forbid. | Store the SQLGlot-**normalised query with literals replaced by `?`**, plus its hash. Never store raw SQL, bound values, or result rows. |
| 3 | **Read-only depends on the parser alone.** One SQLGlot bug would let a write through. | Defence in depth: SQLite opens with `mode=ro` URI + `PRAGMA query_only=ON`. PostgreSQL uses a login role with `SELECT`-only grants and `default_transaction_read_only=on`. The SQLGlot allow-list is the *second* layer. |
| 4 | **"Integrity" is not defined.** Outcome 3 asks for schema, row counts and "a consistent data fingerprint before and after". | Per table: schema hash, row count, and an **order-independent content hash over canonicalised rows** (decimals to a fixed scale, ISO dates, NULL marker). The same data on SQLite and PostgreSQL then gives the *same* fingerprint, which proves the two engines match. |
| 5 | **PII inside free text** (support tickets) waits until phase 4–6. Judges will look at the tickets table. | Regex scrubbing of free-text columns (phone, PAN, Aadhaar, card, email, UPI) is part of **core** (phase 2). NER for names stays a stretch goal. |
| 6 | **Role switching is ambiguous.** If the browser can say "run as Auditor", the role comes from the client, which is the exact attack the gateway must stop. | The role always comes from the server session. The role-comparison screen is a **`security_admin`-only endpoint**: the server runs the query under each policy and audits every run. Demo personas log in as separate seeded users. |
| 7 | **15 screens is too many** for a hackathon, and light + dark on every screen doubles the UI work. | **8 core screens, dark-first.** Light theme, connections, users, settings and alerts are stretch goals (§6). |
| 8 | **No dataset plan.** The organisers' data is not in the repo yet, so everyone is blocked until it arrives. | `data/generate.py` builds a **deterministic stand-in** (9 tables, 100k transactions, Indian formats, one badly named column, PII hidden in ticket text). Discovery is schema-agnostic, so swapping in the official files is a config change. **Done 2026-12-18:** `data/load_saffron.py` installs the organisers' Saffron Bank pack as `data/saffron_bank.sqlite`, the demo default; tests keep the stand-in, and `tests/ground_truth_saffron.csv` scores discovery on the real pack. |
| 9 | **The design brief does not match what you want.** It describes a flat, light, "calm banking" look. | Replaced with an **editorial-glass** system that builds on the name *Cipher* (§4, `docs/design.md`). The plan's strongest idea, masks drawn as bars, stays as the signature. |
| 10 | **Missing cheap wins** for the deliverable formats the organisers list (CLI / Postman / dashboard). | FastAPI's OpenAPI → exported **Postman collection** + a small **Typer CLI** (`cipher scan`, `cipher query --as`). Both reuse the same gateway at almost no cost. |
| 11 | **Indian identifiers are not named.** | Detectors for PAN, Aadhaar (Verhoeff), IFSC, Indian mobile, card (Luhn), UPI ID, GSTIN, passport, voter ID, email, DOB. Checksums only *boost* confidence, because synthetic data may fail them. |
| 12 | **Separation of duties is missing.** | `security_admin` edits policies and reads the audit log but **cannot see raw customer data**. No single role can both change the rules and read the data. |

### Things to verify before relying on them

- **The `openai/codex-plugin-cc` marketplace plugin and its `/codex:review` command.** I can't confirm this plugin exists. If it doesn't install, use the fallback in §3 (Codex CLI run directly), which needs nothing extra.
- **Codex CLI is not installed on this machine yet.** Install it with `npm i -g @openai/codex`, then run `codex` once to sign in.
- **Docker Desktop is installed but not running.** Start it before phase 3 (PostgreSQL).

---

## 2. Architecture

```
 Browser (web/)  ──HTTPS, session cookie──►  API (cipher/api, FastAPI)
                                                 │  principal = server session, never the client
                                                 ▼
                                    Gateway (cipher/gateway)
                       parse (SQLGlot) → allow-list → rewrite each table into a
                       masked subquery → AGGREGATE_ONLY checks → transpile to dialect
                                                 │
                     ┌───────────────────────────┼─────────────────────────────┐
                     ▼                           ▼                             ▼
          Adapters (cipher/adapters)   Post-mask (cipher/gateway)     Audit (cipher/audit)
          SQLite ro · PostgreSQL ro    HMAC hash · free-text scrub    hash-chained, literal-free
          (MySQL stretch)              k-suppression                  fail-closed
                     │
                     ▼
           Source bank DB (never written)

  App DB (cipher_app.db, separate): classifications, policies (versioned), users, audit chain
```

**Masking actions** (from `cipher/contracts`):

| Action | Example | Where it runs |
|---|---|---|
| `FULL` | `9000012345` | n/a |
| `PARTIAL(first, last)` | `XXXXXX2345`, `4111-XXXX-XXXX-1111` | In SQL (SQLGlot transpiles `SUBSTR`/concat per dialect) |
| `REDACT` | `REDACTED` | In SQL (constant) |
| `HASH` (HMAC-SHA256, keyed) | `tok_a8f29c71e0` | Python, after the fetch. Plain output column only. |
| `AGGREGATE_ONLY(k)` | `SUM(balance)` per group of ≥ k | SQL check + Python suppresses groups smaller than k |
| `DENY` | query rejected | Gateway |

**Roles** (seeded and editable): `support`, `analyst`, `auditor`, `kyc_officer` (full identity data), `security_admin` (policies + audit, no raw data).

**Stack:** Python 3.13, FastAPI, SQLGlot, SQLAlchemy Core, psycopg 3, Pydantic v2, argon2, pytest, Typer.
Web: Vite + React + TypeScript, Tailwind v4, shadcn/ui (restyled), Motion, TanStack Query + Table,
CodeMirror 6 (SQL), Recharts. API types are generated from OpenAPI (`openapi-typescript`), so the web
and API cannot drift apart.

**Engines:** SQLite + PostgreSQL (required pair). MySQL is a stretch goal and costs only an adapter,
because SQLGlot transpiles the same masked AST.

---

## 3. How Claude Code and Codex share the work

| Area | Path | Builds | Reviews / attacks |
|---|---|---|---|
| Contracts (frozen after phase 0) | `cipher/contracts/` | Claude Code | Codex |
| SQL rewrite, policies, masking | `cipher/gateway/` | Claude Code | **Codex attacks** |
| Login, sessions, API, CLI | `cipher/api/`, `cipher/cli/` | Claude Code | Codex |
| Frontend | `web/` | Claude Code | Codex (Playwright tests in `web/e2e/`) |
| Sensitive-data discovery | `cipher/discovery/` | Codex | Claude Code |
| DB adapters + integrity | `cipher/adapters/` | Codex | Claude Code |
| Audit chain | `cipher/audit/` | Codex | Claude Code |
| Attack suite | `tests/attacks/` | Codex | Claude Code |
| Dataset stand-in | `data/` | shared (phase 0) | n/a |

Codex gets the backend modules that are well specified and easy to test. Claude Code gets the parts
that need design judgement (rewrite semantics, UI). The gateway is attacked by the agent that didn't
write it.

**Setup (one time):**

```powershell
npm i -g @openai/codex
codex            # sign in once, then exit
```

```powershell
git worktree add ../cipher-claude -b claude/work
git worktree add ../cipher-codex -b codex/work
```

Run `claude` in `../cipher-claude` and `codex` in `../cipher-codex`. Both read `AGENTS.md`;
`CLAUDE.md` just imports it. Codex's task for each phase is in `docs/codex/`.

**Duet: converge where both agents must agree.** [Duet](https://pypi.org/project/duet-cli/)
(`volkan/duet`) runs Claude Code's `/review`, then has Codex and Claude take turns in a worktree until
both sign off with `<<<LGTM>>>` in back-to-back turns. It needs the Codex CLI. Read the repository
before installing it, because it is third-party.

```
/plugin marketplace add volkan/duet
```

Use it **only** at these points, and cap each run at about 4 rounds so it can't burn through your limits:

| When | Duet run | Done when |
|---|---|---|
| Phase 0 gate | Review of `cipher/contracts/` | Both LGTM → contracts frozen |
| Phase 2 gate | Review of `cipher/gateway/` | Both LGTM, plus `pytest` green |
| Phase 3 gate | Adversarial: Codex attacks with `tests/attacks/`, Claude patches `cipher/gateway/` | No attack test leaks; both LGTM |
| Before the final demo | Whole-repo security pass | Both LGTM |

Don't use Duet for UI work or Codex's own modules. There the usual one-way review below is enough,
and cheaper.

**Review loop, before every merge to `main`:**

- Codex reviews Claude's branch. If the Codex plugin works: `/codex:review --base main`, then
  `/codex:adversarial-review --base main try to leak PII through the gateway`. Fallback with no
  plugin, from the Codex worktree:
  `codex exec "Review the diff of claude/work against main for PII leaks and write-paths. Do not edit files. List findings with file:line."`
- Claude reviews Codex's branch: in Claude Code, `/code-review` on `codex/work`, read-only.
- Send each finding to the agent that owns the folder. Keep the automatic review gate **off**,
  because two agents can loop on each other and burn through your limits.

---

## 4. Design direction: editorial glass

Full system: `docs/design.md`. The short version:

- **Dark-first glass.** Frosted panels float over a slow, grainy aurora (indigo → teal, with a little
  ember). Grain and hairline borders keep the glass from looking cheap.
- **Editorial type.** *Instrument Serif* for page titles and large numerals, *Instrument Sans* for
  the interface, *JetBrains Mono* for SQL and data. Section kickers in the style of the brief:
  `01 — DISCOVERY`.
- **Signature: the decrypt.** When the role changes, each masked cell scrambles through cipher glyphs
  and settles on the new server value, so the brand name happens on screen. Fully masked values are
  rounded **mask bars**. The animation never uses the unmasked value, because the client never has
  it.
- Sensitivity colours: **Orchid** = PII_HIGH, **Brass** = FINANCIAL_CONFIDENTIAL,
  **Mint** = allowed, **Indigo** = masked, **Coral** = denied, **Ice** = needs review.
- Logo: a placeholder wordmark for now. Logo animation comes after the product works.

---

## 5. Phases and gates

**Status on 18 Dec 2026.** Codex completed the seven backend tasks for phases 2 and 3.
SQLite and PostgreSQL 17 returned matching masked results and matching fingerprints on
the synthetic bank. Claude Code's independent review remains pending. Phase 4 UI integration
and browser verification have not started in this worktree. See [the review handoff](handoff.md),
[the discovery benchmark](reports/discovery.md) and [the live test guide](postgres.md).
AGENTS.md records the current ownership split and supersedes the original assignments below.

Do not start the next phase until its gate passes. At every gate, merge both branches into `main`,
then update both worktrees from `main`.

| Phase | Claude Code | Codex | Gate |
|---|---|---|---|
| **0. Foundation** ✅ *started* | Contracts, AGENTS.md, design system, dataset stand-in | Review contracts; hand-check `tests/ground_truth.csv` | Contracts frozen; `pytest tests/contracts` green; SQLite stand-in builds |
| **1. Look** | Web scaffold + 3 static screens with fake data: role comparison, query console, overview | Discovery detectors (regex + checksums) with unit tests; attack catalogue (`tests/attacks/CATALOGUE.md`) | **You approve the look** |
| **2. Core (SQLite)** | Gateway: parse, allow-list, masked-subquery rewrite, AGGREGATE_ONLY, free-text scrub, HMAC. Tests first. | Classifier end to end with a precision/recall report; audit chain + verifier; SQLite adapter + integrity fingerprint | One query gives different results for Support vs Auditor; audit shows ALLOWED/MASKED/DENIED; P/R ≥ 0.9 on stand-in |
| **3. Second engine + API** | Auth (argon2, httpOnly session), REST API, CLI, Postman export | PostgreSQL adapter (ro role), cross-engine fingerprint, attack suite against the gateway | Same masked results and same fingerprint on both engines; all attacks blocked |
| **4. Main screens** | Login, discovery review, query console, role comparison, policies (with live preview), audit, integrity, overview | Playwright e2e for the demo path; fix any attack regressions | The demo script (§7) runs in the UI start to finish |
| **5. Polish + stretch** | Logo + motion pass, light theme, empty/error states | MySQL adapter; name NER in tickets; anomaly alerts | Every screen passes the checklist (§8) |

### Core screens (8)

1. **Login**: persona quick-pick (demo), the role comes from the server.
2. **Overview**: editorial numbers: columns scanned, PII found, queries masked/denied today, chain status.
3. **Discovery**: every column with its labels, confidence, evidence and a review queue; confirm or override.
4. **Query console**: CodeMirror, engine and role pills, masked result grid, "why masked" side panel.
5. **Role comparison** *(centrepiece)*: one query, 3–4 role columns side by side, with the decrypt on switch.
6. **Policies**: a matrix of role × sensitivity type → action, versioned, with a live preview on sample rows.
7. **Audit log**: a filterable timeline with ALLOWED/MASKED/DENIED and a "verify chain" button.
8. **Integrity**: before/after fingerprints per table, per engine, with a cross-engine match.

---

## 6. Stretch (only after phase 4's gate)

MySQL adapter · NER for names in free text · anomaly alerts (unusual volume per user) · light theme ·
connections, users and settings screens · logo animation · exportable PDF compliance report.

---

## 7. Demo script (what judges see, about 5 minutes)

1. Connect to **SQLite** and run a scan. Discovery shows PII_HIGH / FINANCIAL_CONFIDENTIAL with
   evidence and finds the badly named `kyc.field_04` (Aadhaar). Precision/recall against ground truth
   is shown.
2. Open **Role comparison** with `SELECT name, mobile, pan, balance FROM …`. Support, Analyst, Auditor
   and KYC officer appear side by side and the cells decrypt into place: redaction, partial masking,
   hashing and aggregate-only all visible.
3. As Support, try `UPDATE`, `SELECT … ; DROP`, `UNION` to a denied table, and `WHERE pan LIKE 'A%'`.
   Each is denied or returns nothing useful, with a clear reason.
4. Switch to **PostgreSQL** and run the same query. The results are identical.
5. **Audit**: every event above, with no raw values. "Verify chain" passes.
6. **Integrity**: fingerprints before and after the demo match, and SQLite matches PostgreSQL.

---

## 8. A screen is finished when

- It uses only the tokens and components in `docs/design.md`.
- Loading, empty, error and access-denied states are designed.
- It works at desktop and phone widths, with a keyboard, with visible focus, and with reduced motion
  and reduced transparency.
- Text on glass passes 4.5:1 contrast at the brightest point of the aurora.
- You have looked at its screenshots and approved them.
