from sqlglot import exp

from cipher.contracts import DenyReason as D
from cipher.contracts import MaskAction as A

from .masking import masked
from .parse import deny
from .resolve import Plan


def rewrite(tree: exp.Expression, plan: Plan, dialect: str) -> str:
    for source in plan.sources.values():
        table = source.table
        fields = []
        for name, rule in source.fields.items():
            actual = source.identifiers[name]
            if name in source.private:
                fields.append(
                    exp.column(actual, quoted=True).as_(
                        source.private[name], quoted=True
                    )
                )
            elif rule.action in (A.FULL, A.PARTIAL, A.REDACT):
                fields.append(masked(actual, rule, dialect).as_(name, quoted=True))
        if not fields:
            deny(D.COLUMN_DENIED)
        physical = exp.Table(this=exp.to_identifier(source.physical, quoted=True))
        if dialect == "postgres":
            physical.set("db", exp.to_identifier("public", quoted=True))
        inner = exp.select(*fields).from_(physical)
        if dialect == "sqlite" and tree.find(exp.Join):
            # Prevent flattening so SQLite can index the materialized masked join keys.
            inner = inner.limit(-1).offset(0)
        table.replace(
            inner.subquery(alias=exp.to_identifier(table.alias_or_name, quoted=True))
        )
    if plan.threshold:
        tree.append("expressions", exp.Count(this=exp.Star()))
        for count in plan.counts:
            tree.append("expressions", count)
    return tree.sql(dialect=dialect, comments=False)
