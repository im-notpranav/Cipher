import shutil
import sqlite3
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from cipher.cli.main import app

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def seeded(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("seed") / "seed.db"
    with pytest.MonkeyPatch.context() as env:
        env.setenv("CIPHER_APP_DB", str(path))
        env.setenv("CIPHER_HMAC_KEY", "t" * 32)
        env.setenv("CIPHER_SQLITE_PATH", str(ROOT / "data/bank.sqlite"))
        env.setenv("CIPHER_DEMO_PASSWORD", "test-only")
        env.delenv("CIPHER_PG_DSN", raising=False)
        for command in ("seed-users", "scan"):
            result = CliRunner().invoke(app, [command])
            assert result.exit_code == 0, result.output
    # These fixtures exercise the advanced console under each role.
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(
            "INSERT INTO employee_access(username,technical) SELECT username,1 FROM users WHERE role!='security_admin'"
        )
    return path


@pytest.fixture
def db_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, seeded: Path) -> Path:
    monkeypatch.setenv("CIPHER_DEMO", "1")
    db = tmp_path / "app.db"
    shutil.copyfile(seeded, db)
    monkeypatch.setenv("CIPHER_APP_DB", str(db))
    monkeypatch.setenv("CIPHER_SQLITE_PATH", str(ROOT / "data/bank.sqlite"))
    monkeypatch.setenv("CIPHER_HMAC_KEY", "t" * 32)
    monkeypatch.delenv("CIPHER_PG_DSN", raising=False)
    monkeypatch.delenv("CIPHER_DEV", raising=False)
    return db


@pytest.fixture
def client(db_path: Path) -> Iterator[TestClient]:
    from cipher.api import create_app

    with TestClient(create_app(), base_url="https://testserver") as client:
        yield client
