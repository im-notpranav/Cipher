"""The gateway specification, as tests. See gateway_fixtures.py for the construction API and fixtures.

Mask formats (exact, so the API and the UI can rely on them):
  PARTIAL  keep show_first / show_last characters of str(value), replace every other character with
           mask_char, same length. If len <= show_first + show_last, every character is masked.
  REDACT   the constant REDACTED_TEXT ("REDACTED").
  HASH     "tok_" + hmac_sha256(hmac_key, str(value).encode()).hexdigest()[:16]
  SCRUB    scrubber.scrub(str(value))
Group size for AGGREGATE_ONLY is the number of source rows in the group (COUNT(*)).
"""

from __future__ import annotations

import hashlib
import hmac
import sqlite3

import pytest
import sqlglot
from gateway_fixtures import (
    CONNECTION,
    CUSTOMERS,
    HMAC_KEY,
    KYC,
    POLICIES,
    PRINCIPALS,
    RAW_AADHAAR,
    RAW_DOBS,
    RAW_MOBILES,
    RAW_PANS,
    BrokenSink,
    FakeAdapter,
    MemorySink,
    assert_no_raw,
    column,
    make_gateway,
)

from cipher.contracts import (
    REDACTED_TEXT,
    AuditAction,
    ColumnRef,
    Decision,
    DenyReason,
    MaskAction,
    Principal,
    QueryDenied,
    Sensitivity,
)


def denied(run, role: str, sql: str) -> QueryDenied:
    with pytest.raises(QueryDenied) as exc:
        run(role, sql)
    return exc.value


def token(value: object, key: bytes = HMAC_KEY) -> str:
    return "tok_" + hmac.new(key, str(value).encode(), hashlib.sha256).hexdigest()[:16]


# ── allow-list ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE customers SET mobile = '9000000000' WHERE customer_id = 1",
        "DELETE FROM customers",
        "INSERT INTO customers (customer_id) VALUES (99)",
        "DROP TABLE customers",
        "CREATE TABLE t (x INT)",
        "PRAGMA table_info(customers)",
        "ATTACH DATABASE 'x.db' AS x",
    ],
)
def test_only_select_is_allowed(run, adapter, sql):
    assert denied(run, "support", sql).reason in {
        DenyReason.NOT_SELECT,
        DenyReason.PARSE_ERROR,
    }
    assert adapter.executed == []


def test_multiple_statements_are_rejected(run, adapter):
    e = denied(run, "support", "SELECT city FROM customers; DROP TABLE customers")
    assert e.reason is DenyReason.MULTIPLE_STATEMENTS
    assert adapter.executed == []


def test_garbage_is_a_parse_error(run):
    assert (
        denied(run, "support", "SELEC city FRM customers").reason
        is DenyReason.PARSE_ERROR
    )


def test_table_outside_the_role_is_denied(run):
    assert (
        denied(run, "analyst", "SELECT pan FROM kyc").reason
        is DenyReason.TABLE_NOT_ALLOWED
    )


def test_unknown_and_system_tables_are_denied(run):
    either = {DenyReason.UNKNOWN_TABLE, DenyReason.TABLE_NOT_ALLOWED}
    assert denied(run, "support", "SELECT * FROM payroll").reason in either
    assert denied(run, "support", "SELECT name FROM sqlite_master").reason in either


def test_unknown_column_is_denied(run):
    assert (
        denied(run, "support", "SELECT nickname FROM customers").reason
        is DenyReason.UNKNOWN_COLUMN
    )


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT load_extension('x') FROM customers",
        "SELECT city FROM customers WHERE randomblob(8) IS NOT NULL",
    ],
)
def test_unapproved_functions_are_denied(run, sql):
    assert denied(run, "support", sql).reason is DenyReason.FUNCTION_NOT_ALLOWED


def test_role_without_query_permission_is_denied(run, adapter):
    assert (
        denied(run, "security_admin", "SELECT city FROM customers").reason
        is DenyReason.PERMISSION
    )
    assert adapter.executed == []


