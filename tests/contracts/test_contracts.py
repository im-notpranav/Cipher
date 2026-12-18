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


def rec(
    table: str, column: str, *, labels=(), pii=None, status=ReviewStatus.AUTO
) -> ClassificationRecord:
    return ClassificationRecord(
        column=ColumnRef(table=table, column=column),
        data_type="TEXT",
        labels=frozenset(labels),
        pii_type=pii,
        confidence=0.9,
        status=status,
        classifier_version="test",
    )


PARTIAL_LAST4 = MaskRule(action=MaskAction.PARTIAL, show_last=4)
REDACT = MaskRule(action=MaskAction.REDACT)
HASH = MaskRule(action=MaskAction.HASH)

SUPPORT = RolePolicy(
    role="support",
    display_name="Customer support",
    version=1,
    permissions=frozenset({Permission.QUERY_DATA}),
    allowed_tables=frozenset({"customers", "kyc"}),
    column_rules={"customers.email": REDACT},
    pii_type_rules={PiiType.PHONE: PARTIAL_LAST4, PiiType.PERSON_NAME: FULL},
    sensitivity_rules={
        Sensitivity.PII_HIGH: REDACT,
        Sensitivity.FINANCIAL_CONFIDENTIAL: HASH,
    },
)


# ── policy ────────────────────────────────────────────────────────────────────


