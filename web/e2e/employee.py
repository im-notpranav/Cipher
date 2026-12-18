"""Isolated browser integration test against a production build and disposable app database."""

import os
import secrets
import socket
import subprocess
import threading
import time
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn
from fastapi.staticfiles import StaticFiles

from cipher.api import auth, create_app
from cipher.contracts import Principal


def main() -> None:
    web = Path(__file__).resolve().parents[1]
    with TemporaryDirectory() as temp, socket.socket() as sock:
        password = secrets.token_urlsafe(18)
        os.environ.pop("CIPHER_PG_DSN", None)
        os.environ.update(
            CIPHER_DEV="1",
            CIPHER_DEMO="1",
            CIPHER_APP_DB=str(Path(temp) / "case.db"),
            CIPHER_HMAC_KEY=secrets.token_hex(32),
            CIPHER_SQLITE_PATH=str(web.parent / "data/saffron_bank.sqlite"),
        )
        api = create_app()
        rt = api.state.runtime
        auth.seed(rt, password)
        rt.scan(
            Principal(user_id="meera", role="security_admin", display_name="Admin"),
            "bank-sqlite",
        )
        from fastapi import FastAPI

        server_app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
        # Keep /api paths intact for the session middleware.
        server_app.mount("/assets", StaticFiles(directory=web / "dist/assets"))
        from fastapi.responses import FileResponse

        @server_app.get("/")
        def index() -> FileResponse:
            return FileResponse(web / "dist/index.html")

        server_app.mount("/", api)
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(
            uvicorn.Config(server_app, access_log=False, log_level="error")
        )
        thread = threading.Thread(
            target=server.run, kwargs={"sockets": [sock]}, daemon=True
        )
        thread.start()
        try:
            for _ in range(150):
                if server.started:
                    break
                time.sleep(0.05)
            env = dict(
                os.environ,
                CIPHER_TEST_PASSWORD=password,
                CIPHER_BROWSER_URL=f"http://127.0.0.1:{sock.getsockname()[1]}",
            )
            subprocess.run(
                ["node", str(web / "e2e/employee.browser.mjs")],
                check=True,
                env=env,
                timeout=150,
            )
        finally:
            server.should_exit = True
            thread.join(timeout=5)


if __name__ == "__main__":
    main()
