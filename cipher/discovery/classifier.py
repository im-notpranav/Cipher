"""Classify from schema and non-null samples. Only aggregate evidence leaves this module."""

from collections import Counter

from cipher.contracts import (
    ClassificationRecord,
    ColumnInfo,
    ColumnRef,
    DatabaseAdapter,
    Evidence,
    ReviewStatus,
    type_family,
)
from cipher.contracts import PiiType as P
from cipher.contracts import Sensitivity as S

from .detectors import DETECTORS
from .names import financial_term, hint
from .scrubber import TextScrubber

_MONEY = {P.BALANCE, P.INCOME, P.AMOUNT, P.CREDIT_SCORE}
_BOTH = {P.CARD_NUMBER, P.ACCOUNT_NUMBER, P.UPI_ID}
_PUBLIC = {None, P.IFSC, P.CUSTOMER_REF, P.OTHER_ID}
_CHECKSUMMED = {P.CARD_NUMBER, P.AADHAAR}
_CONTACT = {P.ADDRESS, P.PHONE, P.EMAIL}
_EVENT_SUFFIXES = ("_on", "_at", "_ts", "_dt", "_date", "_since")
_SCRUBBER = TextScrubber()


def _organisation(table: str, column: str) -> bool:
    """A bank branch's published address, phone or e-mail is not personal data."""
    return table.lower() in {"branch", "branches"} or column.lower().startswith(
        "branch_"
    )


def _numeric(value: str) -> bool:
    try:
        float(value)
    except ValueError:
        return False
    return True


def _labels(kind: P | None) -> frozenset[S]:
    if kind in _PUBLIC:
        return frozenset()
    if kind in _MONEY:
        return frozenset({S.FINANCIAL_CONFIDENTIAL})
    if kind in _BOTH:
        return frozenset({S.PII_HIGH, S.FINANCIAL_CONFIDENTIAL})
    return frozenset({S.PII_HIGH})


