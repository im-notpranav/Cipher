import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from cipher.audit import SqliteAuditSink
from cipher.cli.main import app

CONN = {"connection": "bank-sqlite"}
QUERY = dict(CONN, sql="SELECT mobile FROM customers LIMIT 1")
COMPARE = dict(
    CONN,
    roles=["support", "auditor", "analyst", "kyc_officer"],
    sql="SELECT full_name, mobile, pan, balance FROM customers c "
    "JOIN kyc k USING (customer_id) JOIN accounts a USING (customer_id)",
)
OPEN = ["GET auth/me", "POST auth/logout", "GET connections", "GET overview"]
RESTRICTED = [
    "POST query",
    "POST compare",
    "GET discovery?connection=bank-sqlite",
    "POST discovery/scan",
    "PATCH discovery/customers/mobile",
    "GET policies",
    "PUT policies/support",
    "GET policies/support/versions",
    "POST policies/preview",
    "GET audit",
    "GET audit/verify",
    "GET integrity",
    "POST integrity/check",
]


def login(c: TestClient, user: str = "meera") -> dict[str, Any]:
    c.get("/api/auth/me")
    c.headers["X-Cipher-CSRF"] = c.cookies["cipher_csrf"]
    res = c.post(
        "/api/auth/login",
        json={"username": user, "password": "test-only", "role": "auditor"},
    )
    assert res.status_code == 200
    cookies = res.headers.get_list("set-cookie")
    assert all(
        "secure" in v.lower() and "samesite=strict" in v.lower() for v in cookies
    )
    assert any("cipher_session=" in v and "HttpOnly" in v for v in cookies)
    c.headers["X-Cipher-CSRF"] = c.cookies["cipher_csrf"]
    return res.json()


def test_access(client: TestClient) -> None:
    c = client
    for item in OPEN + RESTRICTED:
        method, path = item.split()
        assert c.request(method, "/api/" + path).status_code == 401, item
    assert c.post("/api/auth/login").status_code == 403
    assert login(c)["role"] == "security_admin"
    assert (
        c.post(
            "/api/query", json=dict(QUERY, permissions=["QUERY_DATA"], role="support")
        ).status_code
        == 403
    )
    assert login(c, "arjun")["role"] == "support"
    for item in RESTRICTED[1:]:
        method, path = item.split()
        assert c.request(method, "/api/" + path).status_code == 403, item
    assert c.get("/api/auth/me").json()["username"] == "arjun"
    assert c.get("/api/connections").json()[0]["tables"]
    assert (
        c.post("/api/query", json=QUERY, headers={"X-Cipher-CSRF": "wrong"}).status_code
        == 403
    )
    out = c.post(
        "/api/query?role=kyc_officer",
        json=dict(
            QUERY, user_id="leela", role="kyc_officer", permissions=["EDIT_POLICIES"]
        ),
        headers={"X-Role": "kyc_officer"},
    ).json()
    assert out["role"] == "support" and out["rows"][0][0].startswith("XXXXXX")
    assert (
        out["rewritten_sql"].count("SELECT") == 2
    )  # the SQL the DB received, shown in the console
    assert (
        out["columns"][0]["source"] == "customers.mobile"
        and len(out["audit_hash"]) == 12
    )
    token = c.cookies["cipher_session"]
    assert c.post("/api/auth/logout").status_code == 204
    c.cookies.set("cipher_session", token)
    assert c.get("/api/auth/me").status_code == 401


@pytest.mark.parametrize("field,age", [("created", 28801), ("seen", 1801)])
def test_expired(client: TestClient, db_path: Path, field: str, age: int) -> None:
    login(client)
    with closing(sqlite3.connect(db_path)) as db, db:
        db.execute(f"UPDATE sessions SET {field}={field}-?", (age,))
    assert client.get("/api/auth/me").status_code == 401


