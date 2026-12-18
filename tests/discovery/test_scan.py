import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from typer.testing import CliRunner

from cipher.cli.main import app
from cipher.contracts import ClassificationRecord, ReviewStatus, Sensitivity
from cipher.discovery.scan import read_scan, report, save_scan

ROOT = Path(__file__).resolve().parents[2]


def test_scan(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = tmp_path / "app.db"
    monkeypatch.setenv("CIPHER_APP_DB", str(path))
    monkeypatch.setenv("CIPHER_SQLITE_PATH", str(ROOT / "data/bank.sqlite"))
    runner = CliRunner()
    assert runner.invoke(app, ["scan", "--connection", "other"]).exit_code != 0
    result = runner.invoke(app, ["scan"])
    assert result.exit_code == 0 and "bank-sqlite" in result.output
    with closing(sqlite3.connect(path)) as db:
        at, version, records = read_scan(db, "bank-sqlite")
        assert at and version == "1.2.0" and len(records) == 77
        assert read_scan(db, "other")[2] == []
        assert db.execute("SELECT COUNT(*) FROM audit").fetchone() == (1,)
        summary = report(records, ROOT / "tests/ground_truth.csv")
        assert summary.count("1.0000 | 1.0000") == 2
        assert all(isinstance(r, ClassificationRecord) for r in records)
        first = records[0].model_copy(update={"status": ReviewStatus.CONFIRMED})
        db.execute(
            "UPDATE classifications SET record=? WHERE key=?",
            (first.model_dump_json(), first.column.key),
        )
        db.commit()
        assert runner.invoke(app, ["scan"]).exit_code == 0
        assert first in read_scan(db, "bank-sqlite")[2]
        db.execute(
            "CREATE TRIGGER stop BEFORE INSERT ON classifications BEGIN SELECT RAISE(ABORT,'error'); END"
        )
        assert runner.invoke(app, ["scan"]).exit_code != 0
        assert db.execute("SELECT COUNT(*) FROM audit").fetchone() == (2,)
        db.execute("DROP TRIGGER stop")
        db.execute(
            "CREATE TRIGGER broken BEFORE INSERT ON audit BEGIN SELECT RAISE(IGNORE); END"
        )
        stamp = read_scan(db, "bank-sqlite")[0]
        assert runner.invoke(app, ["scan"]).exit_code != 0
        assert stamp == read_scan(db, "bank-sqlite")[0]
        db.execute("DROP TRIGGER broken")
        override = first.model_copy(
            update={
                "status": ReviewStatus.OVERRIDDEN,
                "labels": frozenset({Sensitivity.PII_HIGH}),
            }
        )
        db.execute(
            "UPDATE classifications SET record=? WHERE key=?",
            (override.model_dump_json(), first.column.key),
        )
        db.commit()
        save_scan(db, "bank-sqlite", version, records[:3])
        db.commit()
        kept = read_scan(db, "bank-sqlite")[2]
        assert (
            len(kept) == 3
            and kept[0].status == ReviewStatus.OVERRIDDEN
            and kept[0].labels
        )
        changed = [
            r.model_copy(update={"status": ReviewStatus.CONFIRMED}) for r in records[:2]
        ]
        for item in changed:
            db.execute(
                "UPDATE classifications SET record=? WHERE key=?",
                (item.model_dump_json(), item.column.key),
            )
        db.commit()
        save_scan(
            db,
            "bank-sqlite",
            version,
            [
                records[0].model_copy(update={"data_type": "BLOB"}),
                records[1].model_copy(update={"labels": kept[0].labels}),
            ],
        )
        assert all(
            r.is_restricted_pending_review for r in read_scan(db, "bank-sqlite")[2]
        )
        db.commit()
        save_scan(
            db,
            "bank-sqlite",
            version,
            [
                records[0].model_copy(update={"data_type": "BLOB"}),
                records[1].model_copy(update={"labels": kept[0].labels}),
            ],
        )
        assert all(
            r.is_restricted_pending_review for r in read_scan(db, "bank-sqlite")[2]
        )
        with pytest.raises(ValueError):
            report(kept, ROOT / "tests/ground_truth.csv")


def test_transaction_identity(tmp_path: Path) -> None:
    from datetime import UTC, datetime

    from cipher.audit import SqliteAuditSink
    from cipher.contracts import AuditAction, AuditDraft, AuditWriteError, Decision

    sink = SqliteAuditSink(tmp_path / "app.db")
    other = SqliteAuditSink(tmp_path / "other.db")
    draft = AuditDraft(
        at=datetime.now(UTC),
        actor_id="test",
        role="security_admin",
        action=AuditAction.SCAN,
        decision=Decision.ALLOWED,
    )
    with closing(sqlite3.connect(sink.path)) as db:
        with pytest.raises(AuditWriteError):
            sink.append_in_transaction(db, draft)
        db.execute("BEGIN IMMEDIATE")
        with pytest.raises(AuditWriteError):
            other.append_in_transaction(db, draft)
        db.commit()
    assert sink.list() == other.list() == []
    with closing(sqlite3.connect(sink.path)) as db:
        db.row_factory = sqlite3.Row
        db.execute("CREATE TEMP TABLE audit(seq INTEGER, event TEXT)")
        db.execute("BEGIN IMMEDIATE")
        event = sink.append_in_transaction(db, draft)
        db.commit()
        assert db.execute("SELECT COUNT(*) FROM temp.audit").fetchone()[0] == 0
        assert sink.list() == [event]


def test_benchmark(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import os
    import shutil

    monkeypatch.setattr("cipher.cli.main.ROOT", tmp_path)
    for relative in ("data/bank.sqlite", "tests/ground_truth.csv"):
        (tmp_path / relative).parent.mkdir()
        shutil.copyfile(ROOT / relative, tmp_path / relative)
    path = tmp_path / "app.db"
    source = tmp_path / "data/bank.sqlite"
    monkeypatch.setenv("CIPHER_APP_DB", str(path))
    runner = CliRunner()
    monkeypatch.setenv("CIPHER_SQLITE_PATH", str(ROOT / "data/bank.sqlite"))
    assert runner.invoke(app, ["scan", "--benchmark"]).exit_code != 0
    monkeypatch.setenv("CIPHER_SQLITE_PATH", str(source))
    assert runner.invoke(app, ["scan", "--benchmark"]).exit_code == 0
    output = tmp_path / "docs/reports/discovery.md"
    assert "77 columns" in output.read_text()
    with monkeypatch.context() as scoped:

        def broken(*args: object) -> None:
            raise OSError()

        scoped.setattr(os, "replace", broken)
        result = runner.invoke(app, ["scan", "--benchmark"])
        assert result.exit_code == 1 and "Scan saved" in result.output
    for target in (source, path):
        output.unlink()
        os.link(target, output)
        before = target.read_bytes()
        assert runner.invoke(app, ["scan", "--benchmark"]).exit_code != 0
        assert target.read_bytes() == before
