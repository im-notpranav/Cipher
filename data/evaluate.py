"""Measure how accurate Cipher is, end to end, and write docs/reports/validation.md.

    .\\.venv\\Scripts\\python -X utf8 data\\evaluate.py

Five checks, all against synthetic data only:
  1. Discovery labels vs tests/ground_truth.csv on data/bank.sqlite.
  2. The same classifier on a dataset it never saw (new seed), and with every column renamed
     to col_NN so only values and types count.
  3. Each format detector over every stored value: hit rate on its own column, false hits elsewhere.
  4. Free-text scrubbing: identifiers left behind in support tickets and transaction narrations.
  5. The gateway itself: every column queried as every data role, checked for leaked raw values.
The report never contains data values, only counts.
"""

from __future__ import annotations

import csv
import os
import re
import sqlite3
import statistics
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from cipher.adapters.sqlite import SQLiteAdapter
from cipher.contracts import Principal, QueryDenied, Sensitivity
from cipher.discovery import Classifier, TextScrubber
from cipher.discovery.detectors import DETECTORS

SOURCE = ROOT / "data/bank.sqlite"
TRUTH = ROOT / "tests/ground_truth.csv"
OUT = ROOT / "docs/reports/validation.md"
ROLES = ("support", "analyst", "auditor", "kyc_officer")


def truth() -> dict[str, tuple[frozenset[str], str]]:
    with TRUTH.open(encoding="utf-8", newline="") as f:
        return {
            f"{r['table']}.{r['column']}": (
                frozenset(filter(None, r["labels"].split("|"))),
                r["pii_type"],
            )
            for r in csv.DictReader(f)
        }


class Renamed:
    """Wraps an adapter and hides every column name, so only values and types are evidence."""

    def __init__(self, inner: SQLiteAdapter) -> None:
        self.inner, self.names = inner, {}
        self.engine, self.connection = inner.engine, inner.connection

    def introspect(self):
        schema = self.inner.introspect()
        tables = []
        for table in schema.tables:
            cols = []
            for i, col in enumerate(table.columns, 1):
                blind = f"col_{i:02d}"
                self.names[(table.name, blind)] = col.name
                cols.append(
                    col.model_copy(update={"name": blind, "primary_key": False})
                )
            tables.append(table.model_copy(update={"columns": tuple(cols)}))
        return schema.model_copy(update={"tables": tuple(tables)})

    def sample(self, table: str, column: str, limit: int = 200):
        return self.inner.sample(table, self.names[(table, column)], limit=limit)


def score(records, expected, rename=None) -> dict:
    rename = rename or {}
    got = {}
    for r in records:
        key = f"{r.column.table}.{rename.get((r.column.table, r.column.column), r.column.column)}"
        got[key] = r
    rows = {}
    for label in Sensitivity:
        target = {k for k, (labels, _) in expected.items() if label in labels}
        predicted = {k for k, r in got.items() if label in r.labels}
        tp = len(target & predicted)
        rows[label.value] = (tp, len(predicted - target), len(target - predicted))
    sensitive = {k for k, (labels, _) in expected.items() if labels}
    flagged = {k for k, r in got.items() if r.labels}
    typed = [k for k, (_, kind) in expected.items() if kind]
    type_hits = sum(
        1 for k in typed if got[k].pii_type and got[k].pii_type.value == expected[k][1]
    )
    review = {k for k, r in got.items() if r.status.value == "NEEDS_REVIEW"}
    auto = set(got) - review
    auto_right = sum(1 for k in auto if bool(got[k].labels) == (k in sensitive))
    # The unsafe case: a sensitive column approved automatically with no label.
    unsafe = sorted(k for k in auto if k in sensitive and not got[k].labels)
    missed = sorted(sensitive - flagged)
    return {
        "labels": rows,
        "columns": len(got),
        "sensitive": len(sensitive),
        "caught": len(sensitive & flagged),
        "false_flags": len(flagged - sensitive),
        "type_hits": type_hits,
        "typed": len(typed),
        "review": len(review),
        "auto": len(auto),
        "auto_right": auto_right,
        "unsafe": unsafe,
        "missed": missed,
    }


def pct(a: int, b: int) -> str:
    return f"{100 * a / b:.1f}%" if b else "n/a"


