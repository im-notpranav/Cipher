from unittest.mock import Mock

import pytest

from cipher.contracts import (
    ColumnInfo,
    DatabaseAdapter,
    Engine,
    SchemaInfo,
    TableInfo,
)
from cipher.contracts import PiiType as P
from cipher.contracts import ReviewStatus as Status
from cipher.contracts import Sensitivity as S
from cipher.discovery import Classifier, TextScrubber
from cipher.discovery.detectors import DETECTORS, Match


@pytest.mark.parametrize(
    "kind,positive,negative",
    [
        (P.PAN, "ABCPD1234E", "ABC1234E"),
        (P.AADHAAR, "2345 6789 0124", "23456789012"),
        (P.PHONE, "+91 9876543210", "5876543210"),
        (P.EMAIL, "some.body+tag@example.org", "some@"),
        (P.CARD_NUMBER, "4111-1111 1111-1111", "411111111111"),
        (P.ACCOUNT_NUMBER, "123456789", "1234567890123456789"),
        (P.IFSC, "HDFC0001234", "HDFC1001234"),
        (P.UPI_ID, "some.body@okaxis", "some@example.org"),
        (P.PASSPORT, "A1234567", "AA1234567"),
        (P.VOTER_ID, "ABC1234567", "ABC123456"),
        (P.GSTIN, "27ABCPD1234E1Z5", "27ABCPD1234E1X5"),
        (P.DOB, "29/02/2000", "2023-02-29"),
    ],
)
def test_formats(kind: P, positive: str, negative: str) -> None:
    detector = DETECTORS[kind]
    assert detector(positive) == Match(True, True if detector.checksum else None)
    assert detector(negative) == Match(False)


@pytest.mark.parametrize(
    "kind,value",
    [
        (P.CARD_NUMBER, "4111111111111112"),
        (P.AADHAAR, "234567890125"),
    ],
)
def test_failed_checksum_still_matches(kind: P, value: str) -> None:
    assert DETECTORS[kind](value) == Match(True, False)


def test_scrub() -> None:
    text = (
        "Anita: ABCPD1234E, +919876543210, test@example.org, 4111-1111-1111-1112, "
        "2345 6789 0125, some.body@ybl, A-C 123456789012, 123456789."
    )
    expected = "Anita: [PAN], [PHONE], [EMAIL], [CARD], [AADHAAR], [UPI], A-C [ACCOUNT], [ACCOUNT]."
    scrubber = TextScrubber()
    assert scrubber.scrub(text) == expected
    assert scrubber.scrub(expected) == expected


def stub(name: str, values: list[str]) -> Mock:
    adapter = Mock(spec=DatabaseAdapter)
    adapter.introspect.return_value = SchemaInfo(
        engine=Engine.SQLITE,
        connection="test",
        tables=(
            TableInfo(
                name="sample", columns=(ColumnInfo(name=name, data_type="TEXT"),)
            ),
        ),
    )
    adapter.sample.return_value = values
    return adapter


def test_conflict_and_private_evidence() -> None:
    values = ["234567890124", "234567890125"]
    adapter = stub("email", values)
    (record,) = Classifier().classify(adapter, sample_size=2)
    adapter.sample.assert_called_once_with("sample", "email", limit=2)
    assert record.pii_type == P.AADHAAR
    assert record.status == Status.NEEDS_REVIEW
    assert all(value not in record.model_dump_json() for value in values)
    assert any(e.source == "checksum" for e in record.evidence)
    (broken,) = Classifier().classify(stub("email", [values[1]] * 2))
    assert broken.confidence < record.confidence


def test_free_text_threshold() -> None:
    value = "Contact the office at secret@example.org tomorrow."
    values = [value] + ["A routine note without identifiers."] * 19
    (record,) = Classifier().classify(stub("field", values))
    assert record.pii_type == P.FREE_TEXT and record.labels == {S.PII_HIGH}
    assert record.match_rate == 0.05 and "secret" not in record.model_dump_json()
    (below,) = Classifier().classify(stub("field", [*values, "plain"]))
    assert below.pii_type is None and below.status == Status.NEEDS_REVIEW


def test_empty_or_inconsistent_sample() -> None:
    for values in ([], ["no match"]):
        (record,) = Classifier().classify(stub("pan", values))
        assert record.status == Status.NEEDS_REVIEW
    with pytest.raises(ValueError):
        Classifier().classify(stub("field", []), sample_size=0)


def test_short_identifier_in_long_text_column() -> None:
    values = ["Call 9876543210"] + ["Ordinary customer service note."] * 19
    (record,) = Classifier().classify(stub("memo", values))
    assert record.pii_type == P.FREE_TEXT and record.match_rate == 0.05


def test_mixed_public_reference_requires_review() -> None:
    (record,) = Classifier().classify(stub("customer_id", ["1", "2", "ABCPD1234E"]))
    assert record.status == Status.NEEDS_REVIEW


def test_ambiguous_digits() -> None:
    values = ["234567890125"] * 5
    (unknown,) = Classifier().classify(stub("field", values))
    (account,) = Classifier().classify(stub("acct", values))
    assert unknown.status == Status.NEEDS_REVIEW
    assert account.pii_type == P.ACCOUNT_NUMBER and account.status == Status.AUTO


def test_structured_and_signed_text() -> None:
    scrubber = TextScrubber()
    text = '{"metadata":[{"father_name":"Example Person"}]}'
    assert scrubber.scrub(text) == "[PRIVATE]"
    assert scrubber.contains_identifier(text)
    assert scrubber.scrub("Regards, example person") == "Regards, [NAME]"
    assert (
        scrubber.scrub("Caller: Example Person, phone 9999912345")
        == "Caller: [NAME], phone [PHONE]"
    )
