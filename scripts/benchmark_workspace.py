"""Measure local employee API latency using a disposable application database."""

import argparse
import os
import secrets
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter

from fastapi.testclient import TestClient

from cipher.api import auth, create_app
from cipher.contracts import Principal


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path("data/saffron_bank.sqlite"))
    parser.add_argument("--reference", default="CIF-007IS5OP")
    parser.add_argument("--iterations", type=int, default=20)
    parser.add_argument("--workers", type=int, default=1)
    args = parser.parse_args()
    if (
        not args.source.is_file()
        or not 1 <= args.iterations <= 1000
        or not 1 <= args.workers <= 16
    ):
        parser.error("Provide an existing source and 1 to 1000 iterations")

    with TemporaryDirectory() as temp:
        password = secrets.token_urlsafe(20)
        os.environ.pop("CIPHER_PG_DSN", None)
        os.environ.update(
            CIPHER_DEMO="1",
            CIPHER_DEV="1",
            CIPHER_APP_DB=str(Path(temp) / "app.db"),
            CIPHER_SQLITE_PATH=str(args.source.resolve()),
            CIPHER_HMAC_KEY=secrets.token_hex(32),
        )
        app = create_app()
        rt = app.state.runtime
        auth.seed(rt, password)
        rt.scan(
            Principal(user_id="meera", display_name="Admin", role="security_admin"),
            "bank-sqlite",
        )

        def measure(_: int) -> list[float]:
            with TestClient(app) as client:
                client.get("/api/auth/me")
                client.headers["X-Cipher-CSRF"] = client.cookies["cipher_csrf"]
                client.post(
                    "/api/auth/login", json={"username": "arjun", "password": password}
                ).raise_for_status()
                client.headers["X-Cipher-CSRF"] = client.cookies["cipher_csrf"]
                times = []
                for _ in range(args.iterations):
                    start = perf_counter()
                    client.post(
                        "/api/work/search",
                        json={"task": "contact", "text": args.reference},
                    ).raise_for_status()
                    times.append((perf_counter() - start) * 1000)
                return times

        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            times = sorted(
                t for batch in pool.map(measure, range(args.workers)) for t in batch
            )
        p95 = times[(95 * len(times) + 99) // 100 - 1]
        print(
            f"Contact search: median {median(times):.1f} ms, p95 {p95:.1f} ms ({len(times)} requests, {args.workers} workers)"
        )


if __name__ == "__main__":
    main()
