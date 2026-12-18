"""Build a deterministic, fully synthetic stand-in for the organisers' banking database.

    python data/generate.py                    # -> data/bank.sqlite (100k transactions)
    python data/generate.py --transactions 5000 --out data/bank-small.sqlite

Swap in the official dataset when it arrives. Nothing in Cipher depends on these table names.
Deliberate traps for discovery:
  * kyc.field_04 holds Aadhaar numbers under a meaningless name.
  * support_tickets.description and transactions.narration hide PII inside free text.
  * About 15% of Aadhaar/card checksums are invalid, because the problem statement warns synthetic data may fail them.
The output file is marked read-only once it is built, which mirrors how Cipher treats source data.
"""

from __future__ import annotations

import argparse
import os
import random
import sqlite3
import stat
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

from faker import Faker

SCHEMA = """
CREATE TABLE branches (
  branch_id     INTEGER PRIMARY KEY,
  branch_name   TEXT NOT NULL,
  city          TEXT NOT NULL,
  ifsc_code     TEXT NOT NULL,
  opened_on     DATE NOT NULL
);
CREATE TABLE customers (
  customer_id   TEXT PRIMARY KEY,
  full_name     TEXT NOT NULL,
  date_of_birth DATE NOT NULL,
  gender        TEXT NOT NULL,
  mobile        TEXT NOT NULL,
  email         TEXT NOT NULL,
  address       TEXT NOT NULL,
  city          TEXT NOT NULL,
  pincode       TEXT NOT NULL,
  segment       TEXT NOT NULL,
  created_at    TIMESTAMP NOT NULL
);
CREATE TABLE kyc (
  kyc_id        INTEGER PRIMARY KEY,
  customer_id   TEXT NOT NULL REFERENCES customers(customer_id),
  pan           TEXT NOT NULL,
  field_04      TEXT NOT NULL,
  passport_no   TEXT,
  voter_id      TEXT,
  kyc_status    TEXT NOT NULL,
  verified_on   DATE,
  risk_rating   TEXT NOT NULL
);
CREATE TABLE accounts (
  account_id     INTEGER PRIMARY KEY,
  customer_id    TEXT NOT NULL REFERENCES customers(customer_id),
  branch_id      INTEGER NOT NULL REFERENCES branches(branch_id),
  account_number TEXT NOT NULL,
  account_type   TEXT NOT NULL,
  balance        NUMERIC(14,2) NOT NULL,
  opened_on      DATE NOT NULL,
  status         TEXT NOT NULL,
  nominee_name   TEXT
);
CREATE TABLE cards (
  card_id       INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(account_id),
  card_number   TEXT NOT NULL,
  card_type     TEXT NOT NULL,
  network       TEXT NOT NULL,
  credit_limit  NUMERIC(14,2),
  status        TEXT NOT NULL
);
CREATE TABLE transactions (
  txn_id               INTEGER PRIMARY KEY,
  account_id           INTEGER NOT NULL REFERENCES accounts(account_id),
  txn_ts               TIMESTAMP NOT NULL,
  amount               NUMERIC(14,2) NOT NULL,
  direction            TEXT NOT NULL,
  channel              TEXT NOT NULL,
  counterparty_upi     TEXT,
  counterparty_account TEXT,
  narration            TEXT NOT NULL,
  status               TEXT NOT NULL
);
CREATE TABLE beneficiaries (
  beneficiary_id      INTEGER PRIMARY KEY,
  customer_id         TEXT NOT NULL REFERENCES customers(customer_id),
  beneficiary_name    TEXT NOT NULL,
  beneficiary_account TEXT NOT NULL,
  ifsc_code           TEXT NOT NULL,
  nickname            TEXT,
  added_on            DATE NOT NULL
);
CREATE TABLE loans (
  loan_id        INTEGER PRIMARY KEY,
  customer_id    TEXT NOT NULL REFERENCES customers(customer_id),
  loan_type      TEXT NOT NULL,
  principal      NUMERIC(14,2) NOT NULL,
  interest_rate  NUMERIC(5,2) NOT NULL,
  emi            NUMERIC(14,2) NOT NULL,
  outstanding    NUMERIC(14,2) NOT NULL,
  annual_income  NUMERIC(14,2) NOT NULL,
  credit_score   INTEGER NOT NULL,
  status         TEXT NOT NULL
);
CREATE TABLE support_tickets (
  ticket_id     INTEGER PRIMARY KEY,
  customer_id   TEXT NOT NULL REFERENCES customers(customer_id),
  created_at    TIMESTAMP NOT NULL,
  category      TEXT NOT NULL,
  subject       TEXT NOT NULL,
  description   TEXT NOT NULL,
  priority      TEXT NOT NULL,
  status        TEXT NOT NULL,
  assigned_to   TEXT NOT NULL
);
"""

