"""Recognise embedded identifiers without keeping the matched strings."""

import json
import re

from cipher.contracts import PiiType as P

from .detectors import DETECTORS

_TOKENS = {
    P.EMAIL: "EMAIL",
    P.UPI_ID: "UPI",
    P.PAN: "PAN",
    P.PHONE: "PHONE",
    P.CARD_NUMBER: "CARD",
    P.AADHAAR: "AADHAAR",
    P.ACCOUNT_NUMBER: "ACCOUNT",
    P.GSTIN: "GSTIN",
    P.PASSPORT: "PASSPORT",
    P.VOTER_ID: "VOTER_ID",
    P.SSN: "SSN",
}
_PATTERN = re.compile(
    r"(?<![a-z0-9])(?:"
    + "|".join(f"(?P<{kind.name}>{DETECTORS[kind].pattern})" for kind in _TOKENS)
    + r")(?![a-z0-9])",
    re.IGNORECASE | re.ASCII,
)
_ACCOUNT = re.compile(
    r"\b(?:acct|account|a/c|a-c)(?: number| no)?[. :#=-]*$", re.IGNORECASE
)


def _token(match: re.Match[str]) -> str:
    kind = P(match.lastgroup)
    if kind in (P.PHONE, P.AADHAAR, P.CARD_NUMBER):
        # Bare account digits overlap all three more specific formats.
        before = match.string[max(0, match.start() - 40) : match.start()]
        if _ACCOUNT.search(before) and DETECTORS[P.ACCOUNT_NUMBER](match[0]).matched:
            kind = P.ACCOUNT_NUMBER
    return f"[{_TOKENS[kind]}]"


# Names in introductions, signed messages and labelled call notes. Never keep a dictionary
# of customer names. Prefer removing extra words over releasing a possible signature.
_CONTEXT = re.compile(
    r"(\b(?:my+y?\s+n[a-z]{2,6}\s+is|name(?:\s+is)?|caller|regards|thank you|sincerely|i am|mera naam)"
    r"[\s,:=-]{1,12})([^\W\d_][\w'’.-]{0,39}(?:[ \t]+[^\W\d_][\w'’.-]{0,39}){0,4})",  # noqa: RUF001 - names use curly apostrophes
    re.IGNORECASE,
)
_NAME = re.compile(
    r"(?<![\w@])(?:[A-Z][a-z'’.-]+|[A-Z]{2,})(?:[ \t]+(?:[A-Z][a-z'’.-]+|[A-Z]{2,})){1,3}(?![\w@])"  # noqa: RUF001 - names use curly apostrophes
)
_JSON_KEY = re.compile(
    r"(?:name|cust_nm|father|mother|guardian|phone|mobile|ssn|pan|aadhaar|email|address|dob|account|card|balance|income)",
    re.IGNORECASE,
)


def _structured(text: str) -> bool:
    if not text.lstrip().startswith(("{", "[")):
        return False
    try:
        value = json.loads(text)
    except (ValueError, RecursionError):
        return False
    pending = [value]
    while pending:
        item = pending.pop()
        if isinstance(item, dict):
            if any(_JSON_KEY.search(k) for k in item):
                return True
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)
        elif _PATTERN.search(str(item)):
            return True
    return False


class TextScrubber:
    def scrub(self, text: str) -> str:
        if text.lstrip().startswith(("{", "[")) and not text.lstrip().startswith(
            tuple(f"[{name}]" for name in (*_TOKENS.values(), "NAME", "PRIVATE"))
        ):
            return "[PRIVATE]"
        cleaned = _PATTERN.sub(_token, text)
        cleaned = _CONTEXT.sub(lambda m: m[1] + "[NAME]", cleaned)
        return _NAME.sub("[NAME]", cleaned)

    def contains_identifier(self, text: str) -> bool:
        return _PATTERN.search(text) is not None or _structured(text)
