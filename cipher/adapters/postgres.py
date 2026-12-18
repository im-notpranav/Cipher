"""PostgreSQL source access. Reject unsafe credentials before reading any bank table."""

import hashlib
import json
import math
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from datetime import date, time
from decimal import Decimal, localcontext
from functools import wraps

import psycopg
from psycopg import sql

from cipher.contracts import (
    Cell,
    ColumnInfo,
    DenyReason,
    Engine,
    QueryDenied,
    RawResult,
    SchemaInfo,
    TableFingerprint,
    TableInfo,
    canonical_value,
    fingerprint_rows,
)


def _safe[**P, R](fn: Callable[P, R]) -> Callable[P, R]:
    @wraps(fn)
    def call(*args: P.args, **kwargs: P.kwargs) -> R:
        try:
            return fn(*args, **kwargs)
        except (TimeoutError, psycopg.errors.QueryCanceled):
            reason = DenyReason.TIMEOUT
        except (psycopg.Error, OSError, ValueError, TypeError):
            reason = DenyReason.ENGINE_ERROR
        raise QueryDenied(reason, "Source query failed")

    return call


def _cell(value: object) -> Cell:
    if isinstance(value, (dict, list)):
        return json.dumps(
            value, sort_keys=True, ensure_ascii=False, separators=(",", ":")
        )
    if isinstance(value, Decimal):
        if not value.is_finite():
            raise ValueError()
        if value == value.to_integral_value():
            return int(value)
        numeric = float(value)
        return numeric if Decimal(str(numeric)) == value else str(value)
    if isinstance(value, (date, time)):
        return canonical_value(value)
    if isinstance(value, bytes):
        return value.hex()
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError()
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    raise ValueError()


_SAFE_ROLE = """
SELECT current_setting('default_transaction_read_only')='on'
 AND current_setting('transaction_read_only')='on'
 AND current_setting('log_statement')='none'
 AND current_setting('log_min_messages')='panic'
 AND current_setting('log_min_error_statement')='panic'
 AND current_setting('log_min_duration_statement')='-1'
 AND current_setting('log_min_duration_sample')='-1'
 AND current_setting('log_transaction_sample_rate')::float=0
 AND current_user=session_user AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
 AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
 AND NOT has_database_privilege(current_database(),'CREATE,TEMPORARY')
 AND NOT EXISTS (SELECT FROM pg_namespace n WHERE has_schema_privilege(n.oid,'CREATE'))
 AND NOT EXISTS (SELECT FROM pg_class c WHERE CASE WHEN c.relkind='S'
                 THEN has_sequence_privilege(c.oid,'USAGE,UPDATE') ELSE false END)
 AND NOT EXISTS (
   SELECT FROM pg_class c WHERE c.relkind IN ('r','p','v','f','m')
   AND c.oid <> 'pg_catalog.pg_settings'::regclass
   AND (has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
        OR has_any_column_privilege(c.oid,'INSERT,UPDATE,REFERENCES')))
FROM pg_roles r WHERE rolname=current_user
"""


