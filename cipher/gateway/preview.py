"""Apply the same SQL and post-fetch masks to a single synthetic value."""

import sqlite3
from contextlib import closing

from cipher.contracts import Cell, MaskRule, RawResult, ResultColumn, TextScrubber
from cipher.contracts import MaskAction as A

from .masking import masked
from .postfetch import release
from .resolve import Plan


def preview_cell(
    value: Cell, info: ResultColumn, rule: MaskRule, key: bytes, scrubber: TextScrubber
) -> Cell:
    if rule.action in (A.DENY, A.AGGREGATE_ONLY):
        return None
    if rule.action in (A.PARTIAL, A.FULL, A.REDACT):
        expr = masked("sample", rule, "sqlite").sql(dialect="sqlite")
        with closing(sqlite3.connect(":memory:")) as db:
            return db.execute(
                f"SELECT {expr} FROM (SELECT ? AS sample)", (value,)
            ).fetchone()[0]
    raw = RawResult(columns=("sample",), rows=((value,),))
    return release(raw, Plan(columns=[info]), key, scrubber)[0][0][0]
