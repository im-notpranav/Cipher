import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any

from fastapi import FastAPI

# Demo source: the organisers' Saffron Bank data when loaded (data/load_saffron.py), else the stand-in.
_SOURCE = next(
    (p for p in ("data/saffron_bank.sqlite", "data/bank.sqlite") if Path(p).exists()),
    "data/bank.sqlite",
)


def export(api: FastAPI) -> None:
    items: list[dict[str, Any]] = []
    conn = {"connection": "bank-sqlite"}
    query = dict(conn, sql="SELECT mob_no FROM customers LIMIT 5")
    examples = {
        "/api/auth/login": {"username": "{{username}}", "password": "{{password}}"},
        "/api/query": query,
        "/api/compare": dict(query, roles=["support", "auditor"]),
        "/api/discovery/scan": conn,
        "/api/policies/{role}": "{{policyWithoutVersion}}",
        "/api/policies/preview": '{"policy":{{policy}},"columns":["customers.mob_no"]}',
        "/api/discovery/{table}/{column}": {
            "labels": ["PII_HIGH"],
            "pii_type": "PHONE",
            "status": "CONFIRMED",
        },
    }
    for path, methods in api.openapi()["paths"].items():
        for method, operation in methods.items():
            url = (
                path.replace("{role}", "support")
                .replace("{table}", "customers")
                .replace("{column}", "mob_no")
            )
            if path == "/api/discovery":
                url += "?connection=bank-sqlite"
            request: dict[str, Any] = {
                "method": method.upper(),
                "url": "{{baseUrl}}" + url,
            }
            if method != "get":
                request["header"] = [
                    {"key": "X-Cipher-CSRF", "value": "{{csrf}}"},
                    {"key": "Content-Type", "value": "application/json"},
                ]
                if path in examples:
                    value = examples[path]
                    request["body"] = {
                        "mode": "raw",
                        "raw": value if isinstance(value, str) else json.dumps(value),
                    }
            items.append({"name": operation["summary"], "request": request})
    order = {"Current": 0, "Login": 1, "Logout": 3}
    items.sort(key=lambda i: order.get(i["name"], 2))
    result = {
        "info": {
            "name": "Cipher",
            "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
        },
        "variable": [{"key": "baseUrl", "value": "http://127.0.0.1:8000"}],
        "event": [
            {
                "listen": "prerequest",
                "script": {
                    "type": "text/javascript",
                    "exec": [
                        "pm.variables.set('csrf', pm.cookies.get('cipher_csrf') || '');"
                    ],
                },
            }
        ],
        "item": items,
    }
    dest = Path("docs/cipher.postman_collection.json").absolute()
    rt = api.state.runtime
    source = Path(os.getenv("CIPHER_SQLITE_PATH", _SOURCE))
    if any(
        dest.resolve() == p.resolve()
        or (dest.exists() and p.exists() and dest.samefile(p))
        for p in (source, rt.path)
    ):
        raise ValueError("Invalid destination")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=dest.parent, delete=False
    ) as out:
        json.dump(result, out, indent=2)
        out.write("\n")
    os.replace(out.name, dest)
