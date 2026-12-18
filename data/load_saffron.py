"""Install the organisers' Saffron Bank dataset as data/saffron_bank.sqlite.

    python data/load_saffron.py --pack path/to/B1_Smart_Data_Masking_PII.zip
    python data/load_saffron.py --pack path/to/B1_Smart_Data_Masking_PII      # extracted folder

Copies the pack's ready-made SQLite database (sql/sqlite/saffron_bank.db), or rebuilds it from
sql/sqlite/saffron_bank.sql when the .db is missing, then checks every table's row count.
The file is ignored by git (data/*.sqlite). Cipher opens it read-only; it is never modified.
"""

from __future__ import annotations

import argparse
import shutil
import sqlite3
import sys
import zipfile
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

OUT = Path(__file__).with_name("saffron_bank.sqlite")
ROWS = {
    "branches": 60,
    "customers": 5_000,
    "kyc_records": 5_400,
    "international_customers": 300,
    "accounts": 8_000,
    "cards": 6_000,
    "transactions": 100_000,
    "support_tickets": 3_000,
    "loan_applications": 1_500,
}
DB_NAME, SQL_NAME = "sql/sqlite/saffron_bank.db", "sql/sqlite/saffron_bank.sql"


def _find(root: Path, name: str) -> Path | None:
    return next(
        (p for p in root.rglob(Path(name).name) if p.as_posix().endswith(name)), None
    )


def _build(source: Path, target: Path) -> None:
    db_file = _find(source, DB_NAME)
    if db_file:
        shutil.copyfile(db_file, target)
        return
    script = _find(source, SQL_NAME)
    if not script:
        raise SystemExit(f"Neither {DB_NAME} nor {SQL_NAME} found in the pack")
    with closing(sqlite3.connect(target)) as db:
        db.executescript(script.read_text(encoding="utf-8"))
        db.commit()


def _check(path: Path) -> None:
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)) as db:
        for table, expected in ROWS.items():
            found = db.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]
            if found != expected:
                raise SystemExit(
                    f"{table}: expected {expected:,} rows, found {found:,}"
                )
            print(f"  {table:<26}{found:>9,}")


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "--pack",
        type=Path,
        required=True,
        help="the organisers' zip or its extracted folder",
    )
    ap.add_argument("--out", type=Path, default=OUT)
    args = ap.parse_args()
    if args.out.exists():
        ap.error("Output already exists. Choose a new --out path.")
    if not args.pack.exists():
        print(f"Pack not found: {args.pack}", file=sys.stderr)
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.out.parent) as work:
        root = Path(work) / "pack"
        if args.pack.is_dir():
            root = args.pack
        else:
            with zipfile.ZipFile(args.pack) as archive:
                members = [
                    m for m in archive.namelist() if m.endswith((DB_NAME, SQL_NAME))
                ]
                for member in members:
                    if ".." in Path(member).parts or Path(member).is_absolute():
                        raise SystemExit(f"Unsafe path in zip: {member}")
                archive.extractall(root, members)
        staged = Path(work) / "saffron_bank.sqlite"
        _build(root, staged)
        _check(staged)
        # Exclusive creation keeps an existing source database untouched.
        with staged.open("rb") as source, args.out.open("xb") as destination:
            shutil.copyfileobj(source, destination)
    print(f"Installed {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
