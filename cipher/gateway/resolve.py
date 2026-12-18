from dataclasses import dataclass, field
from uuid import uuid4

from sqlglot import exp
from sqlglot.errors import SqlglotError
from sqlglot.optimizer.qualify import qualify
from sqlglot.optimizer.scope import traverse_scope

from cipher.contracts import (
    RESTRICTIVENESS,
    AppliedRule,
    ClassificationRecord,
    ColumnRef,
    MaskRule,
    QueryDenied,
    ResultColumn,
    RolePolicy,
    SchemaInfo,
)
from cipher.contracts import DenyReason as D
from cipher.contracts import MaskAction as A

from . import aggregate
from .parse import deny


@dataclass
class Source:
    table: exp.Table
    fields: dict[str, MaskRule]
    physical: str
    identifiers: dict[str, str]
    private: dict[str, str] = field(default_factory=dict)


@dataclass
class Plan:
    sources: dict[int, Source] = field(default_factory=dict)
    rules: dict[str, AppliedRule] = field(default_factory=dict)
    columns: list[ResultColumn] = field(default_factory=list)
    threshold: int = 0
    counts: list[exp.Expression] = field(default_factory=list)


def resolve(
    tree: exp.Expression,
    schema: SchemaInfo,
    policy: RolePolicy,
    records: dict[str, ClassificationRecord],
    plan: Plan,
) -> None:
    catalog = {
        t.name.lower(): {c.name.lower(): "UNKNOWN" for c in t.columns}
        for t in schema.tables
    }
    physical = {t.name.lower(): t for t in schema.tables}
    if len(physical) != len(schema.tables) or any(
        len(catalog[k]) != len(t.columns) for k, t in physical.items()
    ):
        deny(D.TABLE_NOT_ALLOWED)
    if any(cte.alias in catalog for cte in tree.find_all(exp.CTE)):
        deny(D.TABLE_NOT_ALLOWED)
    for scope in traverse_scope(tree):
        for _, source in scope.selected_sources.values():
            if isinstance(source, exp.Table):
                if source.name not in catalog or not policy.table_allowed(source.name):
                    deny(D.TABLE_NOT_ALLOWED)
                fields = {}
                for name in catalog[source.name]:
                    key = f"{source.name}.{name}"
                    fields[name] = policy.resolve(key, records.get(key))
                plan.sources[id(source)] = Source(
                    source,
                    fields,
                    physical[source.name].name,
                    {c.name.lower(): c.name for c in physical[source.name].columns},
                )
        if isinstance(scope.expression, exp.Select):
            expanded = []
            for item in scope.expression.selects:
                if not item.is_star:
                    expanded.append(item)
                    continue
                if (
                    isinstance(item, exp.Column)
                    and item.table not in scope.selected_sources
                ):
                    deny(D.UNKNOWN_COLUMN)
                for alias, (_, src) in scope.selected_sources.items():
                    if isinstance(item, exp.Column) and item.table != alias:
                        continue
                    if isinstance(src, exp.Table):
                        expanded.extend(
                            exp.column(n, table=alias)
                            for n, r in plan.sources[id(src)].fields.items()
                            if r.action != A.DENY
                        )
                    else:
                        expanded.append(exp.column("*", table=alias))
            if not expanded:
                deny(D.COLUMN_DENIED)
            scope.expression.set("expressions", expanded)
    ctes = {cte.alias for cte in tree.find_all(exp.CTE)}
    if any(
        id(t) not in plan.sources and t.name not in ctes
        for t in tree.find_all(exp.Table)
    ):
        deny(D.TABLE_NOT_ALLOWED)
    try:
        qualify(tree, schema=catalog, dialect=schema.engine.sqlglot_dialect)
    except (SqlglotError, ValueError):
        deny(D.UNKNOWN_COLUMN)
    bindings: dict[int, ResultColumn] = {}
    positional: dict[int, list[ResultColumn]] = {}
    outputs: dict[int, dict[str, ResultColumn]] = {}
    for scope in traverse_scope(tree):
        for col in scope.columns:
            current = scope
            while current and col.table not in current.selected_sources:
                current = current.parent
            if not current:
                continue
            src = current.selected_sources[col.table][1]
            if not isinstance(src, exp.Table):
                inherited = outputs.get(id(src.expression), {}).get(col.name)
                if inherited:
                    bindings[id(col)] = inherited
                continue
            source = plan.sources[id(src)]
            ref = ColumnRef(table=src.name, column=col.name)
            record = records.get(ref.key)
            rule = source.fields.get(col.name)
            if not rule:
                deny(D.UNKNOWN_COLUMN)
            action = rule.action
            plan.rules[ref.key] = AppliedRule(column=ref, action=action)
            if action == A.DENY:
                pending = (
                    not record or record.is_restricted_pending_review
                ) and ref.key not in policy.column_rules
                raise QueryDenied(
                    D.UNREVIEWED_COLUMN if pending else D.COLUMN_DENIED,
                    "Column unavailable",
                    column=ref,
                )
            bindings[id(col)] = ResultColumn(
                name=col.name,
                source=ref,
                action=action,
                labels=record.labels if record else frozenset(),
                pii_type=record.pii_type if record else None,
                show_first=rule.show_first if action == A.PARTIAL else None,
                show_last=rule.show_last if action == A.PARTIAL else None,
            )
            if action in (A.HASH, A.SCRUB, A.AGGREGATE_ONLY):
                if action == A.AGGREGATE_ONLY:
                    aggregate.check(tree, col, rule.min_group)
                    plan.threshold = max(plan.threshold, rule.min_group)
                elif (
                    not isinstance(tree, exp.Select)
                    or not any(p.unalias() is col for p in tree.selects)
                    or tree.args.get("distinct")
                    or tree.args.get("group")
                    or tree.args.get("having")
                    or tree.find(exp.AggFunc)
                ):
                    deny(D.HASH_COLUMN_MISUSE)
                private = source.private.setdefault(col.name, "_cipher_" + uuid4().hex)
                col.set("this", exp.to_identifier(private, quoted=True))
                if action == A.AGGREGATE_ONLY:
                    plan.counts.append(exp.Count(this=col.copy()))
        columns = []
        for item in scope.expression.selects:
            uses = [
                bindings[id(c)] for c in item.find_all(exp.Column) if id(c) in bindings
            ]
            name = item.alias_or_name
            if uses:
                info = max(uses, key=lambda c: RESTRICTIVENESS[c.action])
                columns.append(
                    info.model_copy(
                        update={
                            "name": name,
                            "source": info.source
                            if all(c.source == info.source for c in uses)
                            else None,
                            "labels": frozenset(
                                label for c in uses for label in c.labels
                            ),
                        }
                    )
                )
            else:
                columns.append(ResultColumn(name=name, source=None, action=A.FULL))
        if isinstance(scope.expression, exp.Union):
            columns = []
            left, right = scope.expression.this, scope.expression.expression
            for a, b in zip(positional[id(left)], positional[id(right)], strict=True):
                strict = max((a, b), key=lambda c: RESTRICTIVENESS[c.action])
                columns.append(
                    strict.model_copy(
                        update={
                            "name": a.name,
                            "source": a.source if a.source == b.source else None,
                            "labels": a.labels | b.labels,
                        }
                    )
                )
        positional[id(scope.expression)] = columns
        outputs[id(scope.expression)] = {c.name: c for c in columns}
        if scope.expression is tree:
            plan.columns = columns
    if any(c.action in (A.HASH, A.SCRUB) for c in plan.columns):
        sensitive = {c.name for c in plan.columns if c.action in (A.HASH, A.SCRUB)}
        for col in tree.find_all(exp.Column):
            if not col.table and col.name in sensitive:
                deny(D.HASH_COLUMN_MISUSE)
        for order in tree.find_all(exp.Order):
            for item in order.expressions:
                if not isinstance(item.this, exp.Column) or item.this.name in sensitive:
                    deny(D.HASH_COLUMN_MISUSE)
    if plan.threshold and (tree.args.get("joins") or tree.args.get("where")):
        for src in plan.sources.values():
            if (
                tree.args.get("joins")
                or tree.args["where"].this.this.name == "customer_id"
            ):
                rule = src.fields.get("customer_id")
                if not rule or rule.action != A.FULL:
                    deny(D.AGGREGATE_REQUIRED)
                key = exp.column(
                    "customer_id", table=src.table.alias_or_name, quoted=True
                )
                for private in src.private.values():
                    value = exp.column(
                        private, table=src.table.alias_or_name, quoted=True
                    )
                    contributor = (
                        exp.Case()
                        .when(value.is_(exp.Null()), exp.Null())
                        .else_(key.copy())
                    )
                    plan.counts.append(
                        exp.Count(this=exp.Distinct(expressions=[contributor]))
                    )
