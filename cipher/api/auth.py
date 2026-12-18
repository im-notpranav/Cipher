import hashlib
import hmac
import secrets
import sqlite3
import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field, SecretStr

from cipher.contracts import AuditAction, AuditDraft, Decision, Permission, Principal

from .errors import Failure
from .identity import accept_code, demo, technical
from .seed_policies import USERS
from .storage import database, policies

if TYPE_CHECKING:
    from . import Runtime

router = APIRouter(prefix="/api/auth")
hasher = PasswordHasher()
SESSION = "cipher_session"
CSRF = "cipher_csrf"


class Credentials(BaseModel):
    code: str = Field(default="", max_length=6)
    username: str = Field(min_length=1, max_length=128)
    password: SecretStr = Field(min_length=1, max_length=1024)


def seed(rt: "Runtime", password: str | None) -> dict[str, str]:
    generated = {}
    with database(rt.path, write=True) as db:
        for name, (display, role) in USERS.items():
            if db.execute("SELECT 1 FROM users WHERE username=?", (name,)).fetchone():
                continue
            secret = password or secrets.token_urlsafe(20)
            db.execute(
                "INSERT INTO users VALUES(?,?,?,?)",
                (name, display, role, hasher.hash(secret)),
            )
            if not password:
                generated[name] = secret
    return generated


def session_key(token: str) -> str:
    return digest(("demo:" if demo() else "employee:") + token)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def authenticate(
    rt: "Runtime",
    name: str,
    password: str,
    *,
    code: str = "",
    reauthenticate: bool = False,
    session: str | None = None,
    csrf: str = "",
    previous: str = "",
) -> Principal:
    now = time.time()
    identity = hmac.digest(rt.key, name.encode(), "sha256").hex()
    actor = None
    with database(rt.path, write=True) as db:
        db.execute("DELETE FROM failures WHERE at<=?", (now - 600,))
        row = db.execute(
            "SELECT display_name,role,password FROM users WHERE username=?", (name,)
        ).fetchone()
        limited = (
            db.execute(
                "SELECT count(*) FROM failures WHERE identity=?", (identity,)
            ).fetchone()[0]
            >= 5
        )
        if not limited:
            try:
                if (
                    hasher.verify(row[2] if row else rt.dummy, password)
                    and row
                    and not db.execute(
                        "SELECT 1 FROM employee_access WHERE username=? AND suspended=1",
                        (name,),
                    ).fetchone()
                    and accept_code(db, name, code)
                ):
                    actor = Principal(user_id=name, display_name=row[0], role=row[1])
            except VerifyMismatchError:
                pass
        if actor:
            if session:
                db.execute(
                    "DELETE FROM sessions WHERE token=?", (session_key(previous),)
                )
                db.execute(
                    "INSERT INTO sessions VALUES(?,?,?,?,?)",
                    (session_key(session), name, digest(csrf), now, now),
                )
        elif not limited:
            db.execute("INSERT INTO failures VALUES(?,?)", (identity, now))
        rt.audit.append_in_transaction(
            db,
            AuditDraft(
                at=datetime.now(UTC),
                actor_id=name if row else "anonymous",
                role=row[1] if row else "anonymous",
                action=AuditAction.LOGIN if actor else AuditAction.LOGIN_FAILED,
                detail="Temporary access reauthentication" if reauthenticate else None,
                decision=Decision.ALLOWED if actor else Decision.DENIED,
            ),
        )
    if limited:
        raise Failure("RATE_LIMITED", 429)
    if actor is None:
        raise Failure("UNAUTHENTICATED", 401)
    return actor


def check(request: Request) -> None:
    rt = request.app.state.runtime
    token = session_key(request.cookies.get(SESSION, ""))
    csrf = request.cookies.get(CSRF, "")
    header = request.headers.get("X-Cipher-CSRF", "")
    valid = bool(csrf) and secrets.compare_digest(digest(header), digest(csrf))
    if request.url.path == "/api/auth/login":
        if not valid:
            raise Failure("CSRF", 403)
        return
    now = time.time()
    with database(rt.path, write=True) as db:
        row = db.execute(
            """SELECT username,display_name,role,csrf FROM sessions JOIN users USING(username)
            WHERE token=? AND created>? AND seen>? AND NOT EXISTS (SELECT 1 FROM employee_access e WHERE e.username=users.username AND e.suspended=1)""",
            (token, now - 28800, now - 1800),
        ).fetchone()
        if not row:
            raise Failure("UNAUTHENTICATED", 401)
        if request.method != "GET" and not (
            valid and secrets.compare_digest(row[3], digest(csrf))
        ):
            raise Failure("CSRF", 403)
        if not (request.method == "GET" and request.url.path == "/api/work"):
            db.execute("UPDATE sessions SET seen=? WHERE token=?", (now, token))
        request.state.actor = Principal(
            user_id=row[0], display_name=row[1], role=row[2]
        )
        request.state.policy = policies(db)[row[2]]


def require(*permissions: Permission) -> Any:
    def allowed(request: Request) -> None:
        if not any(request.state.policy.can(p) for p in permissions):
            raise Failure("PERMISSION", 403)

    return allowed


def me(db: sqlite3.Connection, actor: Principal) -> dict[str, Any]:
    policy = policies(db)[actor.role]
    return dict(
        actor.model_dump(),
        username=actor.user_id,
        demo=demo(),
        sql_enabled=technical(db, actor.user_id) and policy.can(Permission.QUERY_DATA),
        role_name=policy.display_name,
        permissions=sorted(policy.permissions),
    )


@router.post("/login")
def login(
    request: Request, response: Response, credentials: Credentials
) -> dict[str, Any]:
    rt = request.app.state.runtime
    session, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    actor = authenticate(
        rt,
        credentials.username,
        credentials.password.get_secret_value(),
        session=session,
        code=credentials.code,
        csrf=csrf,
        previous=request.cookies.get(SESSION, ""),
    )
    for key, value in [(SESSION, session), (CSRF, csrf)]:
        response.set_cookie(
            key, value, httponly=key == SESSION, secure=rt.secure, samesite="strict"
        )
    with database(rt.path) as db:
        return me(db, actor)


@router.get("/me")
def current(request: Request) -> dict[str, Any]:
    with database(request.app.state.runtime.path) as db:
        return me(db, request.state.actor)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response) -> None:
    rt = request.app.state.runtime
    with database(rt.path, write=True) as db:
        db.execute(
            "DELETE FROM sessions WHERE token=?",
            (session_key(request.cookies[SESSION]),),
        )
    for key in (SESSION, CSRF):
        response.delete_cookie(
            key, secure=rt.secure, httponly=key == SESSION, samesite="strict"
        )


def confirm_session(request: Request, db: sqlite3.Connection) -> None:
    actor = request.state.actor
    now = time.time()
    row = db.execute(
        """SELECT 1 FROM sessions JOIN users USING(username)
        WHERE token=? AND username=? AND role=? AND created>? AND seen>?
        AND NOT EXISTS (SELECT 1 FROM employee_access e WHERE e.username=users.username AND e.suspended=1)""",
        (
            session_key(request.cookies.get(SESSION, "")),
            actor.user_id,
            actor.role,
            now - 28800,
            now - 1800,
        ),
    ).fetchone()
    if not row:
        raise Failure("UNAUTHENTICATED", 401)
