"""Persistence and benchmark reporting. The caller owns the app DB transaction."""

import csv
import hashlib
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from cipher.contracts import ClassificationRecord, ReviewStatus, Sensitivity


def sqlite_identity(path: Path) -> str:
    file = path.stat()
    return hashlib.sha256(
        f"{path.resolve()}:{file.st_dev}:{file.st_ino}".encode()
    ).hexdigest()


def read_scan(
    db: sqlite3.Connection, connection: str, *, identity: str | None = None
) -> tuple[str | None, str | None, list[ClassificationRecord]]:
    db.execute(
        "CREATE TABLE IF NOT EXISTS scan_sources(connection TEXT PRIMARY KEY, identity TEXT)"
    )
    db.execute("""CREATE TABLE IF NOT EXISTS classifications(
        connection TEXT, key TEXT, record TEXT NOT NULL, PRIMARY KEY(connection,key))""")
    db.execute(
        "CREATE TABLE IF NOT EXISTS scans(connection TEXT PRIMARY KEY, at TEXT, version TEXT)"
    )
    if (
        identity is not None
        and not db.execute(
            "SELECT 1 FROM scan_sources WHERE connection=? AND identity=?",
            (connection, identity),
        ).fetchone()
    ):
        return None, None, []
    stamp = db.execute(
        "SELECT at,version FROM scans WHERE connection=?", (connection,)
    ).fetchone()
    # Classifier emits records in schema order. Preserve that order for wildcard previews.
    rows = db.execute(
        "SELECT record FROM classifications WHERE connection=? ORDER BY rowid",
        (connection,),
    )
    return (
        stamp[0] if stamp else None,
        stamp[1] if stamp else None,
        [ClassificationRecord.model_validate_json(row[0]) for row in rows],
    )


def save_scan(
    db: sqlite3.Connection,
    connection: str,
    version: str,
    records: list[ClassificationRecord],
    *,
    identity: str | None = None,
) -> None:
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    db.execute("""CREATE TABLE IF NOT EXISTS detections(
        connection TEXT, key TEXT, record TEXT, PRIMARY KEY(connection,key))""")
    prior = {
        key: ClassificationRecord.model_validate_json(raw)
        for key, raw in db.execute(
            "SELECT key,record FROM detections WHERE connection=?", (connection,)
        )
    }
    db.execute("DELETE FROM detections WHERE connection=?", (connection,))
    old = {r.column.key: r for r in read_scan(db, connection, identity=identity)[2]}
    if identity is not None:
        db.execute(
            "INSERT OR REPLACE INTO scan_sources VALUES(?,?)", (connection, identity)
        )
    db.execute("DELETE FROM classifications WHERE connection=?", (connection,))
    for record in records:
        key = record.column.key
        db.execute(
            "INSERT INTO detections VALUES(?,?,?)",
            (connection, key, record.model_dump_json()),
        )
        previous = old.get(key)
        detected = prior.get(key, previous)
        if previous and previous.status == ReviewStatus.NEEDS_REVIEW:
            record = record.model_copy(update={"status": ReviewStatus.NEEDS_REVIEW})
        elif previous and previous.status in {
            ReviewStatus.CONFIRMED,
            ReviewStatus.OVERRIDDEN,
        }:
            if (
                detected
                and previous.data_type == record.data_type
                and detected.labels == record.labels
                and detected.pii_type == record.pii_type
                and detected.status == record.status
            ):
                record = record.model_copy(
                    update={
                        "labels": previous.labels,
                        "pii_type": previous.pii_type,
                        "status": previous.status,
                    }
                )
            else:
                record = record.model_copy(update={"status": ReviewStatus.NEEDS_REVIEW})
        db.execute(
            "INSERT INTO classifications VALUES(?,?,?)",
            (connection, key, record.model_dump_json()),
        )
    db.execute(
        "INSERT OR REPLACE INTO scans VALUES(?,?,?)",
        (connection, datetime.now(UTC).isoformat(), version),
    )


def report(records: list[ClassificationRecord], truth: Path) -> str:
    with truth.open(encoding="utf-8", newline="") as stream:
        expected = {
            f"{row['table']}.{row['column']}".lower(): row["labels"].split("|")
            for row in csv.DictReader(stream)
        }
    if set(expected) != {r.column.key for r in records}:
        raise ValueError("Benchmark schema mismatch")
    lines = [
        "# SQLite discovery benchmark",
        "",
        f"Classifier {records[0].classifier_version} scored {len(records)} columns against tests/{truth.name}.",
        "Scores include provisional labels pending review. No manual overrides were applied.",
        "",
        "| Label | TP | FP | FN | Precision | Recall |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for label in Sensitivity:
        target = {key for key, labels in expected.items() if label in labels}
        predicted = {r.column.key for r in records if label in r.labels}
        tp = len(target & predicted)
        lines.append(
            f"| {label} | {tp} | {len(predicted - target)} | {len(target - predicted)} | "
            f"{tp / max(1, len(predicted)):.4f} | {tp / max(1, len(target)):.4f} |"
        )
    lines.extend(
        [
            "",
            f"{sum(r.is_restricted_pending_review for r in records)} columns require human review.",
            "The gateway denies pending columns unless an explicit column rule applies.",
        ]
    )
    return "\n".join(lines) + "\n"
