import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

import pytest

from cipher.adapters.sqlite import SQLiteAdapter
from cipher.audit import SqliteAuditSink
from cipher.contracts import (
    AuditAction,
    AuditDraft,
    AuditWriteError,
    Decision,
    DenyReason,
    QueryDenied,
)

BANK = Path(__file__).resolve().parents[1] / "data/bank.sqlite"


def test_source() -> None:
    before = BANK.read_bytes()
    db = SQLiteAdapter(BANK)
    try:
        table = db.introspect().table("customers")
        assert table and table.row_count == db.fingerprint("customers").row_count
        assert len(db.sample("customers", "mobile", 2)) == 2
        result = db.execute("SELECT * FROM customers", max_rows=1)
        assert result.truncated and len(result.rows) == 1
        for sql in (
            "DELETE FROM customers WHERE 0",
            "PRAGMA query_only=OFF",
            "ATTACH ':memory:' AS other",
            "SELECT marker FROM customers",
        ):
            with pytest.raises(QueryDenied) as caught:
                db.execute(sql, max_rows=1)
            assert (
                "marker" not in str(caught.value) and caught.value.__context__ is None
            )
        with pytest.raises(QueryDenied) as timeout:
            db.execute(
                "SELECT COUNT(*) FROM customers a, customers b", max_rows=1, timeout_s=0
            )
        assert timeout.value.reason == DenyReason.TIMEOUT
        with pytest.raises(QueryDenied) as short:
            db.execute("SELECT 1", max_rows=1, timeout_s=0)
        assert short.value.reason == DenyReason.TIMEOUT
        with pytest.raises(QueryDenied):
            db.sample("customers", "marker")
    finally:
        db.close()
        assert BANK.read_bytes() == before


def test_interruption(monkeypatch: pytest.MonkeyPatch) -> None:
    ticks = iter([0, 0, 2])
    monkeypatch.setattr("cipher.adapters.sqlite.monotonic", lambda: next(ticks))
    with pytest.raises(QueryDenied) as failure:
        SQLiteAdapter(BANK).execute(
            "SELECT SUM(customer_id) FROM customers", max_rows=1, timeout_s=1
        )
    assert failure.value.reason == DenyReason.TIMEOUT


def test_empty_source(tmp_path: Path) -> None:
    path = tmp_path / "empty.db"
    path.touch()
    with pytest.raises(AuditWriteError):
        SqliteAuditSink(path, source_paths=(path,))
    assert path.read_bytes() == b""


def test_connection_and_generated_columns(tmp_path: Path) -> None:
    path = tmp_path / "fixture.db"
    with closing(sqlite3.connect(path)) as db:
        db.execute("CREATE TABLE t(x INTEGER, y AS (x+1) STORED, z AS (x+2) VIRTUAL)")
        db.execute("INSERT INTO t VALUES(1)")
        db.commit()
    before = path.read_bytes()
    with pytest.raises(AuditWriteError):
        SqliteAuditSink(path)
    assert path.read_bytes() == before
    adapter = SQLiteAdapter(path)
    assert adapter.fingerprint("t").columns == ("x", "y", "z")
    assert len(adapter.introspect().tables[0].columns) == 3
    with adapter._open() as db:
        assert db.execute("PRAGMA query_only").fetchone() == (1,)
        with pytest.raises(sqlite3.OperationalError):
            db.execute("CREATE TEMP TABLE blocked(x)")
    with (
        closing(sqlite3.connect(adapter.uri, uri=True)) as db,
        pytest.raises(sqlite3.OperationalError),
    ):
        db.execute("DELETE FROM t")


def test_sink(tmp_path: Path) -> None:
    path = tmp_path / "app.db"
    sink = SqliteAuditSink(path)
    draft = AuditDraft(
        at=datetime.now(UTC),
        actor_id="one",
        role="support",
        action=AuditAction.QUERY,
        decision=Decision.MASKED,
    )
    with ThreadPoolExecutor(6) as pool:
        events = list(pool.map(sink.append, [draft] * 24))
    assert {e.seq for e in events} == set(range(1, 25))
    assert sink.verify().ok and sink.verify().checked == 24
    assert [
        e.seq
        for e in sink.list(
            limit=2, before_seq=15, actor_id="one", decision=Decision.MASKED
        )
    ] == [14, 13]
    assert not sink.list(actor_id="other") and not sink.list(decision=Decision.DENIED)
    with closing(sqlite3.connect(path)) as db:
        db.execute(
            "CREATE TRIGGER discard BEFORE INSERT ON audit BEGIN SELECT RAISE(IGNORE); END"
        )
        with pytest.raises(AuditWriteError):
            sink.append(draft)
        db.execute("UPDATE audit SET event=CAST(x'ff' AS TEXT) WHERE seq=12")
        db.commit()
        assert sink.verify().first_bad_seq == 12
        db.execute("UPDATE audit SET event=json_set(event,'$.extra',1) WHERE seq=9")
        db.commit()
        assert sink.verify().first_bad_seq == 9
        db.execute("UPDATE audit SET event='bad' WHERE seq=5")
        db.execute(
            "UPDATE audit SET event=replace(event,'support','other') WHERE seq=2"
        )
        db.commit()
        assert sink.verify().first_bad_seq == 2
        db.execute("UPDATE audit SET event='broken' WHERE seq=1")
        db.commit()
        assert sink.verify().first_bad_seq == 1
        db.execute("DROP TABLE audit")
        db.commit()
        with pytest.raises(AuditWriteError):
            sink.append(draft)
