import type { RoleId } from '../lib/api'

type Example = { title: string; explanation: string; sql: string }

// The demo guide contains the verified SQL. web/e2e/login-demo.test.mjs checks every pair.
export const examples: Record<RoleId, [Example, Example]> = {
  security_admin: [
    {
      title: 'Who sees the balance?',
      explanation: 'Switch among the four roles on synthetic rows. Only the auditor sees the balance. An individual balance blocks the entire analyst query.',
      sql: `SELECT c.full_name, c.mobile, k.pan, a.balance
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
ORDER BY c.customer_id
LIMIT 5`,
    },
    {
      title: 'Compare identity fields',
      explanation: 'Remove the balance and the analyst can see name tokens. Support sees the last four phone digits. KYC sees the full identity.',
      sql: `SELECT c.full_name, c.mobile, k.pan
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
ORDER BY c.customer_id
LIMIT 5`,
    },
  ],
  support: [
    {
      title: 'Confirm a caller',
      explanation: 'Support can greet the caller by name and check the last four phone digits. Email and PAN stay hidden.',
      sql: `SELECT c.full_name, c.mobile, c.email, k.pan
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
WHERE c.customer_id = 'CUST100001'`,
    },
    {
      title: 'Read a support ticket',
      explanation: 'Look for [CARD] and [EMAIL] in the complaint. Cipher removes these identifiers while keeping the message readable. Names can remain.',
      sql: `SELECT ticket_id, category, status, description
FROM support_tickets
ORDER BY ticket_id
LIMIT 8`,
    },
  ],
  analyst: [
    {
      title: 'Request individual balances',
      explanation: 'Expect AGGREGATE_REQUIRED. Asking for just five rows still requests five private balances.',
      sql: `SELECT balance
FROM accounts
LIMIT 5`,
    },
    {
      title: 'Compare customer segments',
      explanation: 'Compare total and average balances across four segments. This join requires five distinct contributors per group. The count measures accounts.',
      sql: `SELECT c.segment, COUNT(*) AS account_count,
       SUM(a.balance) AS total_balance,
       AVG(a.balance) AS average_balance
FROM customers c
JOIN accounts a ON a.customer_id = c.customer_id
GROUP BY c.segment
ORDER BY c.segment`,
    },
  ],
  auditor: [
    {
      title: 'Inspect an account',
      explanation: 'The auditor sees an exact balance, a partial name and part of the PAN. The account number stays hidden.',
      sql: `SELECT c.full_name, k.pan, a.account_number, a.balance
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
WHERE c.customer_id = 'CUST100001'
ORDER BY a.account_id`,
    },
    {
      title: 'Reconcile bank totals',
      explanation: 'Check the bank total against the analyst’s four segments. Both cover 8,266 accounts in the demo bank.',
      sql: `SELECT COUNT(*) AS account_count, SUM(balance) AS bank_total
FROM accounts`,
    },
  ],
  kyc_officer: [
    {
      title: 'Verify identity documents',
      explanation: 'KYC can verify the full name, date of birth, PAN and Aadhaar. Discovery identified Aadhaar from the values in field_04.',
      sql: `SELECT c.full_name, c.date_of_birth, k.pan,
       k.field_04 AS aadhaar
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
WHERE c.customer_id = 'CUST100001'`,
    },
    {
      title: 'Check the access limit',
      explanation: 'Compare this customer with the auditor’s view. KYC sees the full name and PAN while the balance stays hidden.',
      sql: `SELECT c.full_name, k.pan, a.balance
FROM customers c
JOIN kyc k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
WHERE c.customer_id = 'CUST100001'
ORDER BY a.account_id`,
    },
  ],
}
