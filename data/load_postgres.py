"""Initialize only an empty, local, disposable Compose cluster from the synthetic bank."""

import hashlib
import os
import zipfile
from pathlib import Path

import psycopg
from psycopg import sql

from cipher.adapters.sqlite import SQLiteAdapter
from cipher.contracts import ColumnInfo, QueryDenied, type_family

_TYPES = {
    "INTEGER": "bigint",
    "DECIMAL": "numeric",
    "DATE": "date",
    "TIMESTAMP": "timestamp",
    "TEXT": "text",
    "BOOLEAN": "boolean",
    "BLOB": "bytea",
}


def _field(c: ColumnInfo) -> sql.Composed:
    return sql.SQL("{} {} {}").format(
        sql.Identifier(c.name),
        sql.SQL(_TYPES[type_family(c.data_type)]),
        sql.SQL("" if c.nullable or c.primary_key else "NOT NULL"),
    )


def _official(db: psycopg.Connection, pack: Path) -> None:
    """Only the pinned organiser scripts, in a new disposable cluster, in one transaction."""
    with zipfile.ZipFile(pack) as archive:
        for filename, expected in (
            (
                "01_schema.sql",
                "0e1efcc5d8cff9b7d9cbc8220ed37be8ad1061e4a29a5466dab709e27fa5dfb6",
            ),
            (
                "02_data.sql",
                "56a4cf4ce1518cabab6537fa5f5d4fd00375080a3b1a5916fe43a72928f4130e",
            ),
        ):
            payload = archive.read("B1_Smart_Data_Masking_PII/sql/postgres/" + filename)
            if hashlib.sha256(payload).hexdigest() != expected:
                raise ValueError("Unexpected pack revision")
            script = payload.decode("utf-8")
            if filename.startswith("01"):
                script = script[script.index("CREATE TABLE") :]
            else:
                script = script.split("BEGIN;", 1)[1].rsplit("COMMIT;", 1)[0]
            db.execute(script, prepare=False)


def _populate(
    db: psycopg.Connection,
    source: SQLiteAdapter,
    password: str,
    pack: Path | None = None,
) -> None:
    if (
        db.execute("""SELECT current_setting('cluster_name')='cipher_disposable_demo'
        AND current_database()='cipher_demo' AND current_user='cipher_bootstrap'
        AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
        AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname='cipher_reader')""").fetchone()
        != (True,)
    ):
        raise ValueError("Expected a fresh Compose instance")
    tables = source.introspect().tables
    if not tables:
        raise ValueError("Empty source")
    db.execute("REVOKE ALL ON DATABASE cipher_demo FROM PUBLIC")
    db.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
    if pack:
        _official(db, pack)
    for table in tables:
        if pack:
            if db.execute(
                sql.SQL("SELECT COUNT(*) FROM {}").format(
                    sql.Identifier("public", table.name)
                )
            ).fetchone() != (table.row_count,):
                raise ValueError("Incomplete load")
            continue
        name = sql.Identifier("public", table.name)
        fields = [_field(c) for c in table.columns]
        keys = [sql.Identifier(c.name) for c in table.columns if c.primary_key]
        if keys:
            fields.append(sql.SQL("PRIMARY KEY ({})").format(sql.SQL(",").join(keys)))
        db.execute(
            sql.SQL("CREATE TABLE {} ({})").format(name, sql.SQL(",").join(fields))
        )
        with (
            db.cursor() as cur,
            cur.copy(sql.SQL("COPY {} FROM STDIN").format(name)) as copy,
        ):
            source.stream_to(table, copy.write_row)
        if db.execute(sql.SQL("SELECT COUNT(*) FROM {}").format(name)).fetchone() != (
            table.row_count,
        ):
            raise ValueError("Incomplete load")
    verifier = db.pgconn.encrypt_password(
        password.encode(), b"cipher_reader", b"scram-sha-256"
    ).decode()
    db.execute(
        sql.SQL(
            "CREATE ROLE cipher_reader LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE "
            "NOREPLICATION NOBYPASSRLS PASSWORD {}"
        ).format(sql.Literal(verifier))
    )
    db.execute("ALTER ROLE cipher_reader SET default_transaction_read_only=on")
    db.execute("ALTER ROLE cipher_reader SET search_path=pg_catalog,public")
    db.execute("GRANT CONNECT ON DATABASE cipher_demo TO cipher_reader")
    db.execute("GRANT USAGE ON SCHEMA public TO cipher_reader")
    db.execute("GRANT SELECT ON ALL TABLES IN SCHEMA public TO cipher_reader")


def load_demo(
    source: Path, port: int, bootstrap: str, reader: str, *, pack: Path | None = None
) -> None:
    try:
        if not bootstrap or len(reader) < 24 or bootstrap == reader:
            raise ValueError()
        with psycopg.connect(
            host="127.0.0.1",
            port=port,
            dbname="cipher_demo",
            user="cipher_bootstrap",
            password=bootstrap,
            connect_timeout=5,
        ) as db:
            _populate(db, SQLiteAdapter(source), reader, pack)
        return
    except (
        psycopg.Error,
        OSError,
        ValueError,
        QueryDenied,
        zipfile.BadZipFile,
        KeyError,
    ):
        raise RuntimeError("Demo load failed") from None


if __name__ == "__main__":
    try:
        pack = os.getenv("CIPHER_SAFFRON_PACK")
        load_demo(
            Path(__file__).with_name("saffron_bank.sqlite" if pack else "bank.sqlite"),
            int(os.getenv("CIPHER_PG_PORT", "55437")),
            os.environ["CIPHER_PG_BOOTSTRAP_PASSWORD"],
            os.environ["CIPHER_PG_READER_PASSWORD"],
            pack=Path(pack) if pack else None,
        )
    except (KeyError, ValueError, RuntimeError):
        raise SystemExit(
            "Demo load failed. Check local passwords and use a fresh Compose instance."
        ) from None
