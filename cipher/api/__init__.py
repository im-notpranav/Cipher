"""Application composition root. Concrete implementations are wired only here."""

import os
import secrets
import sqlite3
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from cipher.adapters.postgres import PostgresAdapter
from cipher.adapters.sqlite import SQLiteAdapter
from cipher.audit import SqliteAuditSink
from cipher.contracts import (
    AuditAction,
    AuditWriteError,
    Cell,
    ClassificationRecord,
    DatabaseAdapter,
    Gateway,
    MaskingResult,
    MaskRule,
    Principal,
    QueryDenied,
    ResultColumn,
)
from cipher.discovery import Classifier, TextScrubber
from cipher.discovery.scan import read_scan, save_scan, sqlite_identity
from cipher.gateway import build_gateway
from cipher.gateway.preview import preview_cell

from . import auth, cases, data, management, reports, tasks, work
from .errors import Failure, body, handle
from .preview_samples import build_examples
from .storage import database, event, initialize, policies

# Demo source: the organisers' Saffron Bank data when loaded (data/load_saffron.py), else the stand-in.
_SOURCE = next(
    (p for p in ("data/saffron_bank.sqlite", "data/bank.sqlite") if Path(p).exists()),
    "data/bank.sqlite",
)


class Runtime:
    def __init__(self) -> None:
        self.key = os.getenv("CIPHER_HMAC_KEY", "").encode()
        if len(self.key) < 32:
            raise ValueError("CIPHER_HMAC_KEY requires at least 32 bytes")
        self.secure = os.getenv("CIPHER_DEV") != "1"
        self.path = Path(os.getenv("CIPHER_APP_DB", "cipher_app.db")).resolve()
        source = Path(os.getenv("CIPHER_SQLITE_PATH", _SOURCE)).resolve()
        self.source = source
        self.audit = SqliteAuditSink(self.path, source_paths=(source,))
        self.adapters: dict[str, DatabaseAdapter] = {
            "bank-sqlite": SQLiteAdapter(source)
        }
        dsn = os.getenv("CIPHER_PG_DSN")
        self.pg = PostgresAdapter(dsn) if dsn else None
        if self.pg:
            self.adapters[self.pg.connection] = self.pg
        self.dummy = auth.hasher.hash(secrets.token_urlsafe())
        self.scrubber = TextScrubber()
        initialize(self.path)

    def integrity_sources(self) -> dict[str, str]:
        revision = SQLiteAdapter(self.source).file_revision()
        sources = {"bank-sqlite": f"{sqlite_identity(self.source)}:{revision}"}
        if self.pg:
            sources[self.pg.connection] = self.pg.identity
        return sources

    def cache_revision(self) -> str | None:
        return self.pg.revision() if self.pg else None

    def identity(self, connection: str) -> str:
        if self.pg and connection == self.pg.connection:
            return self.pg.identity
        return sqlite_identity(self.source)

    def adapter(self, connection: str) -> DatabaseAdapter:
        if connection not in self.adapters:
            raise Failure("PERMISSION", 403)
        return self.adapters[connection]

    def scan_data(self, db: sqlite3.Connection, connection: str) -> dict[str, Any]:
        at, version, records = read_scan(
            db, connection, identity=self.identity(connection)
        )
        return {"scanned_at": at, "classifier_version": version, "columns": records}

    def records(
        self, db: sqlite3.Connection, connection: str
    ) -> dict[str, ClassificationRecord]:
        return {r.column.key: r for r in self.scan_data(db, connection)["columns"]}

    def scan(self, actor: Principal, connection: str) -> dict[str, Any]:
        classifier = Classifier()
        identity = self.identity(connection)
        records = classifier.classify(self.adapter(connection))
        if identity != self.identity(connection):
            raise Failure("ENGINE_ERROR", 502)
        with database(self.path, write=True) as db:
            save_scan(db, connection, classifier.version, records, identity=identity)
            self.audit.append_in_transaction(
                db, event(actor, AuditAction.SCAN, connection=connection)
            )
            return self.scan_data(db, connection)

    def gateway(
        self,
        db: sqlite3.Connection,
        adapter: DatabaseAdapter,
        records: dict[str, ClassificationRecord],
        *,
        grant_fields: tuple[str, ...] = (),
    ) -> Gateway:
        current = policies(db)
        if grant_fields:
            from cipher.contracts import FULL

            base = current["support"]
            current["support"] = base.model_copy(
                update={
                    "column_rules": {
                        **base.column_rules,
                        **{"customers." + field: FULL for field in grant_fields},
                    }
                }
            )
        return build_gateway(
            adapters={adapter.connection: adapter},
            classifications=records,
            policies=current,
            audit=self.audit,
            hmac_key=self.key,
            scrubber=self.scrubber,
        )

    def query(self, actor: Principal, sql: str, connection: str) -> MaskingResult:
        adapter = self.adapter(connection)
        with database(self.path) as db:
            if db.execute(
                "SELECT 1 FROM paused_sources WHERE connection=?", (connection,)
            ).fetchone():
                raise Failure("SOURCE_PAUSED", 403)
            gateway = self.gateway(db, adapter, self.records(db, connection))
        return gateway.run(actor, sql, connection=adapter.connection)

    @contextmanager
    def comparison(self, connection: str) -> Iterator[tuple[Gateway, str]]:
        self.adapter(connection)
        with TemporaryDirectory() as folder:
            path = Path(folder) / "examples.sqlite"
            adapter = SQLiteAdapter(path, "synthetic-" + connection)
            with database(self.path) as db:
                records = self.records(db, connection)
                gateway = self.gateway(db, adapter, records)
            build_examples(path, list(records.values()))
            yield gateway, adapter.connection

    def mask_sample(self, value: Cell, info: ResultColumn, rule: MaskRule) -> Cell:
        return preview_cell(value, info, rule, self.key, self.scrubber)


