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
const FREE_TEXT = /(^|_)(subject|nickname|note|notes|comment|comments|remark|remarks|memo|description|message|body|narration|reason|feedback)$/
// Names that usually hold a person's name (staff or customer).
const PERSON = /(^|_)(assigned_to|agent|agent_name|employee|employee_name|handled_by|owner|officer|relative|nominee|guardian)$/
// Personal attributes that are sensitive even without an identifier format.
const DEMOGRAPHIC = /(^|_)(gender|sex|religion|caste|ethnicity|marital_status|nationality|disability)$/
const REFERENCE = /(^|_)id$/
const TIME = /^(timestamp|datetime|date|time)/i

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
    return { labels: r.labels, pii_type: r.pii_type as PiiType | null, status: 'CONFIRMED', restricted: r.labels.length > 0,
      reason: `Keeps the classifier's finding (${r.labels.length ? r.labels.map(labelText).join(', ') : 'no label'})` }
  }
  if (FREE_TEXT.test(name)) {
    return { labels: ['PII_HIGH'], pii_type: 'FREE_TEXT', status: 'OVERRIDDEN', restricted: true,
      reason: 'Typed-in text can hold personal details, so it stays hidden' }
  }
  if (PERSON.test(name)) {
    return { labels: ['PII_HIGH'], pii_type: 'PERSON_NAME', status: 'OVERRIDDEN', restricted: true,
      reason: "Holds a person's name, masked like other names" }
  }
  if (DEMOGRAPHIC.test(name)) {
    return { labels: ['PII_HIGH'], pii_type: null, status: 'OVERRIDDEN', restricted: true,
      reason: 'A personal attribute, hidden unless a role is given a rule for it' }
  }
  if (REFERENCE.test(name)) {
    return { labels: [], pii_type: 'OTHER_ID', status: 'OVERRIDDEN', restricted: false,
      reason: 'An internal reference; sampled values held no personal data' }
  }
  return { labels: [], pii_type: null, status: 'CONFIRMED', restricted: false,
    reason: TIME.test(r.data_type)
      ? 'A timestamp; sampled values held no personal data'
      : 'A category or status value; sampled values held no personal data' }
}
