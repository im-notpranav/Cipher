from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, Query, Request

from cipher.contracts import AuditEvent, ChainReport, Decision, Permission as P, Sensitivity
from . import integrity
from .auth import require
from .storage import database

router = APIRouter(prefix="/api")
view = [Depends(require(P.VIEW_AUDIT))]
inspect = [Depends(require(P.VIEW_INTEGRITY))]


@router.get("/audit", dependencies=view)
def events(request: Request, limit: int = Query(100, ge=1, le=200), before_seq: int | None = None,
           decision: Decision | None = None, actor_id: str | None = None) -> list[AuditEvent]:
    return request.app.state.runtime.audit.list(limit=limit, before_seq=before_seq,
                                                decision=decision, actor_id=actor_id)


@router.get("/audit/verify", dependencies=view)
def verify(request: Request) -> ChainReport:
    return request.app.state.runtime.audit.verify()


@router.get("/integrity", dependencies=inspect)
def latest(request: Request) -> dict[str, Any]:
    return integrity.latest(request.app.state.runtime)


@router.post("/integrity/check", dependencies=inspect)
def check(request: Request) -> dict[str, Any]:
    return integrity.check(request.app.state.runtime, request.state.actor)


@router.get("/overview")
def overview(request: Request) -> dict[str, Any]:
    rt = request.app.state.runtime
    activity = [dict(hour=h, allowed=0, masked=0, denied=0) for h in range(24)]
    today = datetime.now(UTC).date().isoformat()
    with database(rt.path) as db:
        records = [r for name in rt.adapters for r in rt.records(db, name).values()]
        counts = db.execute("""SELECT substr(json_extract(event,'$.at'),12,2),
            json_extract(event,'$.decision'),count(*) FROM audit
            WHERE json_valid(event) AND substr(json_extract(event,'$.at'),1,10)=?
            AND json_extract(event,'$.action') IN ('QUERY','COMPARE') GROUP BY 1,2""", (today,))
        total = 0
        for hour, decision, count in counts:
            total += count
            if decision in ("ALLOWED", "MASKED", "DENIED"):
                activity[int(hour)][decision.lower()] = count
    report = integrity.latest(rt)
    return dict(columns_scanned=len(records), sensitive=sum(r.is_sensitive for r in records),
                pii_high=sum(Sensitivity.PII_HIGH in r.labels for r in records),
                financial=sum(Sensitivity.FINANCIAL_CONFIDENTIAL in r.labels for r in records),
                needs_review=sum(r.is_restricted_pending_review for r in records),
                queries_today=total, masked_today=sum(h["masked"] for h in activity),
                denied_today=sum(h["denied"] for h in activity), activity=activity,
                chain_ok=rt.audit.verify().ok, integrity_ok=bool(report["baseline_at"]
                and (len(rt.adapters) == 1 or report["cross_engine_match"])
                and not any(c["tables"] for c in report["connections"])))