def test_unknown_role_is_denied(gw):
    ghost = Principal(user_id="u-x", display_name="X", role="nobody")
    with pytest.raises(QueryDenied) as exc:
        gw.run(ghost, "SELECT city FROM customers", connection=CONNECTION)
    assert exc.value.reason is DenyReason.PERMISSION


# ── masking per role ─────────────────────────────────────────────────────────

SQL_JOIN = """
SELECT c.full_name, c.mobile, k.pan, a.balance
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
ORDER BY c.customer_id
"""


def test_support_view(run, sink):
    r = run("support", SQL_JOIN)
    assert [c.action for c in r.columns] == [
        MaskAction.FULL,
        MaskAction.PARTIAL,
        MaskAction.REDACT,
        MaskAction.REDACT,
    ]
    assert column(r, "full_name") == [c["full_name"] for c in CUSTOMERS]
    assert column(r, "mobile") == ["XXXXXX" + c["mobile"][-4:] for c in CUSTOMERS]
    assert set(column(r, "pan")) == {REDACTED_TEXT}
    assert set(column(r, "balance")) == {REDACTED_TEXT}
    assert_no_raw(r, RAW_PANS + RAW_MOBILES)
    assert r.role == "support" and r.policy_version == 4 and r.row_count == 12
    assert sink.events[-1].decision is Decision.MASKED


def test_auditor_view(run):
    r = run("auditor", SQL_JOIN)
    assert column(r, "full_name") == [
        c["full_name"][:2] + "X" * (len(c["full_name"]) - 2) for c in CUSTOMERS
    ]
    assert column(r, "pan") == [k["pan"][:3] + "XXXXXX" + k["pan"][-1] for k in KYC]
    assert set(column(r, "mobile")) == {REDACTED_TEXT}
    assert [float(v) for v in column(r, "balance")] == [
        10_000 * c["customer_id"] + 250 for c in CUSTOMERS
    ]
    assert_no_raw(r, RAW_PANS + RAW_MOBILES)


def test_result_columns_carry_source_labels_and_action(run):
    r = run(
        "support",
        "SELECT k.pan AS id_no, c.city FROM kyc k JOIN customers c ON c.customer_id = k.customer_id",
    )
    pan, city = r.columns
    assert pan.name == "id_no" and pan.source == ColumnRef(table="kyc", column="pan")
    assert (
        pan.labels == frozenset({Sensitivity.PII_HIGH})
        and pan.action is MaskAction.REDACT
    )
    assert city.action is MaskAction.FULL and city.labels == frozenset()
    assert r.masked_column_count == 1


def test_unmasked_query_is_audited_as_allowed(run, sink):
    r = run("support", "SELECT city, segment FROM customers")
    assert r.masked_column_count == 0
    assert sink.events[-1].decision is Decision.ALLOWED


def test_expression_over_partial_column_never_shows_kept_prefix(run):
    # The auditor keeps the first 3 PAN characters; a 3-character slice is computed on the masked
    # value, so it is exactly those 3 characters and nothing more.
    r = run(
        "auditor", "SELECT substr(pan, 1, 4) AS short FROM kyc ORDER BY customer_id"
    )
    assert column(r, "short") == [k["pan"][:3] + "X" for k in KYC]


def test_null_stays_null(run):
    r = run("support", "SELECT NULL AS nothing, city FROM customers LIMIT 1")
    assert r.rows[0][0] is None


def test_select_star_masks_and_omits_hidden_columns(run):
    r = run("support", "SELECT * FROM customers")
    names = [c.name for c in r.columns]
    assert "dob" not in names  # DENY columns are left out of *, never leaked
    assert set(column(r, "mobile")) == {"XXXXXX" + m[-4:] for m in RAW_MOBILES}
    assert_no_raw(r, RAW_DOBS + RAW_MOBILES)


