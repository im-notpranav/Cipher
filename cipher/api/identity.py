"""Local authenticator verification and per-user capabilities."""

import base64
import binascii
import hmac
import os
import sqlite3
import time

from .errors import Failure


def demo() -> bool:
    return os.getenv("CIPHER_DEMO") == "1"


def accept_code(db: sqlite3.Connection, name: str, code: str) -> bool:
    if demo():
        return True
    try:
        key = base64.b32decode(
            os.getenv("CIPHER_TOTP_" + name.upper(), "").strip(), casefold=True
        )
    except (ValueError, binascii.Error):
        return False
    if len(key) < 20 or not code.isascii():
        return False
    step = int(time.time() // 30)
    digest = hmac.digest(key, step.to_bytes(8, "big"), "sha1")
    offset = digest[-1] & 15
    number = int.from_bytes(digest[offset : offset + 4], "big") & 0x7FFFFFFF
    if not hmac.compare_digest(code, f"{number % 1000000:06}"):
        return False
    return (
        db.execute(
            """INSERT INTO used_codes VALUES(?,?) ON CONFLICT(username)
        DO UPDATE SET step=excluded.step WHERE used_codes.step<excluded.step""",
            (name, step),
        ).rowcount
        == 1
    )


def technical(db: sqlite3.Connection, name: str) -> bool:
    return bool(
        db.execute(
            "SELECT 1 FROM employee_access WHERE username=? AND technical=1 AND suspended=0",
            (name,),
        ).fetchone()
    )


def require_console(db: sqlite3.Connection, name: str) -> None:
    if not technical(db, name):
        raise Failure("PERMISSION", 403)
