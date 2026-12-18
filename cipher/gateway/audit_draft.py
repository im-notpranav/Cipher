from datetime import UTC, datetime

from cipher.contracts import (
    AuditAction,
    AuditDraft,
    DatabaseAdapter,
    Decision,
    MaskAction,
    MaskingResult,
    Principal,
    QueryDenied,
    RolePolicy,
    normalise_query,
    query_hash,
)
from cipher.contracts import DenyReason as D

from .resolve import Plan


def draft(
    actor: Principal,
    sql: str,
    adapter: DatabaseAdapter | None,
    policy: RolePolicy | None,
    compare: bool,
    plan: Plan,
    result: MaskingResult | None,
    error: QueryDenied | None,
) -> AuditDraft:
    fingerprint = normalise_query(
        sql, adapter.engine.sqlglot_dialect if adapter else "sqlite"
    )
    masked = any(rule.action != MaskAction.FULL for rule in plan.rules.values())
    decision = Decision.MASKED if masked else Decision.ALLOWED
    if error:
        decision = (
            Decision.ERROR
            if error.reason in (D.ENGINE_ERROR, D.TIMEOUT)
            else Decision.DENIED
        )
    return AuditDraft(
        at=datetime.now(UTC),
        actor_id=actor.user_id,
        role=policy.role if policy else actor.role,
        action=AuditAction.COMPARE if compare else AuditAction.QUERY,
        decision=decision,
        engine=adapter.engine if adapter else None,
        connection=adapter.connection if adapter else None,
        query_fingerprint=fingerprint,
        query_hash=query_hash(fingerprint),
        tables=tuple(sorted({s.table.name for s in plan.sources.values()})),
        rules=tuple(plan.rules.values()),
        row_count=result.row_count if result else None,
        deny_reason=error.reason if error else None,
        policy_version=policy.version if policy else None,
    )
