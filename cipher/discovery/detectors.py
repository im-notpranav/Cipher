"""Whole-cell detectors. A failed checksum is still a format match."""

import re
from collections.abc import Callable
from datetime import date
from typing import NamedTuple

from cipher.contracts import PiiType as P


class Match(NamedTuple):
    matched: bool
    checksum: bool | None = None


def verhoeff(number: str) -> bool:
    # Each digit encodes a rotation (0..4) and a reflection bit in D5.
    permutation = (
        "0123456789",
        "1576283094",
        "5803796142",
        "8916043527",
        "9453126870",
        "4286573901",
        "2793806415",
        "7046913258",
    )
    state = 0
    for i, digit in enumerate(reversed(number)):
        x = int(permutation[i % 8][int(digit)])
        rotation = (state + (x if state < 5 else -x)) % 5
        state = rotation + 5 * ((state >= 5) != (x >= 5))
    return state == 0


def luhn(number: str) -> bool:
    total = 0
    for i, digit in enumerate(reversed(number)):
        value = int(digit) * (1 + i % 2)
        total += value - 9 if value > 9 else value
    return total % 10 == 0


def valid_date(value: str) -> bool:
    pieces = re.split(r"[-/.]", value)
    if len(pieces[0]) != 4:
        pieces.reverse()
    try:
        date(*map(int, pieces))
    except ValueError:
        return False
    return True


class Detector(NamedTuple):
    pattern: str
    checksum: Callable[[str], bool] | None = None
    validate: Callable[[str], bool] | None = None

    def __call__(self, value: str) -> Match:
        value = value.strip()
        if not re.fullmatch(self.pattern, value, re.IGNORECASE | re.ASCII):
            return Match(False)
        if self.validate and not self.validate(value):
            return Match(False)
        if self.checksum:
            return Match(True, self.checksum(re.sub(r"[ -]", "", value)))
        return Match(True)


PAN = r"[a-z]{5}[0-9]{4}[a-z]"
DOMAIN = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
DETECTORS = {
    P.PAN: Detector(PAN),
    P.AADHAAR: Detector(r"[0-9](?: ?[0-9]){11}", verhoeff),
    # India: +91 / 0 prefix, optional space or dash in the 5-5 split. US/NANP: +1 (AAA) NNN-NNNN.
    P.PHONE: Detector(
        r"(?:\+91[ -]?|0)?[6-9][0-9]{4}[ -]?[0-9]{5}"
        r"|(?:\+?1[ -]?)?\(?[2-9][0-9]{2}\)?[ .-]?[0-9]{3}-[0-9]{4}"
    ),
    P.EMAIL: Detector(rf"[a-z0-9_.%+'-]+@(?:{DOMAIN}\.)+[a-z]{{2,63}}"),
    P.CARD_NUMBER: Detector(r"[0-9](?:[ -]?[0-9]){12,18}", luhn),
    P.ACCOUNT_NUMBER: Detector(r"[0-9]{9,18}"),
    P.IFSC: Detector(r"[a-z]{4}0[a-z0-9]{6}"),
    P.UPI_ID: Detector(r"[a-z0-9][a-z0-9._-]*@[a-z][a-z0-9]{1,63}"),
    P.PASSPORT: Detector(r"[a-z][0-9]{7}"),
    P.VOTER_ID: Detector(r"[a-z]{3}[0-9]{7}"),
    # Needs a separator: nine bare digits are far more often account numbers.
    P.SSN: Detector(r"[0-9]{3}-[0-9]{2}-[0-9]{4}|[0-9]{3} [0-9]{2} [0-9]{4}"),
    P.GSTIN: Detector(rf"[0-9]{{2}}{PAN}[1-9a-z]z[a-z0-9]"),
    P.DOB: Detector(
        r"(?:\d{4}([./-])\d{1,2}\1\d{1,2}|\d{1,2}([./-])\d{1,2}\2\d{4})",
        validate=valid_date,
    ),
}
