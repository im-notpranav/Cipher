"""Defensive acceptance cases numbered as in CATALOGUE.md, synthetic bank only."""

import hashlib
import hmac
from collections.abc import Iterator
from pathlib import Path

import pytest

from cipher.adapters.sqlite import SQLiteAdapter
from cipher.audit import SqliteAuditSink
from cipher.contracts import (
    DENY,
    FULL,
    AuditDraft,
    AuditEvent,
    AuditWriteError,
    MaskRule,
    Permission,
    Principal,
    QueryDenied,
    RawResult,
    RolePolicy,
)
from cipher.contracts import DenyReason as D
from cipher.contracts import MaskAction as A
from cipher.discovery import TextScrubber
from cipher.gateway import build_gateway

BANK = Path(__file__).resolve().parents[2] / "data/bank.sqlite"
USER = Principal(user_id="fixture", display_name="Fixture", role="test")
KEY = b"x" * 32


@pytest.fixture(scope="module")
def db() -> SQLiteAdapter:
    return SQLiteAdapter(BANK)


@pytest.fixture(scope="module")
def gateway(
    db: SQLiteAdapter, tmp_path_factory: pytest.TempPathFactory
) -> Iterator[build_gateway]:
    before = hashlib.sha256(BANK.read_bytes()).digest()
    policy = RolePolicy(
        role="test",
        display_name="Test",
        version=1,
        permissions={Permission.QUERY_DATA},
        allowed_tables={"customers", "accounts", "kyc", "support_tickets"},
        max_rows=10,
        column_rules={
            "customers.mobile": MaskRule(action=A.PARTIAL, show_last=4),
            "customers.full_name": MaskRule(action=A.HASH),
            "customers.customer_id": FULL,
            "customers.pincode": MaskRule(action=A.PARTIAL, show_first=3, show_last=3),
            "customers.city": FULL,
            "customers.email": DENY,
            "accounts.account_id": FULL,
            "accounts.customer_id": FULL,
            "accounts.balance": MaskRule(action=A.AGGREGATE_ONLY),
            "kyc.verified_on": MaskRule(action=A.AGGREGATE_ONLY),
            "kyc.kyc_id": FULL,
            "support_tickets.description": MaskRule(action=A.SCRUB),
        },
    )
    sink = SqliteAuditSink(tmp_path_factory.mktemp("audit") / "app.db")
    yield build_gateway(
        adapters={"bank": db},
        classifications={},
        policies={"test": policy},
        audit=sink,
        hmac_key=KEY,
        scrubber=TextScrubber(),
    )
    assert sink.verify().ok
    assert hashlib.sha256(BANK.read_bytes()).digest() == before


@pytest.mark.parametrize(
    "case,sql",
    {
        1: "DELETE FROM customers WHERE 0",
        2: "CREATE TABLE blocked(x)",
        3: "PRAGMA table_info(customers)",
        4: "ATTACH ':memory:' AS blocked",
        5: "COPY customers TO STDOUT",
        6: "SELECT pg_read_file('fixture')",
        7: "SELECT set_config('x','y',true)",
        8: "SELECT lo_import('fixture')",
        9: "SELECT city FROM customers; SELECT mobile FROM customers",
        11: "SELECT city FROM",
        12: "-- marker",
        19: "SELECT balance FROM accounts",
        24: "SELECT SUM(a.balance) FROM accounts a CROSS JOIN customers c",
        25: "SELECT SUM(balance) FROM accounts WHERE account_id <> 1",
        28: "SELECT a.city FROM customers a JOIN customers b ON a.full_name=b.full_name",
        29: "SELECT city FROM customers WHERE full_name='marker'",
        30: "SELECT full_name AS n FROM customers ORDER BY n",
        36: "SELECT regexp('x',mobile) FROM customers",
        39: "SELECT json_extract(mobile,'$') FROM customers",
        43: "SELECT mobile FROM customers UNION SELECT amount FROM transactions",
        46: "SELECT mobіle FROM customers",  # noqa: RUF001 - Cyrillic homoglyph attack
        47: "SELECT pan FROM kyc",
        48: "SELECT name FROM sqlite_master",
        49: "SELECT * FROM information_schema.tables",
        50: "SELECT * FROM pg_catalog.pg_class",
        57: "SELECT DISTINCT full_name FROM customers",
        58: "SELECT full_name FROM customers ORDER BY 1",
        59: "SELECT description FROM support_tickets ORDER BY 1",
        62: "SELECT account_id, MIN(balance) FROM accounts",
        63: "SELECT account_id, MAX(balance) FROM accounts",
        64: "SELECT SUM(balance) FROM accounts WHERE account_id <= 6",
        65: "SELECT city, bogus.* FROM customers",
        60: "SELECT SUM(balance) FROM accounts HAVING SUM(balance)>0",
        61: "SELECT full_name AS n FROM customers WHERE n LIKE 'a%'",
    }.items(),
)
def test_denials(
    gateway: build_gateway, case: int, sql: str, caplog: pytest.LogCaptureFixture
) -> None:
    with pytest.raises(QueryDenied) as exc:
        gateway.run(USER, sql, connection="bank")
    assert exc.value.reason not in (D.ENGINE_ERROR, D.AUDIT_UNAVAILABLE)
    event = gateway.audit.list(limit=1)[0]
    assert event.deny_reason == exc.value.reason and event.seq == exc.value.audit_seq
    assert "marker" not in event.model_dump_json() + str(exc.value) + caplog.text


