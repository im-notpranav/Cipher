# Cipher: numbers to present, demo logins, and jury Q&A

Every number here comes from `data/evaluate.py` (report: `docs/reports/validation.md`) or the test
suites. Re-run it before the demo if the code changes:

```powershell
.\.venv\Scripts\python -X utf8 data\evaluate.py
```

## 1. Numbers for the slide

| What | Result | How it was measured |
|---|---|---|
| Sensitive columns found | **29 of 29 (100%)**, 0 false alarms | 77 hand-labelled columns, `tests/ground_truth.csv` |
| Same, on a database it never saw | **29 of 29**, 0 false alarms | New random seed, 2,000 customers, 20,000 transactions |
| Exact PII type right | 35 of 35 | Same ground truth |
| Sensitive column wrongly auto-approved as safe | **0**, in every test, including with column names hidden | The error that matters most |
| Identifier format detectors | 99.8–100% match, **0 false hits in 750,115 non-sensitive values** | Every stored value, not a sample |
| Free-text scrubbing | **100% of 51,135 rows** with identifiers cleaned, 0 left behind | Checked with a separate, independent pattern |
| Gateway leak test | **0 raw values in 42,000 masked cells** | 308 queries: every column as every role |
| Gateway speed | **~21 ms median, ~28 ms p95** per query, audit write included | SQLite, 100,000 transactions |
| Automated tests | 211 Python tests + 76 live PostgreSQL 17 tests, all passing | `python -m pytest`, `tests/postgres/live.py` |
| Cross-engine parity | SQLite and PostgreSQL return identical masked results | The 76 live tests |

**Say it like this:** "On our labelled dataset discovery found every sensitive column with no false
alarms, and it did the same on data it had never seen. More important: in no test did it ever mark a
sensitive column as safe. When it is unsure it asks a human, and until a human answers, the gateway
refuses the column. Across 42,000 masked cells we found zero raw values."

### Be honest about these (a sharp judge will ask)

- **The 100% is on our stand-in dataset.** We built the data and the labels, so we stress-tested it two
  ways. On a fresh seed: still 100%. With every column renamed `col_01`... so names give no help:
  identifier columns (PAN, Aadhaar, phone, email, card, account, UPI, IFSC, passport, voter ID) are still
  found from their values. Plain numbers and names are not: recall drops to 68% (PII) and 13%
  (financial), because a balance looks like any other number. Those columns went to **human review,
  not to "safe"**, so nothing leaked. That is the design: uncertain means review, and review means denied.
- **Names inside free text are not scrubbed.** 237 support tickets mention a customer's name. Regex finds
  identifiers, not names. It is not a leak in our policy: support may see names anyway, and every other
  role gets ticket text fully redacted. Next step would be a named-entity model (e.g. Presidio or spaCy).
- **30 of 77 columns start in review.** Conservative on purpose. Leela (KYC officer) or Meera (admin)
  approves them in Discovery. Until then, every role is denied those columns.
- **Analyst aggregates have a known gap** (see `docs/handoff.md`, HIGH). The minimum group of 5 counts
  rows, not people, so one account with 5+ transactions can be summed. Being fixed. **In the demo, do not
  show the analyst running `GROUP BY account_id` or `WHERE account_id = ...`.**
- **15% of Aadhaar and card checksums fail on purpose.** The problem statement warns synthetic data may
  fail them, so the format finds the column and a valid checksum only raises confidence.

## 2. Demo logins

| Username | Person | Role | What they see |
|---|---|---|---|
| `arjun` | Arjun Menon | Customer support | Names, last 4 of mobile, tickets with identifiers scrubbed |
| `kavya` | Kavya Rao | Analyst | Hashed names, money only as totals of 5+ |
| `farhan` | Farhan Qureshi | Auditor | Partial names and PANs, full balances, audit log, integrity |
| `leela` | Leela D'Souza | KYC officer | Full identity fields, no balances; reviews discovery |
| `meera` | Meera Iyer | Security admin | Policies, review, audit, role comparison. **No customer data** |

**Passwords are not stored anywhere in the repo.** `cipher seed-users` sets them once, from
`CIPHER_DEMO_PASSWORD`, or generates random ones and prints them once. The demo server already running on
port 8000 generated random passwords that were never saved, so set up a fresh demo database with a password
you choose. Seeding skips users that already exist, so use a new app database file:

```powershell
$env:CIPHER_APP_DB = "$PWD\demo_app.db"; $env:CIPHER_HMAC_KEY = "replace-with-32-or-more-random-characters"; $env:CIPHER_DEV = "1"; $env:CIPHER_DEMO_PASSWORD = "choose-a-demo-password"
```

```powershell
.\.venv\Scripts\cipher seed-users; .\.venv\Scripts\cipher scan; .\.venv\Scripts\cipher serve --port 8000
```

```powershell
npm --prefix web run dev
```

Open http://127.0.0.1:5180. All five users share that one password. Five wrong attempts lock a username for
10 minutes, so type carefully on stage. Keep `CIPHER_DEV=1` only for a localhost demo (it allows cookies
without HTTPS).

## 3. Demo script (5 minutes)

1. **Meera** → Overview: "29 sensitive columns found, 30 waiting for review, audit chain verified."
2. **Meera** → Compare: run the default query, click through the four roles. Same SQL, four answers.
   Point at the "Synthetic example rows" tag: the admin never sees a real customer.
3. Sign out → **Arjun** → Console: run Customers. Name in full, mobile hidden except the last 4 digits, PAN redacted. Open "Why".
4. Click **Try a write** → denied, with an audit event number. Then **Probe a hidden value**
   (`WHERE k.pan LIKE 'A%'`) → no rows: the filter only sees `REDACTED`, so nothing about the real PAN is learned.
