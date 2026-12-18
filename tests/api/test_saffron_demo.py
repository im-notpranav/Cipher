"""The ten demo queries in docs/role-queries.md, run on the organisers' Saffron Bank dataset."""

import re
import sqlite3
from collections.abc import Iterator
from pathlib import Path

import pytest

from cipher.api import Runtime
from cipher.contracts import DenyReason, MaskingResult, Principal, QueryDenied
from cipher.contracts import MaskAction as A

ROOT = Path(__file__).resolve().parents[2]
DB = ROOT / "data/saffron_bank.sqlite"

pytestmark = pytest.mark.skipif(
    not DB.exists(), reason="run data/load_saffron.py first"
)


@pytest.fixture(scope="module")
def runtime(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Runtime]:
    with pytest.MonkeyPatch.context() as env:
        env.setenv("CIPHER_APP_DB", str(tmp_path_factory.mktemp("saffron") / "app.db"))
        env.setenv("CIPHER_HMAC_KEY", "t" * 32)
        env.setenv("CIPHER_SQLITE_PATH", str(DB))
        env.delenv("CIPHER_PG_DSN", raising=False)
        rt = Runtime()
        rt.scan(
            Principal(user_id="admin", display_name="Admin", role="security_admin"),
            "bank-sqlite",
        )
        yield rt


@pytest.fixture(scope="module")
def queries() -> list[str]:
    guide = (
        (ROOT / "docs/role-queries.md")
        .read_text(encoding="utf-8")
        .replace("\r\n", "\n")
    )
    found = re.findall(r"```sql\n([\s\S]*?)\n```", guide)
    assert len(found) == 10
    return found


def run(rt: Runtime, role: str, sql: str) -> MaskingResult:
    return rt.query(
        Principal(user_id=role, display_name=role, role=role), sql, "bank-sqlite"
    )


def actions(result: MaskingResult) -> list[A]:
    return [c.action for c in result.columns]


def test_compare_queries_for_every_data_role(
    runtime: Runtime, queries: list[str]
) -> None:
    with pytest.raises(QueryDenied) as denied:
        run(runtime, "analyst", queries[0])
    assert denied.value.reason == DenyReason.AGGREGATE_REQUIRED
    assert actions(run(runtime, "support", queries[0])) == [
        A.FULL,
        A.PARTIAL,
        A.REDACT,
        A.REDACT,
    ]
    assert actions(run(runtime, "auditor", queries[0])) == [
        A.PARTIAL,
        A.REDACT,
        A.PARTIAL,
        A.FULL,
    ]
    assert actions(run(runtime, "kyc_officer", queries[0])) == [
        A.FULL,
        A.FULL,
        A.FULL,
        A.REDACT,
    ]
    assert actions(run(runtime, "analyst", queries[1]))[0] == A.HASH


def test_support_queries(runtime: Runtime, queries: list[str]) -> None:
    caller = run(runtime, "support", queries[2])
    assert caller.row_count == 1 and str(caller.rows[0][1]).startswith("XXXX")
    tickets = run(runtime, "support", queries[3])
    assert actions(tickets)[-1] == A.SCRUB
    text = " ".join(str(row[-1]) for row in tickets.rows)
    assert "[CARD]" in text or "[PHONE]" in text or "[EMAIL]" in text


def test_analyst_queries(runtime: Runtime, queries: list[str]) -> None:
    with pytest.raises(QueryDenied) as denied:
        run(runtime, "analyst", queries[4])
    assert denied.value.reason == DenyReason.AGGREGATE_REQUIRED
    segments = run(runtime, "analyst", queries[5])
    assert segments.row_count == 7


def test_auditor_totals_match_analyst_segments(
    runtime: Runtime, queries: list[str]
) -> None:
    account = run(runtime, "auditor", queries[6])
    assert actions(account) == [A.PARTIAL, A.PARTIAL, A.REDACT, A.FULL]
    ((count, total),) = run(runtime, "auditor", queries[7]).rows
    segments = run(runtime, "analyst", queries[5]).rows
    assert count == 8000 == sum(row[1] for row in segments)
    assert round(total, 2) == round(sum(row[2] for row in segments), 2)


def test_kyc_queries(runtime: Runtime, queries: list[str]) -> None:
    identity = run(runtime, "kyc_officer", queries[8])
    assert actions(identity) == [A.FULL] * 4
    nri = run(runtime, "kyc_officer", queries[9])
    assert actions(nri) == [A.FULL, A.FULL, A.REDACT]
    assert all(
        re.fullmatch(r"\d{3}[- ]?\d{2}[- ]?\d{4}", str(row[1])) for row in nri.rows
    )


def test_ssn_hidden_from_other_roles(runtime: Runtime) -> None:
    with sqlite3.connect(f"{DB.as_uri()}?mode=ro", uri=True) as db:
        ssns = {row[0] for row in db.execute("SELECT ssn FROM international_customers")}
    for role in ("support", "auditor"):
        result = run(runtime, role, "SELECT ssn FROM international_customers LIMIT 50")
        assert actions(result) == [A.REDACT]
        assert not {row[0] for row in result.rows} & ssns
