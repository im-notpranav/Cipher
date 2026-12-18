"""Create or verify an audit checkpoint stored in a separate trusted location."""

import argparse
import hashlib
import hmac
import json
import os
from pathlib import Path

from cipher.api import Runtime
from cipher.contracts import AuditWriteError


def signature(key: str, seq: int, digest: str) -> str:
    return hmac.new(
        bytes.fromhex(key),
        f"cipher-checkpoint-v1:{seq}:{digest}".encode(),
        hashlib.sha256,
    ).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["create", "verify"])
    parser.add_argument("path", type=Path)
    args = parser.parse_args()
    key = os.environ.get("CIPHER_HMAC_KEY", "")
    if len(key) < 64:
        parser.error("Set the server HMAC key.")
    try:
        rt = Runtime()
        if not rt.audit.verify().ok:
            return 1
        if args.action == "create":
            head = rt.audit.list(limit=1)
            if not head:
                return 1
            seq, digest = head[0].seq, head[0].hash
            payload = {
                "seq": seq,
                "hash": digest,
                "signature": signature(key, seq, digest),
            }
            with args.path.open("x", encoding="utf-8") as f:
                json.dump(payload, f)
            return 0
        payload = json.loads(args.path.read_text(encoding="utf-8"))
        seq, digest = payload["seq"], payload["hash"]
        if (
            type(seq) is not int
            or seq < 1
            or not hmac.compare_digest(
                signature(key, seq, digest), payload["signature"]
            )
        ):
            return 1
        events = rt.audit.list(limit=1, before_seq=seq + 1)
        return (
            0
            if events
            and events[0].seq == seq
            and hmac.compare_digest(events[0].hash, digest)
            else 1
        )
    except (AuditWriteError, OSError, ValueError, KeyError, TypeError):
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
