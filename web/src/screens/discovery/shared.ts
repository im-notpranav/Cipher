import { ApiFailure, type ClassificationRecord, type Label, type ReviewStatus } from '../../lib/api'

export type Filter = 'review' | 'sensitive' | 'all'

export const keyOf = (r: ClassificationRecord) => `${r.column.table}.${r.column.column}`

export const pct = (n: number) => `${Math.round(n * 100)}%`

export const LABELS: Label[] = ['PII_HIGH', 'FINANCIAL_CONFIDENTIAL']

export const asFailure = (e: unknown) =>
  e instanceof ApiFailure ? e : new ApiFailure(0, { reason_code: 'ENGINE_ERROR', message: '' })

export const STATUS_STYLE: Record<ReviewStatus, { text: string; cls: string }> = {
  AUTO: { text: 'Auto', cls: 'text-ink-2 ring-fg/12' },
  NEEDS_REVIEW: { text: 'Needs review', cls: 'text-review ring-review/40 ring-dashed bg-review/8' },
  CONFIRMED: { text: 'Confirmed', cls: 'text-allowed ring-allowed/30' },
  OVERRIDDEN: { text: 'Overridden', cls: 'text-fin ring-fin/30' },
}
