"""Recognise embedded identifiers without keeping the matched strings."""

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


class TextScrubber:
    def scrub(self, text: str) -> str:
        return _PATTERN.sub(_token, text)

    def contains_identifier(self, text: str) -> bool:
        return _PATTERN.search(text) is not None
