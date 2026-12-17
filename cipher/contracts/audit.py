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
    ALLOWED = "ALLOWED"   # returned with no masking applied
    MASKED = "MASKED"     # returned with at least one masked column
    DENIED = "DENIED"     # rejected by policy or the allow-list
    ERROR = "ERROR"       # failed for a technical reason (sanitised)


class AuditAction(StrEnum):
    QUERY = "QUERY"
    COMPARE = "COMPARE"
    SCAN = "SCAN"
    CLASSIFICATION_REVIEW = "CLASSIFICATION_REVIEW"
    POLICY_CHANGE = "POLICY_CHANGE"
    LOGIN = "LOGIN"
    LOGIN_FAILED = "LOGIN_FAILED"
    INTEGRITY_CHECK = "INTEGRITY_CHECK"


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
    query_fingerprint: str | None = None     # from normalise_query, never raw SQL
    query_hash: str | None = None            # sha256 hex of query_fingerprint
    tables: tuple[str, ...] = ()
    rules: tuple[AppliedRule, ...] = ()
    row_count: int | None = None
    deny_reason: DenyReason | None = None
    policy_version: int | None = None
    detail: str | None = Field(default=None, max_length=200)  # safe text only, e.g. "support v4 -> v5"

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
    payload = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256((prev_hash + payload).encode("utf-8")).hexdigest()


def verify_events(events: Iterable[AuditEvent]) -> ChainReport:
    """Reference verifier over events in seq order."""
    prev = GENESIS_HASH
    expected_seq = 1
    checked = 0
    for ev in events:
        if ev.seq != expected_seq:
            return ChainReport(ok=False, checked=checked, first_bad_seq=ev.seq, reason="sequence gap")
        if ev.prev_hash != prev:
            return ChainReport(ok=False, checked=checked, first_bad_seq=ev.seq, reason="prev_hash mismatch")
        draft = AuditDraft.model_validate(ev.model_dump(exclude={"seq", "event_id", "prev_hash", "hash"}))
        if chain_hash(prev, ev.seq, ev.event_id, draft) != ev.hash:
            return ChainReport(ok=False, checked=checked, first_bad_seq=ev.seq, reason="hash mismatch")
        prev = ev.hash
        expected_seq += 1
        checked += 1
    return ChainReport(ok=True, checked=checked)


# ── query fingerprint ─────────────────────────────────────────────────────────


def normalise_query(sql: str, dialect: str, *, known_identifiers: Iterable[str] | None = None) -> str:
    """Return a fingerprint of `sql` that is safe to store.

    - Every literal (string, number, hex/blob) becomes `?`.
    - Comments are dropped.
    - With `known_identifiers` (the schema's table and column names), any other identifier, such as an
      alias or a made-up column name, becomes `_id1`, `_id2`, … because attackers can hide values in
      identifiers too.
    - If the SQL can't be parsed, return UNPARSEABLE. Never fall back to the raw text.
    """
    try:
        statements = sqlglot.parse(sql, read=dialect)
    except Exception:  # sqlglot raises several error types; any failure is unparseable
        return UNPARSEABLE
    known = {i.lower() for i in known_identifiers} if known_identifiers is not None else None
    rendered: list[str] = []
    for stmt in statements:
        if stmt is None:
            continue
        tree = stmt.copy()
        for lit in list(tree.find_all(exp.Literal, exp.HexString, exp.ByteString, exp.BitString)):
            lit.replace(exp.Placeholder())
        if known is not None:
            renamed: dict[str, str] = {}
            for ident in list(tree.find_all(exp.Identifier)):
                name = ident.name.lower()
                if name not in known:
                    renamed.setdefault(name, f"_id{len(renamed) + 1}")
                    ident.replace(exp.to_identifier(renamed[name]))
        try:
            rendered.append(tree.sql(dialect=dialect, comments=False))
        except Exception:
            return UNPARSEABLE
    return "; ".join(rendered) if rendered else UNPARSEABLE


def query_hash(fingerprint: str) -> str:
    return hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()
