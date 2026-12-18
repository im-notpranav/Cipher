"""Session-scoped workspace, role administration and synthetic previews."""

import os
import sqlite3
import time
from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import Field

from cipher.contracts import (
    DENY,
    AuditAction,
    MaskAction,
    ResultColumn,
    ReviewStatus,
    RolePolicy,
)

from .cases import Input, allow, record
from .errors import Failure
from .preview_samples import sample
from .storage import database, event, policies
from .tasks import SOURCE, TASKS, model, profile

router = APIRouter(prefix="/api")


class Employee(Input):
    username: str = Field(pattern="^[a-z][a-z0-9_]{0,40}$")
    action: Literal["grant", "remove", "suspend", "restore"]


@router.post("/work/employee")
def employee(request: Request, body: Employee) -> dict[str, bool]:
    actor = request.state.actor
    allow(actor.role == "security_admin" and actor.user_id != body.username)
    with database(request.app.state.runtime.path, write=True) as db:
        allow(
            bool(
                db.execute(
                    "SELECT 1 FROM users WHERE username=? AND role!='security_admin'",
                    (body.username,),
                ).fetchone()
            )
        )
        db.execute(
            "INSERT OR IGNORE INTO employee_access(username) VALUES(?)",
            (body.username,),
        )
        if body.action in ("grant", "remove"):
            allow(
                db.execute(
                    "UPDATE employee_access SET technical=? WHERE username=? AND suspended=0 AND technical<>?",
                    (body.action == "grant", body.username, body.action == "grant"),
                ).rowcount
                == 1
            )
        else:
            allow(
                db.execute(
                    "UPDATE employee_access SET suspended=?,technical=0 WHERE username=? AND suspended<>?",
                    (body.action == "suspend", body.username, body.action == "suspend"),
                ).rowcount
                == 1
            )
            db.execute("DELETE FROM sessions WHERE username=?", (body.username,))
            db.execute(
                "UPDATE grants SET state='revoked' WHERE requester=? AND state IN ('active','pending')",
                (body.username,),
            )
        record(
            request,
            db,
            AuditAction.EMPLOYEE_CHANGE,
            f"Employee {body.username} · {body.action}",
        )
    return {"ok": True}


def thresholds() -> dict[str, int]:
    values = {"denials": 3, "requests": 3, "queries": 30}
    for name in values:
        raw = os.getenv("CIPHER_ALERT_" + name.upper(), "")
        if raw.isascii() and raw.isdigit() and len(raw) <= 3 and 1 <= int(raw) <= 100:
            values[name] = int(raw)
    return values


@router.post("/work/evidence")
def evidence(request: Request, body: Input) -> list[dict[str, Any]]:
    allow(request.state.actor.role in {"auditor", "security_admin"})
    events = workspace(request)["events"]
    with database(request.app.state.runtime.path, write=True) as db:
        record(
            request,
            db,
            AuditAction.EXPORT,
            f"Timeline through event {events[0]['seq'] if events else 0}",
        )
    return events


