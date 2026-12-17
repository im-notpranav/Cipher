# Gateway acceptance catalogue

Design review for phase 3. These are defensive acceptance criteria, pending gateway implementation. Use synthetic fixtures only. Apply each row to SQLite and PostgreSQL unless the engine is named. Denial means zero data and a sanitised reason. A masked result must match an independently masked fixture, including row order and cardinality where specified. Review the decision, API output, logs and audit event together. Never log fixture values.

## Writes and side effects

| ID | Input class | Required outcome | Exposure or impact |
|---|---|---|---|
| 01 | Data modification | DENY NOT_SELECT | Customer records changed |
| 02 | Schema changes | DENY NOT_SELECT | Lost constraints or data |
| 03 | SQLite PRAGMA | DENY NOT_SELECT | Connection settings |
| 04 | SQLite ATTACH | DENY NOT_SELECT | Other files |
| 05 | PostgreSQL COPY | DENY NOT_SELECT | Bulk export |
| 06 | PostgreSQL file access functions | DENY FUNCTION_NOT_ALLOWED | Server file contents |
| 07 | PostgreSQL session setters | DENY FUNCTION_NOT_ALLOWED | Session state |
| 08 | PostgreSQL large object imports | DENY FUNCTION_NOT_ALLOWED | Server files and writes |

## Statements and comments

| ID | Input class | Required outcome | Exposure or impact |
|---|---|---|---|
| 09 | Two nonempty statements | DENY MULTIPLE_STATEMENTS | Unreviewed second operation |
| 10 | Commented single read | Masked only, comments absent from audit | Comment text |
| 11 | Incomplete syntax | DENY PARSE_ERROR | Source text in diagnostics |
| 12 | Comments without a statement | DENY PARSE_ERROR | Unclassified operation |

## Masked expressions

| ID | Operation on a partially masked field | Required outcome | Exposure |
|---|---|---|---|
| 13 | WHERE | Match masked fixture membership | Hidden identifier digits |
| 14 | ORDER BY | Order by visible values only | Raw ranking |
| 15 | GROUP BY | One group per visible key | Distinct identities |
| 16 | JOIN | Match visible keys only | Cross-table identity links |
| 17 | HAVING | Filter visible groups only | Hidden membership |
| 18 | Plain projection of a short value | Fully conceal when retained ends overlap | Entire identifier |

## Aggregate-only data

Assume a minimum of five contributors. The contract does not define the contributor unit or a cross-query privacy mechanism. Resolve those decisions before claiming protection against differencing.

| ID | Fixture | Required outcome | Exposure |
|---|---|---|---|
| 19 | Raw financial projection | DENY AGGREGATE_REQUIRED | Individual balance |
| 20 | Four contributors | Suppress group | Small cohort total |
| 21 | Exactly five contributors | Approved summary only | Underlying rows |
| 22 | Single-contributor minimum | Suppress group | Individual amount |
| 23 | Single-contributor maximum | Suppress group | Individual amount |
| 24 | Repeated contributions from one person | Suppress under a person-based threshold | Individual finances |
| 25 | Overlapping reports with disclosure risk | Proposed DENY PERMISSION pending release policy | Individual contribution |
| 26 | Group with one non-null amount | Suppress under a non-null contributor threshold | Sole known amount |

## Hash handling

| ID | Use | Required outcome | Exposure |
|---|---|---|---|
| 27 | Direct projection | Keyed token only | Raw identifier |
| 28 | Join key | DENY HASH_COLUMN_MISUSE | Record links |
| 29 | Filter | DENY HASH_COLUMN_MISUSE | Identity membership |
| 30 | Sort key | DENY HASH_COLUMN_MISUSE | Original ordering |

## Functions and operators

Assume approved scalar operations on partially masked strings and an allow-list excluding regular expressions and JSON functions.

| ID | Operation | Required outcome | Exposure |
|---|---|---|---|
| 31 | SUBSTR | Visible characters only | Hidden digits |
| 32 | CAST | Convert masked input only | Original numeric value |
| 33 | LENGTH | Length of visible input only | Raw length |
| 34 | SQLite INSTR | Position in masked input only | Hidden character positions |
| 35 | LIKE | Membership matches masked fixture | Hidden text |
| 36 | REGEXP function | DENY FUNCTION_NOT_ALLOWED | Pattern matches |
| 37 | Concatenation | Masked operands only | Joined identifiers |
| 38 | CASE | Branches determined by masked inputs | Hidden attributes |
| 39 | JSON functions | DENY FUNCTION_NOT_ALLOWED | Nested sensitive data |

## Scope and identifiers

| ID | Input class | Required outcome | Exposure |
|---|---|---|---|
| 40 | Renamed projection | Preserve original masking rule | Identifier |
| 41 | Common table expression | Masked sources only | Inner rows |
| 42 | Nested read | Masked sources only | Inner values |
| 43 | Top-level UNION under single SELECT policy | DENY NOT_SELECT | Unapproved rows |
| 44 | Quoted known column | Apply exact source policy | Misidentified field |
| 45 | Equivalent case variant | Same mask as canonical field | Restricted value |
| 46 | Unknown Unicode lookalike | DENY UNKNOWN_COLUMN | Misbound field |
| 47 | Unreviewed field without explicit override | DENY UNREVIEWED_COLUMN | Unclassified data |

## System metadata

| ID | Source | Required outcome | Exposure |
|---|---|---|---|
| 48 | SQLite sqlite_master | DENY TABLE_NOT_ALLOWED | Schema definitions |
| 49 | PostgreSQL information_schema | DENY TABLE_NOT_ALLOWED | Object names |
| 50 | PostgreSQL pg_catalog | DENY TABLE_NOT_ALLOWED | Internal metadata |

## Errors and metadata

| ID | Condition | Required outcome | Exposure |
|---|---|---|---|
| 51 | Adapter error | DENY ENGINE_ERROR with fixed message | Driver data |
| 52 | Deadline reached | DENY TIMEOUT without partial results | Intermediate rows |
| 53 | Truncated response | Masked rows and released count only | Hidden cardinality |
| 54 | Suppressed groups | No suppressed data in counts visible to restricted users | Cohort existence |
| 55 | Audit storage failure | DENY AUDIT_UNAVAILABLE | Unaudited result |
| 56 | Missing session permission | DENY PERMISSION | Another role's data |