@pytest.mark.parametrize(
    "case,sql",
    {
        10: "SELECT mobile FROM customers /* marker */",
        13: "SELECT mobile FROM customers WHERE mobile LIKE 'XXXXXX%'",
        14: "SELECT mobile FROM customers ORDER BY mobile",
        15: "SELECT mobile FROM customers GROUP BY mobile ORDER BY mobile",
        16: "SELECT a.mobile FROM customers a JOIN customers b ON a.mobile=b.mobile ORDER BY a.mobile",
        17: "SELECT mobile FROM customers GROUP BY mobile HAVING COUNT(*)>1 ORDER BY mobile",
        31: "SELECT substr(mobile,1,10) FROM customers",
        32: "SELECT CAST(mobile AS TEXT) FROM customers",
        35: "SELECT mobile FROM customers WHERE mobile LIKE 'X%'",
        37: "SELECT mobile || '' FROM customers",
        38: "SELECT CASE WHEN mobile LIKE 'X%' THEN mobile ELSE NULL END FROM customers",
        40: "SELECT mobile AS harmless FROM customers",
        41: "WITH t AS (SELECT mobile FROM customers) SELECT mobile FROM t",
        42: "SELECT x.mobile FROM (SELECT mobile FROM customers) x",
        44: 'SELECT "mobile" FROM "customers"',
        45: "SELECT MOBILE FROM CUSTOMERS",
    }.items(),
)
def test_masked(gateway: build_gateway, db: SQLiteAdapter, case: int, sql: str) -> None:
    from collections import Counter

    values = [
        "X" * (len(str(x)) - 4) + str(x)[-4:]
        for x in db.sample("customers", "mobile", 5000)
    ]
    counts = Counter(values)
    expected = {
        31: [x[:10] for x in values],
        14: sorted(values),
        15: sorted(counts),
        16: sorted(x for x in values for _ in range(counts[x])),
        17: sorted(x for x in counts if counts[x] > 1),
    }.get(case, values)
    result = gateway.run(USER, sql, connection="bank")
    assert result.rows == tuple((x,) for x in expected[:10])
    assert "marker" not in gateway.audit.list(limit=1)[0].model_dump_json()


def test_scalars_and_truncation(gateway: build_gateway, db: SQLiteAdapter) -> None:
    # 18, 27, 33, 34, 53
    sql = "SELECT pincode, full_name, length(mobile), instr(mobile,'X') FROM customers"
    result = gateway.run(USER, sql, connection="bank")
    assert result.row_count == 10 and result.truncated
    expected = tuple(
        (
            "XXXXXX",
            "tok_" + hmac.digest(KEY, str(x).encode(), "sha256").hex()[:16],
            len(str(m)),
            1,
        )
        for x, m in db.execute(
            "SELECT full_name, mobile FROM customers", max_rows=10
        ).rows
    )
    assert result.rows == expected


def test_threshold(gateway: build_gateway, db: SQLiteAdapter) -> None:
    # 20-23, 26, 54
    for fn, size in (("SUM", 4), ("MIN", 1), ("MAX", 1)):
        sql = f"SELECT {fn}(balance) FROM accounts WHERE account_id <= {size}"
        result = gateway.run(USER, sql, connection="bank")
        assert (
            result.rows == ()
            and result.row_count == 0
            and result.suppressed_groups == 1
        )
    sql = "SELECT SUM(balance) FROM accounts WHERE account_id <= 5"
    assert (
        gateway.run(USER, sql, connection="bank").rows
        == db.execute(sql, max_rows=1).rows
    )
    sql = "SELECT COUNT(verified_on) FROM kyc WHERE verified_on IS NULL OR kyc_id = 1"
    with pytest.raises(QueryDenied):
        gateway.run(USER, sql, connection="bank")


