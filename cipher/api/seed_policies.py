from cipher.contracts import (
    FULL,
    MaskRule,
    RolePolicy,
)
from cipher.contracts import MaskAction as A
from cipher.contracts import Permission as P
from cipher.contracts import PiiType as T
from cipher.contracts import Sensitivity as S

USERS = {
    "arjun": ("Arjun Menon", "support"),
    "kavya": ("Kavya Rao", "analyst"),
    "farhan": ("Farhan Qureshi", "auditor"),
    "leela": ("Leela D'Souza", "kyc_officer"),
    "meera": ("Meera Iyer", "security_admin"),
}
# Stand-in dataset (data/bank.sqlite) and the organisers' Saffron Bank dataset (data/saffron_bank.sqlite).
TABLES = frozenset(
    [
        "branches",
        "customers",
        "kyc",
        "accounts",
        "cards",
        "transactions",
        "beneficiaries",
        "loans",
        "support_tickets",
        "kyc_records",
        "international_customers",
        "loan_applications",
    ]
)
REDACT = MaskRule(action=A.REDACT)
TICKET = "support_tickets.description"
# Saffron Bank keeps the customer's message and the agent's notes in two free-text columns.
TICKET_TEXT = ("support_tickets.ticket_text", "support_tickets.notes")


def defaults() -> dict[str, RolePolicy]:
    policies = {}

    def add(
        role: str,
        permissions: set[P],
        types: dict[T, MaskRule],
        columns: dict[str, MaskRule],
        financial: MaskRule = REDACT,
    ) -> None:
        policies[role] = RolePolicy(
            role=role,
            display_name=role.replace("_", " ").title(),
            version=1,
            permissions=permissions,
            allowed_tables=TABLES if P.QUERY_DATA in permissions else frozenset(),
            pii_type_rules=types,
            column_rules=columns,
            sensitivity_rules={S.PII_HIGH: REDACT, S.FINANCIAL_CONFIDENTIAL: financial},
        )

    add(
        "support",
        {P.QUERY_DATA},
        {T.PERSON_NAME: FULL, T.PHONE: MaskRule(action=A.PARTIAL, show_last=4)},
        {
            TICKET: MaskRule(action=A.SCRUB),
            **{name: MaskRule(action=A.SCRUB) for name in TICKET_TEXT},
            **{
                "support_tickets." + name: FULL
                for name in (
                    "ticket_id",
                    "category",
                    "status",
                    "created_at",
                    "created_ts",
                    "priority",
                    "channel",
                )
            },
        },
    )
    add(
        "analyst",
        {P.QUERY_DATA},
        {T.PERSON_NAME: MaskRule(action=A.HASH)},
        {
            TICKET: REDACT,
            **{name: REDACT for name in TICKET_TEXT},
            "customers.segment": FULL,
        },
        MaskRule(action=A.AGGREGATE_ONLY, min_group=5),
    )
    add(
        "auditor",
        {P.QUERY_DATA, P.VIEW_AUDIT, P.VIEW_INTEGRITY},
        {
            T.PERSON_NAME: MaskRule(action=A.PARTIAL, show_first=2),
            T.PAN: MaskRule(action=A.PARTIAL, show_first=3, show_last=1),
        },
        {
            "accounts.balance": FULL,
            "accounts.curr_bal": FULL,
            TICKET: REDACT,
            **{name: REDACT for name in TICKET_TEXT},
        },
    )
    add(
        "kyc_officer",
        {P.QUERY_DATA, P.REVIEW_CLASSIFICATION},
        {
            t: FULL
            for t in (
                T.PERSON_NAME,
                T.PHONE,
                T.PAN,
                T.AADHAAR,
                T.DOB,
                T.ADDRESS,
                T.EMAIL,
                T.PASSPORT,
                T.VOTER_ID,
                T.SSN,
            )
        },
        {},
    )
    add(
        "security_admin",
        {
            P.COMPARE_ROLES,
            P.VIEW_AUDIT,
            P.EDIT_POLICIES,
            P.REVIEW_CLASSIFICATION,
            P.RUN_SCAN,
            P.VIEW_INTEGRITY,
        },
        {},
        {},
    )
    return policies
