import type { RoleId } from '../lib/api'

type Example = { title: string; explanation: string; sql: string }

// The demo guide contains the verified SQL. web/e2e/login-demo.test.mjs checks every pair.
export const examples: Record<RoleId, [Example, Example]> = {
  security_admin: [
    {
      title: 'Who sees the balance?',
      explanation:
        'Switch among the four roles on synthetic rows. Only the auditor sees the balance. An individual balance blocks the entire analyst query.',
      sql: `SELECT c.cust_nm, c.mob_no, k.pan_no, a.curr_bal
FROM customers c
JOIN kyc_records k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
ORDER BY c.customer_id
LIMIT 5`,
    },
    {
      title: 'Compare identity fields',
      explanation:
        'Remove the balance and the analyst can see name tokens. Support sees the last four phone digits. KYC sees the full identity.',
      sql: `SELECT c.cust_nm, c.mob_no, k.pan_no
FROM customers c
JOIN kyc_records k ON k.customer_id = c.customer_id
ORDER BY c.customer_id
LIMIT 5`,
    },
  ],
  support: [
    {
      title: 'Confirm a caller',
      explanation:
        'Support can greet the caller by name and check the last four phone digits. Email and PAN stay hidden.',
      sql: `SELECT c.cust_nm, c.mob_no, c.emailid, k.pan_no
FROM customers c
JOIN kyc_records k ON k.customer_id = c.customer_id
WHERE c.customer_id = 'CIF-007IS5OP'`,
    },
    {
      title: 'Read a support ticket',
      explanation:
        'Look for [CARD], [PHONE] and [EMAIL] in the complaint. Cipher removes these identifiers while keeping the message readable. Names can remain.',
      sql: `SELECT ticket_id, category, status, ticket_text
FROM support_tickets
ORDER BY ticket_id
LIMIT 8`,
    },
  ],
  analyst: [
    {
      title: 'Request individual balances',
      explanation:
        'Expect AGGREGATE_REQUIRED. Asking for just five rows still requests five private balances.',
      sql: `SELECT curr_bal
FROM accounts
LIMIT 5`,
    },
    {
      title: 'Compare customer segments',
      explanation:
        'Compare total and average balances across seven segments. This join requires five distinct contributors per group. The count measures accounts.',
      sql: `SELECT c.segment, COUNT(*) AS account_count,
       SUM(a.curr_bal) AS total_balance,
       AVG(a.curr_bal) AS average_balance
FROM customers c
JOIN accounts a ON a.customer_id = c.customer_id
GROUP BY c.segment
ORDER BY c.segment`,
    },
  ],
  auditor: [
    {
      title: 'Inspect an account',
      explanation:
        'The auditor sees an exact balance, a partial name and part of the PAN. The account number stays hidden.',
      sql: `SELECT c.cust_nm, k.pan_no, a.account_no, a.curr_bal
FROM customers c
JOIN kyc_records k ON k.customer_id = c.customer_id
JOIN accounts a ON a.customer_id = c.customer_id
WHERE c.customer_id = 'CIF-007IS5OP'
ORDER BY a.account_no`,
    },
    {
      title: 'Reconcile bank totals',
      explanation:
        'Check the bank total against the analyst’s four segments. Both cover 8,000 accounts in Saffron Bank.',
      sql: `SELECT COUNT(*) AS account_count, SUM(curr_bal) AS bank_total
FROM accounts`,
    },
  ],
  kyc_officer: [
    {
      title: 'Verify identity documents',
      explanation:
        'KYC can verify the full name, date of birth, PAN and Aadhaar. These Aadhaar numbers fail the Verhoeff check on purpose; discovery still found the column.',
      sql: `SELECT c.cust_nm, c.dob_dt, k.pan_no, k.aadhaar_no
FROM customers c
JOIN kyc_records k ON k.customer_id = c.customer_id
WHERE c.customer_id = 'CIF-007IS5OP'`,
    },
    {
      title: 'Check the access limit',
      explanation:
        'NRI customers: KYC sees the full name and US SSN while the balance stays hidden. Compare with the auditor’s view.',
      sql: `SELECT c.cust_nm, i.ssn, a.curr_bal
FROM international_customers i
JOIN customers c ON c.customer_id = i.customer_id
JOIN accounts a ON a.customer_id = i.customer_id
ORDER BY i.customer_id
LIMIT 5`,
    },
  ],
}
