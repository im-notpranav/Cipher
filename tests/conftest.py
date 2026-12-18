"""Verify the complete suite leaves the stand-in bank unchanged."""

from collections.abc import Iterator
from pathlib import Path

import pytest

from cipher.adapters.sqlite import SQLiteAdapter
from cipher.contracts import TableFingerprint


@pytest.fixture(scope="session", autouse=True)
def unchanged_bank() -> Iterator[None]:
    adapter = SQLiteAdapter(Path(__file__).resolve().parents[1] / "data/bank.sqlite")

    def fingerprints() -> dict[str, TableFingerprint]:
        return {
            table.name: adapter.fingerprint(table.name)
            for table in adapter.introspect().tables
        }

    before = fingerprints()
    assert before
    yield
    assert fingerprints() == before
