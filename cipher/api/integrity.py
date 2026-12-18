import json
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from cipher.contracts import AuditAction, IntegritySnapshot, Principal, compare
from .storage import database, event

if TYPE_CHECKING:
    from . import Runtime


def latest(rt: "Runtime") -> dict[str, Any]:
    with database(rt.path) as db:
        row = db.execute("SELECT report FROM integrity WHERE id=1").fetchone()
        if row:
            return json.loads(row[0])
    return dict(baseline_at=None, connections=[], cross_engine_match=False)


def check(rt: "Runtime", actor: Principal) -> dict[str, Any]:
    at = datetime.now(UTC)
    snapshots = {
        name: IntegritySnapshot(connection=name, engine=a.engine, taken_at=at,
                                tables=tuple(a.fingerprint(t.name) for t in a.introspect().tables))
        for name, a in rt.adapters.items()
    }
    with database(rt.path, write=True) as db:
        prior = {name: IntegritySnapshot.model_validate_json(raw)
                 for name, raw in db.execute("SELECT connection,snapshot FROM baselines")}
        baseline = min(s.taken_at for s in prior.values()).isoformat() if prior.keys() == snapshots.keys() else None
        connections = []
        for name, snapshot in snapshots.items():
            before = prior.get(name, snapshot)
            connections.append(dict(id=name, engine=snapshot.engine, digest=snapshot.digest,
                                    tables=[d.model_dump() for d in compare(before, snapshot)]))
        report = dict(baseline_at=baseline, connections=connections,
                      cross_engine_match=len({s.engine for s in snapshots.values()}) > 1
                      and len({s.digest for s in snapshots.values()}) == 1)
        db.execute("INSERT OR REPLACE INTO integrity VALUES(1,?)", (json.dumps(report),))
        rt.audit.append_in_transaction(db, event(actor, AuditAction.INTEGRITY_CHECK))
        return report
