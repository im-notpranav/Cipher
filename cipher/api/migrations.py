"""Versioned application database migrations. Source databases are never migrated."""

import hashlib
import sqlite3
from importlib.resources import files

MIGRATIONS = ("001_workspace.sql",)


def migrate(db: sqlite3.Connection) -> None:
    db.execute(
        "CREATE TABLE IF NOT EXISTS app_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)"
    )
    applied = dict(db.execute("SELECT version, checksum FROM app_migrations"))
    if set(applied) - set(range(1, len(MIGRATIONS) + 1)):
        raise sqlite3.DatabaseError("Unsupported application schema")
    for version, name in enumerate(MIGRATIONS, start=1):
        sql = (files("cipher.api") / "migrations" / name).read_text(encoding="utf-8")
        checksum = hashlib.sha256(sql.encode()).hexdigest()
        if version in applied:
            if applied[version] != checksum:
                raise sqlite3.DatabaseError("Application migration changed")
            continue
        statement = ""
        for line in sql.splitlines(keepends=True):
            statement += line
            if sqlite3.complete_statement(statement):
                db.execute(statement)
                statement = ""
        if statement.strip():
            raise sqlite3.DatabaseError("Incomplete application migration")
        db.execute("INSERT INTO app_migrations VALUES(?,?)", (version, checksum))
