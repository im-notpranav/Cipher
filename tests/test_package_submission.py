"""The submission packager keeps the required ZIP layout and refuses unsafe files."""

import importlib.util
from pathlib import Path, PurePosixPath

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "package_submission.py"
spec = importlib.util.spec_from_file_location("package_submission", SCRIPT)
assert spec and spec.loader
packager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)


def test_root_files_stay_at_root_and_code_moves_into_full_code() -> None:
    assert packager.archive_name(PurePosixPath("README.md")) == "README.md"
    assert packager.archive_name(PurePosixPath(".gitignore")) == ".gitignore"
    assert (
        packager.archive_name(PurePosixPath("cipher/api/auth.py"))
        == "FULL_CODE/cipher/api/auth.py"
    )
    assert (
        packager.archive_name(PurePosixPath(".env.example")) == "FULL_CODE/.env.example"
    )


def test_readme_relative_links_point_into_full_code() -> None:
    text = "[API](docs/api.md) [site](https://example.com) [top](#run)"
    assert packager.point_links_into_code_dir(text) == (
        "[API](FULL_CODE/docs/api.md) [site](https://example.com) [top](#run)"
    )


def test_databases_env_files_and_dependencies_are_refused(tmp_path: Path) -> None:
    names = [
        "data/bank.sqlite",
        "demo_app.db",
        ".env",
        ".env.local",
        "web/node_modules/x/index.js",
        ".venv/pyvenv.cfg",
        "web/dist/index.html",
        ".claude/launch.json",
    ]
    for name in names:
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text("x")
    problems = packager.find_problems([PurePosixPath(n) for n in names], tmp_path)
    assert len(problems) == len(names)


def test_env_example_and_ordinary_source_are_accepted(tmp_path: Path) -> None:
    for name in (".env.example", "cipher/x.py"):
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text("CIPHER_HMAC_KEY=\n")
    files = [PurePosixPath(".env.example"), PurePosixPath("cipher/x.py")]
    assert packager.find_problems(files, tmp_path) == []


def test_credential_shaped_text_is_refused(tmp_path: Path) -> None:
    fake = "-----BEGIN RSA " + "PRIVATE KEY-----"
    (tmp_path / "key.txt").write_text(fake)
    assert packager.find_problems([PurePosixPath("key.txt")], tmp_path)
