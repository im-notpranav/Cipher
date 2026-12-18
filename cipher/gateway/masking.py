from sqlglot import exp, parse_one

from cipher.contracts import REDACTED_TEXT, MaskRule
from cipher.contracts import MaskAction as A


def masked(column: str, rule: MaskRule, dialect: str) -> exp.Expression:
    field = exp.column(column, quoted=True)
    if rule.action == A.FULL:
        return field
    if rule.action == A.REDACT:
        return exp.Literal.string(REDACTED_TEXT)
    if rule.action != A.PARTIAL:
        raise ValueError("Unexpected rule")
    x = f"CAST({field.sql(dialect=dialect)} AS TEXT)"
    size = f"LENGTH({x})"
    first, last = rule.show_first, rule.show_last
    char = exp.Literal.string(rule.mask_char).sql(dialect=dialect)

    def repeat(count: str) -> str:
        if dialect == "sqlite":
            return f"REPLACE(PRINTF('%*s', {count}, ''), ' ', {char})"
        return f"REPEAT({char}, {count})"

    suffix = f"SUBSTR({x}, {size}-{last}+1, {last})" if last else "''"
    return parse_one(
        f"CASE WHEN {x} IS NULL THEN NULL WHEN {size} <= {rule.full_mask_through} "
        f"THEN {repeat(size)} ELSE SUBSTR({x}, 1, {first}) || "
        f"{repeat(f'{size}-{first + last}')} || {suffix} END",
        read=dialect,
    )
