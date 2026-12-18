"""Explicit live suite. Run with .venv/Scripts/python -m pytest tests/postgres/live.py."""

import json
import os
import secrets
import sqlite3
import subprocess
import sys
from collections import Counter
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.conninfo import make_conninfo
from typer.testing import CliRunner

from cipher.adapters.postgres import PostgresAdapter
from cipher.adapters.sqlite import SQLiteAdapter
from cipher.api import create_app
from cipher.cli.main import app
from cipher.contracts import DenyReason, Gateway, MaskingResult, QueryDenied, RawResult
from data.load_postgres import load_demo

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tests/gateway"))
import gateway_fixtures as fixtures  # noqa: E402 - needs the spec folder on sys.path

# Collect every protected spec case a second time with our live adapter fixture.
from test_gateway_spec import *  # noqa: E402, F403 - reruns every spec case on PostgreSQL

sys.path.pop(0)


@contextmanager
def instance(source: Path, *, pack: Path | None = None) -> Iterator[tuple[str, str]]:
    bootstrap, reader = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    project = "cipher-test-" + secrets.token_hex(8)
    env = dict(os.environ, CIPHER_PG_BOOTSTRAP_PASSWORD=bootstrap, CIPHER_PG_PORT="0")

    def compose(*args: str) -> str:
        result = subprocess.run(
            [
                "docker",
                "compose",
                "-f",
                str(ROOT / "docker-compose.yml"),
                "-p",
                project,
                *args,
            ],
            env=env,
            capture_output=True,
            text=True,
            timeout=150,
            check=True,
        )
        return result.stdout.strip()

    try:
        compose("up", "-d", "--wait", "--wait-timeout", "90")
        port = int(compose("port", "postgres", "5432").rsplit(":", 1)[1])
        base = make_conninfo(host="127.0.0.1", port=port, dbname="cipher_demo")
        load_demo(source, port, bootstrap, reader, pack=pack)
        with pytest.raises(RuntimeError, match="Demo load failed"):
            load_demo(source, port, bootstrap, reader, pack=pack)
        yield (
            make_conninfo(base, user="cipher_reader", password=reader),
            make_conninfo(base, user="cipher_bootstrap", password=bootstrap),
        )
        logs = compose("logs", "--no-color", "postgres")
        clean = not any(
            marker in logs for marker in ("private-marker", reader, bootstrap)
        )
        assert clean, "A sensitive marker appeared in the database log"
    finally:
        compose("down")


