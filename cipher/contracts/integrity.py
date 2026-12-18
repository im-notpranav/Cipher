"""Contract: proving the source database is unchanged, and the same across engines.

Every adapter streams rows through `fingerprint_rows`, so SQLite and PostgreSQL holding the same data
produce the *same* fingerprint. Values are canonicalised first: decimals normalised, dates as ISO
strings, booleans as 1/0, NULL as a marker. The content hash is order-independent.
FROZEN after phase 0.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterable, Sequence
from datetime import UTC, date, datetime, time
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict

from cipher.contracts.runtime import ColumnInfo, Engine

_MOD = 2**256
NULL_MARKER = "\x00NULL"


def type_family(data_type: str) -> str:
    """Map engine-specific types to a family so schema hashes match across engines."""
    t = data_type.upper()
    if "INTERVAL" in t:
        return "TEXT"
    if "BOOL" in t:
        return "BOOLEAN"
    if "TIMESTAMP" in t or "DATETIME" in t:
        return "TIMESTAMP"
    if re.match(r"^\s*DATE\b", t):
        return "DATE"
    if "INT" in t:
        return "INTEGER"
    if any(k in t for k in ("NUMERIC", "DECIMAL", "REAL", "FLOAT", "DOUBLE", "MONEY")):
        return "DECIMAL"
    if any(k in t for k in ("BLOB", "BYTEA", "BINARY")):
        return "BLOB"
    return "TEXT"


def canonical_value(v: object) -> str:
    if v is None:
        return NULL_MARKER
    if isinstance(v, bool):  # before int: bool is an int subclass
        return "1" if v else "0"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return format(Decimal(repr(v)).normalize(), "f")
    if isinstance(v, Decimal):
        return format(v.normalize(), "f")
    if isinstance(v, datetime):
        if v.tzinfo is not None:
            v = v.astimezone(UTC).replace(tzinfo=None)
        out = v.strftime("%Y-%m-%d %H:%M:%S")
        return f"{out}.{v.microsecond:06d}" if v.microsecond else out
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, time):
        return v.isoformat()
    if isinstance(v, (bytes, bytearray, memoryview)):
        return "\x01" + bytes(v).hex()
    return str(v)


def row_digest(values: Sequence[object]) -> bytes:
    parts = (canonical_value(v) for v in values)
    payload = "".join(
        f"{len(p)}:{p};" for p in parts
    )  # length-prefixed: no separator collisions
    return hashlib.sha256(payload.encode("utf-8")).digest()


def schema_hash(columns: Sequence[ColumnInfo]) -> str:
    lines = "\n".join(f"{c.name.lower()}:{type_family(c.data_type)}" for c in columns)
    return hashlib.sha256(lines.encode("utf-8")).hexdigest()


class TableFingerprint(BaseModel):
    model_config = ConfigDict(frozen=True)

    table: str
    columns: tuple[str, ...]
    row_count: int
    schema_hash: str
    content_hash: str


def fingerprint_rows(
    table: str, columns: Sequence[ColumnInfo], rows: Iterable[Sequence[object]]
) -> TableFingerprint:
    """Order-independent multiset hash: sum of per-row SHA-256 mod 2^256.

    This detects any accidental or ordinary change, and it is enough for a read-only demo. It is not
    designed to resist an attacker who can write to the database and craft rows deliberately.
    """
    acc = 0
    count = 0
    # Saffron stores ISO text in SQLite and native timestamps / JSONB in PostgreSQL.
    timestamps = [
        i for i, c in enumerate(columns) if type_family(c.data_type) == "TIMESTAMP"
    ]
    objects = [
        i
        for i, c in enumerate(columns)
        if c.data_type.upper() in {"JSON", "JSONB"}
        or (table.lower(), c.name.lower()) == ("kyc_records", "kyc_meta")
    ]
    for row in rows:
        if timestamps or objects:
            row = list(row)
            for i in timestamps:
                if isinstance(row[i], str):
                    row[i] = datetime.fromisoformat(row[i])
            for i in objects:
                if row[i] is not None:
                    value = json.loads(row[i]) if isinstance(row[i], str) else row[i]
                    row[i] = json.dumps(
                        value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
                    )
        acc = (acc + int.from_bytes(row_digest(row), "big")) % _MOD
        count += 1
    return TableFingerprint(
        table=table.lower(),
        columns=tuple(c.name.lower() for c in columns),
        row_count=count,
        schema_hash=schema_hash(columns),
        content_hash=f"{acc:064x}",
    )


class IntegritySnapshot(BaseModel):
    model_config = ConfigDict(frozen=True)

    engine: Engine
    connection: str
    taken_at: datetime
    tables: tuple[TableFingerprint, ...]

    @property
    def digest(self) -> str:
        """One hash for the whole database, independent of the engine."""
        lines = sorted(
            f"{t.table}|{t.row_count}|{t.schema_hash}|{t.content_hash}"
            for t in self.tables
        )
        return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()


class TableDiff(BaseModel):
    model_config = ConfigDict(frozen=True)

    table: str
    kind: Literal["missing", "added", "row_count", "schema", "content"]
    before: str | None = None
    after: str | None = None


def compare(before: IntegritySnapshot, after: IntegritySnapshot) -> list[TableDiff]:
    """Empty list means identical. Works before/after on one engine, or across engines."""
    b = {t.table: t for t in before.tables}
    a = {t.table: t for t in after.tables}
    diffs: list[TableDiff] = []
    for name in sorted(b.keys() | a.keys()):
        tb, ta = b.get(name), a.get(name)
        if ta is None:
            diffs.append(TableDiff(table=name, kind="missing"))
            continue
        if tb is None:
            diffs.append(TableDiff(table=name, kind="added"))
            continue
        if tb.row_count != ta.row_count:
            diffs.append(
                TableDiff(
                    table=name,
                    kind="row_count",
                    before=str(tb.row_count),
                    after=str(ta.row_count),
                )
            )
        if tb.schema_hash != ta.schema_hash:
            diffs.append(
                TableDiff(
                    table=name,
                    kind="schema",
                    before=tb.schema_hash,
                    after=ta.schema_hash,
                )
            )
        if tb.content_hash != ta.content_hash:
            diffs.append(
                TableDiff(
                    table=name,
                    kind="content",
                    before=tb.content_hash,
                    after=ta.content_hash,
                )
            )
    return diffs
