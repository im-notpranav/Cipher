from typing import NoReturn

import sqlglot
from sqlglot import exp

from cipher.contracts import DenyReason as D
from cipher.contracts import QueryDenied

_ALLOWED = {
    "Select",
    "Union",
    "With",
    "CTE",
    "Subquery",
    "From",
    "Join",
    "Table",
    "TableAlias",
    "Alias",
    "Column",
    "Identifier",
    "Star",
    "Where",
    "And",
    "Or",
    "Not",
    "Is",
    "Null",
    "Boolean",
    "Like",
    "In",
    "Between",
    "Exists",
    "EQ",
    "NEQ",
    "LT",
    "LTE",
    "GT",
    "GTE",
    "Paren",
    "Literal",
    "Neg",
    "Add",
    "Sub",
    "Mul",
    "Div",
    "Mod",
    "DPipe",
    "Case",
    "If",
    "When",
    "Ordered",
    "Order",
    "Group",
    "Having",
    "Limit",
    "Offset",
    "Count",
    "Sum",
    "Avg",
    "Min",
    "Max",
    "Substring",
    "Upper",
    "Lower",
    "Length",
    "StrPosition",
    "Cast",
    "DataType",
    "Coalesce",
    "Distinct",
}


def deny(reason: D) -> NoReturn:
    raise QueryDenied(reason, reason.value.replace("_", " ").capitalize())


def parse(sql: str, dialect: str) -> exp.Expression:
    engine = sqlglot.Dialect.get_or_raise(dialect)

    class QuietParser(engine.parser_class):
        def _warn_unsupported(self) -> None:
            deny(D.NOT_SELECT)

    try:
        statements = QuietParser(dialect=engine).parse(engine.tokenize(sql), sql)
    except QueryDenied:
        raise
    except (sqlglot.errors.SqlglotError, ValueError):
        statements = []
    if len(statements) > 1:
        deny(D.MULTIPLE_STATEMENTS)
    if not statements or statements[0] is None:
        deny(D.PARSE_ERROR)
    tree = statements[0]
    if not isinstance(tree, (exp.Select, exp.Union)):
        deny(D.NOT_SELECT)
    for node in tree.walk():
        if type(node).__name__ not in _ALLOWED:
            deny(D.FUNCTION_NOT_ALLOWED if isinstance(node, exp.Func) else D.NOT_SELECT)
        if isinstance(node, exp.Table) and (
            node.db or node.catalog or not isinstance(node.this, exp.Identifier)
        ):
            deny(D.TABLE_NOT_ALLOWED)
        if isinstance(node, exp.Identifier):
            if not node.name or "." in node.name or node.name.strip() != node.name:
                deny(D.UNKNOWN_COLUMN)
            node.set("this", node.name.lower())
        if isinstance(node, exp.Join):
            using = node.args.get("using")
            if node.method or (
                using and (len(using) != 1 or using[0].name.lower() != "customer_id")
            ):
                deny(D.NOT_SELECT)
        if isinstance(node, exp.Star) and any(node.args.values()):
            deny(D.NOT_SELECT)
        if isinstance(node, exp.With) and node.args.get("recursive"):
            deny(D.NOT_SELECT)
        if isinstance(node, exp.Cast) and node.to.sql() not in {
            "TEXT",
            "INT",
            "INTEGER",
            "REAL",
            "FLOAT",
            "DOUBLE",
        }:
            deny(D.FUNCTION_NOT_ALLOWED)
    return tree
