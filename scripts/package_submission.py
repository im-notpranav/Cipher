"""Build the ZENITH 2K26 submission ZIP from a fresh clone of the repository.

    python scripts/package_submission.py --team-id ZE26XXX
    python scripts/package_submission.py --team-id ZE26XXX --source https://github.com/<owner>/Cipher.git

The ZIP root holds README.md, .gitignore and FULL_CODE/ (all source, tests and dependency
files), as the submission guidelines require. BFSI-01 asks for no prediction files, so there is
no submission/ folder. Only committed files are packaged: commit first. The build stops if the
clone contains a database, an environment file, installed dependencies, build output or
anything that looks like a credential.
"""

from __future__ import annotations

import argparse
import hashlib
import re
import shutil
import subprocess
import sys
import zipfile
from collections.abc import Callable
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
ROOT_FILES = ("README.md", ".gitignore")
CODE_DIR = "FULL_CODE"
ID_PATTERN = re.compile(r"^[A-Z0-9]{2,20}$")

FORBIDDEN_NAMES = re.compile(
    r"(^|/)(\.venv|venv|node_modules|dist|build|__pycache__|\.pytest_cache|\.ruff_cache"
    r"|\.claude|\.idea|\.vscode)(/|$)"
    r"|\.(db|sqlite|sqlite3|dump|pyc|log)$"
    r"|(^|/)\.env(\.(?!example$)[^/]*)?$"
    r"|\.egg-info(/|$)"
)
SECRET_PATTERNS = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----"
    r"|\bAKIA[0-9A-Z]{16}\b"
    r"|\bsk-[A-Za-z0-9_-]{20,}"
    r"|\bgh[pousr]_[A-Za-z0-9]{30,}"
    r"|\bxox[abp]-[A-Za-z0-9-]{10,}"
)
RELATIVE_LINK = re.compile(r"\]\((?!https?://|#|mailto:)([^)\s]+)\)")


def fresh_clone(source: str, ref: str, target: Path) -> None:
    """Clone `source` at `ref` into `target` and drop the git metadata."""
    subprocess.run(
        ["git", "clone", "--quiet", "--no-local", source, str(target)], check=True
    )
    subprocess.run(["git", "-C", str(target), "checkout", "--quiet", ref], check=True)
    shutil.rmtree(target / ".git", onexc=_make_writable_and_retry)


def _make_writable_and_retry(
    func: Callable[[str], object], path: str, _exc: BaseException
) -> None:
    """Git marks pack files read-only; Windows needs them writable before deletion."""
    Path(path).chmod(0o700)
    func(path)


def find_problems(files: list[PurePosixPath], base: Path) -> list[str]:
    """Return a reason for every file that must not be submitted."""
    problems = []
    for rel in files:
        text = rel.as_posix()
        if FORBIDDEN_NAMES.search(text):
            problems.append(f"{text}: excluded file type")
            continue
        data = (base / rel).read_bytes()
        is_text = b"\0" not in data[:1024]
        if is_text and SECRET_PATTERNS.search(data.decode("utf-8", "ignore")):
            problems.append(f"{text}: looks like a credential")
    return problems


def point_links_into_code_dir(readme: str) -> str:
    """Prefix relative Markdown links with FULL_CODE/ so they resolve inside the ZIP."""
    return RELATIVE_LINK.sub(lambda m: f"]({CODE_DIR}/{m.group(1)})", readme)


def archive_name(path: PurePosixPath) -> str:
    """Map a repository path to its place in the ZIP."""
    if path.as_posix() in ROOT_FILES:
        return path.as_posix()
    return f"{CODE_DIR}/{path.as_posix()}"


def write_zip(clone: Path, files: list[PurePosixPath], out: Path) -> None:
    """Write every file under its ZIP path, rewriting README links for the new layout."""
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
        for rel in files:
            data = (clone / rel).read_bytes()
            if rel.as_posix() == "README.md":
                data = point_links_into_code_dir(data.decode("utf-8")).encode("utf-8")
            bundle.writestr(archive_name(rel), data)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--team-id", required=True, help="assigned team ID, e.g. ZE26H01"
    )
    parser.add_argument(
        "--usecase-id", default="BFSI01", help="use case ID (default BFSI01)"
    )
    parser.add_argument(
        "--source", default=str(ROOT), help="repository path or GitHub URL"
    )
    parser.add_argument(
        "--ref", default="HEAD", help="commit, branch or tag to package"
    )
    parser.add_argument("--out", type=Path, default=ROOT / "dist_submission")
    args = parser.parse_args()
    for label, value in (("team ID", args.team_id), ("use case ID", args.usecase_id)):
        if not ID_PATTERN.match(value):
            parser.error(f"{label} must be 2-20 capital letters or digits")

    args.out.mkdir(parents=True, exist_ok=True)
    out = args.out / f"{args.team_id}_{args.usecase_id}.zip"
    with TemporaryDirectory() as tmp:
        clone = Path(tmp) / "clone"
        fresh_clone(args.source, args.ref, clone)
        files = sorted(
            PurePosixPath(p.relative_to(clone).as_posix())
            for p in clone.rglob("*")
            if p.is_file()
        )
        missing = [name for name in ROOT_FILES if PurePosixPath(name) not in files]
        problems = find_problems(files, clone)
        if missing or problems:
            for line in [f"{m}: required at the ZIP root" for m in missing] + problems:
                sys.stderr.write(f"refused: {line}\n")
            return 1
        write_zip(clone, files, out)

    digest = hashlib.sha256(out.read_bytes()).hexdigest()
    size_kb = out.stat().st_size // 1024
    sys.stdout.write(f"{out}\n{len(files)} files, {size_kb} KiB, sha256 {digest}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
