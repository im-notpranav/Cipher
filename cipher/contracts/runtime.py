"""Contract: database adapters, the gateway, and what a query returns.

FROZEN after phase 0.
"""

from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING, Never, Protocol

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ModelWrapValidatorHandler,
    ValidationError,
    model_serializer,
    model_validator,
)

from cipher.contracts.classification import ColumnRef, PiiType, Sensitivity
from cipher.contracts.policy import MaskAction

if TYPE_CHECKING:
    from cipher.contracts.integrity import TableFingerprint

Cell = str | int | float | bool | None


class Engine(StrEnum):
    SQLITE = "sqlite"
    POSTGRES = "postgres"
    MYSQL = "mysql"

    @property
    def sqlglot_dialect(self) -> str:
        return {"sqlite": "sqlite", "postgres": "postgres", "mysql": "mysql"}[
            self.value
        ]


# ── schema ────────────────────────────────────────────────────────────────────


class ColumnInfo(BaseModel):
    model_config = ConfigDict(frozen=True)

    name: str
    data_type: str  # as the engine reports it, e.g. "VARCHAR(10)", "NUMERIC(14,2)"
    nullable: bool = True
    primary_key: bool = False


class TableInfo(BaseModel):
    model_config = ConfigDict(frozen=True)

    name: str
    columns: tuple[ColumnInfo, ...]
    row_count: int | None = None


class SchemaInfo(BaseModel):
    model_config = ConfigDict(frozen=True)

    engine: Engine
    connection: str  # connection id, e.g. "bank-sqlite"
    tables: tuple[TableInfo, ...]

    @model_validator(mode="after")
    def _unique(self) -> SchemaInfo:
        for entries in (self.tables, *(t.columns for t in self.tables)):
            if len({e.name.lower() for e in entries}) != len(entries):
                raise ValueError("Ambiguous source schema")
        return self

    def table(self, name: str) -> TableInfo | None:
        name = name.lower()
        return next((t for t in self.tables if t.name.lower() == name), None)


# ── adapter ───────────────────────────────────────────────────────────────────


class RawResult(BaseModel):
    """Unmasked rows. Exists only inside the gateway process; never serialised, logged or returned."""

    model_config = ConfigDict(frozen=True, hide_input_in_errors=True)

    def __repr__(self) -> str:
        return "RawResult(<private>)"

    __str__ = __repr__

    def __repr_args__(self) -> tuple[()]:
        return ()

    def __iter__(self) -> Never:
        raise TypeError("Raw results are private")

    @model_validator(mode="wrap")
    @classmethod
    def _safe(
        cls, data: object, handler: ModelWrapValidatorHandler[RawResult]
    ) -> RawResult:
        try:
            return handler(data)
        except ValidationError:
            pass
        raise TypeError("Invalid raw result")

    @model_serializer
    def _private(self) -> None:
        raise ValueError("Raw results are private")

    columns: tuple[str, ...]
    rows: tuple[tuple[Cell, ...], ...]
    truncated: bool = False


class DatabaseAdapter(Protocol):
    """Implemented in cipher/adapters.

    The connection itself must be read-only (SQLite `mode=ro` + `PRAGMA query_only=ON`;
    PostgreSQL SELECT-only role + `default_transaction_read_only=on`). That is independent of the
    gateway's SQL allow-list. Errors raised by `execute` must not include parameter values or row data.
    """

    engine: Engine
    connection: str

    def introspect(self) -> SchemaInfo: ...

    def sample(self, table: str, column: str, limit: int = 200) -> list[Cell]:
        """Non-null values for discovery. The caller must not log or persist them."""
        ...

    def execute(self, sql: str, *, max_rows: int, timeout_s: float = 10.0) -> RawResult:
        """Run SQL the gateway already rewrote, in the adapter's dialect. Fetches at most max_rows + 1 to set `truncated`."""
        ...

    def fingerprint(self, table: str) -> TableFingerprint:
        """Stream every row through `cipher.contracts.integrity.fingerprint_rows`."""
        ...

    def close(self) -> None: ...


