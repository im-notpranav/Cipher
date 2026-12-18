# Local PostgreSQL 17 demo

Run these PowerShell commands from the repository root with Docker Desktop in Linux mode.
The Compose service binds only to loopback. Its database lives in memory and disappears
when the container stops. Set CIPHER_SAFFRON_PACK to load the supplied PostgreSQL scripts. Without it the loader uses the generated stand-in. It never loads into a running source bank.
The loader refuses to populate an existing cluster with tables or a reader role.

## Verify without setting up a persistent service

```powershell
docker info
.\.venv\Scripts\python -m pytest
.\.venv\Scripts\python -m pytest tests/postgres/live.py
```

The second suite creates isolated Compose projects on random loopback ports and removes
them on exit. It loads both the spec fixtures and the generated nine-table SQLite bank.
Run `.\.venv\Scripts\python data\generate.py` first if data/bank.sqlite is absent.
Both suites use the same protected gateway tests. Docker is needed only for the live run.

## Start the local demo

Use a fresh PowerShell session. Keep the generated secrets local to that session.
Use a stable protected HMAC key outside the demo if tokens must survive restarts.

```powershell
$env:CIPHER_PG_BOOTSTRAP_PASSWORD = .\.venv\Scripts\python -c "import secrets; print(secrets.token_hex(32))"
$env:CIPHER_PG_READER_PASSWORD = .\.venv\Scripts\python -c "import secrets; print(secrets.token_hex(32))"
$env:CIPHER_HMAC_KEY = .\.venv\Scripts\python -c "import secrets; print(secrets.token_hex(32))"
$env:CIPHER_PG_PORT = "55437"
$env:CIPHER_SAFFRON_PACK = (Resolve-Path ".\B1_Smart_Data_Masking_PII.zip").Path
$env:CIPHER_SQLITE_PATH = (Resolve-Path "data\saffron_bank.sqlite").Path
$env:CIPHER_APP_DB = Join-Path (Get-Location) "cipher_saffron_dual.db"
$env:CIPHER_DEMO = "1"
$env:CIPHER_DEV = "1"
$env:CIPHER_DEMO_PASSWORD = .\.venv\Scripts\python -c "import secrets; print(secrets.token_urlsafe(20))"
docker compose up -d --wait
.\.venv\Scripts\python -m data.load_postgres
$env:CIPHER_PG_DSN = "host=127.0.0.1 port=$env:CIPHER_PG_PORT dbname=cipher_demo user=cipher_reader password=$env:CIPHER_PG_READER_PASSWORD"
Remove-Item Env:CIPHER_PG_BOOTSTRAP_PASSWORD, Env:CIPHER_PG_READER_PASSWORD
.\.venv\Scripts\cipher seed-users
.\.venv\Scripts\cipher scan
.\.venv\Scripts\cipher scan --connection bank-postgres
.\.venv\Scripts\cipher integrity --baseline
.\.venv\Scripts\cipher integrity
```

Use `--connection bank-postgres` for CLI queries or `bank-postgres` as the API connection.
The adapter requires a dedicated read-only login with temporary table creation revoked.
It rejects elevated grants and unsafe statement/error logging settings. The Compose
configuration is for a disposable demo. The loader is separate from the reader and runs once.
Lowercase and uppercase legacy names are mapped to exact quoted identifiers. Mixed case and ambiguous schemas fail closed. Restart the application and rescan after a PostgreSQL
restart, table replacement or schema change. Discovery binds each scan to the server start
time, database, role, relation identifiers and column metadata.
Cache validation reads the selected tables in a repeatable-read transaction. The server
returns sorted row hashes for this check. Large tables add cost to integrity and overview reads.
Run a fresh check to refresh the report. Use a new baseline only after validating the data.

Stop this disposable service from the same folder after the demo. The Compose file requires
the bootstrap variable during parsing, even for shutdown.

```powershell
$env:CIPHER_PG_BOOTSTRAP_PASSWORD = "unused-for-shutdown"
docker compose down
Remove-Item Env:CIPHER_PG_BOOTSTRAP_PASSWORD, Env:CIPHER_PG_DSN
```
