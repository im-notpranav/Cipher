"""Initialize only an empty, local, disposable Compose cluster from the synthetic bank."""

import os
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


def _populate(db: psycopg.Connection, source: SQLiteAdapter, password: str) -> None:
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
    for table in tables:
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


def load_demo(source: Path, port: int, bootstrap: str, reader: str) -> None:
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
            _populate(db, SQLiteAdapter(source), reader)
        return
    except (psycopg.Error, OSError, ValueError, QueryDenied):
        raise RuntimeError("Demo load failed") from None


if __name__ == "__main__":
    try:
        load_demo(
            Path(__file__).with_name("bank.sqlite"),
            int(os.getenv("CIPHER_PG_PORT", "55437")),
            os.environ["CIPHER_PG_BOOTSTRAP_PASSWORD"],
            os.environ["CIPHER_PG_READER_PASSWORD"],
        )
    except (KeyError, ValueError, RuntimeError):
        raise SystemExit(
            "Demo load failed. Check local passwords and use a fresh Compose instance."
        ) from None
