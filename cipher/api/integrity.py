import json
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from cipher.contracts import (
    AuditAction,
    IntegritySnapshot,
    Principal,
    QueryDenied,
    compare,
)

from .storage import database, event

if TYPE_CHECKING:
    from . import Runtime


def snapshots_for(rt: "Runtime") -> dict[str, IntegritySnapshot]:
    at = datetime.now(UTC)
    return {
        name: IntegritySnapshot(
            connection=name,
            engine=a.engine,
            taken_at=at,
            tables=tuple(a.fingerprint(t.name) for t in a.introspect().tables),
        )
        for name, a in rt.adapters.items()
    }


def latest(rt: "Runtime") -> dict[str, Any]:
    with database(rt.path) as db:
        row = db.execute("SELECT report FROM integrity WHERE id=1").fetchone()
    if row:
        cached = json.loads(row[0])
        try:
            if cached.get("sources") == rt.integrity_sources():
                previous = cached.get("revision")
                current = (
                    rt.pg.revision(previous=previous, token=cached.get("token"))
                    if rt.pg
                    else None
                )
                if previous == current:
                    return cached["report"]
        except (OSError, QueryDenied):
            pass
    return {"baseline_at": None, "connections": [], "cross_engine_match": False}


def matches(report: dict[str, Any]) -> bool:
    connections = report["connections"]
    return bool(
        report["baseline_at"]
        and connections
        and not any(c["tables"] for c in connections)
        and (len(connections) == 1 or report["cross_engine_match"])
    )


def check(
    rt: "Runtime", actor: Principal, *, establish: bool = False
) -> dict[str, Any]:
    sources = rt.integrity_sources()
    revision = rt.cache_revision()
    snapshots = snapshots_for(rt)
    confirmed = snapshots_for(rt)
    if any(
        confirmed[name].digest != snapshot.digest
        for name, snapshot in snapshots.items()
    ):
        raise ValueError("Source changed during integrity check")
    with database(rt.path, write=True) as db:
        if sources != rt.integrity_sources() or revision != rt.cache_revision():
            raise ValueError("Source changed during integrity check")
        if establish:
            db.execute("DELETE FROM baselines")
            db.executemany(
                "INSERT INTO baselines VALUES(?,?)",
                (
                    (name, snapshot.model_dump_json())
                    for name, snapshot in snapshots.items()
                ),
            )
        prior = {
            name: IntegritySnapshot.model_validate_json(raw)
            for name, raw in db.execute("SELECT connection,snapshot FROM baselines")
        }
        baseline = (
            min(s.taken_at for s in prior.values()).isoformat()
            if prior.keys() == snapshots.keys()
            else None
        )
        connections = []
        for name, snapshot in snapshots.items():
            before = prior.get(name, snapshot)
            connections.append(
                {
                    "id": name,
                    "engine": snapshot.engine,
                    "digest": snapshot.digest,
                    "row_counts": {t.table: t.row_count for t in snapshot.tables},
                    "tables": [d.model_dump() for d in compare(before, snapshot)],
                }
            )
        report = {
            "baseline_at": baseline,
            "connections": connections,
            "cross_engine_match": len({s.engine for s in snapshots.values()}) > 1
            and len({s.digest for s in snapshots.values()}) == 1,
        }
        token = rt.pg.token_for(revision) if rt.pg else None
        cached = json.dumps(
            {"sources": sources, "report": report, "revision": revision, "token": token}
        )
        db.execute("INSERT OR REPLACE INTO integrity VALUES(1,?)", (cached,))
        detail = "Baseline recorded" if establish else "Integrity checked"
        rt.audit.append_in_transaction(
            db, event(actor, AuditAction.INTEGRITY_CHECK, detail)
        )
        return report
