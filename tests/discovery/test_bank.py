import csv
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import cast

from cipher.contracts import (
    Cell,
    ColumnInfo,
    DatabaseAdapter,
    Engine,
    PiiType,
    ReviewStatus,
    SchemaInfo,
    Sensitivity,
    TableInfo,
)
from cipher.discovery import Classifier

ROOT = Path(__file__).resolve().parents[2]


def quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


class SampleReader:
    def __init__(self, db: sqlite3.Connection) -> None:
        self.db = db
        db.execute("PRAGMA query_only=ON")
        assert db.execute("PRAGMA query_only").fetchone() == (1,)

    def introspect(self) -> SchemaInfo:
        tables = []
        for (name,) in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ):
            columns = tuple(
                ColumnInfo(name=row[1], data_type=row[2], primary_key=bool(row[5]))
                for row in self.db.execute(
                    "SELECT * FROM pragma_table_info(?)", (name,)
                )
            )
            tables.append(TableInfo(name=name, columns=columns))
        return SchemaInfo(
            engine=Engine.SQLITE, connection="fixture", tables=tuple(tables)
        )

    def sample(self, table: str, column: str, limit: int = 200) -> list[Cell]:
        field = quote(column)
        sql = f"SELECT {field} FROM {quote(table)} WHERE {field} IS NOT NULL LIMIT ?"
        return [row[0] for row in self.db.execute(sql, (limit,))]


def test_bank_precision_recall() -> None:
    uri = (ROOT / "data/bank.sqlite").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        records = Classifier().classify(cast(DatabaseAdapter, SampleReader(db)))
    actual = {record.column.key: record for record in records}
    with (ROOT / "tests/ground_truth.csv").open(encoding="utf-8", newline="") as stream:
        truth = {f"{r['table']}.{r['column']}": r for r in csv.DictReader(stream)}
    assert len(records) == len(actual) == len(truth)
    assert actual.keys() == truth.keys()
    failures = []
    print("Label TP FP FN Precision Recall")
    for label in Sensitivity:
        expected = {
            key for key, row in truth.items() if label in row["labels"].split("|")
        }
        predicted = {key for key, rec in actual.items() if label in rec.labels}
        tp = len(predicted & expected)
        precision = tp / max(1, len(predicted))
        recall = tp / len(expected)
        print(
            label,
            tp,
            len(predicted - expected),
            len(expected - predicted),
            f"{precision:.4f}",
            f"{recall:.4f}",
        )
        if predicted != expected:
            print(
                "FP", sorted(predicted - expected), "FN", sorted(expected - predicted)
            )
        if min(precision, recall) < 0.9:
            failures.append(label)
    print(
        "Type differences",
        [k for k, r in actual.items() if (r.pii_type or "") != truth[k]["pii_type"]],
    )
    print(
        "Review",
        [k for k, r in actual.items() if r.status == ReviewStatus.NEEDS_REVIEW],
    )
    assert not failures
    assert {rec.classifier_version for rec in records} == {"1.2.0"}
    assert actual["customers.pincode"].pii_type == PiiType.ADDRESS
    for key in ("kyc.risk_rating", "loans.interest_rate"):
        assert Sensitivity.FINANCIAL_CONFIDENTIAL in actual[key].labels
    assert actual["kyc.field_04"].pii_type == PiiType.AADHAAR
    assert actual["kyc.field_04"].status == ReviewStatus.AUTO