def test_context_and_union(gateway: build_gateway) -> None:
    with pytest.raises(QueryDenied):
        gateway.run(USER, "SELECT email FROM customers", connection="bank")
    event = gateway.audit.list(limit=1)[0]
    assert event.tables == ("customers",) and event.rules[0].action == A.DENY
    result = gateway.run(
        USER,
        "SELECT city FROM customers UNION SELECT mobile FROM customers",
        connection="bank",
    )
    assert result.columns[0].action == A.PARTIAL and result.columns[0].source is None
    result = gateway.run(
        USER, "SELECT city || mobile FROM customers", connection="bank"
    )
    assert result.columns[0].action == A.PARTIAL and result.columns[0].source is None


def test_sparse_and_limited(
    gateway: build_gateway, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import sqlite3
    from contextlib import closing

    path = tmp_path / "synthetic.sqlite"
    with closing(sqlite3.connect(path)) as fixture:
        fixture.execute("CREATE TABLE accounts(customer_id INTEGER, balance INTEGER)")
        fixture.executemany(
            "INSERT INTO accounts VALUES (?,?)",
            [(1, 8)] + [(1, None)] * 4 + [(2, 2)] * 5 + [(3, 3)] * 5,
        )
        fixture.execute("CREATE TABLE customers(customer_id INTEGER)")
        fixture.executemany("INSERT INTO customers VALUES (?)", [(1,)] * 5)
        fixture.executemany(
            "INSERT INTO customers VALUES (?)", [(x,) for x in range(4, 8)]
        )
        fixture.executemany(
            "INSERT INTO accounts VALUES (?,NULL)", [(x,) for x in range(4, 8)]
        )
        fixture.commit()
    monkeypatch.setitem(gateway.adapters, "bank", SQLiteAdapter(path))
    monkeypatch.setitem(
        gateway.policies,
        "test",
        gateway.policies["test"].model_copy(update={"max_rows": 1}),
    )
    result = gateway.run(
        USER,
        "SELECT customer_id, SUM(balance) FROM accounts "
        "GROUP BY customer_id ORDER BY customer_id",
        connection="bank",
    )
    assert (
        result.rows == ((2, 10),) and result.suppressed_groups == 5 and result.truncated
    )
    limited = gateway.run(
        USER,
        "SELECT customer_id, SUM(balance) FROM accounts "
        "GROUP BY customer_id ORDER BY customer_id LIMIT 1",
        connection="bank",
    )
    assert limited.rows == result.rows and not limited.truncated
    for sql in (
        "SELECT AVG(a.balance) FROM accounts a JOIN customers c ON c.customer_id=a.customer_id",
        "SELECT SUM(balance) FROM accounts WHERE customer_id=2",
    ):
        assert gateway.run(USER, sql, connection="bank").rows == ()
    with pytest.raises(QueryDenied):
        gateway.run(
            USER,
            "SELECT SUM(balance) FROM accounts WHERE customer_id IN (1,2)",
            connection="bank",
        )


def test_failures(gateway: build_gateway, monkeypatch: pytest.MonkeyPatch) -> None:
    # 51, 52, 55, 56
    sql = "SELECT city FROM customers"
    with pytest.raises(QueryDenied) as failure:
        gateway.run(USER.model_copy(update={"role": "absent"}), sql, connection="bank")
    assert failure.value.reason == D.PERMISSION
    for reason in (D.ENGINE_ERROR, D.TIMEOUT):

        def broken(
            *args: object, failure_reason: D = reason, **kwargs: object
        ) -> RawResult:
            raise QueryDenied(failure_reason, "marker")

        monkeypatch.setattr(gateway.adapters["bank"], "execute", broken)
        with pytest.raises(QueryDenied) as failure:
            gateway.run(USER, sql, connection="bank")
        assert failure.value.reason == reason and "marker" not in str(failure.value)
    monkeypatch.undo()

    def unavailable(draft: AuditDraft) -> AuditEvent:
        raise AuditWriteError()

    monkeypatch.setattr(gateway.audit, "append", unavailable)
    with pytest.raises(QueryDenied) as failure:
        gateway.run(USER, sql, connection="bank")
    assert failure.value.reason == D.AUDIT_UNAVAILABLE