def label_table(s: dict) -> list[str]:
    out = [
        "| Label | Found | False alarms | Missed | Precision | Recall |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for label, (tp, fp, fn) in s["labels"].items():
        out.append(
            f"| {label} | {tp} | {fp} | {fn} | {pct(tp, tp + fp)} | {pct(tp, tp + fn)} |"
        )
    return out


def column_values(db: sqlite3.Connection, key: str) -> list[str]:
    table, col = key.split(".")
    return [
        str(v[0])
        for v in db.execute(f'SELECT "{col}" FROM "{table}" WHERE "{col}" IS NOT NULL')
    ]


def detectors(db: sqlite3.Connection, expected) -> list[str]:
    clean = [k for k, (labels, t) in expected.items() if not t and not labels]
    clean_values = [v for key in clean for v in column_values(db, key)]
    out = [
        "| Detector | Values checked | Format match | Checksum valid | False hits on non-sensitive columns |",
        "|---|---:|---:|---:|---:|",
    ]
    for kind, detector in DETECTORS.items():
        values = [
            v
            for k, (_, t) in expected.items()
            if t == kind.value
            for v in column_values(db, k)
        ]
        if not values:
            continue
        results = [detector(v) for v in values]
        matched = sum(r.matched for r in results)
        checked = [r.checksum for r in results if r.checksum is not None]
        false_hits = sum(detector(v).matched for v in clean_values)
        out.append(
            f"| {kind.value} | {len(values):,} | {pct(matched, len(values))} | "
            f"{pct(sum(checked), len(checked)) if checked else 'no checksum'} | "
            f"{false_hits} of {len(clean_values):,} |"
        )
    return out


# Independent of the scrubber's own patterns, so the check is not circular.
LEFTOVER = re.compile(
    r"\d{9,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+|\b[A-Z]{5}\d{4}[A-Z]\b|\d{4} \d{4} \d{4}"
)


def free_text(db: sqlite3.Connection) -> list[str]:
    scrub = TextScrubber()
    out = [
        "| Column | Rows | Rows with identifiers | Cleaned fully | Left behind | Clean rows changed |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    names = [r[0] for r in db.execute("SELECT full_name FROM customers")]
    name_rows = 0
    for table, col in (
        ("support_tickets", "description"),
        ("transactions", "narration"),
    ):
        rows = [r[0] for r in db.execute(f"SELECT {col} FROM {table}")]
        dirty = [t for t in rows if LEFTOVER.search(t)]
        left = sum(1 for t in dirty if LEFTOVER.search(scrub.scrub(t)))
        changed = sum(1 for t in rows if not LEFTOVER.search(t) and scrub.scrub(t) != t)
        out.append(
            f"| {table}.{col} | {len(rows):,} | {len(dirty):,} | {pct(len(dirty) - left, len(dirty))} | "
            f"{left} | {changed} |"
        )
        if table == "support_tickets":
            pattern = re.compile(
                "|".join(re.escape(n) for n in set(names) if len(n) > 5)
            )
            name_rows = sum(1 for t in rows if pattern.search(t))
    out += [
        "",
        (
            f"Not covered: {name_rows} ticket rows contain a customer's name in prose. Regex scrubbing does "
            "not recognise names, so a scrubbed ticket still shows the name."
        ),
    ]
    return out


def gateway(expected) -> list[str]:
    with TemporaryDirectory() as folder:
        os.environ.update(
            CIPHER_HMAC_KEY="evaluation-only-key-0123456789abcdef",
            CIPHER_DEV="1",
            CIPHER_APP_DB=str(Path(folder) / "app.db"),
            CIPHER_SQLITE_PATH=str(SOURCE),
        )
        from cipher.api import Runtime

        rt = Runtime()
        rt.scan(
            Principal(user_id="eval", display_name="Evaluation", role="security_admin"),
            "bank-sqlite",
        )
        with sqlite3.connect(f"{SOURCE.as_uri()}?mode=ro", uri=True) as db:
            raw = {
                key: {v for v in column_values(db, key) if len(v) >= 4}
                for key, (labels, _) in expected.items()
                if labels
            }
        decisions: Counter = Counter()
        cells = leaks = 0
        times: list[float] = []
        leaked: list[str] = []
        for role in ROLES:
            who = Principal(user_id=f"eval-{role}", display_name=role, role=role)
            for key in expected:
                table, col = key.split(".")
                start = time.perf_counter()
                try:
                    result = rt.query(
                        who, f'SELECT "{col}" FROM "{table}" LIMIT 500', "bank-sqlite"
                    )
                except QueryDenied as denied:
                    decisions[f"DENIED {denied.reason}"] += 1
                    continue
                finally:
                    times.append(time.perf_counter() - start)
                action = result.columns[0].action.value
                decisions[action] += 1
                if action == "FULL" or key not in raw:
                    continue
                for (cell,) in result.rows:
                    cells += 1
                    if action == "SCRUB":
                        # Text with no identifiers comes back unchanged by design; test what is left.
                        if cell and LEFTOVER.search(str(cell)):
                            leaks += 1
                            leaked.append(f"{role} {key} (free text)")
                    elif cell is not None and str(cell) in raw[key]:
                        leaks += 1
                        leaked.append(f"{role} {key}")
        times.sort()
        out = [
            f"{len(ROLES) * len(expected)} single-column queries: every column as every data role, up to 500 rows each.",
            "",
            "| Outcome | Queries |",
            "|---|---:|",
        ]
        out += [f"| {k} | {v} |" for k, v in sorted(decisions.items())]
        out += [
            "",
            f"Masked cells checked against every raw value of their column: **{cells:,}**.",
            f"Raw values found in masked output: **{leaks}**."
            + (f" ({', '.join(sorted(set(leaked))[:6])})" if leaked else ""),
            "",
            (
                f"Gateway time per query (parse, rewrite, execute, mask, write audit): median "
                f"{1000 * statistics.median(times):.1f} ms, p95 {1000 * times[int(0.95 * len(times))]:.1f} ms."
            ),
        ]
        return out


def main() -> int:
    expected = truth()
    lines = [
        "# Cipher validation report",
        "",
        "Generated by `data/evaluate.py`. Synthetic data only. Counts, never values.",
        "",
    ]

    base = score(Classifier().classify(SQLiteAdapter(SOURCE)), expected)
    lines += (
        [
            "## 1. Discovery on the stand-in bank database",
            "",
            (
                f"{base['columns']} columns, {base['sensitive']} sensitive in the hand-labelled ground truth "
                "(`tests/ground_truth.csv`)."
            ),
            "",
        ]
        + label_table(base)
        + [
            "",
            (
                f"- Sensitive columns caught: **{base['caught']} of {base['sensitive']}** "
                f"({pct(base['caught'], base['sensitive'])})."
            ),
            (
                f"- Exact PII type right: {base['type_hits']} of {base['typed']} typed columns "
                f"({pct(base['type_hits'], base['typed'])})."
            ),
            (
                f"- Auto-approved: {base['auto']}, of which {base['auto_right']} correct "
                f"({pct(base['auto_right'], base['auto'])}). Sent to human review: {base['review']}."
            ),
            f"- Sensitive columns auto-approved as safe (the dangerous error): **{len(base['unsafe'])}**.",
            "",
        ]
    )

    with TemporaryDirectory() as folder:
        fresh = Path(folder) / "unseen.sqlite"
        subprocess.run(
            [
                sys.executable,
                str(ROOT / "data/generate.py"),
                "--out",
                str(fresh),
                "--seed",
                "7",
                "--customers",
                "2000",
                "--transactions",
                "20000",
            ],
            check=True,
            capture_output=True,
        )
        unseen = score(Classifier().classify(SQLiteAdapter(fresh, "unseen")), expected)
        blind_adapter = Renamed(SQLiteAdapter(fresh, "unseen"))
        blind = score(
            Classifier().classify(blind_adapter), expected, blind_adapter.names
        )
    lines += [
        "## 2. Generalisation",
        "",
        "**Unseen data:** a new database from a different random seed (2,000 customers, 20,000 transactions).",
        "",
    ]
    lines += label_table(unseen) + [
        "",
        (
            f"Caught {unseen['caught']} of {unseen['sensitive']} sensitive columns; "
            f"{len(unseen['unsafe'])} unsafe auto-approvals."
        ),
        "",
        (
            "**Names hidden:** the same unseen data with every column renamed `col_01`, `col_02`, and so on. "
            "Only values and declared types count."
        ),
        "",
    ]
    lines += label_table(blind) + [
        "",
        (
            f"Caught {blind['caught']} of {blind['sensitive']} sensitive columns from values alone. "
            f"Sent to review: {blind['review']}. Unsafe auto-approvals: {len(blind['unsafe'])}."
        ),
        f"Missed without names: {', '.join(blind['missed']) or 'none'}.",
        f"Unsafe without names: {', '.join(blind['unsafe']) or 'none'}.",
        "",
    ]

    with sqlite3.connect(f"{SOURCE.as_uri()}?mode=ro", uri=True) as db:
        lines += (
            [
                "## 3. Format detectors, value by value",
                "",
                (
                    "Every stored value of each identifier column, plus every value of every non-sensitive column "
                    "to count false hits. About 15% of Aadhaar and card checksums are deliberately invalid in the "
                    "data, as the problem statement warns, so detection uses the format and treats the checksum as "
                    "extra evidence."
                ),
                "",
            ]
            + detectors(db, expected)
            + [
                "",
                (
                    "The date detector also fires on ordinary dates such as `opened_on`. That is expected: the "
                    "classifier never labels a date column as date of birth from the format alone. It needs a name "
                    "hint, and otherwise leaves the column unlabelled or sends it to review."
                ),
                "",
            ]
        )
        lines += (
            [
                "## 4. Free-text scrubbing",
                "",
                (
                    "Identifiers found with an independent pattern (9+ digit runs, emails and UPI handles, PAN shapes, "
                    "spaced Aadhaar), then checked again after scrubbing."
                ),
                "",
            ]
            + free_text(db)
            + [""]
        )

    lines += ["## 5. Gateway, end to end", ""] + gateway(expected) + [""]
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
