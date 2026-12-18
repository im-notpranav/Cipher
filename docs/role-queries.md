# Cipher judge demo · Five roles, one bank

**Opening line** — “A caller wants help with an account. Who needs to see their phone number, who needs the balance, and who gets to set those rules?”

Use the scanned **SQLite demo bank** with the default policies. Sign in as the user named in each heading. Copy one SQL block at a time into Cipher. Use **Compare** for Meera and **Console** for everyone else. Sign out between users. The server gets the role from the login.

**One-minute version** — Run 1 as Meera and click all four role tabs. Then sign in as Kavya and run 5 followed by 6. The denial is intentional.

## Meera · Security admin · `meera` · Compare

### 1. Who can see the balance?

```sql
SELECT c.full_name, c.mobile, k.pan, a.balance
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
ORDER BY c.customer_id
LIMIT 5
```

Point to **Synthetic example rows**. “Meera can set policies, test them and review the audit log. The server generates these examples for her.” After query 2, open Console to show that Meera cannot query the bank directly.

| Compare tab | Name | Mobile | PAN | Balance |
|---|---|---|---|---|
| Support | Full | Last 4 digits | Hidden | Hidden |
| Analyst | Entire query denied because it asks for an individual balance | — | — | — |
| Auditor | First 2 characters | Hidden | First 3 and last 1 | Full |
| KYC officer | Full | Full | Full | Hidden |

### 2. What changes when we leave out the balance?

```sql
SELECT c.full_name, c.mobile, k.pan
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
ORDER BY c.customer_id
LIMIT 5
```

Click **Analyst** again. “Now the query runs. Cipher turns names into tokens starting with `tok_` and hides the phone and PAN.” A token represents a name value. Two people who share a name can share a token.

## Arjun · Customer support · `arjun` · Console

### 3. Confirm a caller’s contact details

```sql
SELECT c.full_name, c.mobile, c.email, k.pan
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
WHERE c.customer_id = 'CUST100001'
```

“Arjun can greet the caller by name and check the last four digits of their phone. Cipher hides the email address and PAN.”

### 4. Read a support ticket

```sql
SELECT ticket_id, category, status, description
FROM support_tickets
ORDER BY ticket_id
LIMIT 8
```

“Arjun can read the complaint and check its status. Look for `[CARD]` and `[EMAIL]` where Cipher removed identifiers inside the message.” Names in free text can still appear.

## Kavya · Analyst · `kavya` · Console

### 5. Ask for individual balances · expected denial

```sql
SELECT balance
FROM accounts
LIMIT 5
```

Point to **AGGREGATE_REQUIRED**. “Five individual balances are still private. A row limit doesn’t turn them into a statistic.”

### 6. Answer a business question instead

```sql
SELECT c.segment, COUNT(*) AS account_count,
       SUM(a.balance) AS total_balance,
       AVG(a.balance) AS average_balance
FROM customers c
JOIN accounts a ON a.customer_id = c.customer_id
GROUP BY c.segment
ORDER BY c.segment
```

“Which customer segment holds the most money? Kavya can compare totals and averages without seeing individual balances.” Expect four segments. This join checks for at least five distinct contributing customers per group. The displayed count measures accounts, since one customer can hold several.

## Farhan · Auditor · `farhan` · Console

### 7. Inspect the same customer’s accounts

```sql
SELECT c.full_name, k.pan, a.account_number, a.balance
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
WHERE c.customer_id = 'CUST100001'
ORDER BY a.account_id
```

“Farhan can check the exact balance. The name and PAN are partly masked, and the account number is hidden.” He also has permission to review audit records and integrity checks.

### 8. Reconcile the analyst’s totals

```sql
SELECT COUNT(*) AS account_count, SUM(balance) AS bank_total
FROM accounts
```

“Farhan can check whether the segment totals from query 6 add up to the bank total.” On the demo bank both methods cover 8,266 accounts. The balances also match when rounded to two decimal places.

## Leela · KYC officer · `leela` · Console

### 9. Verify an identity document

```sql
SELECT c.full_name, c.date_of_birth, k.pan,
       k.field_04 AS aadhaar
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
WHERE c.customer_id = 'CUST100001'
```

“Leela can verify identity documents. Discovery recognized Aadhaar in a column called `field_04` by examining its values.” The alias just labels the result. Leela can also review classifications.

### 10. Show where identity access ends

```sql
SELECT c.full_name, k.pan, a.balance
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
WHERE c.customer_id = 'CUST100001'
ORDER BY a.account_id
```

“Leela sees the full name and PAN while the balance stays hidden. Farhan saw the balance with only part of the identity.”

**Closing line** — “We used the same bank records for support, audit and KYC. Cipher used each employee’s login to decide what to release and recorded each decision, including the refusal.”
