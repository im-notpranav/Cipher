"""Verify the complete suite leaves the stand-in bank unchanged."""

import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

from cipher.adapters.sqlite import SQLiteAdapter
from cipher.contracts import TableFingerprint


@pytest.fixture(scope="session", autouse=True)
def unchanged_bank() -> Iterator[None]:
    root = Path(__file__).resolve().parents[1]
    bank = root / "data/bank.sqlite"
    if not bank.exists():
        subprocess.run([sys.executable, str(root / "data/generate.py")], check=True)
    adapter = SQLiteAdapter(bank)

    def fingerprints() -> dict[str, TableFingerprint]:
        return {
            table.name: adapter.fingerprint(table.name)
            for table in adapter.introspect().tables
        }

    before = fingerprints()
    assert before
    yield
    assert fingerprints() == before
