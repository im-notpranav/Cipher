import type { ClassificationRecord, Label, PII_TYPES } from './api'

type PiiType = (typeof PII_TYPES)[number]

/** What the bulk review would decide for one pending column, and why, in one line. */
export type Proposal = {
  labels: Label[]
  pii_type: PiiType | null
  status: 'CONFIRMED' | 'OVERRIDDEN'
  reason: string
  /** True when the decision keeps the column hidden from querying roles by default. */
  restricted: boolean
}

// Names that usually hold typed-in text, which can carry anyone's details.
const FREE_TEXT =
  /(^|_)(subject|nickname|note|notes|comment|comments|remark|remarks|memo|description|message|body|narration|reason|feedback)$/
// Names that usually hold a person's name (staff or customer).
const PERSON =
  /(^|_)(verified_by|assigned_to|agent|agent_name|employee|employee_name|handled_by|owner|officer|relative|nominee|guardian)$/
// Personal attributes that are sensitive even without an identifier format.
const DEMOGRAPHIC =
  /(^|_)(occupation|employer_nm|nominee_rel|gender|sex|religion|caste|ethnicity|marital_status|nationality|disability)$/
const OPERATIONS =
  /^(acct_type|acct_status|card_network|card_type|card_variant|card_status|kyc_status|kyc_mode|loan_type|txn_status|dr_cr|channel|status|priority|category)$/

const labelText = (l: Label) => (l === 'PII_HIGH' ? 'PII high' : 'financial')

/**
 * Propose a decision for a column the classifier left in NEEDS_REVIEW.
 * The rules lean strict: anything that may hold a person's details becomes PII high, so querying
 * roles see it redacted until an admin writes a softer rule. A person still approves the batch,
 * and the server audits every column (CLASSIFICATION_REVIEW).
 */
export function propose(r: ClassificationRecord): Proposal {
  const name = r.column.column.toLowerCase()
  if (r.labels.length || r.pii_type) {
    return {
      labels: r.labels,
      pii_type: r.pii_type as PiiType | null,
      status: 'CONFIRMED',
      restricted: r.labels.length > 0,
      reason: `Keeps the classifier's finding (${r.labels.length ? r.labels.map(labelText).join(', ') : 'no label'})`,
    }
  }
  if (FREE_TEXT.test(name)) {
    return {
      labels: ['PII_HIGH'],
      pii_type: 'FREE_TEXT',
      status: 'OVERRIDDEN',
      restricted: true,
      reason: 'Typed-in text can hold personal details, so it stays hidden',
    }
  }
  if (PERSON.test(name)) {
    return {
      labels: ['PII_HIGH'],
      pii_type: 'PERSON_NAME',
      status: 'OVERRIDDEN',
      restricted: true,
      reason: "Holds a person's name, masked like other names",
    }
  }
  if (DEMOGRAPHIC.test(name)) {
    return {
      labels: ['PII_HIGH'],
      pii_type: null,
      status: 'OVERRIDDEN',
      restricted: true,
      reason: 'A personal attribute, hidden unless a role is given a rule for it',
    }
  }

  if (OPERATIONS.test(name) && r.sample_size > 0 && r.match_rate === 0) {
    return {
      labels: [],
      pii_type: null,
      status: 'CONFIRMED',
      restricted: false,
      reason:
        'Operational category by name. No sampled format matched. Verify its business meaning before releasing.',
    }
  }
  return {
    labels: [],
    pii_type: null,
    status: 'CONFIRMED',
    restricted: false,
    reason: 'Insufficient evidence. Keep blocked and inspect individually.',
  }
}
export function group(record: ClassificationRecord) {
  const p = propose(record)
  if (
    !record.sample_size ||
    p.reason.startsWith('Insufficient') ||
    (record.match_rate > 0 && record.match_rate < 0.5) ||
    (record.pii_type && !record.labels.length)
  )
    return 'Investigate individually'
  if (p.labels.length) return 'Protect personal or financial fields'
  return 'Check operational categories'
}