@router.get("/work")
def workspace(request: Request) -> dict[str, Any]:
    rt = request.app.state.runtime
    actor = request.state.actor
    admin = actor.role == "security_admin"
    inspect = admin or actor.role == "auditor"
    now = int(time.time())
    with database(rt.path) as db:
        db.row_factory = sqlite3.Row
        cases = [
            dict(r)
            for r in db.execute(
                "SELECT id,category,state,at FROM cases WHERE owner=? AND (category='KYC review')=? ORDER BY rowid DESC LIMIT 100",
                (actor.user_id, actor.role == "kyc_officer"),
            )
        ]
        histories: dict[str, list[dict[str, Any]]] = {case["id"]: [] for case in cases}
        if histories:
            placeholders = ",".join("?" for _ in histories)
            for note in db.execute(
                f"SELECT id,note,at FROM case_notes WHERE id IN ({placeholders}) ORDER BY rowid DESC",
                tuple(histories),
            ):
                histories[note["id"]].append({"note": note["note"], "at": note["at"]})
        for case in cases:
            case["history"] = histories[case["id"]]
        grants = [
            dict(r)
            for r in db.execute(
                """SELECT id,case_id,requester,fields,reason,approver,expires,at,
            CASE WHEN state='active' AND expires<=? THEN 'expired' ELSE state END AS status
            FROM grants WHERE (requester=? AND ?) OR ? ORDER BY rowid DESC LIMIT 150""",
                (now, actor.user_id, actor.role == "support", inspect),
            )
        ]
        employees = (
            [
                dict(r)
                for r in db.execute("""SELECT username,display_name,role,coalesce(technical,0) AS technical,coalesce(suspended,0) AS suspended
            FROM users LEFT JOIN employee_access USING(username) ORDER BY username""")
            ]
            if admin
            else []
        )
        paused = {row[0] for row in db.execute("SELECT connection FROM paused_sources")}
    sources = (
        [{"id": name, "paused": name in paused} for name in rt.adapters]
        if admin
        else []
    )
    events = rt.audit.list(limit=100, actor_id=None if inspect else actor.user_id)
    return {
        "thresholds": thresholds(),
        "sources": sources,
        "cases": cases,
        "grants": grants,
        "employees": employees,
        "tasks": TASKS.get(actor.role, ()),
        "now": now,
        "model": profile(),
        "loaded": bool(model.cache_info().currsize),
        "events": [
            {
                "seq": e.seq,
                "at": e.at,
                "actor": e.actor_id,
                "action": e.action,
                "decision": e.decision,
                "detail": e.detail if inspect else None,
                "rules": [r.action for r in e.rules],
                "version": e.policy_version,
            }
            for e in events
        ],
    }


@router.get("/work/drift")
def drift(request: Request, connection: str = SOURCE) -> dict[str, list[str]]:
    allow(request.state.actor.role == "security_admin")
    rt = request.app.state.runtime
    with database(rt.path) as db:
        old = {k: r.data_type for k, r in rt.records(db, connection).items()}
    live = {
        f"{table.name}.{col.name}".lower(): col.data_type
        for table in rt.adapter(connection).introspect().tables
        for col in table.columns
    }
    return {
        "added": sorted(live.keys() - old.keys()),
        "removed": sorted(old.keys() - live.keys()),
        "changed": sorted(k for k in live.keys() & old.keys() if live[k] != old[k]),
    }


@router.get("/policies/{role}/versions/{version}")
def previous(request: Request, role: str, version: int) -> RolePolicy:
    allow(request.state.actor.role == "security_admin")
    with database(request.app.state.runtime.path) as db:
        row = db.execute(
            "SELECT policy FROM policies WHERE role=? AND version=?", (role, version)
        ).fetchone()
        if not row:
            raise Failure("UNKNOWN_VERSION", 404)
        return RolePolicy.model_validate_json(row[0])


class Simulation(Input):
    target: Literal["support", "analyst", "kyc_officer", "auditor"]


