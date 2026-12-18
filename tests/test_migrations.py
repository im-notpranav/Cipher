import sqlite3
from pathlib import Path

import pytest

from cipher.api.storage import database, initialize
from cipher.audit import SqliteAuditSink


def test_upgrade_existing_application_database(tmp_path: Path) -> None:
    path = tmp_path / "app.db"
    SqliteAuditSink(path)
    with database(path, write=True) as db:
        db.execute(
            "CREATE TABLE users(username TEXT PRIMARY KEY, display_name TEXT, role TEXT, password TEXT)"
        )
        db.execute("INSERT INTO users VALUES('employee','Employee','support','hash')")
    initialize(path)
    initialize(path)
    with database(path) as db:
        assert db.execute("SELECT username FROM users").fetchone() == ("employee",)
        assert db.execute("SELECT version FROM app_migrations").fetchall() == [(1,)]
        assert db.execute("SELECT count(*) FROM grants").fetchone() == (0,)


@pytest.mark.parametrize(
    "change",
    [
        "UPDATE app_migrations SET checksum='changed'",
        "INSERT INTO app_migrations VALUES(99,'future')",
    ],
)
def test_migration_rejects_changed_or_future_schema(
    tmp_path: Path, change: str
) -> None:
    path = tmp_path / "app.db"
    SqliteAuditSink(path)
    initialize(path)
    with database(path, write=True) as db:
        db.execute(change)
    with pytest.raises(sqlite3.DatabaseError):
        initialize(path)