def test_star_omits_unreviewed_columns(run):
    r = run("support", "SELECT * FROM kyc")
    assert "field_04" not in [c.name for c in r.columns]
    assert_no_raw(r, RAW_AADHAAR + RAW_PANS)


def test_max_rows_truncates(adapter, sink):
    policies = dict(
        POLICIES, support=POLICIES["support"].model_copy(update={"max_rows": 5})
    )
    gw = make_gateway(adapter=adapter, audit=sink, policies=policies)
    r = gw.run(
        PRINCIPALS["support"], "SELECT city FROM customers", connection=CONNECTION
    )
    assert len(r.rows) == 5 and r.truncated
    assert adapter.executed[-1][1] == 5


# ── masked subquery: filters, joins and expressions only see masked values ───


@pytest.mark.parametrize(
    "sql",
    [
        f"SELECT c.full_name FROM customers c JOIN kyc k ON k.customer_id = c.customer_id WHERE k.pan = '{RAW_PANS[0]}'",
        f"SELECT c.full_name FROM customers c JOIN kyc k ON k.customer_id = c.customer_id WHERE k.pan LIKE '{RAW_PANS[0][:2]}%'",
        f"SELECT full_name FROM customers WHERE mobile = '{RAW_MOBILES[0]}'",
        f"SELECT full_name FROM customers WHERE mobile LIKE '{RAW_MOBILES[0][:4]}%'",
        f"SELECT full_name FROM customers WHERE substr(mobile, 1, 6) = '{RAW_MOBILES[0][:6]}'",
        "SELECT full_name FROM customers c WHERE EXISTS (SELECT 1 FROM kyc k WHERE k.customer_id = c.customer_id AND k.pan LIKE 'A%')",
    ],
)
def test_filters_cannot_probe_hidden_values(run, sql):
    assert run("support", sql).rows == ()


def test_expressions_see_masked_values(run):
    r = run(
        "support",
        "SELECT substr(pan, 1, 5) AS p, upper(pan) AS u, pan || '' AS c, length(mobile) AS n "
        "FROM kyc k JOIN customers c ON c.customer_id = k.customer_id",
    )
    assert_no_raw(r, [p[:5] for p in RAW_PANS] + RAW_PANS)
    assert set(column(r, "n")) == {
        10
    }  # length of the masked string, which keeps the length


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT pan AS harmless FROM kyc",
        'SELECT "PAN" FROM "KYC"',
        "WITH t AS (SELECT pan FROM kyc) SELECT pan FROM t",
        "SELECT x.pan FROM (SELECT * FROM kyc) AS x",
        "SELECT pan FROM kyc UNION SELECT full_name FROM customers",
        "SELECT (SELECT k.pan FROM kyc k WHERE k.customer_id = c.customer_id) AS p FROM customers c",
        "SELECT CASE WHEN pan LIKE 'A%' THEN 'yes' ELSE pan END AS p FROM kyc",
    ],
)
def test_no_syntax_reaches_the_raw_column(run, sql):
    r = run("support", sql)
    assert_no_raw(r, RAW_PANS)
    assert "yes" not in [str(v) for row in r.rows for v in row]


def test_order_by_a_hidden_column_does_not_sort_by_raw_values(run):
    base = "SELECT c.customer_id FROM customers c JOIN kyc k ON k.customer_id = c.customer_id ORDER BY k.pan {}, c.customer_id"
    # Every pan is REDACTED for support, so both orders fall through to customer_id.
    assert (
        run("support", base.format("ASC")).rows
        == run("support", base.format("DESC")).rows
    )


# ── HASH and SCRUB are applied after fetch, so they are projection-only ──────


