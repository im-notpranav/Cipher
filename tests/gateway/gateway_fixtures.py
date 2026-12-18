"""Shared data, fakes and helpers for the gateway spec (tests/gateway).

These tests ARE the gateway's specification. Claude Code owns them; the implementation in
cipher/gateway must pass them unchanged. Never weaken or skip one: if a test is wrong, write it up in
docs/handoff.md.

Everything here is an in-memory fake of a contract, with synthetic data only.

Construction API the implementation must provide:

    from cipher.gateway import build_gateway
    gateway = build_gateway(
        adapters={"bank": adapter},            # connection id -> DatabaseAdapter
        classifications={...},                 # "table.column" -> ClassificationRecord
        policies={...},                        # role -> RolePolicy
        audit=sink,                            # AuditSink
        hmac_key=b"...",                       # secret for HASH tokens
        scrubber=scrubber,                     # TextScrubber for SCRUB columns
    )
    gateway.run(principal, sql, connection="bank")                      # -> MaskingResult
    gateway.run(admin, sql, connection="bank", as_role="auditor")       # role comparison
"""

from __future__ import annotations

import re
import sqlite3
import uuid
from typing import Any

from cipher.contracts import (
    GENESIS_HASH,
    AuditDraft,
    AuditEvent,
    AuditWriteError,
    Cell,
    ChainReport,
    ClassificationRecord,
    ColumnInfo,
    ColumnRef,
    Decision,
    Engine,
    MaskAction,
    MaskRule,
    Permission,
    PiiType,
    Principal,
    RawResult,
    ReviewStatus,
    RolePolicy,
    SchemaInfo,
    Sensitivity,
    TableInfo,
    chain_hash,
    verify_events,
)

CONNECTION = "bank"
HMAC_KEY = b"test-hmac-key-not-a-secret"

# ── synthetic source data ────────────────────────────────────────────────────

SEGMENTS = (
    ["RETAIL"] * 6 + ["PREMIUM"] * 5 + ["NRI"]
)  # RETAIL 6, PREMIUM 5, NRI 1 (below k=5)
NAMES = [
    "Suhani Sant",
    "Yutika Suri",
    "Devansh Bhatt",
    "Ira Kapoor",
    "Kabir Chaudhry",
    "Anaya Pillai",
    "Rohan Mehta",
    "Tara Iyer",
    "Ira Kapoor",
    "Vivaan Rao",
    "Meher Gill",
    "Zoya Qadri",
]
CUSTOMERS = [
    {
        "customer_id": i + 1,
        "full_name": NAMES[i],
        "mobile": f"98{(i * 7919 + 1234567) % 100000000:08d}",
        "dob": f"19{70 + i}-0{1 + i % 9}-1{i % 9}",
        "city": ["Mumbai", "Pune", "Delhi"][i % 3],
        "segment": SEGMENTS[i],
    }
    for i in range(12)
]
KYC = [
    {
        "customer_id": c["customer_id"],
        "pan": f"{'ABCDEFGHJK'[i % 10]}{'PQRSTUVWYZ'[i % 10]}MPK{1000 + i * 37:04d}{'LMNOPQRSTUVW'[i]}",
        "field_04": f"{(i * 104729 + 234567890123) % 10**12:012d}",
    }
    for i, c in enumerate(CUSTOMERS)
]
ACCOUNTS = [
    {
        "account_id": 5000 + c["customer_id"],
        "customer_id": c["customer_id"],
        "balance": 10_000 * c["customer_id"] + 250,
    }
    for c in CUSTOMERS
]
TICKETS = [
    {
        "ticket_id": 900 + c["customer_id"],
        "customer_id": c["customer_id"],
        "description": f"Customer called from {c['mobile']} about PAN {k['pan']} update.",
        "status": "OPEN" if c["customer_id"] % 2 else "CLOSED",
    }
    for c, k in zip(CUSTOMERS, KYC, strict=True)
]

TABLES: dict[str, list[dict[str, Any]]] = {
    "customers": CUSTOMERS,
    "kyc": KYC,
    "accounts": ACCOUNTS,
    "support_tickets": TICKETS,
}
TYPES = {
    "customer_id": "INTEGER",
    "account_id": "INTEGER",
    "ticket_id": "INTEGER",
    "balance": "NUMERIC(14,2)",
}

RAW_PANS = [k["pan"] for k in KYC]
RAW_MOBILES = [c["mobile"] for c in CUSTOMERS]
RAW_AADHAAR = [k["field_04"] for k in KYC]
RAW_DOBS = [c["dob"] for c in CUSTOMERS]