def test_login_throttle(client: TestClient, db_path: Path) -> None:
    client.get("/api/auth/me")
    client.headers["X-Cipher-CSRF"] = client.cookies["cipher_csrf"]
    for name in ["unknown-secret", "arjun"]:
        for i in range(6):
            r = client.post(
                "/api/auth/login", json={"username": name, "password": "wrong"}
            )
            assert r.status_code == (401 if i < 5 else 429)
    events = SqliteAuditSink(db_path).list()
    assert "unknown-secret" not in str(events)
    assert {ev.actor_id for ev in events if ev.action == "LOGIN_FAILED"} == {
        "arjun",
        "anonymous",
    }


def test_compare_is_synthetic(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from cipher.adapters.sqlite import SQLiteAdapter

    c = client
    login(c)
    assert not c.get("/api/connections").json()[0]["tables"]
    real = SQLiteAdapter.execute

    def check(self: SQLiteAdapter, *args: Any, **kwargs: Any) -> Any:
        assert self.connection.startswith("synthetic-")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(SQLiteAdapter, "execute", check)
    for iteration in range(2):
        results = c.post("/api/compare", json=COMPARE).json()["results"]
        phones = {row[1] for row in results["support"]["rows"]}
        assert phones == {
            ("900000" if iteration else "XXXXXX") + f"{n:04}" for n in range(1, 13)
        }
        assert results["support"]["rows"][0][0].startswith("Example")
        assert results["support"]["rows"][0][2:] == ["REDACTED", "REDACTED"]
        assert results["auditor"]["rows"][0][2].startswith("DEMXX")
        assert results["analyst"]["reason_code"] == "AGGREGATE_REQUIRED"
        assert results["kyc_officer"]["rows"][0][-1] == "REDACTED"
        events = c.get("/api/audit?limit=4&actor_id=meera").json()
        assert len(events) == 4 and all(
            e["action"] == "COMPARE" and e["connection"] == "synthetic-bank-sqlite"
            for e in events
        )
        p = next(p for p in c.get("/api/policies").json() if p["role"] == "support")
        p.pop("version")
        p["column_rules"]["customers.mobile"] = {"action": "FULL"}
        assert c.put("/api/policies/support", json=p).status_code == 200
    assert (
        c.post("/api/compare", json=dict(COMPARE, connection="foreign")).status_code
        == 403
    )
    assert (
        c.post("/api/compare", json=dict(COMPARE, roles=["support"])).status_code == 422
    )


def test_scan_review_and_policy(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = client
    login(c)
    scan = c.post("/api/discovery/scan", json=CONN).json()
    assert len(scan["columns"]) == 77
    body = {"labels": ["PII_HIGH"], "pii_type": "PHONE", "status": "CONFIRMED"}
    assert (
        c.patch("/api/discovery/customers/mobile", json=body).json()["status"]
        == "CONFIRMED"
    )
    assert (
        c.get("/api/discovery", params=CONN).json()["scanned_at"] == scan["scanned_at"]
    )
    p = next(p for p in c.get("/api/policies").json() if p["role"] == "support")
    from cipher.adapters.sqlite import SQLiteAdapter

    monkeypatch.setattr(
        SQLiteAdapter, "introspect", lambda *_: pytest.fail("preview touched source")
    )
    preview = c.post(
        "/api/policies/preview", json={"policy": p, "columns": ["customers.mobile"]}
    ).json()
    assert preview["rows"][0][0].startswith("XXXXXX")
    version = p.pop("version")
    p["max_rows"] = 10
    assert c.put("/api/policies/support", json=p).json()["version"] == version + 1
    assert len(c.get("/api/policies/support/versions").json()) == 2
    for bad in [
        {"unreviewed_rule": {"action": "FULL"}},
        {"permissions": ["EDIT_POLICIES"]},
    ]:
        response = c.put("/api/policies/support", json=p | bad)
        assert (
            response.status_code == 400
            and response.json()["reason_code"] == "INVALID_POLICY"
        )
    assert c.get("/api/audit/verify").json()["ok"]
    assert c.get("/api/overview").json()["columns_scanned"] == 77
    assert {e["action"] for e in c.get("/api/audit").json()} >= {
        "POLICY_CHANGE",
        "CLASSIFICATION_REVIEW",
        "SCAN",
    }


def test_fail_closed(client: TestClient, db_path: Path) -> None:
    c = client
    login(c, "arjun")
    admin = TestClient(c.app, base_url="https://testserver")
    login(admin)
    before = admin.get("/api/discovery", params=CONN).json()
    with closing(sqlite3.connect(db_path)) as db, db:
        db.execute(
            "CREATE TRIGGER broken BEFORE INSERT ON audit BEGIN SELECT RAISE(IGNORE); END"
        )
    for user, path, body in [
        (c, "query", QUERY),
        (admin, "compare", COMPARE),
        (admin, "discovery/scan", CONN),
        (admin, "integrity/check", {}),
    ]:
        res = user.post("/api/" + path, json=body)
        assert (
            res.status_code == 503 and res.json()["reason_code"] == "AUDIT_UNAVAILABLE"
        )
        assert "rows" not in res.text
    policy = next(
        p for p in admin.get("/api/policies").json() if p["role"] == "support"
    )
    version = policy.pop("version")
    policy["max_rows"] = 3
    assert admin.put("/api/policies/support", json=policy).status_code == 503
    assert admin.get("/api/policies/support/versions").json()[0]["version"] == version
    review = {"labels": ["PII_HIGH"], "pii_type": "PHONE", "status": "CONFIRMED"}
    assert (
        admin.patch("/api/discovery/customers/mobile", json=review).status_code == 503
    )
    assert admin.get("/api/discovery", params=CONN).json() == before
    new = TestClient(c.app, base_url="https://testserver")
    new.get("/api/auth/me")
    new.headers["X-Cipher-CSRF"] = new.cookies["cipher_csrf"]
    assert (
        new.post(
            "/api/auth/login", json={"username": "arjun", "password": "test-only"}
        ).status_code
        == 503
    )
    assert "cipher_session" not in new.cookies
    with closing(sqlite3.connect(db_path)) as db:
        assert db.execute("SELECT count(*) FROM sessions").fetchone() == (2,)


def test_no_disclosure(
    client: TestClient,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.syspath_prepend(str(Path(__file__).parents[1] / "gateway"))
    from gateway_fixtures import (
        NAMES,
        RAW_AADHAAR,
        RAW_DOBS,
        RAW_MOBILES,
        RAW_PANS,
        FakeAdapter,
    )

    c = client
    login(c, "kavya")
    c.app.state.runtime.adapters["bank-sqlite"] = FakeAdapter()
    values = RAW_PANS + RAW_MOBILES + NAMES + RAW_DOBS + RAW_AADHAAR
    responses = [
        c.post(
            "/api/query", json=dict(CONN, sql="SELECT full_name,mobile FROM customers")
        ),
        c.post(
            "/api/query",
            json=dict(
                CONN, sql=f"SELECT mobile FROM customers WHERE mobile='{values[0]}'"
            ),
        ),
        c.post("/api/query", json=dict(CONN, sql=values[0] * 1100)),
        c.post("/api/query", json=dict(CONN, sql="SELECT (")),
    ]
    assert responses[0].json()["rows"][0][0].startswith("tok_")
    assert responses[2].status_code == 422 and responses[3].status_code == 400
    assert "sql" in responses[2].json()["message"]
    login(c)
    responses += [c.get("/api/audit"), c.get("/api/discovery", params=CONN)]
    assert all(v not in caplog.text + str([r.text for r in responses]) for v in values)


def test_cli(db_path: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runner = CliRunner()
    monkeypatch.chdir(tmp_path)
    res = runner.invoke(
        app, ["query", "--as", "arjun", QUERY["sql"]], input="test-only\n"
    )
    assert (
        res.exit_code == 0 and "XXXXXX" in res.output and "test-only" not in res.output
    )
    assert runner.invoke(app, ["audit", "verify"]).exit_code == 0
    assert runner.invoke(app, ["postman"]).exit_code == 0
    assert (
        len(
            json.loads((tmp_path / "docs/cipher.postman_collection.json").read_text())[
                "item"
            ]
        )
        >= 18
    )
    monkeypatch.delenv("CIPHER_HMAC_KEY")
    from cipher.api import create_app

    with pytest.raises(ValueError):
        create_app()


def test_cannot_self_grant_by_review(client: TestClient) -> None:
    login(client, "leela")
    for labels, pii in [([], None), (["PII_HIGH"], "PHONE")]:
        response = client.patch(
            "/api/discovery/accounts/balance",
            json={"labels": labels, "pii_type": pii, "status": "OVERRIDDEN"},
        )
        assert response.status_code == 403
    result = client.post(
        "/api/query", json=dict(CONN, sql="SELECT balance FROM accounts LIMIT 1")
    )
    assert result.json()["rows"] == [["REDACTED"]]
    assert (
        client.patch(
            "/api/discovery/kyc/pan",
            json={
                "labels": ["PII_HIGH"],
                "pii_type": "PERSON_NAME",
                "status": "OVERRIDDEN",
            },
        ).status_code
        == 403
    )
    assert (
        client.patch(
            "/api/discovery/customers/mobile",
            json={"labels": ["PII_HIGH"], "pii_type": "PHONE", "status": "CONFIRMED"},
        ).status_code
        == 200
    )


def test_join_key_restrictions(client: TestClient) -> None:
    login(client)
    p = next(p for p in client.get("/api/policies").json() if p["role"] == "support")
    p.pop("version")
    for action in ("HASH", "DENY", "AGGREGATE_ONLY", "SCRUB"):
        p["column_rules"]["kyc.customer_id"] = {"action": action}
        assert client.put("/api/policies/support", json=p).status_code == 200
        result = client.post("/api/compare", json=COMPARE).json()["results"]["support"]
        assert "reason_code" in result and "rows" not in result
    for clause in ("mobile", "customer_id, mobile"):
        sql = "SELECT full_name FROM customers JOIN kyc USING (" + clause + ")"
        result = client.post("/api/compare", json=dict(COMPARE, sql=sql)).json()[
            "results"
        ]
        assert all(r["reason_code"] == "NOT_SELECT" for r in result.values())


def test_preview_columns_and_denied_tables(client: TestClient) -> None:
    login(client)
    p = next(
        p for p in client.get("/api/policies").json() if p["role"] == "kyc_officer"
    )
    p["column_rules"]["kyc.voter_id"] = {"action": "FULL"}
    body = {"policy": p, "columns": ["kyc.voter_id"]}
    assert client.post("/api/policies/preview", json=body).json()["rows"] == [
        ["DEM0000000"]
    ]
    p["allowed_tables"] = []
    assert client.post("/api/policies/preview", json=body).json()["rows"] == [[None]]


def test_comparison_types(client: TestClient) -> None:
    login(client)
    sql = "SELECT customer_id, balance FROM accounts WHERE customer_id = 1 AND balance = '1100'"
    result = client.post("/api/compare", json=dict(COMPARE, sql=sql)).json()["results"]
    assert result["auditor"]["rows"] == [["1", 1100]]
    result = client.post(
        "/api/compare", json=dict(COMPARE, sql="SELECT * FROM customers")
    ).json()["results"]
    assert [col["name"] for col in result["support"]["columns"]][:2] == [
        "customer_id",
        "full_name",
    ]


def test_check_before_baseline(client: TestClient) -> None:
    login(client, "farhan")
    report = client.post("/api/integrity/check").json()
    assert report["baseline_at"] is None and not report["cross_engine_match"]
    assert report["connections"][0]["tables"] == []
    assert client.get("/api/integrity").json() == report
    assert not client.get("/api/overview").json()["integrity_ok"]
    assert client.get("/api/audit?limit=1").json()[0]["action"] == "INTEGRITY_CHECK"


def test_interleaved_failures(client: TestClient) -> None:
    login(client, "arjun")
    for n in range(6):
        if n == 4:
            login(client, "arjun")
        r = client.post(
            "/api/auth/login", json={"username": "arjun", "password": "wrong"}
        )
        assert r.status_code == (401 if n < 5 else 429)


def test_replaced_source(db_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from cipher.api import create_app

    replacement = db_path.with_name("replacement.sqlite")
    with closing(sqlite3.connect(replacement)) as db, db:
        db.execute("CREATE TABLE customers(customer_id TEXT)")
        db.execute("INSERT INTO customers VALUES('private-example')")
    monkeypatch.setenv("CIPHER_SQLITE_PATH", str(replacement))
    with TestClient(create_app(), base_url="https://testserver") as c:
        login(c, "arjun")
        result = c.post(
            "/api/query", json=dict(CONN, sql="SELECT customer_id FROM customers")
        )
        assert result.status_code == 403 and "private-example" not in result.text
        login(c)
        assert c.get("/api/discovery", params=CONN).json()["columns"] == []


def test_integrity_baseline(client: TestClient, db_path: Path) -> None:
    runner = CliRunner()
    login(client, "farhan")
    empty = runner.invoke(app, ["integrity"])
    assert empty.exit_code == 1 and json.loads(empty.output)["baseline_at"] is None
    saved = runner.invoke(app, ["integrity", "--baseline"])
    assert saved.exit_code == 0
    baseline = json.loads(saved.output)
    assert baseline["baseline_at"] and baseline["connections"][0]["tables"] == []
    with closing(sqlite3.connect(db_path)) as db:
        raw = db.execute(
            "SELECT snapshot FROM baselines WHERE connection='bank-sqlite'"
        ).fetchone()[0]
        assert len(json.loads(raw)["tables"]) == 9
    assert client.get("/api/integrity").json() == baseline
    assert client.post("/api/query", json=QUERY).status_code == 200
    assert client.post("/api/integrity/check").json() == baseline
    assert client.get("/api/overview").json()["integrity_ok"]
    after = runner.invoke(app, ["integrity"])
    assert after.exit_code == 0 and json.loads(after.output) == baseline
    with closing(sqlite3.connect(db_path)) as db, db:
        db.execute(
            "CREATE TRIGGER broken BEFORE INSERT ON audit BEGIN SELECT RAISE(IGNORE); END"
        )
    failed = runner.invoke(app, ["integrity", "--baseline"])
    assert failed.exit_code == 1 and "digest" not in failed.output
    assert client.get("/api/integrity").json() == baseline
    with closing(sqlite3.connect(db_path)) as db:
        assert db.execute("SELECT snapshot FROM baselines").fetchone()[0] == raw


def test_integrity_diff(db_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from cipher.api import create_app

    runner = CliRunner()
    for n in (1, 2):
        fixture = db_path.with_name(f"fixture{n}.sqlite")
        with closing(sqlite3.connect(fixture)) as db, db:
            db.execute("CREATE TABLE customers(id INTEGER)")
            db.execute("INSERT INTO customers VALUES(?)", (n,))
            db.execute(
                "CREATE TABLE accounts(id INTEGER)"
                if n == 1
                else "CREATE TABLE loans(id INTEGER)"
            )
        monkeypatch.setenv("CIPHER_SQLITE_PATH", str(fixture))
        if n == 1:
            assert runner.invoke(app, ["integrity", "--baseline"]).exit_code == 0
    with TestClient(create_app(), base_url="https://testserver") as c:
        login(c)
        assert not c.get("/api/overview").json()["integrity_ok"]
        report = c.post("/api/integrity/check").json()
        assert {d["kind"] for d in report["connections"][0]["tables"]} == {
            "added",
            "missing",
            "content",
        }
        assert not c.get("/api/overview").json()["integrity_ok"]
        changed = runner.invoke(app, ["integrity"])
        assert changed.exit_code == 1 and json.loads(changed.output) == report


def test_integrity_same_metadata(
    db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import os

    from cipher.api import create_app

    # Two synthetic fixtures simulate a change with identical filesystem metadata.
    monkeypatch.setattr("cipher.api.sqlite_identity", lambda path: "same")
    for number in (1, 2):
        fixture = db_path.with_name(f"sample{number}.sqlite")
        with closing(sqlite3.connect(fixture)) as db, db:
            db.execute("CREATE TABLE sample(id INTEGER)")
            db.execute("INSERT INTO sample VALUES(?)", (number,))
        os.utime(fixture, (1700000000, 1700000000))
        monkeypatch.setenv("CIPHER_SQLITE_PATH", str(fixture))
        if number == 1:
            size = fixture.stat().st_size
            assert CliRunner().invoke(app, ["integrity", "--baseline"]).exit_code == 0
    assert fixture.stat().st_size == size
    with TestClient(create_app(), base_url="https://testserver") as c:
        login(c)
        assert not c.get("/api/overview").json()["integrity_ok"]


def test_integrity_changes_during_check(
    client: TestClient, db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    login(client)
    saved = CliRunner().invoke(app, ["integrity", "--baseline"])
    assert saved.exit_code == 0
    rt = client.app.state.runtime
    with closing(sqlite3.connect(db_path)) as db:
        before = db.execute("SELECT snapshot FROM baselines").fetchall()
        with monkeypatch.context() as patch:
            stamps = iter([rt.integrity_sources(), {"bank-sqlite": "changed"}])
            patch.setattr(rt, "integrity_sources", lambda: next(stamps))
            result = client.post("/api/integrity/check")
            assert result.status_code == 502 and "digest" not in result.text
        with monkeypatch.context() as patch:
            adapter = rt.adapters["bank-sqlite"]
            original = adapter.fingerprint
            seen: set[str] = set()

            def inconsistent(table: str) -> Any:
                fp = original(table)
                if table in seen:
                    return fp.model_copy(update={"row_count": fp.row_count + 1})
                seen.add(table)
                return fp

            patch.setattr(adapter, "fingerprint", inconsistent)
            result = client.post("/api/integrity/check")
            assert result.status_code == 502 and "digest" not in result.text
        assert db.execute("SELECT snapshot FROM baselines").fetchall() == before
    monkeypatch.setattr(
        rt.adapters["bank-sqlite"],
        "fingerprint",
        lambda *_: pytest.fail("rescan on GET"),
    )
    assert client.get("/api/integrity").json() == json.loads(saved.output)


def test_wal_invalidation(db_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from cipher.adapters.sqlite import SQLiteAdapter
    from cipher.api import create_app

    fixture = db_path.with_name("wal-fixture.sqlite")
    with closing(sqlite3.connect(fixture)) as writer:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("CREATE TABLE sample(id INTEGER)")
    revision = SQLiteAdapter(fixture).file_revision()
    with closing(sqlite3.connect(fixture)) as writer:
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("SELECT * FROM sample").fetchall()
        writer.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        assert SQLiteAdapter(fixture).file_revision() == revision
        initial = fixture.read_bytes()
        monkeypatch.setenv("CIPHER_SQLITE_PATH", str(fixture))
        assert CliRunner().invoke(app, ["integrity", "--baseline"]).exit_code == 0
        with TestClient(create_app(), base_url="https://testserver") as c:
            login(c)
            assert c.get("/api/overview").json()["integrity_ok"]
            # The independent test writer simulates a committed WAL-only change.
            writer.execute("INSERT INTO sample VALUES(1)")
            writer.commit()
            assert fixture.read_bytes() == initial
            assert not c.get("/api/overview").json()["integrity_ok"]
            assert c.post("/api/integrity/check").json()["connections"][0]["tables"]
