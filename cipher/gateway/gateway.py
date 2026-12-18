from collections.abc import Callable
from functools import wraps
from time import monotonic
from uuid import uuid4

from cipher.contracts import (
    AuditEvent,
    AuditSink,
    ClassificationRecord,
    DatabaseAdapter,
    MaskingResult,
    Permission,
    Principal,
    QueryDenied,
    RolePolicy,
    TextScrubber,
)
from cipher.contracts import DenyReason as D

from .audit_draft import draft
from .parse import deny, parse
from .postfetch import release
from .resolve import Plan, resolve
from .rewrite import caller_literals, rewrite, shown


def _guard[**P, R](
    reason: D, message: str
) -> Callable[[Callable[P, R]], Callable[P, R]]:
    def decorate(fn: Callable[P, R]) -> Callable[P, R]:
        @wraps(fn)
        def guarded(*args: P.args, **kwargs: P.kwargs) -> R:
            try:
                return fn(*args, **kwargs)
            except QueryDenied:
                raise
            except Exception as exc:
                raise QueryDenied(reason, message) from exc

        return guarded

    return decorate


class Gateway:
    def __init__(
        self,
        *,
        adapters: dict[str, DatabaseAdapter],
        classifications: dict[str, ClassificationRecord],
        policies: dict[str, RolePolicy],
        audit: AuditSink,
        hmac_key: bytes,
        scrubber: TextScrubber,
    ) -> None:
        self.adapters = adapters
        self.records = classifications
        self.policies = policies
        self.audit = audit
        self.key = hmac_key
        self.scrubber = scrubber

    def run(
        self,
        principal: Principal,
        sql: str,
        *,
        connection: str,
        as_role: str | None = None,
    ) -> MaskingResult:
        start = monotonic()
        adapter = self.adapters.get(connection)
        actor = self.policies.get(principal.role)
        policy = actor
        plan = Plan()
        result = error = None

        @_guard(D.ENGINE_ERROR, "Query failed")
        def execute() -> MaskingResult:
            nonlocal policy
            if as_role is not None:
                if not actor or not actor.can(Permission.COMPARE_ROLES):
                    deny(D.PERMISSION)
                policy = self.policies.get(as_role)
            if (
                not policy
                or not policy.can(Permission.QUERY_DATA)
                or not adapter
                or not self.key
            ):
                deny(D.PERMISSION)
            dialect = adapter.engine.sqlglot_dialect
            tree = parse(sql, dialect)
            resolve(tree, adapter.introspect(), policy, self.records, plan)
            limit = policy.max_rows
            requested = None
            if plan.threshold and tree.args.get("limit"):
                bound = tree.args["limit"].expression
                if not bound.is_int:
                    deny(D.AGGREGATE_REQUIRED)
                requested = int(bound.this)
                tree.set("limit", None)
            literals = caller_literals(tree)
            sent = rewrite(tree, plan, dialect)
            rewritten = shown(tree, literals, dialect)
            raw = adapter.execute(
                sent,
                max_rows=100_000 if plan.threshold else limit,
            )
            if plan.threshold and raw.truncated:
                deny(D.AGGREGATE_REQUIRED)
            rows, suppressed = release(raw, plan, self.key, self.scrubber)
            rows = rows[:requested]
            truncated = raw.truncated or len(rows) > limit
            rows = rows[:limit]
            result = MaskingResult(
                query_id=uuid4().hex,
                engine=adapter.engine,
                connection=adapter.connection,
                role=policy.role,
                policy_version=policy.version,
                columns=tuple(plan.columns),
                rows=tuple(rows),
                row_count=len(rows),
                truncated=truncated,
                suppressed_groups=suppressed,
                elapsed_ms=(monotonic() - start) * 1000,
                rewritten_sql=rewritten,
            )
            return result

        try:
            result = execute()
        except QueryDenied as exc:
            error = QueryDenied(
                exc.reason,
                exc.reason.value.replace("_", " ").capitalize(),
                column=exc.column,
            )

        @_guard(D.AUDIT_UNAVAILABLE, "Audit unavailable")
        def append_event() -> AuditEvent:
            return self.audit.append(
                draft(
                    principal,
                    sql,
                    adapter,
                    policy,
                    as_role is not None,
                    plan,
                    result,
                    error,
                )
            )

        try:
            event = append_event()
        except QueryDenied:
            event = None
        if event is None:
            deny(D.AUDIT_UNAVAILABLE)
        if error:
            error.audit_seq = event.seq
            raise error
        if result is None:
            deny(D.ENGINE_ERROR)
        return result.model_copy(
            update={"audit_seq": event.seq, "audit_hash": event.hash[:12]}
        )
