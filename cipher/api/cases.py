"""Case history and independent approval of single-customer contact access."""

import secrets
import sqlite3
import time
from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from cipher.contracts import AuditAction, MaskAction, Principal, ReviewStatus

from .auth import authenticate, confirm_session
from .data import result
from .errors import Failure
from .storage import database, event, policies
from .tasks import SOURCE, literal

router = APIRouter(prefix="/api/work")
CONTACT = {"mob_no": "PHONE", "emailid": "EMAIL"}


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Case(Input):
    customer: str = Field(pattern=r"^CIF-[A-Z0-9]{8}$")
    category: Literal[
        "Failed payment",
        "Card issue",
        "Dispute",
        "Complaint",
        "Identity check",
        "KYC review",
    ]


class Target(Input):
    id: str = Field(pattern="^[0-9a-f]{16}$")


class Note(Target):
    note: Literal[
        "Caller verified",
        "Evidence checked",
        "Discrepancy found",
        "Escalated",
        "Resolved",
        "Follow-up needed",
    ]


class Access(Target):
    fields: list[Literal["mob_no", "emailid"]] = Field(min_length=1, max_length=2)
    reason: Literal["Verify callback", "Confirm delivery", "Resolve dispute"]


class Decision(Target):
    action: Literal["approve", "reject", "revoke"]


class Reveal(Target):
    password: SecretStr = Field(min_length=1, max_length=1024)
    code: str = Field(default="", max_length=6)


def allow(condition: bool) -> None:
    if not condition:
        raise Failure("PERMISSION", 403)


def record(
    request: Request, db: sqlite3.Connection, action: AuditAction, detail: str
) -> None:
    confirm_session(request, db)
    request.app.state.runtime.audit.append_in_transaction(
        db, event(request.state.actor, action, detail)
    )


def owner(db: sqlite3.Connection, actor: Principal, case: str) -> str:
    row = db.execute(
        "SELECT customer,category FROM cases WHERE id=? AND owner=? AND state!='Resolved'",
        (case, actor.user_id),
    ).fetchone()
    if not row:
        raise Failure("PERMISSION", 403)
    allow(
        actor.role in {"support", "kyc_officer"}
        and (actor.role == "kyc_officer") == (row[1] == "KYC review")
    )
    return row[0]


@router.post("/case")
def open_case(request: Request, body: Case) -> dict[str, str]:
    rt = request.app.state.runtime
    actor = request.state.actor
    allow(
        actor.role in {"support", "kyc_officer"}
        and (actor.role == "kyc_officer") == (body.category == "KYC review")
    )
    identity = rt.identity(SOURCE)
    ref = literal(body.customer)
    found = rt.query(
        actor,
        f"SELECT customer_id FROM customers WHERE customer_id={ref} LIMIT 1",
        SOURCE,
    )
    allow(len(found.rows) == 1 and found.rows[0][0] == body.customer)
    case = secrets.token_hex(8)
    with database(rt.path, write=True) as db:
        db.execute(
            "INSERT INTO cases VALUES(?,?,?,?,?,?)",
            (
                case,
                actor.user_id,
                body.customer,
                body.category,
                "Open",
                int(time.time()),
            ),
        )
        allow(identity == rt.identity(SOURCE))
        db.execute("INSERT INTO case_sources VALUES(?,?)", (case, identity))
        record(
            request, db, AuditAction.CASE_OPEN, f"Opened case {case} · {body.category}"
        )
    return {"id": case}


@router.post("/note")
def note(request: Request, body: Note) -> dict[str, bool]:
    with database(request.app.state.runtime.path, write=True) as db:
        actor = request.state.actor
        owner(db, actor, body.id)
        db.execute(
            "INSERT INTO case_notes VALUES(?,?,?,?)",
            (body.id, actor.user_id, body.note, int(time.time())),
        )
        db.execute("UPDATE cases SET state=? WHERE id=?", (body.note, body.id))
        if body.note == "Resolved":
            db.execute(
                "UPDATE grants SET state='revoked' WHERE case_id=? AND state IN ('pending','active')",
                (body.id,),
            )
        record(request, db, AuditAction.CASE_UPDATE, f"Case {body.id} · {body.note}")
    return {"ok": True}