def create_app() -> FastAPI:
    app = FastAPI(
        title="Cipher",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        redirect_slashes=False,
    )
    rt = app.state.runtime = Runtime()
    for router in (
        auth.router,
        data.router,
        management.router,
        reports.router,
        tasks.router,
        cases.router,
        work.router,
    ):
        app.include_router(router)
    for exc in (Failure, QueryDenied, AuditWriteError, sqlite3.Error):
        app.add_exception_handler(exc, handle)

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError) -> JSONResponse:
        known = {
            "username",
            "password",
            "sql",
            "connection",
            "roles",
            "labels",
            "pii_type",
            "status",
            "columns",
            "policy",
            "limit",
            "before_seq",
            "decision",
            "actor_id",
        }
        fields = {
            loc[1]
            for error in exc.errors()
            if len(loc := error["loc"]) > 1 and loc[1] in known
        }
        result = body("VALIDATION_ERROR")
        if fields:
            result["message"] = "Invalid fields " + ", ".join(sorted(fields))
        return JSONResponse(result, 422)

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException) -> JSONResponse:
        return JSONResponse(body("INVALID_REQUEST"), exc.status_code)

    @app.middleware("http")
    async def session(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        async def process() -> Response:
            try:
                await run_in_threadpool(auth.check, request)
                return await call_next(request)
            except (Failure, QueryDenied, AuditWriteError, sqlite3.Error):
                raise
            except Exception as exc:
                raise Failure("ENGINE_ERROR", 502) from exc

        try:
            response = await process()
        except (Failure, QueryDenied, AuditWriteError, sqlite3.Error) as exc:
            response = handle(request, exc)
        if request.url.path == "/api/auth/me" and response.status_code == 401:
            response.set_cookie(
                auth.CSRF,
                secrets.token_urlsafe(32),
                secure=rt.secure,
                samesite="strict",
            )
        response.headers["Cache-Control"] = "no-store"
        return response

    return app
