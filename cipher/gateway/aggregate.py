from sqlglot import exp

from cipher.contracts import DenyReason as D

from .parse import deny


def check(tree: exp.Expression, column: exp.Column, threshold: int) -> None:
    aggregate = column.parent
    if (
        not isinstance(tree, exp.Select)
        or not isinstance(aggregate, (exp.Sum, exp.Avg, exp.Count, exp.Min, exp.Max))
        or aggregate.this is not column
        or not any(p.unalias() is aggregate for p in tree.selects)
        or tree.args.get("distinct")
        or tree.args.get("having")
        or len(list(tree.find_all(exp.Select))) != 1
    ):
        deny(D.AGGREGATE_REQUIRED)
    grouping = tree.args.get("group")
    keys = grouping.expressions if grouping else []
    if any(not isinstance(key, exp.Column) for key in keys):
        deny(D.AGGREGATE_REQUIRED)
    for projection in tree.selects:
        value = projection.unalias()
        if not isinstance(value, exp.AggFunc) and value not in keys:
            deny(D.AGGREGATE_REQUIRED)
    if tree.args.get("offset"):
        deny(D.AGGREGATE_REQUIRED)
    where = tree.args.get("where")
    if where:
        predicate = where.this
        if isinstance(predicate, exp.In):
            if (
                predicate.this.name != "account_id"
                or len(predicate.expressions) >= threshold
            ):
                deny(D.AGGREGATE_REQUIRED)
            if not predicate.expressions or not all(
                isinstance(x, exp.Literal) for x in predicate.expressions
            ):
                deny(D.AGGREGATE_REQUIRED)
        elif not isinstance(predicate, (exp.EQ, exp.LTE)) or not isinstance(
            predicate.right, exp.Literal
        ):
            deny(D.AGGREGATE_REQUIRED)
        if isinstance(predicate, exp.LTE) and (
            not predicate.right.is_int
            or int(predicate.right.this) > threshold
            or predicate.this.name != "account_id"
        ):
            deny(D.AGGREGATE_REQUIRED)
        if not isinstance(predicate.this, exp.Column) or predicate.this.name not in {
            "customer_id",
            "account_id",
        }:
            deny(D.AGGREGATE_REQUIRED)
    # No fan-out or overlapping filtered totals. Only a direct dimension join is allowed.
    joins = tree.args.get("joins") or []
    if joins:
        on = joins[0].args.get("on")
        if (
            len(joins) != 1
            or not isinstance(on, exp.EQ)
            or not all(
                isinstance(c, exp.Column) and c.name == "customer_id"
                for c in (on.left, on.right)
            )
            or on.left.table == on.right.table
            or {t.name for t in tree.find_all(exp.Table)} != {"customers", "accounts"}
        ):
            deny(D.AGGREGATE_REQUIRED)
