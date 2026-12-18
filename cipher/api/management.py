from typing import Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, ValidationError

from cipher.contracts import (
    DENY,
    MaskAction,
    PiiType,
    ResultColumn,
    ReviewStatus,
    RolePolicy,
    Sensitivity,
)
from cipher.contracts import AuditAction as Action
from cipher.contracts import Permission as P

from .auth import require
from .data import Source
from .errors import Failure
from .preview_samples import sample
from .storage import database, event, policies

router = APIRouter(prefix="/api")
inspect_policies = [Depends(require(P.EDIT_POLICIES, P.VIEW_AUDIT))]
edit = [Depends(require(P.EDIT_POLICIES))]


class Review(BaseModel):
    status: Literal[ReviewStatus.CONFIRMED, ReviewStatus.OVERRIDDEN]
    labels: frozenset[Sensitivity]
    pii_type: PiiType | None


class Preview(BaseModel):
    connection: str = "bank-sqlite"
    policy: RolePolicy
    columns: list[str] = Field(min_length=1, max_length=200)


@router.get(
    "/discovery",
    dependencies=[Depends(require(P.REVIEW_CLASSIFICATION, P.EDIT_POLICIES))],
)
def discovery(request: Request, connection: str) -> dict[str, Any]:
    rt = request.app.state.runtime
    rt.adapter(connection)
    with database(rt.path) as db:
        return rt.scan_data(db, connection)


@router.post("/discovery/scan", dependencies=[Depends(require(P.RUN_SCAN))])
def scan(request: Request, body: Source) -> dict[str, Any]:
    return request.app.state.runtime.scan(request.state.actor, body.connection)


@router.patch(
    "/discovery/{table}/{column}",
    dependencies=[Depends(require(P.REVIEW_CLASSIFICATION))],
)
def review(
    request: Request,
    table: str,
    column: str,
    body: Review,
    connection: str = "bank-sqlite",
) -> Any:
    rt = request.app.state.runtime
    rt.adapter(connection)
    key = f"{table}.{column}".lower()
    with database(rt.path, write=True) as db:
        old = rt.records(db, connection).get(key)
        if "if-match" in request.headers and (
            not old
            or old.status != ReviewStatus.NEEDS_REVIEW
            or request.headers["if-match"]
            != str(rt.scan_data(db, connection)["scanned_at"])
        ):
            raise Failure("VERSION_CONFLICT", 409)
        if not old:
            raise Failure("UNKNOWN_COLUMN", 403)
        new = old.model_copy(update=body.model_dump())
        current_roles = policies(db)
        if not current_roles[request.state.actor.role].can(P.EDIT_POLICIES):
            for policy in current_roles.values():
                if not policy.can(P.QUERY_DATA):
                    continue
                before, after = policy.resolve(key, old), policy.resolve(key, new)
                if before != after and after.action != MaskAction.DENY:
                    raise Failure("PERMISSION", 403)
        db.execute(
            "UPDATE classifications SET record=? WHERE connection=? AND key=?",
            (new.model_dump_json(), connection, key),
        )
        if (
            key in ("customers.mob_no", "customers.emailid", "customers.customer_id")
            and connection == "bank-sqlite"
        ):
            db.execute(
                "UPDATE grants SET state='revoked' WHERE state IN ('pending','active')"
            )
        detail = f"{','.join(sorted(old.labels)) or 'none'} -> {','.join(sorted(new.labels)) or 'none'}"
        rt.audit.append_in_transaction(
            db,
            event(
                request.state.actor,
                Action.CLASSIFICATION_REVIEW,
                f"{old.column.key[:80]} {detail}",
                connection,
            ),
        )
        return new


@router.get("/policies", dependencies=inspect_policies)
def current(request: Request) -> list[RolePolicy]:
    with database(request.app.state.runtime.path) as db:
        return list(policies(db).values())


@router.get("/policies/{role}/versions", dependencies=inspect_policies)
def versions(request: Request, role: str) -> list[dict[str, Any]]:
    with database(request.app.state.runtime.path) as db:
        return [
            {"version": v, "changed_at": at, "changed_by": by}
            for v, at, by in db.execute(
                "SELECT version,changed_at,changed_by FROM policies WHERE role=? ORDER BY version DESC",
                (role,),
            )
        ]