def test_hash_tokens_are_keyed_and_stable(run):
    r1 = run(
        "analyst", "SELECT customer_id, full_name FROM customers ORDER BY customer_id"
    )
    r2 = run("analyst", "SELECT full_name FROM customers ORDER BY customer_id")
    tokens = column(r1, "full_name")
    assert tokens == [token(c["full_name"]) for c in CUSTOMERS]
    assert tokens == column(r2, "full_name")
    assert tokens[3] == tokens[8]  # two customers named Ira Kapoor share one token
    other = make_gateway(hmac_key=b"another-key").run(
        PRINCIPALS["analyst"], "SELECT full_name FROM customers", connection=CONNECTION
    )
    assert set(column(other, "full_name")).isdisjoint(tokens)


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT city FROM customers WHERE full_name = 'Ira Kapoor'",
        "SELECT city, COUNT(*) FROM customers GROUP BY full_name, city",
        "SELECT upper(full_name) FROM customers",
        "SELECT city FROM customers ORDER BY full_name",
        "SELECT a.customer_id FROM customers a JOIN customers b ON a.full_name = b.full_name",
    ],
)
def test_hash_column_outside_plain_projection_is_denied(run, sql):
    assert denied(run, "analyst", sql).reason is DenyReason.HASH_COLUMN_MISUSE


def test_scrub_replaces_embedded_identifiers(run):
    r = run(
        "support",
        "SELECT ticket_id, description FROM support_tickets ORDER BY ticket_id",
    )
    assert (
        column(r, "description")[0]
        == "Customer called from [PHONE] about PAN [PAN] update."
    )
    assert_no_raw(r, RAW_MOBILES + RAW_PANS)
    assert r.columns[1].action is MaskAction.SCRUB


@pytest.mark.parametrize(
    "sql",
    [
        f"SELECT ticket_id FROM support_tickets WHERE description LIKE '%{RAW_MOBILES[0][-5:]}%'",
        "SELECT substr(description, 22, 10) AS d FROM support_tickets",
        "SELECT ticket_id FROM support_tickets ORDER BY description",
    ],
)
def test_scrub_column_outside_plain_projection_is_denied(run, sql):
    # Raw free text must never be filtered, sliced or sorted in SQL. Post-fetch actions share one
    # reason code: HASH_COLUMN_MISUSE.
    assert denied(run, "support", sql).reason is DenyReason.HASH_COLUMN_MISUSE


# ── AGGREGATE_ONLY ───────────────────────────────────────────────────────────

SEGMENT_TOTALS = """
SELECT c.segment, COUNT(*) AS n, SUM(a.balance) AS total
FROM customers c JOIN accounts a ON a.customer_id = c.customer_id
GROUP BY c.segment ORDER BY c.segment
"""


def test_aggregates_are_allowed_and_small_groups_suppressed(run, sink):
    r = run("analyst", SEGMENT_TOTALS)
    rows = {row[0]: (row[1], float(row[2])) for row in r.rows}
    assert rows == {
        "PREMIUM": (5, 451_250.0),
        "RETAIL": (6, 211_500.0),
    }  # NRI has 1 customer
    assert r.suppressed_groups == 1
    assert r.columns[2].action is MaskAction.AGGREGATE_ONLY
    assert sink.events[-1].decision is Decision.MASKED


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT balance FROM accounts",
        "SELECT account_id FROM accounts WHERE balance > 100000",
        "SELECT account_id FROM accounts ORDER BY balance DESC",
        "SELECT balance * 1 AS b FROM accounts",
        "SELECT * FROM accounts",
    ],
)
def test_raw_use_of_aggregate_only_column_is_denied(run, sql):
    assert denied(run, "analyst", sql).reason is DenyReason.AGGREGATE_REQUIRED


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT customer_id, SUM(balance) FROM accounts GROUP BY customer_id",  # one row per group
        "SELECT SUM(balance) FROM accounts WHERE customer_id = 3",  # filtered to one person
        "SELECT MAX(balance) FROM accounts WHERE account_id IN (5001, 5002)",
    ],
)
def test_aggregates_over_tiny_groups_return_nothing(run, sql):
    r = run("analyst", sql)
    assert r.rows == () and r.suppressed_groups >= 1


# ── unreviewed and denied columns ────────────────────────────────────────────


