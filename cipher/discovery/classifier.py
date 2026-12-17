"""Classify from schema and non-null samples. Only aggregate evidence leaves this module."""

from collections import Counter

from cipher.contracts import (
    ClassificationRecord, ColumnInfo, ColumnRef, DatabaseAdapter, Evidence,
    PiiType as P, ReviewStatus, Sensitivity as S, type_family,
)

from .detectors import DETECTORS
from .names import hint
from .scrubber import TextScrubber

_MONEY = {P.BALANCE, P.INCOME, P.AMOUNT, P.CREDIT_SCORE}
_BOTH = {P.CARD_NUMBER, P.ACCOUNT_NUMBER, P.UPI_ID}
_PUBLIC = {None, P.IFSC, P.CUSTOMER_REF, P.OTHER_ID}
_SCRUBBER = TextScrubber()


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


def _classify(table: str, col: ColumnInfo, values: list[str], version: str) -> ClassificationRecord:
    expected, weight = hint(col.name)
    family = type_family(col.data_type)
    n = len(values)
    hits: Counter[P] = Counter()
    valid: Counter[P] = Counter()
    evidence: list[Evidence] = []
    if expected:
        evidence.append(Evidence(source="name", detail=f"Hint for {expected}", weight=weight))

    long_text = any(len(value) >= 20 for value in values)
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
        return rate(kind) + .12 * valid[kind] / max(n, 1) + (
            .07 if expected == kind else 0.
        ) - (.02 if kind == P.ACCOUNT_NUMBER else 0.)

    best = max(DETECTORS, key=score)
    kind: P | None = expected
    confidence = weight
    ambiguous = False
    if rate(P.FREE_TEXT) >= .05:
        kind = P.FREE_TEXT
        confidence = .7 + .25 * rate(kind)
    elif rate(best) >= .5:
        # Calendar format alone cannot establish that an event is a birth.
        if best == P.DOB and expected is None:
            kind = None
            confidence = .8 if col.name.lower().endswith(("_on", "_at", "_ts")) else .45
        else:
            kind = best
            confidence = .82 * rate(best) + (.08 if kind == expected else 0.)
            if kind in (P.AADHAAR, P.CARD_NUMBER) and valid[kind]:
                boost = .1 * valid[kind] / max(n, 1)
                confidence += boost
                evidence.append(Evidence(source="checksum", detail=f"{valid[kind]} valid checksums",
                                         weight=boost))
            ambiguous = (expected is None and kind != P.ACCOUNT_NUMBER
                         and hits[P.ACCOUNT_NUMBER] == hits[kind] and valid[kind] * 2 < n)
    elif expected is None:
        # Avoid approving an unknown column merely because no detector matched.
        confidence = .85 if col.primary_key and family == "INTEGER" else .4

    if kind in _MONEY:
        compatible = family in {"INTEGER", "DECIMAL"}
    elif kind == P.DOB:
        compatible = family in {"DATE", "TEXT"}
    else:
        compatible = family == "TEXT" or (family == "INTEGER" and kind in {
            None, P.CUSTOMER_REF, P.ACCOUNT_NUMBER, P.CARD_NUMBER, P.PHONE, P.AADHAAR,
        })
    adjustment = .03 if compatible else -.08
    evidence.append(Evidence(source="type", detail=f"Declared family {family}", weight=adjustment))
    observed = P.FREE_TEXT if kind == P.FREE_TEXT else best
    if hits[observed]:
        evidence.append(Evidence(source="values", detail=f"{hits[observed]} of {n} match {observed}",
                                 weight=rate(observed)))
    conflict = expected is not None and (
        kind != expected or (expected in DETECTORS and rate(expected) < .5)
        or (expected in _MONEY and (
            not compatible or any(not _numeric(value) for value in values)
        ))
        or (expected not in DETECTORS and expected != P.FREE_TEXT and hits[best] > 0)
    )
    confidence = min(1., max(0., confidence + adjustment)) if n else 0.
    review = conflict or ambiguous or confidence < .6
    labels = _labels(kind)
    if col.name.lower() in {"interest_rate", "risk_rating"}:
        labels = labels | {S.FINANCIAL_CONFIDENTIAL}
        evidence.append(Evidence(source="name", detail="Financial terms or risk assessment", weight=.85))
    return ClassificationRecord(
        column=ColumnRef(table=table, column=col.name), data_type=col.data_type,
        labels=labels, pii_type=kind, confidence=confidence,
        status=ReviewStatus.NEEDS_REVIEW if review else ReviewStatus.AUTO,
        evidence=tuple(evidence), sample_size=n, match_rate=rate(observed),
        classifier_version=version,
    )


class Classifier:
    version = "1.1.0"

    def classify(self, adapter: DatabaseAdapter, *, sample_size: int = 200) -> list[ClassificationRecord]:
        if sample_size < 1:
            raise ValueError("sample_size must be positive")
        records: list[ClassificationRecord] = []
        for table in adapter.introspect().tables:
            for col in table.columns:
                samples = adapter.sample(table.name, col.name, limit=sample_size)
                values = [str(value).strip() for value in samples if value is not None]
                records.append(_classify(table.name, col, values, self.version))
        return records