class PostgresAdapter:
    engine = Engine.POSTGRES

    def __init__(self, dsn: str, connection: str = "bank-postgres") -> None:
        self.connection = connection
        self._dsn = dsn
        self._cached_revision: tuple[str, str] | None = None
        self.identity = ""
        self._bind()

    @_safe
    def _bind(self) -> None:
        with self._open():
            pass

    def token_for(self, revision: str | None) -> str | None:
        """Only persist a snapshot observed in the same transaction as the digest."""
        cached = self._cached_revision
        return cached[0] if cached and cached[1] == revision else None

    @staticmethod
    def _token(db: psycopg.Connection) -> str | None:
        # Only reuse a digest for the same idle MVCC snapshot. Row security
        # policies can depend on time or session state even without writes.
        row = db.execute("""
            SELECT s::text FROM pg_current_snapshot() AS s
            WHERE pg_snapshot_xmin(s) = pg_snapshot_xmax(s)
              AND NOT pg_is_in_recovery()
              AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace
                              AND (relrowsecurity OR relpersistence='u'))
        """).fetchone()
        return row[0] if row else None

    @_safe
    def revision(self, *, previous: str | None = None, token: str | None = None) -> str:
        """Cache token for just the visible source, including unlogged tables."""
        digest = hashlib.sha256()
        with self._open(60) as db:
            current = self._token(db)
            cached = self._cached_revision
            if current is not None:
                if cached and cached[0] == current:
                    return cached[1]
                if previous and token == current:
                    return previous
            for name in self._tables(db):
                fields = self._columns(db, name)
                digest.update(hashlib.sha256(repr((name, fields)).encode()).digest())
                rows = hashlib.sha256()
                # Preserve the original sorted byte stream, in blocks of at most
                # 128 KiB, to avoid decoding a Python object for every bank row.
                query = sql.SQL("""
                    SELECT string_agg(h, ''::bytea ORDER BY h)
                    FROM (
                        SELECT h, (row_number() OVER (ORDER BY h) - 1) / 4096 AS block_id
                        FROM (SELECT sha256(record_send(t)) AS h FROM {} AS t) AS hashes
                    ) AS blocks
                    GROUP BY block_id ORDER BY block_id
                """).format(sql.Identifier("public", name))
                with db.cursor(name="cipher_revision", binary=True) as cur:
                    cur.execute(query)
                    for (item,) in cur:
                        rows.update(item)
                digest.update(rows.digest())
        result = digest.hexdigest()
        if current is not None:
            self._cached_revision = (current, result)
        return result

    @contextmanager
    def _open(self, timeout_s: float = 10.0) -> Iterator[psycopg.Connection]:
        if timeout_s <= 0:
            raise TimeoutError()
        if not self._dsn.strip():
            raise ValueError()
        # Never commit, including on successful reads. Bound catalog queries as well.
        with closing(
            psycopg.connect(
                self._dsn,
                connect_timeout=5,
                options="-c search_path=pg_catalog,public -c statement_timeout=10000",
            )
        ) as db:
            db.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
            if db.execute(_SAFE_ROLE).fetchone() != (True,):
                raise ValueError()
            # A replacement demo cluster at the same address must be rescanned.
            marker = db.execute("""SELECT current_database(), oid, extract(epoch FROM pg_postmaster_start_time())
                FROM pg_database WHERE datname=current_database()""").fetchone()
            schema = db.execute("""
                SELECT t.oid, t.relname, a.attname, a.attnum, a.atttypid, a.atttypmod, a.attnotnull,
                       a.attgenerated, a.attidentity, t.relrowsecurity, t.relfilenode
                FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid
                WHERE t.relnamespace='public'::regnamespace AND t.relkind IN ('r','p')
                  AND has_table_privilege(t.oid,'SELECT') AND a.attnum>0 AND NOT a.attisdropped
                ORDER BY t.oid,a.attnum""").fetchall()
            # Policies use case-insensitive keys. Reject schemas that would merge identities.
            names: dict[str, str] = {}
            fields: set[tuple[str, str]] = set()
            for _, table, column, *_ in schema:
                # Support unquoted names and all-caps legacy identifiers. Continue
                # rejecting mixed-case spellings that need an explicit schema mapping.
                if any(n not in (n.lower(), n.upper()) for n in (table, column)):
                    raise ValueError()
                key = (table.lower(), column.lower())
                if names.setdefault(key[0], table) != table or key in fields:
                    raise ValueError()
                fields.add(key)
            signature = (db.info.host, db.info.port, db.info.user, marker, schema)
            current = hashlib.sha256(repr(signature).encode()).hexdigest()
            if self.identity and self.identity != current:
                raise ValueError()
            self.identity = current
            db.execute(
                "SELECT set_config('statement_timeout',%s,true)",
                (str(max(1, int(timeout_s * 1000))),),
            )
            yield db

    @_safe
    def execute(self, sql: str, *, max_rows: int, timeout_s: float = 10.0) -> RawResult:
        if max_rows < 0:
            raise ValueError()
        with self._open(timeout_s) as db:
            # Extended protocol permits only one statement. FETCH retains metadata even for zero rows.
            db.execute(
                "DECLARE cipher_result NO SCROLL CURSOR FOR " + sql, prepare=True
            )
            cursor = db.execute(f"FETCH FORWARD {int(max_rows) + 1} FROM cipher_result")
            columns = tuple(c.name for c in cursor.description)
            rows = cursor.fetchall()
            return RawResult(
                columns=columns,
                rows=tuple(tuple(_cell(v) for v in row) for row in rows[:max_rows]),
                truncated=len(rows) > max_rows,
            )

    @staticmethod
    def _columns(db: psycopg.Connection, table: str) -> tuple[ColumnInfo, ...]:
        rows = db.execute(
            """
            SELECT a.attname, format_type(a.atttypid,a.atttypmod), NOT a.attnotnull,
                   EXISTS (SELECT FROM pg_index i WHERE i.indrelid=t.oid AND i.indisprimary
                           AND a.attnum=ANY(i.indkey[0:i.indnkeyatts-1]))
            FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid
            WHERE t.relnamespace='public'::regnamespace AND t.relname=%s AND t.relkind IN ('r','p')
              AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum""",
            (table,),
        )
        columns = tuple(
            ColumnInfo(name=n, data_type=t, nullable=b, primary_key=k)
            for n, t, b, k in rows
        )
        if not columns:
            raise ValueError()
        return columns

    @staticmethod
    def _tables(db: psycopg.Connection) -> list[str]:
        rows = db.execute("""SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace
            AND relkind IN ('r','p') AND NOT relispartition AND has_table_privilege(oid,'SELECT')
            ORDER BY relname""")
        return [name for (name,) in rows]

    @_safe
    def introspect(self) -> SchemaInfo:
        with self._open() as db:
            tables = []
            for name in self._tables(db):
                count = db.execute(
                    sql.SQL("SELECT COUNT(*) FROM {}").format(
                        sql.Identifier("public", name)
                    )
                )
                tables.append(
                    TableInfo(
                        name=name,
                        columns=self._columns(db, name),
                        row_count=count.fetchone()[0],
                    )
                )
            return SchemaInfo(
                connection=self.connection, engine=self.engine, tables=tuple(tables)
            )

    @_safe
    def sample(self, table: str, column: str, limit: int = 200) -> list[Cell]:
        # Every k-th non-null value across the whole table (see SQLiteAdapter.sample).
        query = sql.SQL(
            "SELECT v FROM (SELECT {0} AS v, ROW_NUMBER() OVER () AS rn, COUNT(*) OVER () AS n "
            "FROM {1} WHERE {0} IS NOT NULL) s WHERE (rn - 1) %% GREATEST(1, n / %s) = 0 LIMIT %s"
        ).format(sql.Identifier(column), sql.Identifier("public", table))
        with self._open() as db:
            return [_cell(row[0]) for row in db.execute(query, (max(1, limit), limit))]

    @_safe
    def fingerprint(self, table: str) -> TableFingerprint:
        with self._open(60) as db, db.cursor(name="cipher_rows") as cur:
            columns = self._columns(db, table)
            cur.execute(
                sql.SQL("SELECT * FROM {}").format(sql.Identifier("public", table))
            )
            # Preserve all PostgreSQL numeric digits during the contract's Decimal.normalize().
            with localcontext() as context:
                context.prec = 131072 + 16383
                return fingerprint_rows(table, columns, cur)

    def close(self) -> None:
        """Connections belong to individual calls."""