# ── gateway ───────────────────────────────────────────────────────────────────


class Principal(BaseModel):
    """Who is asking. Built by the API from the server-side session, never from request data."""

    model_config = ConfigDict(frozen=True)

    user_id: str
    display_name: str
    role: str


class ResultColumn(BaseModel):
    model_config = ConfigDict(frozen=True)

    name: str  # output name as the user sees it
    source: ColumnRef | None  # None for computed columns with no single source
    action: MaskAction  # the rule that was applied
    labels: frozenset[Sensitivity] = frozenset()
    pii_type: PiiType | None = None
    show_first: int | None = None
    show_last: int | None = None


class MaskingResult(BaseModel):
    """What leaves the gateway. Contains masked values only."""

    model_config = ConfigDict(frozen=True)

    audit_seq: int | None = None
    audit_hash: str | None = None
    query_id: str
    engine: Engine
    connection: str
    role: str
    policy_version: int
    columns: tuple[ResultColumn, ...]
    rows: tuple[tuple[Cell, ...], ...]
    row_count: int
    truncated: bool = False
    suppressed_groups: int = (
        0  # AGGREGATE_ONLY groups below min_group that were dropped
    )
    elapsed_ms: float = Field(ge=0.0, default=0.0)
    # The SQL the gateway sent to the source database, after every table reference was replaced by
    # its masked subquery. It holds expressions and the caller's own literals, never stored values.
    # Return it only to the caller who wrote the query; never store it in the audit or logs.
    rewritten_sql: str | None = None

    @property
    def masked_column_count(self) -> int:
        return sum(1 for c in self.columns if c.action is not MaskAction.FULL)


class DenyReason(StrEnum):
    PARSE_ERROR = "PARSE_ERROR"
    NOT_SELECT = "NOT_SELECT"  # INSERT/UPDATE/DELETE/DDL/PRAGMA/ATTACH/…
    MULTIPLE_STATEMENTS = "MULTIPLE_STATEMENTS"
    PERMISSION = "PERMISSION"  # role lacks the Permission for this action
    TABLE_NOT_ALLOWED = "TABLE_NOT_ALLOWED"
    UNKNOWN_TABLE = "UNKNOWN_TABLE"
    UNKNOWN_COLUMN = "UNKNOWN_COLUMN"
    COLUMN_DENIED = "COLUMN_DENIED"
    UNREVIEWED_COLUMN = "UNREVIEWED_COLUMN"
    FUNCTION_NOT_ALLOWED = "FUNCTION_NOT_ALLOWED"
    HASH_COLUMN_MISUSE = (
        "HASH_COLUMN_MISUSE"  # hashed column used outside a plain projection
    )
    AGGREGATE_REQUIRED = "AGGREGATE_REQUIRED"  # AGGREGATE_ONLY column used raw
    AUDIT_UNAVAILABLE = "AUDIT_UNAVAILABLE"  # fail-closed
    ENGINE_ERROR = "ENGINE_ERROR"  # sanitised; never echoes engine messages
    TIMEOUT = "TIMEOUT"


class QueryDenied(Exception):
    """Raised by the gateway. `safe_message` is shown to the user and must not contain data values."""

    def __init__(
        self,
        reason: DenyReason,
        safe_message: str,
        *,
        column: ColumnRef | None = None,
        audit_seq: int | None = None,
    ) -> None:
        super().__init__(f"{reason}: {safe_message}")
        self.reason = reason
        self.safe_message = safe_message
        self.column = column
        self.audit_seq = audit_seq


class Gateway(Protocol):
    """Implemented in cipher/gateway. Every call writes exactly one audit event, allowed or denied."""

    def run(
        self,
        principal: Principal,
        sql: str,
        *,
        connection: str,
        as_role: str | None = None,
    ) -> MaskingResult:
        """Raises QueryDenied. If the audit write fails, raises QueryDenied(AUDIT_UNAVAILABLE) and returns no rows."""
        ...
