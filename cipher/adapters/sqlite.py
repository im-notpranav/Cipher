import hashlib
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from functools import wraps
from pathlib import Path
from time import monotonic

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
    fingerprint_rows,
)


def _quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _authorize(
    action: int,
    table: str | None,
    field: str | None,
    database: str | None,
    source: str | None,
) -> int:
    if action == sqlite3.SQLITE_FUNCTION and (field or "").lower() in {
        "load_extension",
        "writefile",
        "readfile",
    }:
        return sqlite3.SQLITE_DENY
    if action in (sqlite3.SQLITE_READ, sqlite3.SQLITE_SELECT, sqlite3.SQLITE_FUNCTION):
        return sqlite3.SQLITE_OK
    return sqlite3.SQLITE_DENY


def _safe[**P, R](fn: Callable[P, R]) -> Callable[P, R]:
    @wraps(fn)
    def call(*args: P.args, **kwargs: P.kwargs) -> R:
        reason = DenyReason.ENGINE_ERROR
        try:
            return fn(*args, **kwargs)
        except TimeoutError:
            reason = DenyReason.TIMEOUT
        except (sqlite3.Error, OSError, ValueError, TypeError) as error:
            if getattr(error, "sqlite_errorcode", None) == sqlite3.SQLITE_INTERRUPT:
                reason = DenyReason.TIMEOUT
        raise QueryDenied(reason, "Source query failed")

    return call


class SQLiteAdapter:
    engine = Engine.SQLITE

    def __init__(self, path: str | Path, connection: str = "bank-sqlite") -> None:
        self.connection = connection
        self.path = Path(path).resolve()
        self.uri = self.path.as_uri() + "?mode=ro"

    @_safe
    def file_revision(self) -> str:
        """Read-only cache invalidation for the database file and its write-ahead log."""
        with self.path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        wal = self.path.with_name(self.path.name + "-wal")
        if wal.exists() and wal.stat().st_size:
            with wal.open("rb") as log:
                digest += ":" + hashlib.file_digest(log, "sha256").hexdigest()
        return digest

    @contextmanager
    def _open(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.uri, uri=True, timeout=0)) as db:
            db.execute("PRAGMA query_only=ON")
            db.execute("PRAGMA trusted_schema=OFF")
            db.setconfig(sqlite3.SQLITE_DBCONFIG_DQS_DML, False)
            if db.execute("PRAGMA query_only").fetchone() != (1,):
                raise ValueError()
            yield db

    @_safe
    def execute(self, sql: str, *, max_rows: int, timeout_s: float = 10.0) -> RawResult:
        with self._open() as db:
            if max_rows < 0:
                raise ValueError()
            deadline = monotonic() + timeout_s
            db.set_authorizer(_authorize)
            db.set_progress_handler(lambda: int(monotonic() >= deadline), 500)
            if monotonic() >= deadline:
                raise TimeoutError()
            cursor = db.execute(sql)
            rows = cursor.fetchmany(max_rows + 1)
            if monotonic() >= deadline:
                raise TimeoutError()
            return RawResult(
                columns=tuple(c[0] for c in cursor.description),
                rows=tuple(rows[:max_rows]),
                truncated=len(rows) > max_rows,
            )

    @staticmethod
    def _columns(db: sqlite3.Connection, table: str) -> tuple[ColumnInfo, ...]:
        return tuple(
            ColumnInfo(
                name=row[1],
                data_type=row[2],
                nullable=not row[3],
                primary_key=bool(row[5]),
            )
            for row in db.execute("SELECT * FROM pragma_table_xinfo(?)", (table,))
        )

    @_safe
    def introspect(self) -> SchemaInfo:
        with self._open() as db:
            tables = []
            for (name,) in db.execute(
                "SELECT name FROM pragma_table_list WHERE schema='main' "
                "AND type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name"
            ):
                count = db.execute(f"SELECT COUNT(*) FROM {_quote(name)}").fetchone()[0]
                tables.append(
                    TableInfo(
                        name=name, columns=self._columns(db, name), row_count=count
                    )
                )
            return SchemaInfo(
                connection=self.connection, engine=self.engine, tables=tuple(tables)
            )

    def sample(self, table: str, column: str, limit: int = 200) -> list[Cell]:
        # Every k-th non-null value across the whole table, not just its first rows:
        # legacy tables often keep one format at the head and another further down.
        field, step = _quote(column), max(1, int(limit))
        result = self.execute(
            f"SELECT v FROM (SELECT {field} AS v, ROW_NUMBER() OVER () AS rn, COUNT(*) OVER () AS n "
            f"FROM {_quote(table)} WHERE {field} IS NOT NULL) WHERE (rn - 1) % MAX(1, n / {step}) = 0",
            max_rows=limit,
        )
        return [row[0] for row in result.rows]

    @_safe
    def stream_to(
        self, table: TableInfo, consume: Callable[[tuple[Cell, ...]], None]
    ) -> None:
        """Stream the synthetic loader input over the same read-only connection."""
        with self._open() as db:
            db.set_authorizer(_authorize)
            fields = ", ".join(_quote(c.name) for c in table.columns)
            for row in db.execute(f"SELECT {fields} FROM {_quote(table.name)}"):
                consume(row)

    @_safe
    def fingerprint(self, table: str) -> TableFingerprint:
        with self._open() as db:
            columns = self._columns(db, table)
            fields = ", ".join(_quote(c.name) for c in columns)
            return fingerprint_rows(
                table, columns, db.execute(f"SELECT {fields} FROM {_quote(table)}")
            )

    def close(self) -> None:
        """All connections are scoped to individual calls."""