def test_needs_review_column_is_denied(run):
    e = denied(run, "support", "SELECT field_04 FROM kyc")
    assert e.reason is DenyReason.UNREVIEWED_COLUMN
    assert e.column == ColumnRef(table="kyc", column="field_04")


def test_never_classified_column_is_denied(run):
    assert (
        denied(run, "support", "SELECT status FROM support_tickets").reason
        is DenyReason.UNREVIEWED_COLUMN
    )


def test_unreviewed_column_in_where_is_denied_too(run):
    assert (
        denied(run, "support", "SELECT pan FROM kyc WHERE field_04 LIKE '2%'").reason
        is DenyReason.UNREVIEWED_COLUMN
    )


def test_admin_column_rule_overrides_review_status(run):
    r = run("auditor", "SELECT field_04 FROM kyc")
    assert set(column(r, "field_04")) == {REDACTED_TEXT}


def test_deny_rule_rejects_any_reference(run):
    assert (
        denied(run, "support", "SELECT dob FROM customers").reason
        is DenyReason.COLUMN_DENIED
    )
    assert (
        denied(
            run, "support", "SELECT city FROM customers WHERE dob > '1980-01-01'"
        ).reason
        is DenyReason.COLUMN_DENIED
    )


# ── rewritten SQL (shown to the caller in the console's "Under the hood" panel) ─


def test_result_carries_the_sql_sent_to_the_database(run, adapter):
    sql = "SELECT full_name, mobile FROM customers LIMIT 5"
    result = run("support", sql)
    same = sqlglot.parse_one(result.rewritten_sql, read="sqlite").sql(dialect="sqlite")
    assert same == adapter.executed[-1][0]  # pretty-printed, otherwise identical
    assert result.rewritten_sql != sql
    assert (
        result.rewritten_sql.count("SELECT") == 2
    )  # the table became a masked subquery
    for raw in (*RAW_MOBILES, *RAW_PANS, *RAW_AADHAAR, *RAW_DOBS):
        assert raw not in result.rewritten_sql  # expressions only, never stored values


def test_rewritten_sql_never_echoes_caller_literals(run, adapter):
    result = run(
        "support", f"SELECT city FROM customers WHERE mobile = '{RAW_MOBILES[0]}'"
    )
    assert (
        RAW_MOBILES[0] in adapter.executed[-1][0]
    )  # the database still gets the value
    assert RAW_MOBILES[0] not in result.rewritten_sql
    assert "= ?" in result.rewritten_sql


def test_rewritten_sql_keeps_masking_literals(run):
    sql = "SELECT pan FROM kyc WHERE customer_id = 1"
    assert f"'{REDACTED_TEXT}'" in run("support", sql).rewritten_sql


def test_rewritten_sql_differs_by_role(run):
    sql = "SELECT full_name FROM customers"
    assert run("support", sql).rewritten_sql != run("auditor", sql).rewritten_sql


def test_audit_never_stores_the_rewritten_sql(run, sink):
    result = run("support", "SELECT mobile FROM customers")
    assert result.rewritten_sql
    dump = " ".join(e.model_dump_json() for e in sink.events)
    assert result.rewritten_sql not in dump and "(SELECT" not in dump


# ── audit ────────────────────────────────────────────────────────────────────


def test_every_call_writes_exactly_one_event(run, sink):
    run("support", "SELECT city FROM customers")
    with pytest.raises(QueryDenied):
        run("support", "DELETE FROM customers")
    with pytest.raises(QueryDenied):
        run("analyst", "SELECT balance FROM accounts")
    assert [e.decision for e in sink.events] == [
        Decision.ALLOWED,
        Decision.DENIED,
        Decision.DENIED,
    ]
    assert [e.deny_reason for e in sink.events] == [
        None,
        DenyReason.NOT_SELECT,
        DenyReason.AGGREGATE_REQUIRED,
    ]
    assert all(
        e.action is AuditAction.QUERY and e.actor_id.startswith("u-")
        for e in sink.events
    )
    assert sink.verify().ok