# ── identifier generators ─────────────────────────────────────────────────────

_VERHOEFF_D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
    [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
    [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
]
_VERHOEFF_P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
    [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
    [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
]
_VERHOEFF_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9]


def verhoeff_check_digit(digits: str) -> str:
    c = 0
    for i, ch in enumerate(reversed(digits)):
        c = _VERHOEFF_D[c][_VERHOEFF_P[(i + 1) % 8][int(ch)]]
    return str(_VERHOEFF_INV[c])


def luhn_check_digit(digits: str) -> str:
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2 == 0:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return str((10 - total % 10) % 10)


class Ids:
    def __init__(self, rng: random.Random) -> None:
        self.r = rng

    def digits(self, n: int) -> str:
        return "".join(self.r.choice("0123456789") for _ in range(n))

    def letters(self, n: int) -> str:
        return "".join(self.r.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ") for _ in range(n))

    def mobile(self) -> str:
        m = self.r.choice("6789") + self.digits(9)
        return f"+91 {m}" if self.r.random() < 0.1 else m

    def pan(self) -> str:
        return (
            self.letters(3) + "P" + self.letters(1) + self.digits(4) + self.letters(1)
        )

    def aadhaar(self) -> str:
        body = self.r.choice("23456789") + self.digits(10)
        check = verhoeff_check_digit(body)
        if self.r.random() < 0.15:  # deliberately invalid checksum
            check = str((int(check) + 1 + self.r.randrange(8)) % 10)
        n = body + check
        return f"{n[:4]} {n[4:8]} {n[8:]}" if self.r.random() < 0.3 else n

    def card(self) -> tuple[str, str]:
        network = self.r.choice(["VISA", "MASTERCARD", "RUPAY"])
        prefix = {
            "VISA": "4" + self.digits(5),
            "MASTERCARD": "5" + self.r.choice("12345") + self.digits(4),
            "RUPAY": self.r.choice(["60", "65", "81"]) + self.digits(4),
        }[network]
        body = prefix + self.digits(9)
        check = luhn_check_digit(body)
        if self.r.random() < 0.15:
            check = str((int(check) + 1 + self.r.randrange(8)) % 10)
        n = body + check
        return (
            " ".join(n[i : i + 4] for i in range(0, 16, 4))
            if self.r.random() < 0.25
            else n
        ), network

    def account_number(self) -> str:
        return self.r.choice("123456789") + self.digits(11)

    def ifsc(self) -> str:
        bank = self.r.choice(["CIPH", "HDFC", "ICIC", "SBIN", "UTIB", "KKBK"])
        return f"{bank}0{self.digits(6)}"

    def passport(self) -> str:
        return self.letters(1) + self.digits(7)

    def voter_id(self) -> str:
        return self.letters(3) + self.digits(7)

    def upi(self, name: str) -> str:
        handle = (
            name.lower().split()[0]
            + self.r.choice(["", ".", "_"])
            + self.digits(self.r.choice([0, 2, 3]))
        )
        return f"{handle}@{self.r.choice(['okaxis', 'oksbi', 'okhdfcbank', 'ybl', 'paytm', 'ibl'])}"


# ── generation ────────────────────────────────────────────────────────────────


def ts(d: datetime) -> str:
    return d.strftime("%Y-%m-%d %H:%M:%S")


def ds(d: date) -> str:
    return d.isoformat()


def build(out: Path, seed: int, n_customers: int, n_txn: int) -> dict[str, int]:
    rng = random.Random(seed)
    fake = Faker("en_IN")
    fake.seed_instance(seed)
    ids = Ids(rng)
    epoch = datetime(2021, 1, 1)
    today = datetime(2026, 11, 30)

    def rand_dt(start: datetime = epoch, end: datetime = today) -> datetime:
        return start + timedelta(
            seconds=rng.randrange(int((end - start).total_seconds()))
        )

    con = sqlite3.connect(out)
    con.executescript(SCHEMA)
    counts: dict[str, int] = {}

    # branches
    cities = [
        "Mumbai",
        "Pune",
        "Bengaluru",
        "Hyderabad",
        "Chennai",
        "Delhi",
        "Kolkata",
        "Ahmedabad",
        "Jaipur",
        "Kochi",
    ]
    branches = []
    for i in range(1, 41):
        city = cities[(i - 1) % len(cities)]
        branches.append(
            (
                i,
                f"{city} {fake.street_name()} Branch",
                city,
                f"CIPH0{i:06d}",
                ds(date(2005, 1, 1) + timedelta(days=rng.randrange(6000))),
            )
        )
    con.executemany("INSERT INTO branches VALUES (?,?,?,?,?)", branches)

    # customers + kyc
    customers, kyc, names = [], [], {}
    for i in range(n_customers):
        cid = f"CUST{100001 + i}"
        gender = rng.choice(["M", "F"])
        name = fake.name_male() if gender == "M" else fake.name_female()
        names[cid] = name
        first, last = (name.split() + ["x"])[:2]
        email = f"{first.lower()}.{last.lower()}{rng.randrange(100)}@{rng.choice(['gmail.com', 'yahoo.co.in', 'outlook.com', 'rediffmail.com'])}"
        dob = date(1950, 1, 1) + timedelta(days=rng.randrange(365 * 55))
        customers.append(
            (
                cid,
                name,
                ds(dob),
                gender,
                ids.mobile(),
                email,
                fake.street_address().replace("\n", ", "),
                rng.choice(cities),
                ids.digits(6),
                rng.choice(["RETAIL", "RETAIL", "PREMIUM", "SALARIED", "SENIOR"]),
                ts(rand_dt()),
            )
        )
        status = rng.choice(["VERIFIED"] * 8 + ["PENDING", "REJECTED"])
        kyc.append(
            (
                i + 1,
                cid,
                ids.pan(),
                ids.aadhaar(),
                ids.passport() if rng.random() < 0.35 else None,
                ids.voter_id() if rng.random() < 0.6 else None,
                status,
                ds(rand_dt().date()) if status == "VERIFIED" else None,
                rng.choice(["LOW", "LOW", "LOW", "MEDIUM", "HIGH"]),
            )
        )
    con.executemany("INSERT INTO customers VALUES (?,?,?,?,?,?,?,?,?,?,?)", customers)
    con.executemany("INSERT INTO kyc VALUES (?,?,?,?,?,?,?,?,?)", kyc)
    cids = list(names)

    # accounts
    accounts = []
    for cid in cids:
        for _ in range(rng.choice([1, 1, 1, 2, 2, 3])):
            atype = rng.choice(
                ["SAVINGS", "SAVINGS", "SAVINGS", "CURRENT", "SALARY", "FD"]
            )
            bal = round(rng.lognormvariate(11, 1.3), 2)
            accounts.append(
                (
                    len(accounts) + 1,
                    cid,
                    rng.randrange(1, 41),
                    ids.account_number(),
                    atype,
                    bal,
                    ds(rand_dt().date()),
                    rng.choice(["ACTIVE"] * 9 + ["DORMANT"]),
                    fake.name() if rng.random() < 0.7 else None,
                )
            )
    con.executemany("INSERT INTO accounts VALUES (?,?,?,?,?,?,?,?,?)", accounts)

    # cards
    cards = []
    for acc in accounts:
        if acc[4] in ("SAVINGS", "SALARY", "CURRENT") and rng.random() < 0.85:
            number, network = ids.card()
            ctype = rng.choice(["DEBIT", "DEBIT", "CREDIT"])
            limit = (
                round(rng.choice([50_000, 100_000, 200_000, 500_000]) * 1.0, 2)
                if ctype == "CREDIT"
                else None
            )
            cards.append(
                (
                    len(cards) + 1,
                    acc[0],
                    number,
                    ctype,
                    network,
                    limit,
                    rng.choice(["ACTIVE"] * 9 + ["BLOCKED"]),
                )
            )
    con.executemany("INSERT INTO cards VALUES (?,?,?,?,?,?,?)", cards)

    # transactions
    merchants = [
        "Swiggy",
        "Zomato",
        "Amazon",
        "Flipkart",
        "BigBasket",
        "IRCTC",
        "Uber",
        "Reliance Fresh",
        "DMart",
        "BookMyShow",
    ]
    companies = ["Infosys Ltd", "TCS", "Wipro", "Acme Pvt Ltd", "Zenith Corp"]
    other_names = [fake.name() for _ in range(2000)]
    txns = []
    for t in range(1, n_txn + 1):
        acc = accounts[rng.randrange(len(accounts))]
        channel = rng.choice(["UPI"] * 5 + ["POS"] * 2 + ["NEFT", "IMPS", "ATM"])
        upi = cp_acc = None
        if channel == "UPI":
            who = rng.choice(other_names)
            upi = ids.upi(who)
            narration = (
                f"UPI/P2P/{who}/{upi}"
                if rng.random() < 0.6
                else f"UPI/P2M/{rng.choice(merchants)}"
            )
            direction = rng.choice(["DR", "DR", "CR"])
        elif channel == "POS":
            narration, direction = (
                f"POS/{rng.choice(merchants)}/{rng.choice(cities)}",
                "DR",
            )
        elif channel == "ATM":
            narration, direction = f"ATM WDL/{rng.choice(cities)}", "DR"
        else:
            who = rng.choice(other_names + companies)
            cp_acc = ids.account_number()
            direction = "CR" if who in companies else rng.choice(["DR", "CR"])
            narration = (
                f"{channel}/SALARY/{who}"
                if who in companies
                else f"{channel}/{who}/A-C {cp_acc}"
            )
        amount = round(min(rng.lognormvariate(7.5, 1.4), 900_000), 2)
        txns.append(
            (
                t,
                acc[0],
                ts(rand_dt(datetime(2025, 1, 1))),
                amount,
                direction,
                channel,
                upi,
                cp_acc,
                narration,
                rng.choice(["SUCCESS"] * 19 + ["FAILED"]),
            )
        )
    con.executemany("INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?,?,?)", txns)

    # beneficiaries
    bens = []
    for cid in rng.sample(cids, k=min(len(cids), int(n_customers * 0.8))):
        for _ in range(rng.choice([1, 1, 2, 3])):
            bens.append(
                (
                    len(bens) + 1,
                    cid,
                    rng.choice(other_names),
                    ids.account_number(),
                    ids.ifsc(),
                    rng.choice(
                        [
                            None,
                            "Mom",
                            "Dad",
                            "Landlord",
                            "Rent",
                            "Sister",
                            "Brother",
                            "Maid",
                            "Gym",
                        ]
                    ),
                    ds(rand_dt().date()),
                )
            )
    con.executemany("INSERT INTO beneficiaries VALUES (?,?,?,?,?,?,?)", bens)

    # loans
    loans = []
    for cid in rng.sample(cids, k=int(n_customers * 0.3)):
        principal = round(rng.choice([2, 5, 10, 25, 50, 80]) * 100_000 * 1.0, 2)
        rate = round(rng.uniform(7.5, 16.0), 2)
        emi = round(principal * rate / 1200 / (1 - (1 + rate / 1200) ** -120), 2)
        loans.append(
            (
                len(loans) + 1,
                cid,
                rng.choice(["HOME", "PERSONAL", "AUTO", "EDUCATION", "GOLD"]),
                principal,
                rate,
                emi,
                round(principal * rng.uniform(0.05, 1.0), 2),
                round(rng.lognormvariate(13.3, 0.6), 2),
                rng.randrange(300, 900),
                rng.choice(["ACTIVE"] * 7 + ["CLOSED", "NPA"]),
            )
        )
    con.executemany("INSERT INTO loans VALUES (?,?,?,?,?,?,?,?,?,?)", loans)

    # support tickets (free text with embedded PII in ~45%)
    cust_by_id = {c[0]: c for c in customers}
    kyc_by_cid = {k[1]: k for k in kyc}
    templates_pii = [
        "Customer called from {mobile} about a failed UPI transfer. Asked to call back.",
        "PAN {pan} not reflecting in profile, customer requests update.",
        "Please send statement to {email}; customer says the old address is wrong.",
        "Card {card} reported lost by customer, block requested at branch.",
        "Aadhaar {aadhaar} seeding failed, retry e-KYC.",
        "{name} wants to add nominee, visit branch with documents.",
    ]
    templates_clean = [
        "Customer unable to log in to mobile banking after update.",
        "Request for cheque book delivery to registered address.",
        "Interest certificate requested for tax filing.",
        "Charges reversal requested for SMS alerts.",
        "Debit card not working at POS terminals abroad.",
    ]
    tickets = []
    for t in range(1, int(n_customers * 0.6) + 1):
        cid = rng.choice(cids)
        c, k = cust_by_id[cid], kyc_by_cid[cid]
        if rng.random() < 0.45:
            card = cards[rng.randrange(len(cards))][2] if cards else "0000"
            desc = rng.choice(templates_pii).format(
                mobile=c[4], pan=k[2], email=c[5], card=card, aadhaar=k[3], name=c[1]
            )
        else:
            desc = rng.choice(templates_clean)
        cat = rng.choice(["CARDS", "UPI", "KYC", "ACCOUNTS", "LOANS", "NETBANKING"])
        tickets.append(
            (
                t,
                cid,
                ts(rand_dt(datetime(2025, 1, 1))),
                cat,
                f"{cat.title()} issue",
                desc,
                rng.choice(["LOW", "MEDIUM", "HIGH"]),
                rng.choice(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]),
                f"EMP{rng.randrange(1, 120):04d}",
            )
        )
    con.executemany("INSERT INTO support_tickets VALUES (?,?,?,?,?,?,?,?,?)", tickets)

    con.commit()
    for (table,) in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    ):
        counts[table] = con.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]
    con.close()
    return counts


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--out", type=Path, default=Path(__file__).with_name("bank.sqlite"))
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--customers", type=int, default=5000)
    ap.add_argument("--transactions", type=int, default=100_000)
    ap.add_argument("--force", action="store_true", help="replace an existing file")
    args = ap.parse_args()

    if args.out.exists():
        if not args.force:
            print(f"{args.out} exists; pass --force to rebuild", file=sys.stderr)
            return 1
        os.chmod(args.out, stat.S_IWRITE | stat.S_IREAD)
        args.out.unlink()
    args.out.parent.mkdir(parents=True, exist_ok=True)

    counts = build(args.out, args.seed, args.customers, args.transactions)
    os.chmod(args.out, stat.S_IREAD)  # source data is read-only from here on
    for table, n in counts.items():
        print(f"{table:<16} {n:>8,}")
    print(f"wrote {args.out} (read-only)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