5. **Farhan** → Audit: the events just created, with no SQL literals stored, and the chain verifies.

## 4. Hard questions and answers

**How do you find PII without being told where it is?**
Three kinds of evidence per column (`cipher/discovery/classifier.py`): the column name (`names.py`, a hint
only), the values (`detectors.py`: patterns for 12 identifier types such as PAN, Aadhaar, UPI, IFSC and GSTIN, plus Verhoeff for Aadhaar and
Luhn for cards), and the declared type. We read a 200-row sample, never the whole table. If the evidence
disagrees, is ambiguous, or confidence is under 0.6, the column goes to human review. Free text counts as
sensitive when 5% or more of the sample contains an embedded identifier.

**Why rules and not machine learning?**
Every decision has evidence a regulator can read ("190 of 200 values match PAN format"). It is
deterministic, so the same data always gives the same answer. No data leaves the bank to train or call a
model, and it runs in milliseconds. ML is the right next step for names in free text, where patterns fail.

**Isn't 100% suspicious? You wrote the data.**
Yes, which is why we didn't stop there: see section 1. The number we defend is **zero unsafe
auto-approvals**, which held even with column names hidden. Accuracy can drop on new data; safety does not,
because uncertainty sends a column to review and the gateway denies unreviewed columns.

**How does masking actually work? Why can't I filter on the hidden part?**
We never mask after the fact. `cipher/gateway/rewrite.py` parses the SQL with SQLGlot and replaces every
table with a subquery that already masks:
`SELECT pan FROM kyc WHERE pan LIKE 'A%'` runs as
`SELECT pan FROM (SELECT 'REDACTED' AS pan FROM kyc) AS kyc WHERE pan LIKE 'A%'`.
`WHERE`, `JOIN`, `ORDER BY` and `GROUP BY` only ever see masked values, so you cannot binary-search a
hidden digit. Partial masks (`last 4`) are SQL `CASE`/`SUBSTR` expressions (`masking.py`), and short values
are masked completely so "last 4 of a 5-character value" never reveals it.

**What stops `DROP TABLE` or SQL injection?**
Two independent layers. First, SQLGlot parses the query: exactly one `SELECT`, only approved tables and
functions; everything else is denied (`NOT_SELECT`, `MULTIPLE_STATEMENTS`, `FUNCTION_NOT_ALLOWED`). Second,
the database connection itself is read-only: SQLite opens with `mode=ro` and `PRAGMA query_only`,
PostgreSQL uses a SELECT-only role with `default_transaction_read_only`. Even if the parser had a bug, the
database would refuse the write. The attack catalogue (`tests/attacks/CATALOGUE.md`) tests both.

**Can a user pretend to be another role?**
No. The role comes from the server session only; no request field or header can set it. Passwords are
hashed with argon2id, sessions use HttpOnly cookies, every write request needs a CSRF token, and five
failures lock the username for 10 minutes.

**What is in the audit log, and how do you know nobody edited it?**
Every query, denial, login, scan and policy change. It stores a literal-free fingerprint of the query
(`WHERE pan = ?`), never the raw SQL or any result values. Each entry's SHA-256 hash includes the previous
entry's hash, so changing or deleting one breaks the chain, and `/api/audit/verify` recomputes it. It is
**fail-closed**: if the audit write fails, the user gets no data.

**What does HASH do for the analyst?**
It replaces a name with a keyed HMAC token: the same person always gets the same token, so the analyst can
count distinct customers or join on them without ever seeing who they are. The key is server-side, so the
tokens can't be reversed with a dictionary.

**What about aggregates and small groups?**
Analysts can see money only inside `SUM`, `AVG` and `COUNT`, and groups smaller than 5 are suppressed. Be
upfront: today the threshold counts rows, not people, and the fix (count distinct contributors, block
identifier columns in `GROUP BY`/`WHERE`, drop `MIN`/`MAX`) is in progress. Full protection against
differencing across many queries needs differential privacy, which is out of scope for this round.

**How do you know the source database wasn't changed?**
Integrity baselines (`cipher/api/integrity.py`): a schema hash, row counts and content fingerprints per
table, recorded and compared on demand. Plus the read-only connection means Cipher itself cannot change it.

**What if the official dataset has different table and column names?**
Discovery doesn't depend on names: tables come from introspection and values carry the most weight.
Policies are written per PII type ("phones: last 4"), not per column, so they follow the data. Rescan,
review the pending columns, done. Honest caveat: a few analyst aggregate rules still name our stand-in
columns and are being made generic.

**How would you add MySQL or Oracle?**
Write one adapter (connect read-only, introspect, sample, execute) against the `DatabaseAdapter` protocol
in `cipher/contracts/runtime.py`. SQLGlot already speaks both dialects, so the parser, rewriter and masks
are reused. PostgreSQL was added exactly this way and passes the same 76 tests as SQLite.

**Is it fast enough?**
About 21 ms per query end to end on SQLite with 100,000 transactions, including the audit write. Masking
runs inside the database as SQL, so there's no post-processing of big result sets.

**Why does the admin see fake rows in Compare?**
Separation of duties: the person who writes policies should not read customer data. Compare runs the
admin's query under each role on server-generated rows with the same schema, so it shows the policy, not
the people.

**Where are names and numbers masked: browser or server?**
Server, always. The browser only draws what the server returns; an unmasked value never reaches it.

## 5. When you don't know the answer

1. Say what the system guarantees: "Whatever the case, the database is read-only and the column is denied
   until reviewed."
2. Point to where the answer lives: "That's in the gateway rewrite, `cipher/gateway/rewrite.py`."
3. If it's a real gap, say so and name the fix. Judges reward honesty about limits more than a bluff.
