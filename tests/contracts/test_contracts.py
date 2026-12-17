"""Phase-0 gate: the frozen contracts behave as documented."""

from __future__ import annotations

import csv
import sqlite3
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import pytest

from cipher.contracts import (
    DENY,
    FULL,
    GENESIS_HASH,
    UNPARSEABLE,
    AuditAction,
    AuditDraft,
    AuditEvent,
    ClassificationRecord,
    ColumnInfo,
    ColumnRef,
    Decision,
    Engine,
    IntegritySnapshot,
    MaskAction,
    MaskRule,
    Permission,
    PiiType,
    ReviewStatus,
    RolePolicy,
    Sensitivity,
    canonical_value,
    chain_hash,
    compare,
    fingerprint_rows,
    normalise_query,
    type_family,
    verify_events,
)

ROOT = Path(__file__).resolve().parents[2]


def rec(table: str, column: str, *, labels=(), pii=None, status=ReviewStatus.AUTO) -> ClassificationRecord:
    return ClassificationRecord(
        column=ColumnRef(table=table, column=column), data_type="TEXT", labels=frozenset(labels),
        pii_type=pii, confidence=0.9, status=status, classifier_version="test",
    )


PARTIAL_LAST4 = MaskRule(action=MaskAction.PARTIAL, show_last=4)
REDACT = MaskRule(action=MaskAction.REDACT)
HASH = MaskRule(action=MaskAction.HASH)

SUPPORT = RolePolicy(
    role="support", display_name="Customer support", version=1,
    permissions=frozenset({Permission.QUERY_DATA}),
    allowed_tables=frozenset({"customers", "kyc"}),
    column_rules={"customers.email": REDACT},
    pii_type_rules={PiiType.PHONE: PARTIAL_LAST4, PiiType.PERSON_NAME: FULL},
    sensitivity_rules={Sensitivity.PII_HIGH: REDACT, Sensitivity.FINANCIAL_CONFIDENTIAL: HASH},
)


# ── policy ────────────────────────────────────────────────────────────────────


class TestPolicyResolution:
    def test_column_rule_beats_everything(self):
        assert SUPPORT.resolve("customers.email", rec("customers", "email", labels=[Sensitivity.PII_HIGH], pii=PiiType.EMAIL)) == REDACT

    def test_unclassified_and_needs_review_fail_closed(self):
        assert SUPPORT.resolve("customers.mystery", None) == DENY
        r = rec("kyc", "field_04", labels=[Sensitivity.PII_HIGH], status=ReviewStatus.NEEDS_REVIEW)
        assert SUPPORT.resolve("kyc.field_04", r) == DENY

    def test_pii_type_rule(self):
        r = rec("customers", "mobile", labels=[Sensitivity.PII_HIGH], pii=PiiType.PHONE)
        assert SUPPORT.resolve("customers.mobile", r) == PARTIAL_LAST4

    def test_both_labels_most_restrictive_wins(self):
        r = rec("accounts", "account_number", labels=[Sensitivity.PII_HIGH, Sensitivity.FINANCIAL_CONFIDENTIAL],
                pii=PiiType.ACCOUNT_NUMBER)
        assert SUPPORT.resolve("accounts.account_number", r).action is MaskAction.REDACT  # REDACT > HASH

    def test_label_without_rule_is_denied(self):
        p = SUPPORT.model_copy(update={"sensitivity_rules": {}})
        r = rec("accounts", "balance", labels=[Sensitivity.FINANCIAL_CONFIDENTIAL], pii=PiiType.BALANCE)
        assert p.resolve("accounts.balance", r) == DENY

    def test_unlabelled_column_uses_unlabelled_rule(self):
        assert SUPPORT.resolve("customers.city", rec("customers", "city")) == FULL

    def test_tables_are_deny_by_default(self):
        assert SUPPORT.table_allowed("CUSTOMERS")
        assert not SUPPORT.table_allowed("accounts")

    def test_mask_rule_validation(self):
        with pytest.raises(ValueError):
            MaskRule(action=MaskAction.PARTIAL)
        with pytest.raises(ValueError):
            MaskRule(action=MaskAction.REDACT, show_last=4)


# ── audit ─────────────────────────────────────────────────────────────────────


class TestNormaliseQuery:
    def test_literals_and_comments_removed(self):
        sql = "SELECT name FROM customers WHERE pan = 'ABCDE1234F' AND mobile LIKE '9000%' /* 9000012345 */"
        out = normalise_query(sql, "sqlite")
        assert "ABCDE1234F" not in out and "9000" not in out
        assert "?" in out and "customers" in out

    def test_numbers_removed(self):
        out = normalise_query("SELECT * FROM accounts WHERE balance > 245000 LIMIT 10", "postgres")
        assert "245000" not in out

    def test_unknown_identifiers_renamed(self):
        out = normalise_query('SELECT pan AS "ABCDE1234F" FROM kyc', "sqlite", known_identifiers={"pan", "kyc"})
        assert "ABCDE1234F" not in out and "_id1" in out

    def test_unparseable_never_echoes_input(self):
        assert normalise_query("SELECT FROM WHERE 'ABCDE1234F' ((", "sqlite") == UNPARSEABLE

    def test_multiple_statements_kept_visible(self):
        out = normalise_query("SELECT 1; DROP TABLE customers", "sqlite")
        assert "DROP" in out.upper()