class TestPolicyResolution:
    def test_closed_fallback_and_keys(self) -> None:
        for kwargs in (
            {"unreviewed_rule": FULL},
            {"allowed_tables": ["T", "t"]},
            {"column_rules": {"T.x": FULL, "t.X": DENY}},
        ):
            with pytest.raises(ValueError):
                RolePolicy(**(SUPPORT.model_dump() | kwargs))
        p = RolePolicy(
            **(
                SUPPORT.model_dump()
                | {"allowed_tables": ["T"], "column_rules": {"T.X": FULL}}
            )
        )
        assert p.table_allowed("t") and p.resolve("t.x", None) == FULL
        with pytest.raises(ValueError):
            p.resolve("t.x", rec("other", "x"))
        for column in ("x ", "x.y"):
            with pytest.raises(ValueError):
                ColumnRef(table="t", column=column)

    def test_rule_intersections(self) -> None:
        pii, fin = Sensitivity.PII_HIGH, Sensitivity.FINANCIAL_CONFIDENTIAL

        def resolve(a: MaskRule, b: MaskRule) -> MaskRule:
            policy = SUPPORT.model_copy(update={"sensitivity_rules": {pii: a, fin: b}})
            return policy.resolve("t.x", rec("t", "x", labels=[pii, fin]))

        small = MaskRule(action=MaskAction.AGGREGATE_ONLY)
        large = MaskRule(action=MaskAction.AGGREGATE_ONLY, min_group=9)
        assert resolve(small, large) == resolve(large, small) == large
        first = MaskRule(action=MaskAction.PARTIAL, show_first=3)
        both = MaskRule(action=MaskAction.PARTIAL, show_first=1, show_last=2)
        assert resolve(first, PARTIAL_LAST4) == REDACT
        assert resolve(first, both) == resolve(both, first)
        assert (resolve(first, both).show_first, resolve(first, both).show_last) == (
            1,
            0,
        )

        merged = resolve(first, MaskRule(action=MaskAction.PARTIAL, show_first=1))
        assert merged.show_first == 1 and merged.full_mask_through == 3
        assert resolve(first, both).full_mask_through == 3

    def test_reject_case_collisions(self) -> None:
        from cipher.contracts import SchemaInfo, TableInfo

        cols = tuple(ColumnInfo(name=k, data_type="text") for k in ("PAN", "pan"))
        with pytest.raises(ValueError):
            SchemaInfo(
                engine=Engine.POSTGRES,
                connection="pg",
                tables=(TableInfo(name="t", columns=cols),),
            )

    def test_result_metadata(self) -> None:
        from cipher.contracts import (
            DenyReason,
            MaskingResult,
            QueryDenied,
            ResultColumn,
        )

        col = ResultColumn(name="x", source=None, action=MaskAction.PARTIAL)
        assert col.show_first is col.show_last is None
        result = MaskingResult(
            query_id="q",
            engine=Engine.SQLITE,
            connection="c",
            role="r",
            policy_version=1,
            columns=(col,),
            rows=(),
            row_count=0,
        )
        assert result.audit_seq is result.audit_hash is result.rewritten_sql is None
        enriched = result.model_copy(
            update={
                "audit_seq": 9,
                "audit_hash": "abc",
                "rewritten_sql": 'SELECT "x" FROM (SELECT "x" FROM "t") AS "t"',
                "columns": (col.model_copy(update={"show_first": 2, "show_last": 1}),),
            }
        )
        assert MaskingResult.model_validate_json(enriched.model_dump_json()) == enriched
        assert QueryDenied(DenyReason.PERMISSION, "Denied", audit_seq=9).audit_seq == 9

    def test_raw_result_is_private(self) -> None:
        from cipher.contracts import RawResult

        with pytest.raises(TypeError) as failure:
            RawResult(columns=("x",), rows=(({"secret": "marker"},),))
        assert "marker" not in str(failure.value) and failure.value.__context__ is None
        raw = RawResult(columns=("x",), rows=(("secret",),))
        assert "secret" not in str(raw) + repr(raw)
        assert "secret" not in repr(list(raw.__rich_repr__()))
        with pytest.raises(TypeError):
            dict(raw)
        for dump in (raw.model_dump, raw.model_dump_json):
            with pytest.raises(ValueError):
                dump()

    def test_column_rule_beats_everything(self):
        assert (
            SUPPORT.resolve(
                "customers.email",
                rec(
                    "customers",
                    "email",
                    labels=[Sensitivity.PII_HIGH],
                    pii=PiiType.EMAIL,
                ),
            )
            == REDACT
        )

    def test_unclassified_and_needs_review_fail_closed(self):
        assert SUPPORT.resolve("customers.mystery", None) == DENY
        r = rec(
            "kyc",
            "field_04",
            labels=[Sensitivity.PII_HIGH],
            status=ReviewStatus.NEEDS_REVIEW,
        )
        assert SUPPORT.resolve("kyc.field_04", r) == DENY

    def test_pii_type_rule(self):
        r = rec("customers", "mobile", labels=[Sensitivity.PII_HIGH], pii=PiiType.PHONE)
        assert SUPPORT.resolve("customers.mobile", r) == PARTIAL_LAST4

    def test_both_labels_most_restrictive_wins(self):
        r = rec(
            "accounts",
            "account_number",
            labels=[Sensitivity.PII_HIGH, Sensitivity.FINANCIAL_CONFIDENTIAL],
            pii=PiiType.ACCOUNT_NUMBER,
        )
        assert (
            SUPPORT.resolve("accounts.account_number", r).action is MaskAction.REDACT
        )  # REDACT > HASH

    def test_label_without_rule_is_denied(self):
        p = SUPPORT.model_copy(update={"sensitivity_rules": {}})
        r = rec(
            "accounts",
            "balance",
            labels=[Sensitivity.FINANCIAL_CONFIDENTIAL],
            pii=PiiType.BALANCE,
        )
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
    @pytest.mark.parametrize("dialect", ["sqlite", "postgres"])
    def test_closed_default(
        self, dialect: str, caplog: pytest.LogCaptureFixture
    ) -> None:
        out = normalise_query("SELECT secret FROM customers", dialect)
        assert "_id1" in out and "secret" not in out and "customers" not in out
        for sql in (
            "SELECT secret(1)",
            "EXEC secret",
            "SELECT :secret",
            "SELECT 'secret",
        ):
            assert "secret" not in normalise_query(sql, dialect).lower()
        assert "secret" not in caplog.text

    def test_literals_and_comments_removed(self):
        sql = "SELECT name FROM customers WHERE pan = 'ABCDE1234F' AND mobile LIKE '9000%' /* 9000012345 */"
        out = normalise_query(sql, "sqlite", known_identifiers={"customers"})
        assert "ABCDE1234F" not in out and "9000" not in out
        assert "?" in out and "customers" in out

    def test_boolean_and_aggregate_fingerprints(self) -> None:
        for dialect in ("sqlite", "postgres"):
            assert "EXISTS" in normalise_query(
                "SELECT EXISTS(SELECT x FROM t)", dialect
            )
            assert "||" in normalise_query("SELECT x || y FROM t", dialect)
            assert normalise_query("SELECT TRUE, FALSE", dialect) == "SELECT ? , ?"
            for fn in ("SUM", "AVG"):
                assert fn in normalise_query(f"SELECT {fn}(x) FROM t", dialect)
            assert "SUM" not in normalise_query("SELECT sum FROM t", dialect)

    def test_numbers_removed(self):
        out = normalise_query(
            "SELECT * FROM accounts WHERE balance > 245000 LIMIT 10", "postgres"
        )
        assert "245000" not in out

    def test_unknown_identifiers_renamed(self):
        out = normalise_query(
            'SELECT pan AS "ABCDE1234F" FROM kyc',
            "sqlite",
            known_identifiers={"pan", "kyc"},
        )
        assert "ABCDE1234F" not in out and "_id1" in out

    def test_unparseable_never_echoes_input(self):
        assert (
            normalise_query("SELECT FROM WHERE 'ABCDE1234F' ((", "sqlite")
            == UNPARSEABLE
        )

    def test_multiple_statements_kept_visible(self):
        out = normalise_query("SELECT 1; DROP TABLE customers", "sqlite")
        assert "DROP" in out.upper()