@router.put("/policies/{role}", dependencies=edit)
def save(request: Request, role: str, body: dict[str, Any]) -> RolePolicy:
    rt = request.app.state.runtime
    with database(rt.path, write=True) as db:
        previous = policies(db).get(role)
        if previous and request.headers.get("if-match", str(previous.version)) != str(
            previous.version
        ):
            raise Failure("VERSION_CONFLICT", 409)
        if not previous or body.get("role") != role or "version" in body:
            raise Failure("INVALID_POLICY", 400)
        try:
            policy = RolePolicy.model_validate(dict(body, version=previous.version + 1))
        except ValidationError:
            raise Failure("INVALID_POLICY", 400) from None
        if policy.permissions != previous.permissions:
            raise Failure("INVALID_POLICY", 400)
        draft = event(
            request.state.actor,
            Action.POLICY_CHANGE,
            f"{role} v{previous.version} -> v{policy.version}",
        )
        db.execute(
            "INSERT INTO policies VALUES(?,?,?,?,?)",
            (
                role,
                policy.version,
                draft.at.isoformat(),
                draft.actor_id,
                policy.model_dump_json(),
            ),
        )
        if role == "support":
            db.execute(
                "UPDATE grants SET state='revoked' WHERE state IN ('pending','active')"
            )
        rt.audit.append_in_transaction(db, draft)
        return policy


@router.post("/policies/preview", dependencies=edit)
def preview(request: Request, body: Preview) -> dict[str, Any]:
    rt = request.app.state.runtime
    columns, cells = [], []
    with database(rt.path) as db:
        rt.adapter(body.connection)
        records = rt.records(db, body.connection)
    for key in body.columns:
        record = records.get(key.lower())
        if not record:
            raise Failure("UNKNOWN_COLUMN", 403)
        rule = (
            body.policy.resolve(key, record)
            if body.policy.table_allowed(record.column.table)
            else DENY
        )
        partial = rule.action == MaskAction.PARTIAL
        info = ResultColumn(
            name=record.column.column,
            source=record.column,
            action=rule.action,
            labels=record.labels,
            pii_type=record.pii_type,
            show_first=rule.show_first if partial else None,
            show_last=rule.show_last if partial else None,
        )
        columns.append(dict(info.model_dump(mode="json"), source=record.column.key))
        cells.append(rt.mask_sample(sample(record), info, rule))
    return {"columns": columns, "rows": [cells]}


class Impact(BaseModel):
    connection: str = "bank-sqlite"
    policy: RolePolicy | None = None
    proposals: dict[str, Review] = Field(default_factory=dict, max_length=200)


@router.post("/work/impact", dependencies=edit)
def impact(request: Request, body: Impact) -> list[dict[str, Any]]:
    rt = request.app.state.runtime
    rt.adapter(body.connection)
    with database(rt.path) as db:
        records = rt.records(db, body.connection)
        roles = policies(db)
        employees = {
            role: [
                row[0]
                for row in db.execute(
                    "SELECT username FROM users WHERE role=? ORDER BY username", (role,)
                )
            ]
            for role in roles
        }
    changes = []
    for role, before in roles.items():
        if not before.can(P.QUERY_DATA) or (body.policy and role != body.policy.role):
            continue
        after = body.policy or before
        for key, old in records.items():
            proposed = body.proposals.get(key)
            if not proposed and not body.policy:
                continue
            new = old.model_copy(update=proposed.model_dump()) if proposed else old
            first = (
                before.resolve(key, old)
                if before.table_allowed(old.column.table)
                else DENY
            )
            last = (
                after.resolve(key, new)
                if after.table_allowed(old.column.table)
                else DENY
            )
            if first != last:
                changes.append(
                    {
                        "role": role,
                        "column": key,
                        "before": first,
                        "after": last,
                        "employees": employees[role],
                    }
                )
    return changes
