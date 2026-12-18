"""Contract: role policies and how a column resolves to one masking rule.

`RolePolicy.resolve` is the single source of truth for precedence. The gateway, the policy-preview
API and the tests all call it, so they cannot disagree.
FROZEN after phase 0.
"""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from cipher.contracts.classification import (
    ClassificationRecord,
    PiiType,
    ReviewStatus,
    Sensitivity,
)


class MaskAction(StrEnum):
    """SCRUB and HASH run after fetch. Both require a plain output column."""

    FULL = "FULL"  # value returned as stored
    SCRUB = "SCRUB"  # free text: embedded PII replaced with [TYPE] tokens
    PARTIAL = "PARTIAL"  # keep show_first / show_last chars, mask the rest
    AGGREGATE_ONLY = (
        "AGGREGATE_ONLY"  # only inside SUM/AVG/COUNT/MIN/MAX, groups >= min_group
    )
    HASH = "HASH"  # keyed HMAC token; plain output column only
    REDACT = "REDACT"  # constant "REDACTED"
    DENY = "DENY"  # any reference to the column rejects the query


# Higher = more restrictive. When several rules could apply, the most restrictive wins.
RESTRICTIVENESS: dict[MaskAction, int] = {
    MaskAction.FULL: 0,
    MaskAction.SCRUB: 1,
    MaskAction.PARTIAL: 2,
    MaskAction.AGGREGATE_ONLY: 3,
    MaskAction.HASH: 4,
    MaskAction.REDACT: 5,
    MaskAction.DENY: 6,
}

REDACTED_TEXT = "REDACTED"


class MaskRule(BaseModel):
    model_config = ConfigDict(frozen=True)

    action: MaskAction
    show_first: int = Field(default=0, ge=0, le=8)
    show_last: int = Field(default=0, ge=0, le=8)
    mask_char: str = Field(default="X", min_length=1, max_length=1)
    min_group: int = Field(default=5, ge=2, le=1000)

    @model_validator(mode="after")
    def _check(self) -> MaskRule:
        if self.action is MaskAction.PARTIAL and self.show_first + self.show_last == 0:
            raise ValueError(
                "PARTIAL needs show_first or show_last > 0 (use REDACT to hide everything)"
            )
        if self.action is not MaskAction.PARTIAL and (
            self.show_first or self.show_last
        ):
            raise ValueError("show_first/show_last only apply to PARTIAL")
        return self

    @property
    def full_mask_through(self) -> int:
        """Mask the entire value up to and including this length."""
        return self.show_first + self.show_last

    def stricter_than(self, other: MaskRule) -> bool:
        return RESTRICTIVENESS[self.action] > RESTRICTIVENESS[other.action]


class _Intersection(MaskRule):
    """Transient resolved rule. Preserve the short-value protection of both inputs."""

    threshold: int

    @property
    def full_mask_through(self) -> int:
        return self.threshold


FULL = MaskRule(action=MaskAction.FULL)
DENY = MaskRule(action=MaskAction.DENY)


class Permission(StrEnum):
    QUERY_DATA = "QUERY_DATA"  # run queries against source data
    COMPARE_ROLES = "COMPARE_ROLES"  # run one query under several roles (server-side)
    VIEW_AUDIT = "VIEW_AUDIT"
    EDIT_POLICIES = "EDIT_POLICIES"
    REVIEW_CLASSIFICATION = "REVIEW_CLASSIFICATION"
    RUN_SCAN = "RUN_SCAN"
    VIEW_INTEGRITY = "VIEW_INTEGRITY"


class RolePolicy(BaseModel):
    """One role's view of the data. Deny-by-default: an unlisted table is not queryable."""

    model_config = ConfigDict(frozen=True)

    role: str
    display_name: str
    version: int = Field(ge=1)
    permissions: frozenset[Permission]
    allowed_tables: frozenset[str] = frozenset()  # lower-case table names
    column_rules: dict[
        str, MaskRule
    ] = {}  # "table.column" -> rule (highest precedence)
    pii_type_rules: dict[PiiType, MaskRule] = {}
    sensitivity_rules: dict[Sensitivity, MaskRule] = {}
    unlabelled_rule: MaskRule = FULL  # classified, no labels, no pii_type rule
    unreviewed_rule: MaskRule = DENY  # NEEDS_REVIEW or never classified
    max_rows: int = Field(default=500, ge=1, le=10_000)

    @field_validator("unreviewed_rule")
    @classmethod
    def _closed(cls, rule: MaskRule) -> MaskRule:
        if rule.action != MaskAction.DENY:
            raise ValueError("Unreviewed columns require DENY")
        return rule

    @field_validator("allowed_tables", mode="before")
    @classmethod
    def _tables(cls, tables: object) -> list[str]:
        if not isinstance(tables, (list, tuple, set, frozenset)):
            raise ValueError("Expected table names")
        return cls._keys(list(tables), 1)

    @field_validator("column_rules", mode="before")
    @classmethod
    def _columns(cls, rules: object) -> dict[str, object]:
        if not isinstance(rules, dict):
            raise ValueError("Expected column rules")
        return dict(zip(cls._keys(list(rules), 2), rules.values(), strict=True))

    @staticmethod
    def _keys(keys: list[str], size: int) -> list[str]:
        result: list[str] = []
        for key in keys:
            if (
                not isinstance(key, str)
                or len(key.split(".")) != size
                or any(not part or part.strip() != part for part in key.split("."))
            ):
                raise ValueError("Invalid policy key")
            result.append(key.lower())
        if len(set(result)) != len(result):
            raise ValueError("Duplicate policy key")
        return result

    def can(self, permission: Permission) -> bool:
        return permission in self.permissions

    def table_allowed(self, table: str) -> bool:
        return table.lower() in self.allowed_tables

    def resolve(self, column_key: str, record: ClassificationRecord | None) -> MaskRule:
        """Pick the one rule that applies to a column for this role.

        Precedence:
        1. An explicit column rule (an admin decision about this exact column).
        2. Never classified, or NEEDS_REVIEW: `unreviewed_rule` (fail closed).
        3. A rule for the column's pii_type.
        4. Rules for its sensitivity labels. With both labels, the most restrictive wins.
           A label with no rule falls back to DENY.
        5. No labels: `unlabelled_rule`.
        """
        key = column_key.lower()
        if record is not None and record.column.key != key:
            raise ValueError("Classification belongs to another column")
        if key in self.column_rules:
            return self.column_rules[key]
        if record is None or record.status is ReviewStatus.NEEDS_REVIEW:
            return self.unreviewed_rule
        if record.pii_type is not None and record.pii_type in self.pii_type_rules:
            return self.pii_type_rules[record.pii_type]
        if record.labels:
            candidates = [
                self.sensitivity_rules.get(label, DENY)
                for label in sorted(record.labels)
            ]
            winner = max(candidates, key=lambda r: RESTRICTIVENESS[r.action])
            tied = [r for r in candidates if r.action == winner.action]
            if winner.action == MaskAction.AGGREGATE_ONLY:
                return max(tied, key=lambda r: r.min_group)
            if winner.action == MaskAction.PARTIAL and len(tied) > 1:
                first = min(r.show_first for r in tied)
                last = min(r.show_last for r in tied)
                if not (first or last):
                    return MaskRule(action=MaskAction.REDACT)
                return _Intersection(
                    action=winner.action,
                    show_first=first,
                    show_last=last,
                    threshold=max(r.full_mask_through for r in tied),
                    mask_char=min(r.mask_char for r in tied),
                )
            return winner
        return self.unlabelled_rule
