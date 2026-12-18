"""Only generated rows. Use the persisted column names and classifications, never samples."""

import sqlite3
from contextlib import closing
from pathlib import Path

from cipher.contracts import Cell, ClassificationRecord, type_family
from cipher.contracts import PiiType as T


def affinity(record: ClassificationRecord) -> str:
    family = type_family(record.data_type)
    return {"DECIMAL": "NUMERIC", "INTEGER": "INTEGER", "BLOB": "BLOB"}.get(
        family, "TEXT"
    )


def sample(record: ClassificationRecord, index: int = 1) -> Cell:
    if record.column.column.endswith("_id") and record.pii_type in (
        None,
        T.CUSTOMER_REF,
        T.OTHER_ID,
    ):
        return str(index) if affinity(record) == "TEXT" else index
    if record.column.column == "segment":
        return "RETAIL" if index <= 6 else "PREMIUM"
    values: dict[T | None, Cell] = {
        T.PERSON_NAME: f"Example Person {index}",
        T.PHONE: f"900000{index:04}",
        T.PAN: f"DEMOX{index:04}Z",
        T.AADHAAR: f"00000000{index:04}",
        T.FREE_TEXT: "Please call 9000000001",
        T.ADDRESS: "1 Example Street",
        T.EMAIL: f"demo{index}@example.invalid",
        T.DOB: "1990-01-01",
        T.CARD_NUMBER: "0000000000000000",
        T.ACCOUNT_NUMBER: f"00000000{index:04}",
        T.UPI_ID: "example@demo",
        T.PASSPORT: "X0000000",
        T.VOTER_ID: "DEM0000000",
        T.SSN: "000-00-0000",
        T.IFSC: "DEMO0000001",
        T.GSTIN: "00DEMOX0000Z0Z0",
        T.CREDIT_SCORE: 700,
        T.BALANCE: index * 1100,
        T.INCOME: 100000,
        T.AMOUNT: 100 * index,
    }
    fallback = (
        index if affinity(record) in ("NUMERIC", "INTEGER") else f"Example {index}"
    )
    return values.get(record.pii_type, fallback)


def quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def build_examples(path: Path, records: list[ClassificationRecord]) -> None:
    tables: dict[str, list[ClassificationRecord]] = {}
    for record in records:
        tables.setdefault(record.column.table, []).append(record)
    with closing(sqlite3.connect(path)) as db, db:
        for table, fields in tables.items():
            names = ", ".join(f"{quote(f.column.column)} {affinity(f)}" for f in fields)
            placeholders = ", ".join("?" for _ in fields)
            db.execute(f"CREATE TABLE {quote(table)} ({names})")
            db.executemany(
                f"INSERT INTO {quote(table)} VALUES ({placeholders})",
                ([sample(field, n) for field in fields] for n in range(1, 13)),
            )