def make_chain(n: int) -> list[AuditEvent]:
    events, prev = [], GENESIS_HASH
    for i in range(1, n + 1):
        draft = AuditDraft(at=datetime(2026, 12, 17, 10, 0, i, 123456, tzinfo=UTC), actor_id="u1", role="support",
                           action=AuditAction.QUERY, decision=Decision.MASKED, engine=Engine.SQLITE,
                           query_fingerprint="SELECT name FROM customers WHERE pan = ?", tables=("customers",))
        h = chain_hash(prev, i, f"ev{i}", draft)
        events.append(AuditEvent(**draft.model_dump(), seq=i, event_id=f"ev{i}", prev_hash=prev, hash=h))
        prev = h
    return events


class TestAuditChain:
    def test_valid_chain_verifies(self):
        report = verify_events(make_chain(5))
        assert report.ok and report.checked == 5

    def test_tampering_is_detected(self):
        events = make_chain(5)
        events[2] = events[2].model_copy(update={"decision": Decision.ALLOWED})
        report = verify_events(events)
        assert not report.ok and report.first_bad_seq == 3

    def test_deletion_is_detected(self):
        events = make_chain(5)
        del events[1]
        assert not verify_events(events).ok

    def test_naive_timestamps_rejected(self):
        with pytest.raises(ValueError):
            AuditDraft(at=datetime(2026, 12, 17), actor_id="u", role="r", action=AuditAction.QUERY,
                       decision=Decision.DENIED)


# ── integrity ─────────────────────────────────────────────────────────────────

COLS_SQLITE = [ColumnInfo(name="id", data_type="INTEGER"), ColumnInfo(name="balance", data_type="NUMERIC(14,2)"),
               ColumnInfo(name="opened", data_type="DATE"), ColumnInfo(name="name", data_type="TEXT")]
COLS_PG = [ColumnInfo(name="id", data_type="integer"), ColumnInfo(name="balance", data_type="numeric(14,2)"),
           ColumnInfo(name="opened", data_type="date"), ColumnInfo(name="name", data_type="character varying(80)")]


class TestIntegrity:
    def test_order_independent(self):
        rows = [(1, 10.5, "2024-01-01", "a"), (2, 20.0, "2024-01-02", "b")]
        assert fingerprint_rows("t", COLS_SQLITE, rows) == fingerprint_rows("t", COLS_SQLITE, list(reversed(rows)))

    def test_same_data_same_fingerprint_across_engines(self):
        from datetime import date
        sqlite_rows = [(1, 245000, "2024-01-01", "Rahul"), (2, 10.5, "2024-01-02", None)]
        pg_rows = [(1, Decimal("245000.00"), date(2024, 1, 1), "Rahul"), (2, Decimal("10.50"), date(2024, 1, 2), None)]
        a = fingerprint_rows("t", COLS_SQLITE, sqlite_rows)
        b = fingerprint_rows("t", COLS_PG, pg_rows)
        assert a.content_hash == b.content_hash and a.schema_hash == b.schema_hash

    def test_any_change_detected(self):
        snap = lambda rows: IntegritySnapshot(engine=Engine.SQLITE, connection="c", taken_at=datetime.now(UTC),
                                               tables=(fingerprint_rows("t", COLS_SQLITE, rows),))
        before = snap([(1, 10.0, "2024-01-01", "a")])
        assert compare(before, snap([(1, 10.0, "2024-01-01", "a")])) == []
        kinds = {d.kind for d in compare(before, snap([(1, 10.01, "2024-01-01", "a")]))}
        assert kinds == {"content"}

    def test_canonical_values(self):
        assert canonical_value(True) == "1"
        assert canonical_value(Decimal("0.10")) == canonical_value(0.1) == "0.1"
        assert canonical_value(None) != canonical_value("None")
        assert type_family("VARCHAR(10)") == type_family("TEXT") == "TEXT"
        assert type_family("timestamp without time zone") == "TIMESTAMP"


# ── dataset stand-in ──────────────────────────────────────────────────────────

DB = ROOT / "data" / "bank.sqlite"


@pytest.mark.skipif(not DB.exists(), reason="run data/generate.py first")
class TestDatasetStandIn:
    def schema(self) -> dict[str, list[str]]:
        con = sqlite3.connect(f"file:{DB.as_posix()}?mode=ro", uri=True)
        try:
            tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            return {t: [r[1] for r in con.execute(f'PRAGMA table_info("{t}")')] for t in tables}
        finally:
            con.close()

    def test_nine_tables_and_100k_transactions(self):
        schema = self.schema()
        assert len(schema) == 9
        con = sqlite3.connect(f"file:{DB.as_posix()}?mode=ro", uri=True)
        assert con.execute("SELECT COUNT(*) FROM transactions").fetchone()[0] == 100_000
        con.close()

    def test_ground_truth_covers_every_column_exactly_once(self):
        with open(ROOT / "tests" / "ground_truth.csv", newline="", encoding="utf-8") as f:
            truth = list(csv.DictReader(f))
        keys = [(r["table"], r["column"]) for r in truth]
        assert len(keys) == len(set(keys))
        actual = {(t, c) for t, cols in self.schema().items() for c in cols}
        assert set(keys) == actual
        for r in truth:
            for label in filter(None, r["labels"].split("|")):
                Sensitivity(label)
            if r["pii_type"]:
                PiiType(r["pii_type"])

    def test_source_file_is_read_only(self):
        con = sqlite3.connect(f"file:{DB.as_posix()}?mode=ro", uri=True)
        with pytest.raises(sqlite3.OperationalError):
            con.execute("DELETE FROM customers")
        con.close()