@pytest.fixture(scope="module")
def fixture_dsn(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    path = tmp_path_factory.mktemp("spec") / "fixture.sqlite"
    with closing(fixtures._connect()) as src, closing(sqlite3.connect(path)) as dest:
        src.backup(dest)
    with instance(path) as (dsn, _):
        pg = PostgresAdapter(dsn)
        before = {
            t.name: SQLiteAdapter(path).fingerprint(t.name)
            for t in pg.introspect().tables
        }
        assert before and all(pg.fingerprint(t) == fp for t, fp in before.items())
        yield dsn
        assert all(pg.fingerprint(t) == fp for t, fp in before.items())


class RecordingAdapter(PostgresAdapter):
    def __init__(self, dsn: str) -> None:
        super().__init__(dsn, connection=fixtures.CONNECTION)
        self.executed: list[tuple[str, int]] = []

    def execute(self, sql: str, *, max_rows: int, timeout_s: float = 10.0) -> RawResult:
        self.executed.append(("query", max_rows))
        return super().execute(sql, max_rows=max_rows, timeout_s=timeout_s)


@pytest.fixture
def adapter(fixture_dsn: str) -> RecordingAdapter:
    return RecordingAdapter(fixture_dsn)


@pytest.fixture
def sink() -> fixtures.MemorySink:
    return fixtures.MemorySink()


@pytest.fixture
def gw(adapter: RecordingAdapter, sink: fixtures.MemorySink) -> Gateway:
    return fixtures.make_gateway(adapter=adapter, audit=sink)


@pytest.fixture
def run(gw: Gateway) -> Callable[..., MaskingResult]:
    reference = fixtures.make_gateway()

    def compare(role: str, sql: str, **kw: Any) -> MaskingResult:
        actor = fixtures.PRINCIPALS[role]
        live = gw.run(actor, sql, connection=fixtures.CONNECTION, **kw)
        expected = reference.run(actor, sql, connection=fixtures.CONNECTION, **kw)
        assert live.engine == "postgres"
        assert live.columns == expected.columns
        assert live.suppressed_groups == expected.suppressed_groups
        assert live.truncated == expected.truncated
        # Without ORDER BY, relational results have no defined order.
        equal = (
            live.rows == expected.rows
            if "ORDER BY" in sql.upper()
            else Counter(live.rows) == Counter(expected.rows)
        )
        assert equal, "Masked result differs across engines"
        return live

    return compare


def test_read_only_and_private(fixture_dsn: str) -> None:
    pg = PostgresAdapter(fixture_dsn)
    with psycopg.connect(fixture_dsn) as db:
        assert db.execute("SHOW default_transaction_read_only").fetchone() == ("on",)
        assert db.execute("""SELECT has_table_privilege('customers','SELECT'),
            has_table_privilege('customers','UPDATE,INSERT,DELETE,TRUNCATE'),
            has_database_privilege(current_database(),'TEMP')""").fetchone() == (
            True,
            False,
            False,
        )
    for sql in (
        "DELETE FROM customers WHERE false",
        "CREATE TEMP TABLE forbidden(i integer)",
        "SELECT 'private-marker'::integer",
        "SELECT 1; SELECT 2",
    ):
        with pytest.raises(QueryDenied) as exc:
            pg.execute(sql, max_rows=5)
        assert exc.value.reason == DenyReason.ENGINE_ERROR
        assert "private-marker" not in str(exc.value) and exc.value.__context__ is None
    with pytest.raises(QueryDenied) as exc:
        pg.execute("SELECT pg_sleep(1)", max_rows=1, timeout_s=0.02)
    assert exc.value.reason == DenyReason.TIMEOUT


def test_bank_parity(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = ROOT / "data/bank.sqlite"
    with instance(path) as (dsn, privileged):
        with pytest.raises(QueryDenied):
            PostgresAdapter(privileged).introspect()
        monkeypatch.setenv("CIPHER_PG_DSN", dsn)
        monkeypatch.setenv("CIPHER_SQLITE_PATH", str(path))
        monkeypatch.setenv("CIPHER_APP_DB", str(tmp_path / "app.db"))
        monkeypatch.setenv("CIPHER_HMAC_KEY", secrets.token_hex(32))
        monkeypatch.setenv("CIPHER_DEMO", "1")
        monkeypatch.setenv("CIPHER_DEMO_PASSWORD", "test-only")
        runner = CliRunner()
        for args in (
            ["seed-users"],
            ["scan"],
            ["scan", "--connection", "bank-postgres"],
        ):
            result = runner.invoke(app, args)
            assert result.exit_code == 0, result.output
        # Hold the snapshot stable across CLI and API despite background maintenance.
        with monkeypatch.context() as patch:
            patch.setattr(
                PostgresAdapter, "_token", staticmethod(lambda _: "fixed-snapshot")
            )
            saved = runner.invoke(app, ["integrity", "--baseline"])
        assert saved.exit_code == 0, saved.output
        report = json.loads(saved.output)
        assert report["cross_engine_match"] and len(report["connections"]) == 2
        with TestClient(create_app(), base_url="https://testserver") as client:
            client.get("/api/auth/me")
            with closing(sqlite3.connect(tmp_path / "app.db")) as db, db:
                db.execute(
                    "INSERT INTO employee_access(username,technical) VALUES('farhan',1)"
                )
            client.headers["X-Cipher-CSRF"] = client.cookies["cipher_csrf"]
            assert client.post(
                "/api/auth/login", json={"username": "farhan", "password": "test-only"}
            ).is_success
            client.headers["X-Cipher-CSRF"] = client.cookies["cipher_csrf"]
            # Existing reports used one hash per row. Compare across many blocks.
            import hashlib

            from psycopg import sql

            pg = client.app.state.runtime.pg
            expected = hashlib.sha256()
            with pg._open(60) as db:
                for name in pg._tables(db):
                    fields = pg._columns(db, name)
                    expected.update(
                        hashlib.sha256(repr((name, fields)).encode()).digest()
                    )
                    rows = hashlib.sha256()
                    query = sql.SQL(
                        "SELECT sha256(record_send(t)) FROM {} AS t ORDER BY 1"
                    ).format(sql.Identifier("public", name))
                    for (item,) in db.execute(query, binary=True):
                        rows.update(item)
                    expected.update(rows.digest())
            with closing(sqlite3.connect(client.app.state.runtime.path)) as db:
                saved_cache = json.loads(
                    db.execute("SELECT report FROM integrity").fetchone()[0]
                )
            assert saved_cache["revision"] == expected.hexdigest()
            # The CLI baseline must survive a fresh API process without scanning rows.
            with monkeypatch.context() as patch:
                assert saved_cache["token"] == "fixed-snapshot"
                patch.setattr(pg, "_token", lambda _: "fixed-snapshot")
                patch.setattr(
                    pg, "_tables", lambda *_: pytest.fail("unexpected PostgreSQL scan")
                )
                assert client.get("/api/overview").json()["integrity_ok"]
                assert client.get("/api/integrity").json() == report
            connections = client.get("/api/connections").json()
            assert {c["engine"] for c in connections} == {"sqlite", "postgres"}
            assert all(len(c["tables"]) == 9 for c in connections)
            sql = (
                "SELECT c.full_name, c.mobile, k.pan, a.balance FROM customers c "
                "JOIN kyc k USING (customer_id) JOIN accounts a USING (customer_id) "
                "ORDER BY a.account_id LIMIT 25"
            )
            results = [
                client.post(
                    "/api/query", json={"connection": c["id"], "sql": sql}
                ).json()
                for c in connections
            ]
            assert [r["engine"] for r in results] == ["sqlite", "postgres"]
            assert results[0]["columns"] == results[1]["columns"]
            same = results[0]["rows"] == results[1]["rows"]
            assert same and len(results[0]["rows"]) == 25
            assert client.post("/api/integrity/check").json() == report
            assert client.get("/api/audit/verify").json()["ok"]


def test_disposable_reader_and_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only the isolated counter fixture has a test writer. No bank tables are modified."""
    from cipher.api import Runtime, integrity
    from cipher.contracts import Principal

    path = tmp_path / "counter.sqlite"
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE counter(value INTEGER)")
        db.execute("INSERT INTO counter VALUES(1)")
    actor = Principal(user_id="fixture", display_name="Fixture", role="auditor")
    with instance(path) as (dsn, privileged):
        monkeypatch.setenv("CIPHER_PG_DSN", dsn)
        monkeypatch.setenv("CIPHER_SQLITE_PATH", str(path))
        monkeypatch.setenv("CIPHER_APP_DB", str(tmp_path / "app.db"))
        monkeypatch.setenv("CIPHER_HMAC_KEY", secrets.token_hex(32))
        rt = Runtime()
        saved = integrity.check(rt, actor, establish=True)
        assert integrity.latest(rt) == saved and integrity.matches(saved)
        with monkeypatch.context() as patch:
            positions = iter(["before", "after"])
            patch.setattr(rt, "cache_revision", lambda: next(positions))
            with pytest.raises(ValueError):
                integrity.check(rt, actor, establish=True)
        assert integrity.latest(rt) == saved
        with psycopg.connect(privileged, autocommit=True) as writer:
            writer.execute("CREATE SCHEMA unrelated")
            writer.execute("CREATE TABLE unrelated.other(value integer)")
            with monkeypatch.context() as patch:
                original = rt.cache_revision

                def unrelated_write() -> str | None:
                    writer.execute("INSERT INTO unrelated.other VALUES(42)")
                    return original()

                patch.setattr(rt, "cache_revision", unrelated_write)
                assert integrity.check(rt, actor) == saved
            writer.execute("UPDATE counter SET value=2")
            assert not integrity.matches(integrity.latest(rt))
            changed = integrity.check(rt, actor)
            assert not changed["cross_engine_match"]
            assert changed["connections"][1]["tables"][0]["kind"] == "content"
            writer.execute(
                "CREATE UNLOGGED TABLE included(k int, detail int, PRIMARY KEY(k) INCLUDE(detail))"
            )
            writer.execute("GRANT SELECT ON included TO cipher_reader")
            with pytest.raises(QueryDenied):
                rt.adapter("bank-postgres").introspect()
            rt = Runtime()
            table = next(
                t
                for t in rt.adapter("bank-postgres").introspect().tables
                if t.name == "included"
            )
            assert [col.primary_key for col in table.columns] == [True, False]
            integrity.check(rt, actor)
            assert integrity.latest(rt)["connections"]
            assert rt.pg.token_for(rt.cache_revision()) is None
            writer.execute("INSERT INTO included VALUES(1,2)")
            assert not integrity.latest(rt)["connections"]
            writer.execute("ALTER ROLE cipher_reader SET log_statement='all'")
            with pytest.raises(QueryDenied):
                PostgresAdapter(dsn)
            writer.execute("ALTER ROLE cipher_reader RESET log_statement")
            writer.execute("CREATE SCHEMA extra")
            writer.execute("GRANT USAGE ON SCHEMA extra TO cipher_reader")
            writer.execute("CREATE TABLE extra.counter(value integer)")
            writer.execute("CREATE SEQUENCE extra.seq")
            for privilege in (
                "UPDATE ON extra.counter",
                "USAGE ON SEQUENCE extra.seq",
                "CREATE ON SCHEMA extra",
            ):
                writer.execute(f"GRANT {privilege} TO cipher_reader")
                with pytest.raises(QueryDenied):
                    rt.adapter("bank-postgres").introspect()
                writer.execute(f"REVOKE {privilege} FROM cipher_reader")
            writer.execute("CREATE TABLE precise(amount numeric)")
            writer.execute("GRANT SELECT ON precise TO cipher_reader")
            writer.execute(
                "INSERT INTO precise VALUES(1.00000000000000000000000000001)"
            )
            fresh = PostgresAdapter(dsn)
            first = fresh.fingerprint("precise")
            writer.execute("UPDATE precise SET amount=1.00000000000000000000000000002")
            assert fresh.fingerprint("precise").content_hash != first.content_hash
            writer.execute("ALTER TABLE precise RENAME TO original")
            writer.execute("CREATE TABLE precise(amount numeric)")
            writer.execute("GRANT SELECT ON precise TO cipher_reader")
            writer.execute("ALTER TABLE original SET SCHEMA extra")
            with pytest.raises(QueryDenied):
                fresh.execute("SELECT amount FROM precise", max_rows=1)
            assert PostgresAdapter(dsn).identity != fresh.identity
            writer.execute('ALTER TABLE precise RENAME COLUMN amount TO "Amount"')
            with pytest.raises(QueryDenied):
                PostgresAdapter(dsn).introspect()
            writer.execute('ALTER TABLE precise RENAME COLUMN "Amount" TO amount')
            writer.execute('ALTER TABLE precise RENAME TO "Precise"')
            with pytest.raises(QueryDenied):
                PostgresAdapter(dsn).introspect()
        monkeypatch.delenv("CIPHER_PG_DSN")
        local = Runtime()
        assert not integrity.matches(integrity.latest(local))
        assert integrity.matches(integrity.check(local, actor, establish=True))
        assert integrity.matches(integrity.check(local, actor))