def make_chain(n: int) -> list[AuditEvent]:
    events, prev = [], GENESIS_HASH
    for i in range(1, n + 1):
        draft = AuditDraft(
            at=datetime(2026, 12, 17, 10, 0, i, 123456, tzinfo=UTC),
            actor_id="u1",
            role="support",
            action=AuditAction.QUERY,
            decision=Decision.MASKED,
            engine=Engine.SQLITE,
            query_fingerprint="SELECT name FROM customers WHERE pan = ?",
            tables=("customers",),
        )
        h = chain_hash(prev, i, f"ev{i}", draft)
        events.append(
            AuditEvent(
                **draft.model_dump(), seq=i, event_id=f"ev{i}", prev_hash=prev, hash=h
            )
        )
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
            AuditDraft(
                at=datetime(2026, 12, 17),
                actor_id="u",
                role="r",
                action=AuditAction.QUERY,
                decision=Decision.DENIED,
            )


# ── integrity ─────────────────────────────────────────────────────────────────

COLS_SQLITE = [
    ColumnInfo(name="id", data_type="INTEGER"),
    ColumnInfo(name="balance", data_type="NUMERIC(14,2)"),
    ColumnInfo(name="opened", data_type="DATE"),
    ColumnInfo(name="name", data_type="TEXT"),
]
COLS_PG = [
    ColumnInfo(name="id", data_type="integer"),
    ColumnInfo(name="balance", data_type="numeric(14,2)"),
    ColumnInfo(name="opened", data_type="date"),
    ColumnInfo(name="name", data_type="character varying(80)"),
]


class TestIntegrity:
    def test_order_independent(self):
        rows = [(1, 10.5, "2024-01-01", "a"), (2, 20.0, "2024-01-02", "b")]
        assert fingerprint_rows("t", COLS_SQLITE, rows) == fingerprint_rows(
            "t", COLS_SQLITE, list(reversed(rows))
        )

    def test_same_data_same_fingerprint_across_engines(self):
        from datetime import date

        sqlite_rows = [
            (1, 245000, "2024-01-01", "Rahul"),
            (2, 10.5, "2024-01-02", None),
        ]
        pg_rows = [
            (1, Decimal("245000.00"), date(2024, 1, 1), "Rahul"),
            (2, Decimal("10.50"), date(2024, 1, 2), None),
        ]
        a = fingerprint_rows("t", COLS_SQLITE, sqlite_rows)
        b = fingerprint_rows("t", COLS_PG, pg_rows)
        assert a.content_hash == b.content_hash and a.schema_hash == b.schema_hash

    def test_any_change_detected(self):
        def snap(rows: list[tuple[object, ...]]) -> IntegritySnapshot:
            return IntegritySnapshot(
                engine=Engine.SQLITE,
                connection="c",
                taken_at=datetime.now(UTC),
                tables=(fingerprint_rows("t", COLS_SQLITE, rows),),
            )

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


def test_ssn_type_is_personal_and_versioned():
    """Contract 1.2.0 adds PiiType.SSN for the NRI customers in the organisers' dataset."""
    from cipher.contracts import CONTRACT_VERSION

    assert CONTRACT_VERSION == "1.2.0"
    assert PiiType("SSN") is PiiType.SSN
    support = SUPPORT.model_copy(
        update={"allowed_tables": frozenset({"international_customers"})}
    )
    r = rec(
        "international_customers", "ssn", labels=[Sensitivity.PII_HIGH], pii=PiiType.SSN
    )
    assert support.resolve("international_customers.ssn", r) == REDACT


# ── dataset stand-in ──────────────────────────────────────────────────────────

DB = ROOT / "data" / "bank.sqlite"


@pytest.mark.skipif(not DB.exists(), reason="run data/generate.py first")
class TestDatasetStandIn:
    def schema(self) -> dict[str, list[str]]:
        con = sqlite3.connect(f"file:{DB.as_posix()}?mode=ro", uri=True)
        try:
            tables = [
                r[0]
                for r in con.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            ]
            return {
                t: [r[1] for r in con.execute(f'PRAGMA table_info("{t}")')]
                for t in tables
            }
        finally:
            con.close()

    def test_nine_tables_and_100k_transactions(self):
        schema = self.schema()
        assert len(schema) == 9
        con = sqlite3.connect(f"file:{DB.as_posix()}?mode=ro", uri=True)
        assert con.execute("SELECT COUNT(*) FROM transactions").fetchone()[0] == 100_000
        con.close()

    def test_ground_truth_covers_every_column_exactly_once(self):
        with open(
            ROOT / "tests" / "ground_truth.csv", newline="", encoding="utf-8"
        ) as f:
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
