"""Contract: what discovery produces about each source column.

Owned by: discovery (Codex) produces; gateway, api, web (Claude Code) consume.
FROZEN after phase 0. Change only with the user's approval.
"""

from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, field_validator

if TYPE_CHECKING:
    from cipher.contracts.runtime import DatabaseAdapter


class Sensitivity(StrEnum):
    """The two labels the problem statement requires. A column may carry both."""

    PII_HIGH = "PII_HIGH"
    FINANCIAL_CONFIDENTIAL = "FINANCIAL_CONFIDENTIAL"


class PiiType(StrEnum):
    """What a column holds. Drives both detection and policy rules."""

    # identity / contact (PII_HIGH)
    PERSON_NAME = "PERSON_NAME"
    PHONE = "PHONE"
    EMAIL = "EMAIL"
    ADDRESS = "ADDRESS"
    DOB = "DOB"
    PAN = "PAN"
    AADHAAR = "AADHAAR"
    PASSPORT = "PASSPORT"
    VOTER_ID = "VOTER_ID"
    SSN = "SSN"                      # US Social Security Number (NRI customers)
    # financial identifiers (often both labels)
    ACCOUNT_NUMBER = "ACCOUNT_NUMBER"
    CARD_NUMBER = "CARD_NUMBER"
    UPI_ID = "UPI_ID"
    # financial values (FINANCIAL_CONFIDENTIAL)
    BALANCE = "BALANCE"
    AMOUNT = "AMOUNT"
    INCOME = "INCOME"
    CREDIT_SCORE = "CREDIT_SCORE"
    # other
    IFSC = "IFSC"                    # bank branch code: public, not personal
    GSTIN = "GSTIN"
    CUSTOMER_REF = "CUSTOMER_REF"    # internal id: not labelled, but usually hashed
    FREE_TEXT = "FREE_TEXT"          # may contain embedded PII; scrubbed
    OTHER_ID = "OTHER_ID"


class ReviewStatus(StrEnum):
    AUTO = "AUTO"                  # classifier was confident
    NEEDS_REVIEW = "NEEDS_REVIEW"  # uncertain: restricted until a human decides
    CONFIRMED = "CONFIRMED"        # a human agreed with the classifier
    OVERRIDDEN = "OVERRIDDEN"      # a human changed the classifier's answer


class ColumnRef(BaseModel):
    model_config = ConfigDict(frozen=True)

    table: str
    column: str

    @field_validator("table", "column")
    @classmethod
    def _lower(cls, v: str) -> str:
        if not v or "." in v or v != v.strip():
            raise ValueError("Ambiguous identifier")
        return v.lower()

    @property
    def key(self) -> str:
        return f"{self.table}.{self.column}"

    def __str__(self) -> str:
        return self.key


class Evidence(BaseModel):
    """Why a label was given. `detail` must NEVER contain a sampled value."""

    model_config = ConfigDict(frozen=True)

    source: Literal["name", "type", "values", "checksum", "manual"]
    detail: str  # e.g. "name matches /pan/", "94% of 200 samples match PAN format"
    weight: float = Field(ge=-1.0, le=1.0)


class ClassificationRecord(BaseModel):
    model_config = ConfigDict(frozen=True)

    column: ColumnRef
    data_type: str
    labels: frozenset[Sensitivity] = frozenset()
    pii_type: PiiType | None = None
    confidence: float = Field(ge=0.0, le=1.0)
    status: ReviewStatus
    evidence: tuple[Evidence, ...] = ()
    sample_size: int = Field(ge=0, default=0)
    match_rate: float = Field(ge=0.0, le=1.0, default=0.0)
    classifier_version: str

    @property
    def is_sensitive(self) -> bool:
        return bool(self.labels)

    @property
    def is_restricted_pending_review(self) -> bool:
        return self.status is ReviewStatus.NEEDS_REVIEW


class Classifier(Protocol):
    """Implemented in cipher/discovery. Reads only the schema and samples, never writes to the source."""

    version: str

    def classify(self, adapter: DatabaseAdapter, *, sample_size: int = 200) -> list[ClassificationRecord]: ...


class TextScrubber(Protocol):
    """Implemented in cipher/discovery. Replaces PII embedded in free text with tokens like `[PHONE]`."""

    def scrub(self, text: str) -> str: ...
