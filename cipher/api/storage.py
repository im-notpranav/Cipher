import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path

from cipher.contracts import AuditAction, AuditDraft, Decision, Principal, RolePolicy
from .seed_policies import defaults


@contextmanager
def database(path: Path, *, write: bool = False) -> Iterator[sqlite3.Connection]:
    with closing(sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, timeout=15)) as db, db:
        db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        if db.execute("PRAGMA application_id").fetchone() != (0x43495048,):
            raise sqlite3.DatabaseError("Invalid app database")
        yield db


def initialize(path: Path) -> None:
    with database(path, write=True) as db:
        for schema in (
            "users(username TEXT PRIMARY KEY, display_name TEXT, role TEXT, password TEXT)",
            "sessions(token TEXT PRIMARY KEY, username TEXT, csrf TEXT, created REAL, seen REAL)",
            "failures(identity TEXT, at REAL)",
            "policies(role TEXT, version INTEGER, changed_at TEXT, changed_by TEXT, policy TEXT, "
            "PRIMARY KEY(role,version))",
            "integrity(id INTEGER PRIMARY KEY, report TEXT)",
            "baselines(connection TEXT PRIMARY KEY, snapshot TEXT)",
        ):
            db.execute("CREATE TABLE IF NOT EXISTS " + schema)
        for policy in defaults().values():
            db.execute("INSERT OR IGNORE INTO policies VALUES(?,?,?,?,?)",
                       (policy.role, 1, datetime.now(UTC).isoformat(), "system", policy.model_dump_json()))


def policies(db: sqlite3.Connection) -> dict[str, RolePolicy]:
    rows = db.execute("""SELECT role,policy FROM policies p WHERE version=(
        SELECT max(version) FROM policies WHERE role=p.role) ORDER BY role""")
    return {role: RolePolicy.model_validate_json(raw) for role, raw in rows}


def event(principal: Principal, action: AuditAction, detail: str | None = None,
          connection: str | None = None) -> AuditDraft:
    return AuditDraft(at=datetime.now(UTC), actor_id=principal.user_id, role=principal.role,
                      action=action, decision=Decision.ALLOWED, detail=detail, connection=connection)