def _classify(
    table: str, col: ColumnInfo, values: list[str], version: str
) -> ClassificationRecord:
    expected, weight = hint(col.name)
    family = type_family(col.data_type)
    n = len(values)
    hits: Counter[P] = Counter()
    valid: Counter[P] = Counter()
    evidence: list[Evidence] = []
    if expected:
        evidence.append(
            Evidence(source="name", detail=f"Hint for {expected}", weight=weight)
        )

    long_text = any(
        len(value) >= 20 or value.startswith(("{", "[")) for value in values
    )
    for value in values:
        whole = False
        for kind, detector in DETECTORS.items():
            result = detector(value)
            if result.matched:
                hits[kind] += 1
                valid[kind] += int(result.checksum is True)
                whole = True
        if not whole and long_text and _SCRUBBER.contains_identifier(value):
            hits[P.FREE_TEXT] += 1

    def rate(kind: P) -> float:
        return hits[kind] / max(n, 1)

    def score(kind: P) -> float:
        # Prefer specific formats over the broad account pattern on a tie.
        return (
            rate(kind)
            + 0.12 * valid[kind] / max(n, 1)
            + (0.07 if expected == kind else 0.0)
            - (0.02 if kind == P.ACCOUNT_NUMBER else 0.0)
        )

    best = max(DETECTORS, key=score)
    kind: P | None = expected
    confidence = weight
    ambiguous = False
    reference = False
    if hits[P.FREE_TEXT] and any(value.startswith(("{", "[")) for value in values):
        kind = P.FREE_TEXT
        confidence = 0.7 + 0.25 * rate(kind)
        ambiguous = rate(kind) < 0.05
    elif rate(P.FREE_TEXT) >= 0.05:
        kind = P.FREE_TEXT
        confidence = 0.7 + 0.25 * rate(kind)
    elif rate(best) >= 0.5:
        # Calendar format alone cannot establish that an event is a birth.
        if best == P.DOB and expected is None:
            kind = None
            confidence = 0.8 if col.name.lower().endswith(_EVENT_SUFFIXES) else 0.45
        elif (
            expected == P.OTHER_ID
            and best in _CHECKSUMMED
            and valid[best] * 2 < hits[best]
        ):
            # A reference column of long digits: random digits pass Luhn or Verhoeff about
            # one time in ten, real card or Aadhaar numbers nearly always.
            reference = True
            evidence.append(
                Evidence(
                    source="checksum",
                    detail=f"{valid[best]} of {hits[best]} "
                    f"{best} checksums valid: reference digits",
                    weight=0.1,
                )
            )
        else:
            kind = best
            confidence = 0.82 * rate(best) + (0.08 if kind == expected else 0.0)
            if kind in (P.AADHAAR, P.CARD_NUMBER) and valid[kind]:
                boost = 0.1 * valid[kind] / max(n, 1)
                confidence += boost
                evidence.append(
                    Evidence(
                        source="checksum",
                        detail=f"{valid[kind]} valid checksums",
                        weight=boost,
                    )
                )
            ambiguous = (
                expected is None
                and kind != P.ACCOUNT_NUMBER
                and hits[P.ACCOUNT_NUMBER] == hits[kind]
                and valid[kind] * 2 < n
            )
    elif (
        expected in (None, P.OTHER_ID)
        and best in _CHECKSUMMED
        and valid[best] * 10 >= max(n, 1)
    ):
        # A minority of checksum-valid card or Aadhaar numbers in an identifier column
        # (for example a reference field reused for card numbers): label it, and ask a human.
        kind = best
        confidence = 0.5
        ambiguous = True
        evidence.append(
            Evidence(
                source="checksum",
                detail=f"{valid[best]} valid checksums in a mixed column",
                weight=valid[best] / max(n, 1),
            )
        )
    elif expected is None:
        # Avoid approving an unknown column merely because no detector matched.
        if (col.primary_key and family == "INTEGER") or financial_term(col.name):
            confidence = 0.85
        elif family == "TIMESTAMP" or (
            family == "DATE" and col.name.lower().endswith(_EVENT_SUFFIXES)
        ):
            # A birth date never carries a time of day; named event dates are not births.
            confidence = 0.8
        else:
            confidence = 0.4

    if kind in _MONEY:
        compatible = family in {"INTEGER", "DECIMAL"}
    elif kind == P.DOB:
        compatible = family in {"DATE", "TEXT"}
    else:
        compatible = family == "TEXT" or (
            family == "INTEGER"
            and kind
            in {
                None,
                P.CUSTOMER_REF,
                P.OTHER_ID,
                P.ACCOUNT_NUMBER,
                P.CARD_NUMBER,
                P.PHONE,
                P.AADHAAR,
            }
        )
    adjustment = 0.03 if compatible else -0.08
    evidence.append(
        Evidence(source="type", detail=f"Declared family {family}", weight=adjustment)
    )
    observed = P.FREE_TEXT if kind == P.FREE_TEXT else best
    if hits[observed]:
        evidence.append(
            Evidence(
                source="values",
                detail=f"{hits[observed]} of {n} match {observed}",
                weight=rate(observed),
            )
        )
    conflict = expected is not None and (
        kind != expected
        or (expected in DETECTORS and rate(expected) < 0.5)
        or (
            expected in _MONEY
            and (not compatible or any(not _numeric(value) for value in values))
        )
        or (
            expected not in DETECTORS
            and expected != P.FREE_TEXT
            and hits[best] > 0
            and not reference
        )
    )
    confidence = min(1.0, max(0.0, confidence + adjustment)) if n else 0.0
    review = conflict or ambiguous or confidence < 0.6
    labels = _labels(kind)
    if kind in _CONTACT and _organisation(table, col.name):
        labels = frozenset()
        evidence.append(
            Evidence(source="name", detail="Organisation contact details", weight=0.8)
        )
    if financial_term(col.name):
        labels = labels | {S.FINANCIAL_CONFIDENTIAL}
        evidence.append(
            Evidence(
                source="name", detail="Financial terms or risk assessment", weight=0.85
            )
        )
    return ClassificationRecord(
        column=ColumnRef(table=table, column=col.name),
        data_type=col.data_type,
        labels=labels,
        pii_type=kind,
        confidence=confidence,
        status=ReviewStatus.NEEDS_REVIEW if review else ReviewStatus.AUTO,
        evidence=tuple(evidence),
        sample_size=n,
        match_rate=rate(observed),
        classifier_version=version,
    )


class Classifier:
    version = "1.2.0"

    def classify(
        self, adapter: DatabaseAdapter, *, sample_size: int = 200
    ) -> list[ClassificationRecord]:
        if sample_size < 1:
            raise ValueError("sample_size must be positive")
        records: list[ClassificationRecord] = []
        for table in adapter.introspect().tables:
            for col in table.columns:
                samples = adapter.sample(table.name, col.name, limit=sample_size)
                values = [str(value).strip() for value in samples if value is not None]
                records.append(_classify(table.name, col, values, self.version))
        return records
