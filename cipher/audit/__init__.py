"""Append-only event store in the separate Cipher application database."""

import os
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from functools import wraps
from pathlib import Path
from uuid import uuid4

from cipher.contracts import (
    GENESIS_HASH,
    AuditDraft,
    AuditEvent,
    AuditWriteError,
    ChainReport,
    Decision,
    chain_hash,
    verify_events,
)

# Demo source: the organisers' Saffron Bank data when loaded (data/load_saffron.py), else the stand-in.
_SOURCE = next(
    (p for p in ("data/saffron_bank.sqlite", "data/bank.sqlite") if Path(p).exists()),
    "data/bank.sqlite",
)


@contextmanager
def _database(path: Path) -> Iterator[sqlite3.Connection]:
    with closing(sqlite3.connect(path, timeout=15)) as db, db:
        yield db


def _safe[**P, R](fn: Callable[P, R]) -> Callable[P, R]:
    @wraps(fn)
    def call(*args: P.args, **kwargs: P.kwargs) -> R:
        try:
            return fn(*args, **kwargs)
        except (sqlite3.Error, OSError, ValueError, TypeError, RuntimeError):
            failure = AuditWriteError("Audit unavailable")
        # Raise outside the handler so the original exception cannot expose database details.
        raise failure

    return call


def _decode(raw: str) -> AuditEvent:
    event = AuditEvent.model_validate_json(raw)
    if event.model_dump_json() != raw:
        raise ValueError("Noncanonical audit record")
    return event


class SqliteAuditSink:
    @_safe
    def __init__(
        self, path: str | Path, *, source_paths: tuple[Path, ...] = ()
    ) -> None:
        self.path = Path(path).resolve()
        configured = Path(os.getenv("CIPHER_SQLITE_PATH", _SOURCE))
        existing = self.path.exists()
        for source in (*source_paths, configured):
            if self.path == source.resolve() or (
                existing and source.exists() and self.path.samefile(source)
            ):
                raise AuditWriteError()
        if existing:
            with closing(
                sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True)
            ) as check:
                if check.execute("PRAGMA application_id").fetchone() != (0x43495048,):
                    raise AuditWriteError()
        with _database(self.path) as db:
            db.execute("BEGIN IMMEDIATE")
            # Refuse unrelated populated databases before creating any tables.
            if db.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone():
                if db.execute("PRAGMA application_id").fetchone() != (0x43495048,):
                    raise AuditWriteError()
                db.execute("SELECT seq,event FROM audit LIMIT 0")
            else:
                db.execute("PRAGMA application_id=0x43495048")
                db.execute(
                    "CREATE TABLE audit(seq INTEGER PRIMARY KEY, event TEXT NOT NULL)"
                )

    @_safe
    def append(self, draft: AuditDraft) -> AuditEvent:
        with _database(self.path) as db:
            db.execute("BEGIN IMMEDIATE")
            return self.append_in_transaction(db, draft)

    @_safe
    def append_in_transaction(
        self, db: sqlite3.Connection, draft: AuditDraft
    ) -> AuditEvent:
        if not db.in_transaction or not self.path.samefile(
            db.execute("PRAGMA database_list").fetchone()[2]
        ):
            raise AuditWriteError()
        head = db.execute(
            "SELECT seq,event FROM main.audit ORDER BY seq DESC LIMIT 1"
        ).fetchone()
        seq, prev = 1, GENESIS_HASH
        if head:
            event = _decode(head[1])
            if event.seq != head[0]:
                raise AuditWriteError()
            seq, prev = event.seq + 1, event.hash
        uid = uuid4().hex
        event = AuditEvent(
            **draft.model_dump(),
            seq=seq,
            event_id=uid,
            prev_hash=prev,
            hash=chain_hash(prev, seq, uid, draft),
        )
        payload = event.model_dump_json()
        db.execute("INSERT INTO main.audit VALUES (?,?)", (seq, payload))
        stored = db.execute(
            "SELECT event FROM main.audit WHERE seq=?", (seq,)
        ).fetchone()
        if not stored or stored[0] != payload:
            raise AuditWriteError()
        return event

    @_safe
    def verify(self) -> ChainReport:
        with _database(self.path) as db:
            events: list[AuditEvent] = []
            for seq, raw in db.execute(
                "SELECT seq,CAST(event AS BLOB) FROM audit ORDER BY seq"
            ):
                try:
                    event = _decode(raw.decode("utf-8"))
                    if seq != event.seq:
                        raise ValueError()
                except ValueError:
                    prefix = verify_events(events)
                    if not prefix.ok:
                        return prefix
                    return ChainReport(
                        ok=False,
                        checked=len(events),
                        first_bad_seq=seq,
                        reason="Invalid audit event",
                    )
                events.append(event)
            return verify_events(events)

    @_safe
    def list(
        self,
        *,
        limit: int = 100,
        before_seq: int | None = None,
        decision: Decision | None = None,
        actor_id: str | None = None,
    ) -> list[AuditEvent]:
        with _database(self.path) as db:
            filters: list[str] = []
            values: list[object] = []
            if before_seq is not None:
                filters.append("seq < ?")
                values.append(before_seq)
            if decision is not None:
                filters.append("json_extract(event,'$.decision') = ?")
                values.append(decision)
            if actor_id is not None:
                filters.append("json_extract(event,'$.actor_id') = ?")
                values.append(actor_id)
            where = " WHERE " + " AND ".join(filters) if filters else ""
            values.append(max(0, limit))
            rows = db.execute(
                "SELECT event FROM audit" + where + " ORDER BY seq DESC LIMIT ?", values
            )
            return [_decode(row[0]) for row in rows]
