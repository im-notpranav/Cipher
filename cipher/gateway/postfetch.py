import hmac

from cipher.contracts import Cell, RawResult, TextScrubber
from cipher.contracts import MaskAction as A

from .resolve import Plan


def release(
    raw: RawResult, plan: Plan, key: bytes, scrubber: TextScrubber
) -> tuple[list[tuple[Cell, ...]], int]:
    width = len(plan.columns)
    if not width or len(raw.columns) != width + (
        1 + len(plan.counts) if plan.threshold else 0
    ):
        raise ValueError("Unexpected result width")
    rows = []
    suppressed = 0
    for row in raw.rows:
        if plan.threshold and min(row[width:]) < plan.threshold:
            suppressed += 1
            continue
        cells = []
        for info, value in zip(plan.columns, row[:width], strict=True):
            if value is not None and info.action == A.HASH:
                value = (
                    "tok_" + hmac.digest(key, str(value).encode(), "sha256").hex()[:16]
                )
            elif value is not None and info.action == A.SCRUB:
                value = scrubber.scrub(str(value))
            cells.append(value)
        rows.append(tuple(cells))
    return rows, suppressed
