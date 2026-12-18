"""Pytest fixtures for the gateway spec. Data, fakes and the construction API: gateway_fixtures.py."""

from __future__ import annotations

from pathlib import Path

import pytest
from gateway_fixtures import (
    CONNECTION,
    PRINCIPALS,
    FakeAdapter,
    MemorySink,
    make_gateway,
)

# The suite is collected once cipher/gateway exists, so `pytest` stays green before phase 2.
if not (
    Path(__file__).resolve().parents[2] / "cipher" / "gateway" / "__init__.py"
).exists():
    collect_ignore_glob = ["test_*.py"]


@pytest.fixture
def adapter() -> FakeAdapter:
    return FakeAdapter()


@pytest.fixture
def sink() -> MemorySink:
    return MemorySink()


@pytest.fixture
def gw(adapter: FakeAdapter, sink: MemorySink):
    return make_gateway(adapter=adapter, audit=sink)


@pytest.fixture
def run(gw):
    """run(role, sql) -> MaskingResult, as that role's test principal."""

    def _run(role: str, sql: str, **kw):
        return gw.run(PRINCIPALS[role], sql, connection=CONNECTION, **kw)

    return _run
