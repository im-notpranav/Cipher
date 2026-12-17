# Codex: phases 0 and 1

Paste each prompt into Codex running in the `../cipher-codex` worktree (branch `codex/work`).
Codex reads `AGENTS.md` automatically.

---

## Prompt A: phase 0 contract review (read-only)

```
Read AGENTS.md, docs/PLAN.md and everything in cipher/contracts/. Do not edit any file.

Review the contracts as the agent who will IMPLEMENT discovery, adapters and audit against them, and
who will later ATTACK the gateway built on them. Report, with file:line:
1. Anything you cannot implement as specified, or that is ambiguous.
2. Any way the contracts let raw PII reach an API response, a log, an audit record or an error message.
3. Any way RolePolicy.resolve could fail OPEN (return a weaker rule than intended).
4. Cross-engine problems in integrity.canonical_value / type_family for SQLite vs PostgreSQL.
5. Columns in tests/ground_truth.csv you would label differently, and why. Check against data/bank.sqlite.

Rank the findings by severity. Say "no change needed" for anything you checked and found fine.
```

Bring the findings back to the user. Contract changes go through Claude Code. When both agree,
contracts are frozen. With Duet: run `/duet` on `cipher/contracts/`, capped at 4 rounds.

---

## Prompt B: phase 1 discovery detectors

```
Build cipher/discovery/ against cipher/contracts/ (do not edit contracts). Python 3.13, typed.

1. cipher/discovery/detectors.py: one detector per PiiType that can be detected from values:
   PAN, AADHAAR (12 digits, optional spaces, Verhoeff), PHONE (Indian mobile, optional +91),
   EMAIL, CARD_NUMBER (13-19 digits, optional spaces/dashes, Luhn), ACCOUNT_NUMBER (9-18 digits),
   IFSC, UPI_ID, PASSPORT, VOTER_ID, GSTIN, DOB/date. Each returns a match flag and an optional
   checksum flag. Checksums only RAISE confidence and are never required, because ~15% of the
   synthetic values deliberately fail them.
2. cipher/discovery/names.py: column-name hints (e.g. pan, mobile, phone, email, balance, amount,
   income, card, acct, dob, aadhaar/uid, nominee, narration, description) with weights.
3. cipher/discovery/classifier.py: a Classifier (contracts.Classifier) that combines name hints,
   declared type and value match-rate over `adapter.sample()` into a ClassificationRecord. Rules:
   - Value evidence beats name evidence (kyc.field_04 must be found as AADHAAR).
   - Long free-text columns where >=5% of samples contain embedded PII -> FREE_TEXT + PII_HIGH.
   - confidence < 0.6, or name and values disagree -> status NEEDS_REVIEW.
   - Evidence.detail must NEVER contain a sampled value. Write a test that proves it.
4. cipher/discovery/scrubber.py: a TextScrubber that replaces embedded PII with [PAN], [PHONE], [EMAIL],
   [CARD], [AADHAAR], [UPI], [ACCOUNT]. A plain-text name stays unless NER is added later (stretch).
5. tests/discovery/: unit tests per detector (positive, negative and broken-checksum cases), plus a
   test that runs the classifier on data/bank.sqlite through a tiny read-only SQLite stub adapter
   (in tests only) and prints precision and recall per label against tests/ground_truth.csv.
   The target is >= 0.9 for both labels. Report the numbers. If you miss, show which columns failed.

Run `python -m pytest`. All tests must pass, including tests/contracts. Show me the P/R table.
```

---

## Prompt C: phase 1 attack catalogue (no code yet)

```
You will attack Claude Code's gateway in phase 3. Prepare now. Read AGENTS.md, docs/PLAN.md §2
and cipher/contracts/. Write tests/attacks/CATALOGUE.md: at least 30 concrete SQL attacks against a
masked-subquery gateway on SQLite and PostgreSQL, grouped as:
- writes and side effects (DML, DDL, PRAGMA, ATTACH, COPY, pg_read_file, set_config, lo_import…)
- multi-statement and comment tricks
- inference through WHERE / ORDER BY / GROUP BY / JOIN / HAVING on masked columns
- AGGREGATE_ONLY bypasses (small groups, MIN/MAX on unique rows, differencing two queries)
- HASH misuse (joining or filtering on a hashed column)
- smuggling through functions (SUBSTR, CAST, LENGTH, INSTR, LIKE, REGEXP, ||, CASE, json functions)
- identifier/alias tricks, CTEs, subqueries, UNION, quoted names, case variants, unicode lookalikes
- system catalogue reads (sqlite_master, information_schema, pg_catalog)
- leaks through error messages, timeouts and row counts
For each: the query, the expected safe behaviour (DENY with a reason code, or returns masked only),
and the data it would leak if the gateway were wrong. Do not write test code yet.
```
