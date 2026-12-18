"""Contract: the audit trail.

The audit trail is append-only and hash-chained. It never stores raw SQL, bound values, result rows
or credentials. Queries are stored as a literal-free fingerprint from `normalise_query`.
FROZEN after phase 0.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable
from datetime import UTC, datetime
from enum import StrEnum
from typing import Protocol

import sqlglot
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlglot import exp

from cipher.contracts.classification import ColumnRef
from cipher.contracts.policy import MaskAction
from cipher.contracts.runtime import DenyReason, Engine

GENESIS_HASH = "0" * 64
UNPARSEABLE = "<unparseable>"


class Decision(StrEnum):
    ALLOWED = "ALLOWED"  # returned with no masking applied
    MASKED = "MASKED"  # returned with at least one masked column
    DENIED = "DENIED"  # rejected by policy or the allow-list
    ERROR = "ERROR"  # failed for a technical reason (sanitised)


class AuditAction(StrEnum):
    QUERY = "QUERY"
    COMPARE = "COMPARE"
    SCAN = "SCAN"
    CLASSIFICATION_REVIEW = "CLASSIFICATION_REVIEW"
    POLICY_CHANGE = "POLICY_CHANGE"
    LOGIN = "LOGIN"
    LOGIN_FAILED = "LOGIN_FAILED"
    INTEGRITY_CHECK = "INTEGRITY_CHECK"
    ACCESS_DENIED = "ACCESS_DENIED"
    CASE_OPEN = "CASE_OPEN"
    CASE_UPDATE = "CASE_UPDATE"
    ACCESS_REQUEST = "ACCESS_REQUEST"
    ACCESS_APPROVE = "ACCESS_APPROVE"
    ACCESS_REJECT = "ACCESS_REJECT"
    ACCESS_REVOKE = "ACCESS_REVOKE"
    ACCESS_USE = "ACCESS_USE"
    EMPLOYEE_CHANGE = "EMPLOYEE_CHANGE"
    SOURCE_CHANGE = "SOURCE_CHANGE"
    EXPORT = "EXPORT"


class AppliedRule(BaseModel):
    model_config = ConfigDict(frozen=True)

    column: ColumnRef
    action: MaskAction


class AuditDraft(BaseModel):
    """What the caller supplies. The sink assigns seq, event_id, prev_hash and hash."""

    model_config = ConfigDict(frozen=True)

    at: datetime
    actor_id: str
    role: str
    action: AuditAction
    decision: Decision
    engine: Engine | None = None
    connection: str | None = None
    query_fingerprint: str | None = None  # from normalise_query, never raw SQL
    query_hash: str | None = None  # sha256 hex of query_fingerprint
    tables: tuple[str, ...] = ()
    rules: tuple[AppliedRule, ...] = ()
    row_count: int | None = None
    deny_reason: DenyReason | None = None
    policy_version: int | None = None
    detail: str | None = Field(
        default=None, max_length=200
    )  # safe text only, e.g. "support v4 -> v5"

    @field_validator("at")
    @classmethod
    def _utc(cls, v: datetime) -> datetime:
        if v.tzinfo is None:
            raise ValueError("audit timestamps must be timezone-aware")
        return v.astimezone(UTC)


class AuditEvent(AuditDraft):
    seq: int = Field(ge=1)
    event_id: str
    prev_hash: str
    hash: str


class ChainReport(BaseModel):
    model_config = ConfigDict(frozen=True)

    ok: bool
    checked: int
    first_bad_seq: int | None = None
    reason: str | None = None


class AuditWriteError(Exception):
    """The sink could not persist an event. The gateway must then return no data."""


class AuditSink(Protocol):
    """Implemented in cipher/audit, backed by the app DB, never the source DB."""

    def append(self, draft: AuditDraft) -> AuditEvent:
        """Persist atomically with the chained hash. Raise AuditWriteError on any failure."""
        ...

    def verify(self) -> ChainReport: ...

    def list(
        self,
        *,
        limit: int = 100,
        before_seq: int | None = None,
        decision: Decision | None = None,
        actor_id: str | None = None,
    ) -> list[AuditEvent]: ...


# ── hashing ───────────────────────────────────────────────────────────────────


def chain_hash(prev_hash: str, seq: int, event_id: str, draft: AuditDraft) -> str:
    """hash = sha256(prev_hash || canonical JSON of (seq, event_id, draft)).

    Sinks and verifiers must both use this function. Timestamps serialise as ISO-8601 UTC strings, so
    the sink must store `at` losslessly (microseconds included).
    """
    body = {"seq": seq, "event_id": event_id, **draft.model_dump(mode="json")}
    payload = json.dumps(
        body, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    return hashlib.sha256((prev_hash + payload).encode("utf-8")).hexdigest()


def verify_events(events: Iterable[AuditEvent]) -> ChainReport:
    """Reference verifier over events in seq order."""
    prev = GENESIS_HASH
    expected_seq = 1
    checked = 0
    for ev in events:
        if ev.seq != expected_seq:
            return ChainReport(
                ok=False, checked=checked, first_bad_seq=ev.seq, reason="sequence gap"
            )
        if ev.prev_hash != prev:
            return ChainReport(
                ok=False,
                checked=checked,
                first_bad_seq=ev.seq,
                reason="prev_hash mismatch",
            )
        draft = AuditDraft.model_validate(
            ev.model_dump(exclude={"seq", "event_id", "prev_hash", "hash"})
        )
        if chain_hash(prev, ev.seq, ev.event_id, draft) != ev.hash:
            return ChainReport(
                ok=False, checked=checked, first_bad_seq=ev.seq, reason="hash mismatch"
            )
        prev = ev.hash
        expected_seq += 1
        checked += 1
    return ChainReport(ok=True, checked=checked)


# ── query fingerprint ─────────────────────────────────────────────────────────


def normalise_query(
    sql: str, dialect: str, *, known_identifiers: Iterable[str] | None = None
) -> str:
    """Parse first, then render only trusted tokens. Never render arbitrary AST strings."""
    try:
        engine = sqlglot.Dialect.get_or_raise(dialect)

        class QuietParser(engine.parser_class):
            def _warn_unsupported(self) -> None:
                raise ValueError("unsupported syntax")

        tokens = engine.tokenize(sql)
        statements = QuietParser(dialect=engine).parse(tokens, sql)
        if not statements or any(
            not isinstance(s, (exp.Select, exp.Union, exp.Drop)) for s in statements
        ):
            return UNPARSEABLE
        known = {name.lower() for name in known_identifiers or ()}
        names: dict[str, str] = {}
        parts: list[str] = []
        syntax = {
            "SELECT",
            "FROM",
            "WHERE",
            "LIKE",
            "AND",
            "OR",
            "NOT",
            "IS",
            "IN",
            "AS",
            "BY",
            "GROUP",
            "GROUP_BY",
            "ORDER",
            "ORDER_BY",
            "EXISTS",
            "LIMIT",
            "OFFSET",
            "HAVING",
            "DISTINCT",
            "WITH",
            "UNION",
            "ALL",
            "JOIN",
            "INNER",
            "LEFT",
            "RIGHT",
            "OUTER",
            "ON",
            "DROP",
            "TABLE",
            "ASC",
            "DESC",
            "NULL",
            "BETWEEN",
            "CASE",
            "WHEN",
            "THEN",
            "ELSE",
            "END",
            "TRUE",
            "FALSE",
            "SUM",
            "COUNT",
            "AVG",
            "MAX",
            "MIN",
        } | {"GROUP BY", "ORDER BY"}
        functions = {
            "COUNT",
            "SUM",
            "AVG",
            "MAX",
            "MIN",
            "LOWER",
            "UPPER",
            "LENGTH",
            "SUBSTR",
            "COALESCE",
        }
        for index, token in enumerate(tokens):
            kind = token.token_type.name
            word = token.text
            if kind in {
                "NUMBER",
                "PLACEHOLDER",
                "TRUE",
                "FALSE",
                "NULL",
            } or kind.endswith("STRING"):
                parts.append("?")
            elif (
                kind == "VAR"
                and word.upper() in functions
                and index + 1 < len(tokens)
                and tokens[index + 1].token_type.name == "L_PAREN"
            ):
                parts.append(word.upper())
            elif kind in {"IDENTIFIER", "VAR"}:
                name = word.lower()
                parts.append(
                    name
                    if name in known
                    else names.setdefault(name, f"_id{len(names) + 1}")
                )
            elif word.upper() in syntax or word in {
                "(",
                ")",
                ".",
                ",",
                "=",
                "<",
                ">",
                "<=",
                ">=",
                "||",
                "!=",
                "<>",
                "+",
                "-",
                "*",
                "/",
                "%",
                ";",
            }:
                parts.append(word.upper())
            else:
                return UNPARSEABLE
        return " ".join(parts) or UNPARSEABLE
    except Exception:  # noqa: BLE001 - any parser failure must fail closed, never leak SQL
        return UNPARSEABLE


def query_hash(fingerprint: str) -> str:
    return hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()
