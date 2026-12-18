"""Ordered, token-based schema hints. More specific phrases come first."""

import re

from cipher.contracts import PiiType as P

_HINTS = (
    (P.CUSTOMER_REF, 0.92, "customer_id cust_id customer_ref"),
    (
        P.PERSON_NAME,
        0.86,
        (
            "full_name first_name last_name customer_name cust_nm customer_nm "
            "nominee_name nominee_nm beneficiary_name name_on_card cardholder_name "
            "holder_name father_name father_nm pita_nm mother_name"
        ),
    ),
    (P.DOB, 0.91, "dob date_of_birth birth_date birthdate"),
    (P.PAN, 0.90, "pan"),
    (P.AADHAAR, 0.90, "aadhaar aadhar uid uidai"),
    (P.SSN, 0.90, "ssn social_security social_security_number"),
    (P.PHONE, 0.86, "mobile mob phone telephone contact_number"),
    (P.EMAIL, 0.90, "email emailid e_mail"),
    (P.ADDRESS, 0.85, "address addr pincode pin_code postal_code zip zipcode zip_code"),
    (P.PASSPORT, 0.90, "passport"),
    (P.VOTER_ID, 0.90, "voter"),
    (P.GSTIN, 0.90, "gstin"),
    (P.IFSC, 0.90, "ifsc"),
    (P.UPI_ID, 0.90, "upi vpa"),
    (P.BALANCE, 0.91, "balance bal outstanding"),
    (P.INCOME, 0.91, "income salary"),
    (P.CREDIT_SCORE, 0.90, "credit_score cibil"),
    (P.AMOUNT, 0.90, "amount amt principal emi credit_limit limit"),
    (P.FREE_TEXT, 0.75, "narration description remarks notes"),
    (P.CARD_NUMBER, 0.86, "card_number card_no card_num"),
    (
        P.ACCOUNT_NUMBER,
        0.86,
        (
            "account_number account_no account_num acct_no acct_num linked_acct "
            "counterparty_account beneficiary_account"
        ),
    ),
    # Payee field: mostly UPI handles, sometimes a person's or merchant's name.
    (P.UPI_ID, 0.80, "counterparty"),
)
# Internal record and network references. Values still override: a reference column that
# holds checksum-valid card numbers is not treated as a reference.
_REFERENCE_TAILS = {"id", "ref", "rrn", "utr"}
# Rates and risk grades carry no PII type but are financially confidential.
_FINANCIAL_TERMS = (
    "interest_rate",
    "int_rate",
    "roi",
    "risk_rating",
    "risk_cat",
    "risk_category",
)


def _key(name: str) -> str:
    name = re.sub(r"([a-z])([A-Z])", r"\1_\2", name)
    return re.sub("[^a-z0-9]+", "_", name.lower()).strip("_")


def hint(name: str) -> tuple[P | None, float]:
    key = _key(name)
    for kind, weight, terms in _HINTS:
        if any(f"_{term}_" in f"_{key}_" for term in terms.split()):
            return kind, weight
    if key == "name":
        return P.PERSON_NAME, 0.75
    if key in {"card", "account", "acct"}:
        return (P.CARD_NUMBER if key == "card" else P.ACCOUNT_NUMBER), 0.7
    if key.split("_")[-1] in _REFERENCE_TAILS:
        return P.OTHER_ID, 0.8
    return None, 0.0


def financial_term(name: str) -> bool:
    key = _key(name)
    return any(f"_{term}_" in f"_{key}_" for term in _FINANCIAL_TERMS)
