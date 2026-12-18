"""Discovery on the organisers' Saffron Bank dataset (data/saffron_bank.sqlite).

The file is not in git. Build it with `python data/load_saffron.py --pack <zip or folder>`.
"""

import csv
from pathlib import Path

import pytest

from cipher.adapters.sqlite import SQLiteAdapter
from cipher.contracts import ClassificationRecord, PiiType, ReviewStatus, Sensitivity
from cipher.discovery import Classifier

ROOT = Path(__file__).resolve().parents[2]
DB = ROOT / "data/saffron_bank.sqlite"
TRUTH = ROOT / "tests/ground_truth_saffron.csv"

pytestmark = pytest.mark.skipif(
    not DB.exists(), reason="run data/load_saffron.py first"
)


@pytest.fixture(scope="module")
def records() -> dict[str, ClassificationRecord]:
    return {
        r.column.key: r
        for r in Classifier().classify(SQLiteAdapter(DB, "saffron-sqlite"))
    }


@pytest.fixture(scope="module")
def truth() -> dict[str, dict[str, str]]:
    with TRUTH.open(encoding="utf-8", newline="") as stream:
        return {
            f"{r['table']}.{r['column']}".lower(): r for r in csv.DictReader(stream)
        }


def test_truth_covers_every_column(records, truth) -> None:
    assert records.keys() == truth.keys()
    assert len(truth) == 120


@pytest.mark.parametrize("label", list(Sensitivity))
def test_label_precision_and_recall(records, truth, label: Sensitivity) -> None:
    expected = {k for k, row in truth.items() if label in row["labels"].split("|")}
    predicted = {k for k, rec in records.items() if label in rec.labels}
    assert predicted - expected == set(), "false positives"
    assert expected - predicted == set(), "missed columns"


def test_pii_types_of_sensitive_columns(records, truth) -> None:
    wrong = {
        k: (records[k].pii_type, row["pii_type"])
        for k, row in truth.items()
        if row["labels"] and (records[k].pii_type or "") != row["pii_type"]
    }
    assert wrong == {}


def test_traps(records) -> None:
    # SSN in three formats, including bare digits: found by name and format.
    assert records["international_customers.ssn"].pii_type == PiiType.SSN
    assert records["international_customers.ssn"].status == ReviewStatus.AUTO
    # Aadhaar values here deliberately fail Verhoeff: format and name still identify them.
    assert records["kyc_records.aadhaar_no"].pii_type == PiiType.AADHAAR
    # A badly named column of PANs.
    assert records["loan_applications.col_7"].pii_type == PiiType.PAN
    # Reference numbers shaped like Aadhaar or card numbers, with random checksums.
    for key in ("transactions.rrn", "transactions.txn_id"):
        assert (
            records[key].labels == frozenset()
            and records[key].status == ReviewStatus.AUTO
        )
    # A reference field where a third of the rows hold card numbers further down the table.
    assert records["transactions.ref_no"].pii_type == PiiType.CARD_NUMBER
    assert records["transactions.ref_no"].status == ReviewStatus.NEEDS_REVIEW
    # Published branch contact details are not personal data.
    for column in ("addr", "branch_phone", "branch_email", "pincode"):
        assert records[f"branches.{column}"].labels == frozenset()
    # Relationship words next to a name column are not names.
    assert records["accounts.nominee_rel"].pii_type is None


def test_no_values_in_records(records) -> None:
    dumped = "".join(r.model_dump_json() for r in records.values())
    for fragment in ("@saffronupi", "+91", "0000K", "555-01"):
        assert fragment not in dumped


def test_scrub_official_signatures() -> None:
    import sqlite3
    from contextlib import closing

    from cipher.discovery import TextScrubber

    scrubber = TextScrubber()
    with closing(sqlite3.connect(DB.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        found = sum(
            name.casefold() in scrubber.scrub(text).casefold()
            for message, notes, name in db.execute(
                "SELECT ticket_text,notes,cust_nm FROM support_tickets JOIN customers USING(customer_id)"
            )
            for text in (message, notes)
            if text
        )
    assert found == 0