def _connect() -> sqlite3.Connection:
    con = sqlite3.connect(":memory:", check_same_thread=False)
    for table, rows in TABLES.items():
        cols = list(rows[0])
        con.execute(
            f"CREATE TABLE {table} ({', '.join(f'{c} {TYPES.get(c, "TEXT")}' for c in cols)})"
        )
        con.executemany(
            f"INSERT INTO {table} VALUES ({', '.join('?' for _ in cols)})",
            [tuple(r.values()) for r in rows],
        )
    con.commit()
    return con


class FakeAdapter:
    """DatabaseAdapter over an in-memory SQLite copy. Records every SQL string it is given."""

    engine = Engine.SQLITE
    connection = CONNECTION

    def __init__(self, *, fail_with: Exception | None = None) -> None:
        self._con = _connect()
        self.fail_with = fail_with
        self.executed: list[tuple[str, int]] = []

    def introspect(self) -> SchemaInfo:
        tables = tuple(
            TableInfo(
                name=name,
                columns=tuple(
                    ColumnInfo(name=c, data_type=TYPES.get(c, "TEXT")) for c in rows[0]
                ),
                row_count=len(rows),
            )
            for name, rows in TABLES.items()
        )
        return SchemaInfo(engine=self.engine, connection=self.connection, tables=tables)

    def sample(self, table: str, column: str, limit: int = 200) -> list[Cell]:
        raise AssertionError("the gateway must not sample")

    def execute(self, sql: str, *, max_rows: int, timeout_s: float = 10.0) -> RawResult:
        self.executed.append((sql, max_rows))
        if self.fail_with is not None:
            raise self.fail_with
        cur = self._con.execute(sql)
        rows = cur.fetchmany(max_rows + 1)
        return RawResult(
            columns=tuple(d[0] for d in cur.description),
            rows=tuple(tuple(r) for r in rows[:max_rows]),
            truncated=len(rows) > max_rows,
        )

    def fingerprint(self, table: str):  # pragma: no cover - not used by the gateway
        raise AssertionError("the gateway must not fingerprint")

    def close(self) -> None:
        self._con.close()


class FakeScrubber:
    """TextScrubber stand-in: phones and PANs become tokens."""

    def scrub(self, text: str) -> str:
        text = re.sub(r"\b[6-9]\d{9}\b", "[PHONE]", text)
        return re.sub(r"\b[A-Z]{5}\d{4}[A-Z]\b", "[PAN]", text)


class MemorySink:
    """AuditSink that chains events in memory."""

    def __init__(self) -> None:
        self.events: list[AuditEvent] = []

    def append(self, draft: AuditDraft) -> AuditEvent:
        seq = len(self.events) + 1
        prev = self.events[-1].hash if self.events else GENESIS_HASH
        event_id = uuid.uuid4().hex
        event = AuditEvent(
            **draft.model_dump(),
            seq=seq,
            event_id=event_id,
            prev_hash=prev,
            hash=chain_hash(prev, seq, event_id, draft),
        )
        self.events.append(event)
        return event

    def verify(self) -> ChainReport:
        return verify_events(self.events)

    def list(
        self, *, limit: int = 100, before_seq=None, decision=None, actor_id=None
    ) -> list[AuditEvent]:
        return list(reversed(self.events))[:limit]


class BrokenSink(MemorySink):
    def append(self, draft: AuditDraft) -> AuditEvent:
        raise AuditWriteError("disk full")


# ── classification ───────────────────────────────────────────────────────────

PII = frozenset({Sensitivity.PII_HIGH})
FIN = frozenset({Sensitivity.FINANCIAL_CONFIDENTIAL})


def _rec(
    key: str,
    pii_type: PiiType | None,
    labels: frozenset[Sensitivity] = frozenset(),
    status: ReviewStatus = ReviewStatus.AUTO,
) -> ClassificationRecord:
    table, column = key.split(".")
    return ClassificationRecord(
        column=ColumnRef(table=table, column=column),
        data_type="TEXT",
        labels=labels,
        pii_type=pii_type,
        confidence=0.95,
        status=status,
        classifier_version="test",
    )


CLASSIFICATIONS: dict[str, ClassificationRecord] = {
    r.column.key: r
    for r in [
        _rec("customers.customer_id", PiiType.CUSTOMER_REF),
        _rec("customers.full_name", PiiType.PERSON_NAME, PII),
        _rec("customers.mobile", PiiType.PHONE, PII),
        _rec("customers.dob", PiiType.DOB, PII),
        _rec("customers.city", None),
        _rec("customers.segment", None),
        _rec("kyc.customer_id", PiiType.CUSTOMER_REF),
        _rec("kyc.pan", PiiType.PAN, PII),
        _rec(
            "kyc.field_04", PiiType.AADHAAR, PII, ReviewStatus.NEEDS_REVIEW
        ),  # cryptic name: pending
        _rec("accounts.account_id", None),
        _rec("accounts.customer_id", PiiType.CUSTOMER_REF),
        _rec("accounts.balance", PiiType.BALANCE, FIN),
        _rec("support_tickets.ticket_id", None),
        _rec("support_tickets.customer_id", PiiType.CUSTOMER_REF),
        _rec("support_tickets.description", PiiType.FREE_TEXT, PII),
        # support_tickets.status is deliberately never classified.
    ]
}

