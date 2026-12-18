"""Composition root for the local CLI."""

import json
import os
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

import psycopg
import typer

from cipher.adapters.sqlite import SQLiteAdapter
from cipher.api import Runtime, auth, create_app, integrity
from cipher.api.errors import Failure
from cipher.api.identity import demo, require_console
from cipher.api.storage import database
from cipher.audit import SqliteAuditSink
from cipher.contracts import (
    AuditAction,
    AuditDraft,
    AuditWriteError,
    Decision,
    Principal,
    QueryDenied,
)
from cipher.discovery import Classifier
from cipher.discovery.scan import report, save_scan, sqlite_identity

from .postman import export

# Demo source: the organisers' Saffron Bank data when loaded (data/load_saffron.py), else the stand-in.
_SOURCE = next(
    (p for p in ("data/saffron_bank.sqlite", "data/bank.sqlite") if Path(p).exists()),
    "data/bank.sqlite",
)

app = typer.Typer(pretty_exceptions_enable=False)
ROOT = Path(__file__).resolve().parents[2]


@app.callback()
def main() -> None:
    """Cipher database gateway."""


@app.command()
def scan(connection: str = "bank-sqlite", benchmark: bool = False) -> None:
    """Scan one configured source into the separate app database."""
    if connection == "bank-postgres" and not benchmark:
        try:
            actor = Principal(
                user_id="local-cli", display_name="Local CLI", role="security_admin"
            )
            result = Runtime().scan(actor, connection)
        except (
            Failure,
            QueryDenied,
            AuditWriteError,
            sqlite3.Error,
            psycopg.Error,
            OSError,
            ValueError,
            RuntimeError,
        ):
            typer.echo("Scan unavailable", err=True)
            raise typer.Exit(1) from None
        typer.echo(f"{connection} scanned {len(result['columns'])} columns")
        return
    source = Path(os.getenv("CIPHER_SQLITE_PATH", _SOURCE)).resolve()
    official = source == (ROOT / "data/saffron_bank.sqlite").resolve()
    if connection != "bank-sqlite" or (
        benchmark and not official and source != (ROOT / "data/bank.sqlite").resolve()
    ):
        raise typer.Exit(2)
    try:
        path = Path(os.getenv("CIPHER_APP_DB", "cipher_app.db")).resolve()
        output = ROOT / "docs/reports" / ("saffron.md" if official else "discovery.md")
        truth = (
            ROOT
            / "tests"
            / ("ground_truth_saffron.csv" if official else "ground_truth.csv")
        )
        if benchmark and (
            output.resolve() in {source, path}
            or (
                output.exists()
                and any(p.exists() and output.samefile(p) for p in (source, path))
            )
        ):
            raise ValueError("Invalid destination")
        sink = SqliteAuditSink(path, source_paths=(source,))
        adapter = SQLiteAdapter(source, connection)
        classifier = Classifier()
        identity = sqlite_identity(source)
        records = classifier.classify(adapter)
        if identity != sqlite_identity(source):
            raise ValueError("Source changed")
        summary = report(records, truth) if benchmark else ""
        event = AuditDraft(
            at=datetime.now(UTC),
            actor_id="local-cli",
            role="security_admin",
            action=AuditAction.SCAN,
            decision=Decision.ALLOWED,
            engine=adapter.engine,
            connection=connection,
        )
        with closing(sqlite3.connect(sink.path)) as db, db:
            save_scan(db, connection, classifier.version, records, identity=identity)
            sink.append_in_transaction(db, event)
    except (
        Failure,
        QueryDenied,
        AuditWriteError,
        sqlite3.Error,
        psycopg.Error,
        OSError,
        ValueError,
        RuntimeError,
    ):
        typer.echo("Scan unavailable", err=True)
        raise typer.Exit(1) from None
    if benchmark:
        pending = None
        try:
            output.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=output.parent, delete=False
            ) as temp:
                pending = Path(temp.name)
                temp.write(summary)
            os.replace(pending, output)
        except OSError:
            if pending:
                pending.unlink(missing_ok=True)
            typer.echo("Scan saved. Benchmark report unavailable.", err=True)
            raise typer.Exit(1) from None
    typer.echo(f"{connection} scanned {len(records)} columns")


