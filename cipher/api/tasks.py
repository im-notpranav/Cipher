"""Named Saffron tasks. Only canonical references enter a SQLGlot literal."""

import csv
import io
import os
import re
from collections import Counter
from datetime import date, timedelta
from functools import lru_cache
from math import log
from typing import Any

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlglot import exp

from cipher.contracts import AuditAction

from .auth import confirm_session
from .data import result
from .errors import Failure
from .storage import database, event, policies

router = APIRouter(prefix="/api/work")
SOURCE = "bank-sqlite"
REF = re.compile(r"\b(?:CIF|TKT)-[A-Z0-9]{8}\b", re.ASCII)
TASKS = {
    "support": ("contact", "tickets", "accounts", "transactions", "cards"),
    "analyst": ("segments", "balances", "loans", "volume"),
    "kyc_officer": ("identity", "reviews", "duplicates", "contact"),
    "auditor": ("transactions", "accounts", "balances", "volume"),
}
RULES = {
    "segments": r"\bsegments?\b",
    "loans": r"\bloans?\b",
    "volume": r"\b(volume|trend|monthly)\b",
    "balances": r"\bbalances?\b",
    "reviews": r"\b(queue|reviews?|due)\b",
    "duplicates": r"\bduplicates?\b",
    "identity": r"\b(kyc|identity|documents?|pan|aadhaar)\b",
    "transactions": r"\b(transactions?|payments?|disputes?)\b",
    "cards": r"\bcards?\b",
    "accounts": r"\baccounts?\b",
    "contact": r"\b(contacts?|mobile|phone|email|caller)\b",
    "tickets": r"\b(tickets?|complaints?)\b",
}
EXAMPLES = {
    "contact": "reach call telephone address details reach call someone number verify caller",
    "tickets": "issues raised help desk unresolved cases requests raised issues",
    "accounts": "savings deposits banking products savings opened deposits",
    "transactions": "transfers purchases money sent recent history purchases transfers",
    "cards": "plastic debit credit replacement credit debit",
    "segments": "breakdown cohorts groups category breakdown cohorts",
    "balances": "deposits funds total holdings funds holdings",
    "loans": "credit applications borrowing requested lending borrowing lending",
    "volume": "activity calendar turnover monthly activity turnover",
    "identity": "verify documents proof birth identification verify proof",
    "reviews": "upcoming verification pending upcoming overdue pending",
    "duplicates": "repeated matching names repeated matches matching",
}


def profile() -> str:
    if os.getenv("CIPHER_LOCAL_INTENT") == "0":
        return "rules"
    return "compact" if (os.cpu_count() or 1) < 4 else "standard"


@lru_cache(maxsize=2)
def model(size: str) -> dict[str, Counter[str]]:
    return {
        key: Counter(words.split()[:6] if size == "compact" else words.split())
        for key, words in EXAMPLES.items()
    }


def intent(text: str, allowed: tuple[str, ...]) -> tuple[str, str]:
    if not text.strip():
        return allowed[0], "guided"
    for key, pattern in RULES.items():
        if key in allowed and re.search(pattern, text):
            return key, "rules"
    if profile() != "rules":
        # Multinomial naive Bayes over a small, local task vocabulary.
        counts = model(profile())
        vocab = set().union(*(counts[k] for k in allowed))
        words = set(re.findall("[a-z]+", text)) & vocab
        scores = sorted(
            (
                sum(
                    log((counts[k][word] + 1) / (counts[k].total() + len(vocab)))
                    for word in words
                ),
                k,
            )
            for k in allowed
        )
        if words and scores[-1][0] - scores[-2][0] > 0.55:
            return scores[-1][1], "local classifier"
    raise Failure("CHOOSE_TASK", 422)


