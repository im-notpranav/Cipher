import base64
import sqlite3
import time
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from cipher.api import create_app
from cipher.api.identity import accept_code
from cipher.contracts import Principal

PASSWORD = "test-only"
DEMO = "CIF-007IS5OP"


def login(c: TestClient, name: str) -> None:
    c.get("/api/auth/me")
    c.headers["X-Cipher-CSRF"] = c.cookies["cipher_csrf"]
    assert (
        c.post(
            "/api/auth/login", json={"username": name, "password": PASSWORD}
        ).status_code
        == 200
    )
    c.headers["X-Cipher-CSRF"] = c.cookies["cipher_csrf"]


@pytest.fixture(scope="module")
def saffron(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Path]:
    source = Path(__file__).resolve().parents[2] / "data/saffron_bank.sqlite"
    if not source.exists():
        pytest.skip("Install Saffron for the employee integration suite")
    from cipher.api import Runtime, auth

    with pytest.MonkeyPatch.context() as env:
        path = tmp_path_factory.mktemp("workspace") / "app.db"
        env.setenv("CIPHER_HMAC_KEY", "x" * 32)
        env.setenv("CIPHER_APP_DB", str(path))
        env.setenv("CIPHER_DEMO", "1")
        env.setenv("CIPHER_SQLITE_PATH", str(source))
        env.delenv("CIPHER_PG_DSN", raising=False)
        rt = Runtime()
        auth.seed(rt, PASSWORD)
        rt.scan(
            Principal(user_id="meera", role="security_admin", display_name="Admin"),
            "bank-sqlite",
        )
        yield path


@pytest.fixture
def team(
    saffron: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[TestClient, TestClient]]:
    import shutil

    path = tmp_path / "app.db"
    shutil.copyfile(saffron, path)
    monkeypatch.setenv("CIPHER_APP_DB", str(path))
    app = create_app()
    with (
        TestClient(app, base_url="https://testserver") as c,
        TestClient(app, base_url="https://testserver") as a,
    ):
        login(c, "arjun")
        login(a, "meera")
        yield c, a


def test_tasks(team: tuple[TestClient, TestClient]) -> None:
    c, a = team

    def search(task: str, text: str = "") -> dict:
        response = c.post("/api/work/search", json={"task": task, "text": text})
        assert response.status_code == 200, (task, response.json().get("reason_code"))
        return response.json()

    out = search("auto", "show mobile for " + DEMO)
    assert "rewritten_sql" not in out  # server-built queries never expose their SQL
    assert [x["action"] for x in out["columns"]] == [
        "FULL",
        "FULL",
        "PARTIAL",
        "REDACT",
    ]
    assert search("auto", "how can I reach " + DEMO)["route"] == "local classifier"
    assert (
        c.post("/api/work/search", json={"task": "identity", "text": DEMO}).status_code
        == 403
    )
    assert (
        a.post("/api/work/search", json={"task": "contact", "text": DEMO}).status_code
        == 403
    )
    assert (
        c.post(
            "/api/work/search", json={"task": "contact", "text": "missing"}
        ).status_code
        == 422
    )
    for task in ("tickets", "accounts", "cards"):
        search(task, DEMO)
    search("transactions", "0000000000000000")
    for target in ("analyst", "support", "kyc_officer", "auditor"):
        assert c.post("/api/work/simulate", json={"target": target}).status_code == (
            200 if target == "support" else 403
        )
        assert a.post("/api/work/simulate", json={"target": target}).status_code == 200
    login(c, "kavya")
    for task in ("segments", "balances", "volume", "loans"):
        assert search(task)["rows"]
    login(c, "leela")
    for task in ("identity", "reviews", "duplicates"):
        search(task, DEMO)
    assert a.get("/api/work/drift").json() == {
        "added": [],
        "removed": [],
        "changed": [],
    }
    assert a.get("/api/policies/support/versions/1").json()["version"] == 1


