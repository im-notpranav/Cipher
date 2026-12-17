"""Ordered, token-based schema hints. More specific phrases come first."""

import re

from cipher.contracts import PiiType as P

_HINTS = (
    (P.CUSTOMER_REF, .92, "customer_id cust_id customer_ref"),
    (P.PERSON_NAME, .86, "full_name first_name last_name customer_name nominee beneficiary_name"),
    (P.DOB, .91, "dob date_of_birth birth_date birthdate"),
    (P.PAN, .90, "pan"),
    (P.AADHAAR, .90, "aadhaar aadhar uid uidai"),
    (P.PHONE, .86, "mobile phone telephone contact_number"),
    (P.EMAIL, .90, "email e_mail"),
    (P.ADDRESS, .85, "address addr pincode pin_code postal_code"),
    (P.PASSPORT, .90, "passport"),
    (P.VOTER_ID, .90, "voter"),
    (P.GSTIN, .90, "gstin"),
    (P.IFSC, .90, "ifsc"),
    (P.UPI_ID, .90, "upi vpa"),
    (P.BALANCE, .91, "balance outstanding"),
    (P.INCOME, .91, "income salary"),
    (P.CREDIT_SCORE, .90, "credit_score cibil"),
    (P.AMOUNT, .90, "amount amt principal emi credit_limit"),
    (P.FREE_TEXT, .75, "narration description remarks notes"),
    (P.CARD_NUMBER, .86, "card_number card_no card_num"),
    (P.ACCOUNT_NUMBER, .86, "account_number account_no account_num counterparty_account beneficiary_account acct"),
)


def hint(name: str) -> tuple[P | None, float]:
    name = re.sub(r"([a-z])([A-Z])", r"\1_\2", name)
    key = re.sub("[^a-z0-9]+", "_", name.lower()).strip("_")
    for kind, weight, terms in _HINTS:
        if any(f"_{term}_" in f"_{key}_" for term in terms.split()):
            return kind, weight
    if key == "name":
        return P.PERSON_NAME, .75
    if key in {"card", "account"}:
        return (P.CARD_NUMBER if key == "card" else P.ACCOUNT_NUMBER), .7
    return None, 0.