audit = typer.Typer()
app.add_typer(audit, name="audit")


@app.command()
def seed_users() -> None:
    """Create missing demo accounts. Generated passwords are displayed once."""
    try:
        generated = auth.seed(Runtime(), os.getenv("CIPHER_DEMO_PASSWORD"))
    except (
        Failure,
        QueryDenied,
        AuditWriteError,
        sqlite3.Error,
        psycopg.Error,
        OSError,
        ValueError,
        RuntimeError,
    ):
        typer.echo("User setup failed", err=True)
        raise typer.Exit(1) from None
    for name, password in generated.items():
        typer.echo(f"{name} {password}")


@app.command()
def query(
    sql: str, username: str = typer.Option(..., "--as"), connection: str = "bank-sqlite"
) -> None:
    """Authenticate before running a query under the stored user role."""
    try:
        rt = Runtime()
        actor = auth.authenticate(
            rt,
            username,
            typer.prompt("Password", hide_input=True),
            code="" if demo() else typer.prompt("Authenticator code", hide_input=True),
        )
        try:
            with database(rt.path) as db:
                require_console(db, username)
            if not 0 < len(sql) <= 10000:
                raise Failure("VALIDATION_ERROR", 422)
            result = rt.query(actor, sql, connection)
        except Failure as denied:
            rt.audit.append(
                AuditDraft(
                    at=datetime.now(UTC),
                    actor_id=actor.user_id,
                    role=actor.role,
                    action=AuditAction.ACCESS_DENIED,
                    decision=Decision.DENIED,
                    detail=f"CLI query · {denied.code}",
                )
            )
            raise
    except (QueryDenied, Failure) as exc:
        typer.echo(
            exc.reason.value if isinstance(exc, QueryDenied) else exc.code, err=True
        )
        raise typer.Exit(1) from None
    except (
        AuditWriteError,
        sqlite3.Error,
        psycopg.Error,
        OSError,
        ValueError,
        RuntimeError,
    ):
        typer.echo("Query unavailable", err=True)
        raise typer.Exit(1) from None
    typer.echo("\t".join(c.name for c in result.columns))
    for row in result.rows:
        typer.echo("\t".join(str(value) for value in row))


@audit.command()
def verify() -> None:
    """Check the complete audit chain."""
    try:
        report = Runtime().audit.verify()
    except (
        Failure,
        QueryDenied,
        AuditWriteError,
        sqlite3.Error,
        psycopg.Error,
        OSError,
        ValueError,
        RuntimeError,
    ):
        typer.echo("Audit unavailable", err=True)
        raise typer.Exit(1) from None
    typer.echo(report.model_dump_json())
    if not report.ok:
        raise typer.Exit(1)


@app.command("integrity")
def check_integrity(baseline: bool = typer.Option(False, "--baseline")) -> None:
    """Record a baseline or compare every configured connection with its baseline."""
    actor = Principal(
        user_id="local-cli", display_name="Local CLI", role="security_admin"
    )
    try:
        report = integrity.check(Runtime(), actor, establish=baseline)
    except (
        Failure,
        QueryDenied,
        AuditWriteError,
        sqlite3.Error,
        psycopg.Error,
        OSError,
        ValueError,
        RuntimeError,
    ):
        typer.echo("Integrity check unavailable", err=True)
        raise typer.Exit(1) from None
    typer.echo(json.dumps(report))
    if not integrity.matches(report):
        raise typer.Exit(1)


@app.command()
def postman() -> None:
    """Export requests from the application schema."""
    try:
        export(create_app())
    except (
        Failure,
        QueryDenied,
        AuditWriteError,
        sqlite3.Error,
        psycopg.Error,
        OSError,
        ValueError,
        RuntimeError,
    ):
        typer.echo("Export unavailable", err=True)
        raise typer.Exit(1) from None


@app.command()
def serve(port: int = 8000) -> None:
    """Start the loopback API without request-URL logging."""
    import uvicorn

    uvicorn.run(create_app(), host="127.0.0.1", port=port, access_log=False)
