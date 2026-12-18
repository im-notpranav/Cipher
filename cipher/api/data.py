from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, field_validator

from cipher.contracts import MaskingResult, QueryDenied
from cipher.contracts import Permission as P

from .auth import require
from .errors import denial
from .identity import require_console
from .storage import database

router = APIRouter(prefix="/api")


class Source(BaseModel):
    connection: str


class Query(Source):
    sql: str = Field(min_length=1, max_length=10000)


class Compare(Query):
    roles: list[str] = Field(min_length=2, max_length=4)

    @field_validator("roles")
    @classmethod
    def distinct(cls, roles: list[str]) -> list[str]:
        if len(set(roles)) != len(roles) or not set(roles) <= {
            "support",
            "analyst",
            "auditor",
            "kyc_officer",
        }:
            raise ValueError("Invalid comparison roles")
        return roles


def result(value: MaskingResult, *, show_sql: bool = False) -> dict[str, Any]:
    """Serialise a result. The rewritten SQL is included only for endpoints where the caller
    wrote the query themselves (query, compare); server-built queries never expose it."""
    data = value.model_dump(mode="json")
    if not show_sql:
        data.pop("rewritten_sql", None)
    for column, info in zip(data["columns"], value.columns, strict=True):
        column["source"] = info.source.key if info.source else None
    return data


@router.get("/connections")
def connections(request: Request) -> list[dict[str, Any]]:
    policy = request.state.policy
    return [
        {
            "id": name,
            "engine": a.engine,
            "label": name,
            "tables": [
                {"name": t.name, "row_count": t.row_count}
                for t in a.introspect().tables
                if policy.table_allowed(t.name)
            ]
            if policy.can(P.QUERY_DATA)
            else [],
        }
        for name, a in request.app.state.runtime.adapters.items()
    ]


@router.post("/query", dependencies=[Depends(require(P.QUERY_DATA))])
def query(request: Request, body: Query) -> dict[str, Any]:
    rt = request.app.state.runtime
    with database(rt.path) as db:
        require_console(db, request.state.actor.user_id)
    return result(
        rt.query(request.state.actor, body.sql, body.connection), show_sql=True
    )


@router.post("/compare", dependencies=[Depends(require(P.COMPARE_ROLES))])
def compare_roles(request: Request, body: Compare) -> dict[str, Any]:
    rt = request.app.state.runtime
    results = {}
    with rt.comparison(body.connection) as (gateway, connection):
        for role in body.roles:
            try:
                results[role] = result(
                    gateway.run(
                        request.state.actor,
                        body.sql,
                        connection=connection,
                        as_role=role,
                    ),
                    show_sql=True,
                )
            except QueryDenied as exc:
                if exc.reason == "AUDIT_UNAVAILABLE":
                    raise
                results[role] = denial(exc)
    return {"results": results}