@pytest.mark.parametrize("end", ["revoke", "expire", "resolve", "logout", "policy"])
def test_scoped_grant(
    team: tuple[TestClient, TestClient], end: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    c, a = team
    case = c.post(
        "/api/work/case", json={"customer": DEMO, "category": "Dispute"}
    ).json()["id"]
    payload = {"id": case, "fields": ["mob_no"], "reason": "Resolve dispute"}
    assert (
        c.post("/api/work/request", json={**payload, "fields": ["pan_no"]}).status_code
        == 422
    )
    key = c.post("/api/work/request", json=payload).json()["id"]
    decision = {"id": key, "action": "approve"}
    assert c.post("/api/work/decide", json=decision).status_code == 403
    reveal = {"id": key, "password": PASSWORD}
    assert c.post("/api/work/reveal", json=reveal).status_code == 403
    assert a.post("/api/work/decide", json=decision).status_code == 200
    assert a.post("/api/work/reveal", json=reveal).status_code == 403
    assert (
        c.post("/api/work/reveal", json={**reveal, "password": "incorrect"}).status_code
        == 401
    )
    response = c.post("/api/work/reveal", json=reveal)
    assert response.status_code == 200
    assert 0 < response.json()["expires"] - time.time() <= 900
    assert [x["action"] for x in response.json()["result"]["columns"]] == ["FULL"]
    assert (
        c.post("/api/work/search", json={"text": DEMO}).json()["columns"][2]["action"]
        == "PARTIAL"
    )
    if end == "logout":
        runtime = c.app.state.runtime
        original = runtime.gateway

        def interrupt(*args, **kwargs):
            gateway = original(*args, **kwargs)
            run = gateway.run

            def finished(*args, **kwargs):
                out = run(*args, **kwargs)
                with closing(sqlite3.connect(runtime.path)) as db, db:
                    db.execute("DELETE FROM sessions WHERE username='arjun'")
                return out

            monkeypatch.setattr(gateway, "run", finished)
            return gateway

        monkeypatch.setattr(runtime, "gateway", interrupt)
        late = c.post("/api/work/reveal", json=reveal)
        assert late.status_code == 401 and "rows" not in late.text
        return
    if end == "policy":
        draft = a.get("/api/policies/support/versions/1").json()
        draft.pop("version")
        assert a.put("/api/policies/support", json=draft).is_success
    elif end == "revoke":
        assert a.post(
            "/api/work/decide", json={"id": key, "action": "revoke"}
        ).is_success
    elif end == "resolve":
        assert c.post(
            "/api/work/note", json={"id": case, "note": "Resolved"}
        ).is_success
    else:
        with closing(sqlite3.connect(c.app.state.runtime.path)) as db, db:
            db.execute("UPDATE grants SET expires=1")
    assert c.post("/api/work/reveal", json=reveal).status_code == 403
    assert DEMO not in a.get("/api/work").text
    assert a.get("/api/audit/verify").json()["ok"]


def test_employee(team: tuple[TestClient, TestClient]) -> None:
    c, a = team
    data = {
        "sql": "SELECT customer_id FROM customers LIMIT 1",
        "connection": "bank-sqlite",
    }
    assert c.post("/api/query", json=data).status_code == 403
    for action, status in (("grant", 200), ("remove", 403), ("suspend", 401)):
        assert a.post(
            "/api/work/employee", json={"username": "arjun", "action": action}
        ).is_success
        assert c.post("/api/query", json=data).status_code == status


def test_authenticator(monkeypatch: pytest.MonkeyPatch, db_path: Path) -> None:
    monkeypatch.delenv("CIPHER_DEMO")
    monkeypatch.setenv(
        "CIPHER_TOTP_ARJUN", base64.b32encode(b"12345678901234567890").decode()
    )
    monkeypatch.setattr(time, "time", lambda: 59)
    with closing(sqlite3.connect(db_path)) as db:
        assert not accept_code(db, "arjun", "")
        assert accept_code(db, "arjun", "287082")
        assert not accept_code(db, "arjun", "287082")


def test_workflow_guards(
    team: tuple[TestClient, TestClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    c, a = team
    assert (
        a.post(
            "/api/work/employee", json={"username": "arjun", "action": "restore"}
        ).status_code
        == 403
    )
    case = c.post(
        "/api/work/case", json={"customer": DEMO, "category": "Complaint"}
    ).json()["id"]
    with closing(sqlite3.connect(c.app.state.runtime.path)) as db, db:
        db.execute("UPDATE users SET role='kyc_officer' WHERE username='arjun'")
    assert not c.get("/api/work").json()["cases"]
    assert (
        c.post("/api/work/note", json={"id": case, "note": "Escalated"}).status_code
        == 403
    )
    assert a.post(
        "/api/work/employee", json={"username": "arjun", "action": "suspend"}
    ).is_success
    assert (
        a.post(
            "/api/work/employee", json={"username": "arjun", "action": "grant"}
        ).status_code
        == 403
    )
    monkeypatch.delenv("CIPHER_DEMO")
    assert a.get("/api/auth/me").status_code == 401


def test_impact(team: tuple[TestClient, TestClient]) -> None:
    c, a = team
    draft = a.get("/api/policies/support/versions/1").json()
    draft["pii_type_rules"]["PHONE"].update(action="FULL", show_first=0, show_last=0)
    assert c.post("/api/work/impact", json={"policy": draft}).status_code == 403
    changes = a.post("/api/work/impact", json={"policy": draft}).json()
    assert any(
        x["column"] == "customers.mob_no"
        and x["after"]["action"] == "FULL"
        and "arjun" in x["employees"]
        for x in changes
    )
    draft.pop("version")
    assert (
        a.put(
            "/api/policies/support", headers={"If-Match": "0"}, json=draft
        ).status_code
        == 409
    )
    proposal = {"labels": ["PII_HIGH"], "pii_type": None, "status": "OVERRIDDEN"}
    assert (
        a.patch(
            "/api/discovery/customers/gender",
            headers={"If-Match": "stale"},
            json=proposal,
        ).status_code
        == 409
    )
    assert a.post(
        "/api/work/impact", json={"proposals": {"customers.gender": proposal}}
    ).json()
    assert (
        a.get("/api/policies/support/versions/1").json()["pii_type_rules"]["PHONE"][
            "action"
        ]
        == "PARTIAL"
    )


def test_admin_controls(team: tuple[TestClient, TestClient]) -> None:
    c, a = team
    body = {"connection": "bank-sqlite", "paused": True}
    assert c.post("/api/work/connection", json=body).status_code == 403
    assert a.post("/api/work/connection", json=body).is_success
    assert (
        c.post("/api/work/search", json={"text": DEMO}).json()["reason_code"]
        == "SOURCE_PAUSED"
    )
    assert a.post("/api/work/connection", json={**body, "paused": False}).is_success
    assert c.post("/api/work/search", json={"text": DEMO}).is_success
    change = {"username": "arjun", "target": "analyst"}
    assert c.post("/api/work/assignment", json=change).status_code == 403
    assert (
        a.post(
            "/api/work/assignment", json={**change, "target": "security_admin"}
        ).status_code
        == 422
    )
    assert a.post("/api/work/assignment", json=change).is_success
    assert c.get("/api/auth/me").status_code == 401
    login(c, "arjun")
    assert c.get("/api/auth/me").json()["role"] == "analyst"


def test_early_access_decisions(
    team: tuple[TestClient, TestClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    c, a = team
    rt = c.app.state.runtime
    for url, payload in [
        ("query", {"sql": "SELECT 'private-marker'", "connection": "bank-sqlite"}),
        ("work/search", {"text": DEMO, "task": "identity"}),
    ]:
        n = rt.audit.verify().checked
        res = c.post("/api/" + url, json=payload)
        assert res.status_code == 403 and res.json()["audit_seq"] == n + 1
        last = rt.audit.list(limit=1)[0]
        assert (
            last.actor_id == "arjun"
            and last.action == "ACCESS_DENIED"
            and last.decision == "DENIED"
        )
        assert (
            DEMO not in last.model_dump_json()
            and "private-marker" not in last.model_dump_json()
        )
    assert a.post(
        "/api/work/employee", json={"username": "arjun", "action": "grant"}
    ).is_success
    n = rt.audit.verify().checked
    res = c.post(
        "/api/query",
        json={"sql": "SELECT missing FROM customers", "connection": "bank-sqlite"},
    )
    assert res.status_code == 403 and rt.audit.verify().checked == n + 1
    assert rt.audit.list(limit=1)[0].action == "QUERY"
    from cipher.contracts import AuditWriteError

    def unavailable(*args: object) -> None:
        raise AuditWriteError()

    monkeypatch.setattr(rt.audit, "append", unavailable)
    assert (
        c.post("/api/work/search", json={"text": DEMO, "task": "identity"}).status_code
        == 503
    )


def test_reports_and_ranges(team: tuple[TestClient, TestClient]) -> None:
    c, a = team
    from cipher.api.tasks import _spreadsheet_cell

    assert _spreadsheet_cell("  =1") == "'  =1"
    assert c.post("/api/work/export", json={"task": "balances"}).status_code == 403
    login(c, "farhan")
    assert c.post("/api/work/search", json={"text": DEMO}).json()["task"] == "accounts"
    login(c, "kavya")
    span = {"task": "volume", "start": "2026-03-01", "end": "2026-03-31"}
    r = c.post("/api/work/search", json=span)
    assert r.status_code == 200 and [x[0] for x in r.json()["rows"]] == ["2026-03"]
    assert (
        c.post("/api/work/search", json={**span, "end": "2026-01-01"}).status_code
        == 422
    )
    export = c.post("/api/work/export", json=span)
    assert (
        export.status_code == 200
        and "month,records" in export.text
        and "2026-03" in export.text
    )
    last = a.get("/api/audit?limit=1").json()[0]
    assert last["action"] == "EXPORT" and last["seq"] == int(
        export.headers["X-Cipher-Audit"]
    )
    assert c.post("/api/work/export", json={"rows": [["abc"]]}).status_code == 422


def test_evidence(
    team: tuple[TestClient, TestClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    c, a = team
    monkeypatch.setenv("CIPHER_ALERT_DENIALS", "2")
    monkeypatch.setenv("CIPHER_ALERT_QUERIES", "-2")
    assert c.post("/api/work/evidence", json={}).status_code == 403
    assert a.post("/api/work/evidence", json={"events": []}).status_code == 422
    work = a.get("/api/work").json()
    assert work["thresholds"] == {"denials": 2, "queries": 30, "requests": 3}
    assert a.post("/api/work/evidence", json={}).json() == work["events"]
    assert a.get("/api/work").json()["events"][0]["action"] == "EXPORT"


def test_playground_follows_policy(team: tuple[TestClient, TestClient]) -> None:
    employee, admin = team

    def mobile() -> dict:
        response = employee.post("/api/work/simulate", json={"target": "support"})
        assert response.status_code == 200
        return next(r for r in response.json() if r["name"] == "mob_no")

    before = mobile()
    assert before["rule_source"] == "Data type"
    assert before["pii_type"] == "PHONE" and before["show_last"] == 4
    assert before["value"] != before["example"]
    assert before["value"][-4:] == before["example"][-4:]
    assert before["unreviewed_action"] == "DENY"
    draft = admin.get("/api/policies/support/versions/1").json()
    draft.pop("version")
    draft["column_rules"]["customers.mob_no"] = {"action": "FULL"}
    assert admin.put("/api/policies/support", json=draft).is_success
    after = mobile()
    assert after["policy_version"] == 2 and after["audit_seq"] > before["audit_seq"]
    assert after["rule_source"] == "Column override"
    assert after["value"] == after["example"] and after["show_last"] is None
    rows = admin.post("/api/work/simulate", json={"target": "analyst"}).json()
    balance = next(r for r in rows if r["name"] == "curr_bal")
    assert balance["action"] == "AGGREGATE_ONLY"
    assert balance["min_group"] == 5 and balance["value"] is None