@router.post("/work/simulate")
def simulate(request: Request, body: Simulation) -> list[dict[str, Any]]:
    actor = request.state.actor
    allow(actor.role in (body.target, "security_admin", "auditor"))
    rt = request.app.state.runtime
    rows = []
    with database(rt.path, write=True) as db:
        policy = policies(db)[body.target]
        records = rt.records(db, SOURCE)
        for key in (
            "customers.cust_nm",
            "customers.mob_no",
            "customers.emailid",
            "kyc_records.pan_no",
            "accounts.curr_bal",
            "support_tickets.ticket_text",
            "support_tickets.notes",
        ):
            item = records.get(key)
            if not item:
                continue
            rule = (
                policy.resolve(key, item)
                if policy.table_allowed(item.column.table)
                else DENY
            )
            info = ResultColumn(
                name=item.column.column,
                source=item.column,
                action=rule.action,
                labels=item.labels,
                pii_type=item.pii_type,
                show_first=rule.show_first
                if rule.action == MaskAction.PARTIAL
                else None,
                show_last=rule.show_last if rule.action == MaskAction.PARTIAL else None,
            )
            if not policy.table_allowed(item.column.table):
                origin = "Table access"
            elif key in policy.column_rules:
                origin = "Column override"
            elif item.status is ReviewStatus.NEEDS_REVIEW:
                origin = "Pending review"
            elif item.pii_type in policy.pii_type_rules:
                origin = "Data type"
            elif item.labels:
                origin = "Sensitivity labels"
            else:
                origin = "Unlabelled field"
            fictional = sample(item)
            rows.append(
                {
                    "name": info.name,
                    "action": rule.action,
                    "example": fictional,
                    "policy_version": policy.version,
                    "rule_source": origin,
                    "labels": sorted(item.labels),
                    "pii_type": item.pii_type,
                    "show_first": info.show_first,
                    "show_last": info.show_last,
                    "min_group": rule.min_group
                    if rule.action == MaskAction.AGGREGATE_ONLY
                    else None,
                    "unreviewed_action": policy.resolve("example.unknown", None).action,
                    "value": rt.mask_sample(fictional, info, rule),
                }
            )
        receipt = rt.audit.append_in_transaction(
            db,
            event(
                request.state.actor,
                AuditAction.COMPARE,
                "Synthetic preview · " + body.target,
            ),
        )
    for row in rows:
        row["audit_seq"] = receipt.seq
    return rows


class Assignment(Input):
    username: str = Field(pattern="^[a-z][a-z0-9_]{0,40}$")
    target: Literal["support", "auditor", "analyst", "kyc_officer"]


@router.post("/work/assignment")
def assign(request: Request, body: Assignment) -> dict[str, bool]:
    actor = request.state.actor
    allow(actor.role == "security_admin" and actor.user_id != body.username)
    with database(request.app.state.runtime.path, write=True) as db:
        previous = db.execute(
            "SELECT role FROM users WHERE username=?", (body.username,)
        ).fetchone()
        allow(bool(previous and previous[0] in TASKS and previous[0] != body.target))
        db.execute(
            "UPDATE users SET role=? WHERE username=?", (body.target, body.username)
        )
        db.execute("DELETE FROM sessions WHERE username=?", (body.username,))
        db.execute(
            "UPDATE employee_access SET technical=0 WHERE username=?", (body.username,)
        )
        db.execute(
            "UPDATE grants SET state='revoked' WHERE requester=? AND state IN ('active','pending')",
            (body.username,),
        )
        record(
            request,
            db,
            AuditAction.EMPLOYEE_CHANGE,
            f"Role change · {body.username} · {previous[0]} to {body.target}",
        )
    return {"ok": True}


class ConnectionControl(Input):
    connection: str = Field(max_length=80)
    paused: bool


@router.post("/work/connection")
def control(request: Request, body: ConnectionControl) -> dict[str, bool]:
    rt = request.app.state.runtime
    allow(
        request.state.actor.role == "security_admin" and body.connection in rt.adapters
    )
    with database(rt.path, write=True) as db:
        if body.paused:
            db.execute(
                "INSERT OR IGNORE INTO paused_sources VALUES(?)", (body.connection,)
            )
            if body.connection == SOURCE:
                db.execute(
                    "UPDATE grants SET state='revoked' WHERE state IN ('active','pending')"
                )
        else:
            db.execute(
                "DELETE FROM paused_sources WHERE connection=?", (body.connection,)
            )
        operation = "Paused" if body.paused else "Resumed"
        record(
            request,
            db,
            AuditAction.SOURCE_CHANGE,
            f"{operation} source · {body.connection}",
        )
    return {"ok": True}