@router.post("/request")
def ask(request: Request, body: Access) -> dict[str, str]:
    actor = request.state.actor
    allow(actor.role == "support")
    key = secrets.token_hex(8)
    with database(request.app.state.runtime.path, write=True) as db:
        owner(db, actor, body.id)
        now = int(time.time())
        if db.execute(
            "SELECT 1 FROM grants WHERE case_id=? AND (state='pending' OR (state='active' AND expires>?))",
            (body.id, now),
        ).fetchone():
            raise Failure("REQUEST_EXISTS", 409)
        fields = ",".join(sorted(set(body.fields)))
        db.execute(
            "INSERT INTO grants VALUES(?,?,?,?,?,'pending',NULL,0,?,?)",
            (
                key,
                body.id,
                actor.user_id,
                fields,
                body.reason,
                now,
                policies(db)["support"].version,
            ),
        )
        record(
            request,
            db,
            AuditAction.ACCESS_REQUEST,
            f"Access requested {key} · case {body.id} · {fields} · {body.reason}",
        )
    return {"id": key}


@router.post("/decide")
def decide(request: Request, body: Decision) -> dict[str, bool]:
    actor = request.state.actor
    allow(actor.role == "security_admin")
    with database(request.app.state.runtime.path, write=True) as db:
        state = {"approve": "active", "reject": "rejected", "revoke": "revoked"}[
            body.action
        ]
        now = int(time.time())
        changed = db.execute(
            """UPDATE grants SET state=?,approver=?,expires=?
            WHERE id=? AND requester<>? AND state=? AND (state='pending' OR expires>?)""",
            (
                state,
                actor.user_id,
                now + 900 if state == "active" else 0,
                body.id,
                actor.user_id,
                "active" if body.action == "revoke" else "pending",
                now,
            ),
        )
        allow(changed.rowcount == 1)
        record(
            request,
            db,
            AuditAction["ACCESS_" + body.action.upper()],
            f"Access {state} · {body.id}",
        )
    return {"ok": True}


def scope(
    db: sqlite3.Connection, actor: Principal, key: str
) -> tuple[str, tuple[str, ...], int]:
    row = db.execute(
        """SELECT case_id,fields,expires,version FROM grants WHERE id=? AND requester=?
        AND approver<>requester AND state='active' AND expires>?""",
        (key, actor.user_id, time.time()),
    ).fetchone()
    if not row or row[3] != policies(db)["support"].version:
        raise Failure("ACCESS_EXPIRED", 403)
    fields = tuple(row[1].split(","))
    allow(bool(fields) and set(fields) <= CONTACT.keys())
    return owner(db, actor, row[0]), fields, row[2]


@router.post("/reveal")
def reveal(request: Request, body: Reveal) -> dict[str, Any]:
    rt = request.app.state.runtime
    actor = request.state.actor
    allow(actor.role == "support")

    def check_source(db: sqlite3.Connection) -> None:
        allow(
            not db.execute(
                "SELECT 1 FROM paused_sources WHERE connection=?", (SOURCE,)
            ).fetchone()
        )
        allow(
            bool(
                db.execute(
                    "SELECT 1 FROM grants g JOIN case_sources s ON s.id=g.case_id WHERE g.id=? AND s.identity=?",
                    (body.id, rt.identity(SOURCE)),
                ).fetchone()
            )
        )

    with database(rt.path) as db:
        check_source(db)
        scope(db, actor, body.id)
    verified = authenticate(
        rt,
        actor.user_id,
        body.password.get_secret_value(),
        code=body.code,
        reauthenticate=True,
    )
    allow(verified.role == actor.role)
    with database(rt.path) as db:
        customer, fields, expires = scope(db, actor, body.id)
        records = rt.records(db, SOURCE)
        policy = policies(db)["support"]
        allow(
            policy.resolve(
                "customers.customer_id", records.get("customers.customer_id")
            ).action
            == MaskAction.FULL
        )
        for field in fields:
            name = "customers." + field
            info = records.get(name)
            allow(
                info is not None
                and info.status != ReviewStatus.NEEDS_REVIEW
                and info.pii_type == CONTACT[field]
                and policy.resolve(name, info).action
                in (MaskAction.PARTIAL, MaskAction.REDACT)
            )
        gateway = rt.gateway(db, rt.adapter(SOURCE), records, grant_fields=fields)
    sql = f"SELECT {', '.join(fields)} FROM customers WHERE customer_id={literal(customer)} LIMIT 1"
    value = gateway.run(actor, sql, connection=SOURCE)
    with database(rt.path, write=True) as db:
        check_source(db)
        allow(
            scope(db, actor, body.id) == (customer, fields, expires)
            and rt.records(db, SOURCE) == records
        )
        record(
            request,
            db,
            AuditAction.ACCESS_USE,
            f"Access used · {body.id} · query {value.audit_seq}",
        )
        allow(time.time() < expires)
    return {
        "expires": expires,
        "remaining_ms": max(0, int(1000 * (expires - time.time()))),
        "result": result(value),
    }