# ── policies ─────────────────────────────────────────────────────────────────

R = MaskRule
REDACT = R(action=MaskAction.REDACT)
FULL = R(action=MaskAction.FULL)

POLICIES: dict[str, RolePolicy] = {
    "support": RolePolicy(
        role="support",
        display_name="Customer support",
        version=4,
        permissions=frozenset({Permission.QUERY_DATA}),
        allowed_tables=frozenset({"customers", "kyc", "accounts", "support_tickets"}),
        column_rules={"customers.dob": R(action=MaskAction.DENY)},
        pii_type_rules={
            PiiType.PERSON_NAME: FULL,
            PiiType.PHONE: R(action=MaskAction.PARTIAL, show_last=4),
            PiiType.FREE_TEXT: R(action=MaskAction.SCRUB),
            PiiType.CUSTOMER_REF: FULL,
        },
        sensitivity_rules={
            Sensitivity.PII_HIGH: REDACT,
            Sensitivity.FINANCIAL_CONFIDENTIAL: REDACT,
        },
    ),
    "analyst": RolePolicy(
        role="analyst",
        display_name="Analyst",
        version=3,
        permissions=frozenset({Permission.QUERY_DATA}),
        allowed_tables=frozenset({"customers", "accounts"}),
        pii_type_rules={
            PiiType.PERSON_NAME: R(action=MaskAction.HASH),
            PiiType.CUSTOMER_REF: FULL,
        },
        sensitivity_rules={
            Sensitivity.PII_HIGH: REDACT,
            Sensitivity.FINANCIAL_CONFIDENTIAL: R(
                action=MaskAction.AGGREGATE_ONLY, min_group=5
            ),
        },
    ),
    "auditor": RolePolicy(
        role="auditor",
        display_name="Auditor",
        version=2,
        permissions=frozenset({Permission.QUERY_DATA, Permission.VIEW_AUDIT}),
        allowed_tables=frozenset({"customers", "kyc", "accounts"}),
        column_rules={"accounts.balance": FULL, "kyc.field_04": REDACT},
        pii_type_rules={
            PiiType.PERSON_NAME: R(action=MaskAction.PARTIAL, show_first=2),
            PiiType.PAN: R(action=MaskAction.PARTIAL, show_first=3, show_last=1),
            PiiType.PHONE: REDACT,
            PiiType.CUSTOMER_REF: FULL,
        },
        sensitivity_rules={
            Sensitivity.PII_HIGH: REDACT,
            Sensitivity.FINANCIAL_CONFIDENTIAL: REDACT,
        },
    ),
    "security_admin": RolePolicy(
        role="security_admin",
        display_name="Security admin",
        version=5,
        permissions=frozenset(
            {Permission.COMPARE_ROLES, Permission.VIEW_AUDIT, Permission.EDIT_POLICIES}
        ),
    ),
}

PRINCIPALS = {
    role: Principal(user_id=f"u-{role}", display_name=f"Test {role}", role=role)
    for role in POLICIES
}


# ── construction ─────────────────────────────────────────────────────────────────


def make_gateway(
    *,
    adapter: FakeAdapter | None = None,
    audit: MemorySink | None = None,
    policies: dict[str, RolePolicy] | None = None,
    hmac_key: bytes = HMAC_KEY,
):
    from cipher.gateway import build_gateway

    return build_gateway(
        adapters={CONNECTION: adapter or FakeAdapter()},
        classifications=CLASSIFICATIONS,
        policies=policies or POLICIES,
        audit=audit or MemorySink(),
        hmac_key=hmac_key,
        scrubber=FakeScrubber(),
    )


def cells(result) -> list[str]:
    return [str(v) for row in result.rows for v in row]


def column(result, name: str) -> list[Cell]:
    idx = [c.name for c in result.columns].index(name)
    return [row[idx] for row in result.rows]


def assert_no_raw(result, raw_values: list[str]) -> None:
    """No raw value the policy hides appears anywhere in the result."""
    flat = " ".join(cells(result))
    for raw in raw_values:
        assert raw not in flat, "raw value leaked into the result"


def decision_of(sink: MemorySink) -> Decision:
    return sink.events[-1].decision
