"""Explicit official pack check. Missing files are failures."""

import hashlib
import os
import secrets
from datetime import date
from pathlib import Path

import pytest

from cipher.api import Runtime, integrity
from cipher.api.tasks import Search, statement
from cipher.contracts import Principal, QueryDenied
from tests.postgres.live import ROOT, instance


def test_saffron_both_engines(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    source = ROOT / "data/saffron_bank.sqlite"
    pack = Path(os.environ["CIPHER_SAFFRON_PACK"])
    original = hashlib.sha256(source.read_bytes()).hexdigest()
    assert (
        original == "8e7434d09b2cafb974499fa64121ad1bd6b6ee5000d587a6ea8cf488afa68dce"
    )

    def actor(role: str) -> Principal:
        return Principal(role=role, user_id=role, display_name=role)

    with instance(source, pack=pack) as (dsn, _):
        for name, value in {
            "CIPHER_APP_DB": str(tmp_path / "jury.db"),
            "CIPHER_PG_DSN": dsn,
            "CIPHER_SQLITE_PATH": str(source),
            "CIPHER_HMAC_KEY": secrets.token_hex(32),
        }.items():
            monkeypatch.setenv(name, value)
        rt = Runtime()
        admin = actor("security_admin")
        engines = ["bank-sqlite", "bank-postgres"]
        before = integrity.check(rt, admin, establish=True)
        if not before["cross_engine_match"]:
            snapshots = integrity.snapshots_for(rt)
            from cipher.contracts import compare

            pytest.fail(str(compare(*(snapshots[e] for e in engines))))
        scans = []
        for e in engines:
            schema = rt.adapter(e).introspect()
            assert (
                len(schema.tables) == 9
                and sum(t.row_count or 0 for t in schema.tables) == 129260
            )
            records = rt.scan(admin, e)["columns"]
            assert len(records) == 120
            scans.append(
                {r.column.key: (r.labels, r.pii_type, r.status) for r in records}
            )
        assert scans[0] == scans[1]
        for role, sql in [
            (
                "analyst",
                statement(
                    "volume",
                    "",
                    Search(
                        task="volume",
                        text="",
                        start=date(2020, 1, 1),
                        end=date(2030, 1, 1),
                    ),
                ),
            ),
            (
                "support",
                "SELECT cust_nm, mob_no, emailid FROM customers ORDER BY customer_id LIMIT 10",
            ),
            (
                "analyst",
                "SELECT cust_nm, mob_no FROM customers ORDER BY customer_id LIMIT 10",
            ),
            (
                "support",
                'SELECT "CARD_REF","CARD_NO","NAME_ON_CARD" FROM cards ORDER BY "CARD_REF" LIMIT 10',
            ),
            (
                "auditor",
                "SELECT c.cust_nm, a.curr_bal FROM accounts a JOIN customers c ON a.customer_id=c.customer_id ORDER BY c.customer_id, a.curr_bal LIMIT 15",
            ),
            (
                "kyc_officer",
                "SELECT ssn FROM international_customers ORDER BY customer_id LIMIT 5",
            ),
        ]:
            left, right = [rt.query(actor(role), sql, e) for e in engines]
            assert (
                left.row_count
                and left.engine != right.engine
                and left.columns == right.columns
            )
            assert bool(left.rows == right.rows), "Masked results differ"
        for e in engines:
            with pytest.raises(QueryDenied) as exc:
                rt.query(actor("analyst"), "SELECT curr_bal FROM accounts", e)
            assert exc.value.reason == "AGGREGATE_REQUIRED"
        assert integrity.matches(integrity.check(rt, admin))
        assert rt.audit.verify().ok
        assert {e.connection for e in rt.audit.list() if e.action == "QUERY"} == set(
            engines
        )
    assert original == hashlib.sha256(source.read_bytes()).hexdigest()
