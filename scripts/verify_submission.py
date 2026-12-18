"""Run submission checks using the official pack. Run from the repository root."""

import argparse
import hashlib
import html
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHA = "8e7434d09b2cafb974499fa64121ad1bd6b6ee5000d587a6ea8cf488afa68dce"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pack", type=Path, default=os.getenv("CIPHER_SAFFRON_PACK"))
    args = parser.parse_args()
    source = ROOT / "data/saffron_bank.sqlite"
    if not args.pack or not args.pack.is_file() or not source.is_file():
        parser.error("Provide the official zip and build the SQLite source first.")
    if hashlib.sha256(source.read_bytes()).hexdigest() != SHA:
        parser.error("Official SQLite fingerprint mismatch.")
    env = os.environ.copy()
    env["CIPHER_SAFFRON_PACK"] = str(args.pack.resolve())
    npm = shutil.which("npm")
    if not npm:
        parser.error("npm is required.")
    checks = [
        ("Python tests", [sys.executable, "-m", "pytest", "-q", "-ra"]),
        (
            "PostgreSQL and official dataset",
            [
                sys.executable,
                "-m",
                "pytest",
                "-q",
                "-ra",
                "tests/postgres/live.py",
                "tests/postgres/saffron.py",
            ],
        ),
        ("Web build", [npm, "--prefix", "web", "run", "build"]),
        ("Web lint", [npm, "--prefix", "web", "run", "lint"]),
        ("Web tests", [npm, "--prefix", "web/e2e", "test"]),
        ("Browser workflows", [sys.executable, "web/e2e/employee.py"]),
    ]
    results = []
    for name, command in checks:
        try:
            proc = subprocess.run(
                command,
                check=False,
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=900,
            )
            passed = proc.returncode == 0
            import re

            if "pytest" in command and re.search(
                r"\b\d+ (?:skipped|deselected|xfailed|xpassed)\b", proc.stdout
            ):
                passed = False
        except (OSError, subprocess.TimeoutExpired):
            passed = False
        results.append({"check": name, "passed": passed})
        print(name, "PASS" if passed else "FAIL", flush=True)
    report = {"dataset_sha256": SHA, "checks": results}
    target = ROOT / "docs/reports"
    target.mkdir(exist_ok=True)
    (target / "submission.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )
    rows = "".join(
        "<li>"
        + html.escape(r["check"])
        + " — "
        + ("PASS" if r["passed"] else "FAIL")
        + "</li>"
        for r in results
    )
    (target / "submission.html").write_text(
        "<!doctype html><meta charset=utf-8><title>Cipher verification</title><h1>Cipher verification</h1><ul>"
        + rows
        + "</ul><p>Official SQLite SHA-256 "
        + SHA
        + "</p>",
        encoding="utf-8",
    )
    return 0 if all(r["passed"] for r in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