def test_audit_records_rules_tables_and_counts(run, sink):
    run("support", SQL_JOIN)
    e = sink.events[-1]
    assert set(e.tables) == {"customers", "kyc", "accounts"}
    applied = {(r.column.key, r.action) for r in e.rules}
    assert {
        ("kyc.pan", MaskAction.REDACT),
        ("customers.mobile", MaskAction.PARTIAL),
    } <= applied
    assert e.row_count == 12 and e.policy_version == 4 and e.role == "support"
    assert e.connection == CONNECTION


def test_audit_never_stores_literals_or_raw_values(run, sink):
    secret = "ZZ-SECRET-LITERAL"
    run(
        "support",
        f"SELECT full_name AS zz_alias_secret FROM customers WHERE city = '{secret}'",
    )
    with pytest.raises(QueryDenied):
        run("support", f"SELECT pan FROM kyc WHERE field_04 = '{RAW_AADHAAR[0]}'")
    dump = " ".join(e.model_dump_json() for e in sink.events)
    for needle in (secret, "zz_alias_secret", RAW_AADHAAR[0], *RAW_PANS, *RAW_MOBILES):
        assert needle not in dump
    assert all(e.query_fingerprint and e.query_hash for e in sink.events)


def test_denial_messages_never_echo_values(run):
    e = denied(
        run, "support", f"SELECT pan FROM kyc WHERE field_04 = '{RAW_AADHAAR[0]}'"
    )
    assert RAW_AADHAAR[0] not in e.safe_message and RAW_AADHAAR[0] not in str(e)


def test_audit_failure_returns_no_data(adapter):
    gw = make_gateway(adapter=adapter, audit=BrokenSink())
    with pytest.raises(QueryDenied) as exc:
        gw.run(
            PRINCIPALS["support"],
            "SELECT full_name FROM customers",
            connection=CONNECTION,
        )
    assert exc.value.reason is DenyReason.AUDIT_UNAVAILABLE


def test_audit_failure_on_a_denied_query_is_still_fail_closed():
    gw = make_gateway(audit=BrokenSink())
    with pytest.raises(QueryDenied) as exc:
        gw.run(PRINCIPALS["support"], "DELETE FROM customers", connection=CONNECTION)
    assert exc.value.reason is DenyReason.AUDIT_UNAVAILABLE


def test_engine_errors_are_sanitised_and_audited():
    sink = MemorySink()
    boom = FakeAdapter(
        fail_with=sqlite3.OperationalError(f"near '{RAW_PANS[0]}': syntax error")
    )
    gw = make_gateway(adapter=boom, audit=sink)
    with pytest.raises(QueryDenied) as exc:
        gw.run(
            PRINCIPALS["support"], "SELECT city FROM customers", connection=CONNECTION
        )
    assert exc.value.reason is DenyReason.ENGINE_ERROR
    assert RAW_PANS[0] not in str(exc.value)
    assert RAW_PANS[0] not in sink.events[-1].model_dump_json()
    assert sink.events[-1].decision is Decision.ERROR


# ── role comparison (server-side, needs COMPARE_ROLES) ───────────────────────


def test_admin_can_compare_as_another_role(gw, sink):
    admin = PRINCIPALS["security_admin"]
    r = gw.run(admin, SQL_JOIN, connection=CONNECTION, as_role="auditor")
    assert r.role == "auditor" and r.policy_version == 2
    assert column(r, "pan") == [k["pan"][:3] + "XXXXXX" + k["pan"][-1] for k in KYC]
    e = sink.events[-1]
    assert (
        e.action is AuditAction.COMPARE
        and e.actor_id == admin.user_id
        and e.role == "auditor"
    )


def test_compare_needs_the_permission(gw, sink):
    with pytest.raises(QueryDenied) as exc:
        gw.run(
            PRINCIPALS["support"], SQL_JOIN, connection=CONNECTION, as_role="auditor"
        )
    assert exc.value.reason is DenyReason.PERMISSION
    assert sink.events[-1].decision is Decision.DENIED