class Search(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(default="", max_length=250)
    task: str = Field(default="auto", max_length=24)
    metric: str = Field(default="SUM", pattern="^(SUM|AVG|COUNT)$")
    connection: str = Field(default=SOURCE, max_length=80)
    start: date | None = None
    end: date | None = None
    year: int | None = Field(default=None, ge=1990, le=2100)


def literal(ref: str) -> str:
    if not REF.fullmatch(ref):
        raise Failure("REFERENCE_REQUIRED", 422)
    return exp.Literal.string(ref).sql(dialect="sqlite")


def statement(task: str, ref: str, body: Search) -> str:
    metric = body.metric
    if task == "reviews":
        return "SELECT customer_id,verified_on,next_review_dt FROM kyc_records ORDER BY next_review_dt LIMIT 50"
    if task == "duplicates":
        return "SELECT cust_nm,dob_dt,COUNT(*) AS matches FROM customers GROUP BY cust_nm,dob_dt HAVING COUNT(*)>1 LIMIT 50"
    if task == "segments":
        return f"SELECT c.segment,COUNT(*) AS accounts,{metric}(a.curr_bal) AS measure FROM customers c JOIN accounts a ON a.customer_id=c.customer_id GROUP BY c.segment"
    if task == "balances":
        return (
            f"SELECT COUNT(*) AS accounts,{metric}(curr_bal) AS measure FROM accounts"
        )
    if task == "loans":
        return f"SELECT COUNT(*) AS applications,{metric}(amt_requested_inr) AS measure FROM loan_applications"
    if task == "volume":
        table, timestamp = "transactions", "txn_ts"
        month = f"SUBSTR(CAST({timestamp} AS TEXT),1,7)"
        if (body.start and body.end and body.start > body.end) or body.end == date.max:
            raise Failure("INVALID_RANGE", 422)
        bounds = []
        if body.year:
            bounds.extend(
                [
                    f"{timestamp}>='{body.year}-01-01'",
                    f"{timestamp}<'{body.year + 1}-01-01'",
                ]
            )
        if body.start:
            bounds.append(f"{timestamp}>='{body.start.isoformat()}'")
        if body.end:
            bounds.append(f"{timestamp}<'{(body.end + timedelta(days=1)).isoformat()}'")
        where = " WHERE " + " AND ".join(bounds) if bounds else ""
        return f"SELECT {month} AS month,COUNT(*) AS records FROM {table}{where} GROUP BY {month} HAVING COUNT(*)>=5 ORDER BY {month} DESC LIMIT 24"
    key = literal(ref)
    ticket = ref.startswith("TKT-")
    if task == "tickets":
        column = "ticket_id" if ticket else "customer_id"
        return f"SELECT ticket_id,customer_id,category,status,priority,created_ts FROM support_tickets WHERE {column}={key} ORDER BY created_ts DESC LIMIT 20"
    where = f"c.customer_id={key}"
    if ticket:
        where = f"c.customer_id IN (SELECT customer_id FROM support_tickets WHERE ticket_id={key})"
    if task == "contact":
        return f"SELECT c.customer_id,c.cust_nm,c.mob_no,c.emailid FROM customers c WHERE {where} LIMIT 1"
    if task == "identity":
        return f"SELECT c.customer_id,c.cust_nm,c.dob_dt,k.pan_no,k.aadhaar_no,k.next_review_dt FROM customers c JOIN kyc_records k ON k.customer_id=c.customer_id WHERE {where} LIMIT 10"
    if task == "cards":
        return f"SELECT c.customer_id,a.card_ref,a.card_no,a.issued_on FROM customers c JOIN cards a ON a.customer_id=c.customer_id WHERE {where} LIMIT 10"
    if task == "accounts":
        return f"SELECT c.customer_id,a.account_no,a.curr_bal,a.open_dt,a.last_txn_dt FROM customers c JOIN accounts a ON a.customer_id=c.customer_id WHERE {where} LIMIT 10"
    raise Failure("PERMISSION", 403)


@router.post("/search")
def search(request: Request, body: Search) -> dict[str, Any]:
    rt = request.app.state.runtime
    actor = request.state.actor
    allowed = TASKS.get(actor.role, ())
    if not allowed:
        raise Failure("PERMISSION", 403)
    text = body.text.upper()
    refs = REF.findall(text)
    if len(refs) > 1:
        raise Failure("ONE_REFERENCE", 422)
    ref = refs[0] if refs else ""
    prompt = REF.sub("", text).lower()
    if body.task == "auto" and re.fullmatch("[0-9]{16}", text.strip()):
        task, route = "transactions", "rules"
    elif body.task == "auto" and ref and not prompt.strip() and actor.role == "auditor":
        task, route = "accounts", "rules"
    elif body.task == "auto":
        task, route = (
            ("tickets", "rules")
            if ref.startswith("TKT-") and not prompt.strip()
            else intent(prompt, allowed)
        )
    else:
        task, route = body.task, "guided"
    if task not in allowed:
        raise Failure("PERMISSION", 403)
    if task == "transactions":
        matches = re.findall(r"\b[0-9]{16}\b", text, re.ASCII)
        if len(matches) != 1 or refs:
            raise Failure("TRANSACTION_REFERENCE_REQUIRED", 422)
        key = exp.Literal.string(matches[0]).sql(dialect="sqlite")

        with database(rt.path) as db:
            key_name = "transactions.txn_status"
            status = policies(db)[actor.role].resolve(
                key_name, rt.records(db, body.connection).get(key_name)
            )
        suffix = ",txn_status" if status.action != "DENY" else ""
        sql = f"SELECT txn_id,txn_ts,amount_inr{suffix} FROM transactions WHERE txn_id={key} LIMIT 1"
    else:
        sql = statement(task, ref, body)
    return dict(result(rt.query(actor, sql, body.connection)), task=task, route=route)


def _spreadsheet_cell(value: object) -> object:
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


@router.post("/export")
def export_report(request: Request, body: Search) -> Response:
    """Re-run a named analyst report. Never accept cells or SQL from a browser."""
    if request.state.actor.role != "analyst":
        raise Failure("PERMISSION", 403)
    report = search(request, body)
    if report["task"] not in {"balances", "loans", "segments", "volume"}:
        raise Failure("PERMISSION", 403)
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(
        [
            ("count" if body.metric == "COUNT" else body.metric.lower() + "_inr")
            if c["name"] == "measure"
            else c["name"]
            for c in report["columns"]
        ]
    )
    for row in report["rows"]:
        writer.writerow([_spreadsheet_cell(v) for v in row])
    rt = request.app.state.runtime
    with database(rt.path, write=True) as db:
        confirm_session(request, db)
        if policies(db)["analyst"].version != report["policy_version"]:
            raise Failure("VERSION_CONFLICT", 409)
        receipt = rt.audit.append_in_transaction(
            db,
            event(
                request.state.actor,
                AuditAction.EXPORT,
                f"{report['task']} · query {report['audit_seq']} · {len(report['rows'])} rows",
                report["connection"],
            ),
        )
    return Response(
        buffer.getvalue().encode("utf-8-sig"),
        media_type="text/csv",
        headers={
            "X-Cipher-Audit": str(receipt.seq),
            "Content-Disposition": 'attachment; filename="cipher-report.csv"',
        },
    )
