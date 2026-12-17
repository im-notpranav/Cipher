"""Composition root for the local CLI."""
import os
import sqlite3
from tempfile import NamedTemporaryFile
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

import typer

from cipher.adapters.sqlite import SQLiteAdapter
from cipher.audit import SqliteAuditSink
from cipher.contracts import AuditAction, AuditDraft, Decision
from cipher.discovery import Classifier
from cipher.discovery.scan import report, save_scan

app = typer.Typer(pretty_exceptions_enable=False)
ROOT = Path(__file__).resolve().parents[2]


@app.callback()
def main() -> None:
    """Cipher database gateway."""


@app.command()
def scan(connection: str = "bank-sqlite", benchmark: bool = False) -> None:
    """Scan the configured SQLite source into the separate app database."""
    source = Path(os.getenv("CIPHER_SQLITE_PATH", "data/bank.sqlite")).resolve()
    if connection != "bank-sqlite" or (benchmark and source != (ROOT / "data/bank.sqlite").resolve()):
        raise typer.Exit(2)
    try:
        path = Path(os.getenv("CIPHER_APP_DB", "cipher_app.db")).resolve()
        output = ROOT / "docs/reports/discovery.md"
        if benchmark and (output.resolve() in {source, path} or
                          (output.exists() and any(p.exists() and output.samefile(p) for p in (source, path)))):
            raise ValueError("Invalid destination")
        sink = SqliteAuditSink(path, source_paths=(source,))
        adapter = SQLiteAdapter(source, connection)
        classifier = Classifier()
        records = classifier.classify(adapter)
        summary = report(records, ROOT / "tests/ground_truth.csv") if benchmark else ""
        event = AuditDraft(at=datetime.now(UTC), actor_id="local-cli", role="security_admin",
                               action=AuditAction.SCAN, decision=Decision.ALLOWED,
                               engine=adapter.engine, connection=connection)
        with closing(sqlite3.connect(sink.path)) as db, db:
            save_scan(db, connection, classifier.version, records)
            sink.append_in_transaction(db, event)
    except Exception:
        typer.echo("Scan unavailable", err=True)
        raise typer.Exit(1) from None
    if benchmark:
        pending = None
        try:
            output.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent, delete=False) as temp:
                pending = Path(temp.name)
                temp.write(summary)
            os.replace(pending, output)
        except OSError:
            if pending:
                pending.unlink(missing_ok=True)
            typer.echo("Scan saved. Benchmark report unavailable.", err=True)
            raise typer.Exit(1) from None
    typer.echo(f"{connection} scanned {len(records)} columns")
