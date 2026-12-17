"""Frozen interfaces shared by Claude Code's and Codex's modules. Import from here."""

from cipher.contracts.audit import (
    GENESIS_HASH,
    UNPARSEABLE,
    AppliedRule,
    AuditAction,
    AuditDraft,
    AuditEvent,
    AuditSink,
    AuditWriteError,
    ChainReport,
    Decision,
    chain_hash,
    normalise_query,
    query_hash,
    verify_events,
)
from cipher.contracts.classification import (
    ClassificationRecord,
    Classifier,
    ColumnRef,
    Evidence,
    PiiType,
    ReviewStatus,
    Sensitivity,
    TextScrubber,
)
from cipher.contracts.integrity import (
    IntegritySnapshot,
    TableDiff,
    TableFingerprint,
    canonical_value,
    compare,
    fingerprint_rows,
    type_family,
)
from cipher.contracts.policy import (
    DENY,
    FULL,
    REDACTED_TEXT,
    RESTRICTIVENESS,
    MaskAction,
    MaskRule,
    Permission,
    RolePolicy,
)
from cipher.contracts.runtime import (
    Cell,
    ColumnInfo,
    DatabaseAdapter,
    DenyReason,
    Engine,
    Gateway,
    MaskingResult,
    Principal,
    QueryDenied,
    RawResult,
    ResultColumn,
    SchemaInfo,
    TableInfo,
)

CONTRACT_VERSION = "1.1.0"

__all__ = [name for name in dir() if not name.startswith("_")]
