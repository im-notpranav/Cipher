import { type ReviewStatus } from '../../lib/api'
import { cx } from '../../lib/cx'
import { STATUS_STYLE } from './shared'

export function StatusTag({ status }: { status: ReviewStatus }) {
  const s = STATUS_STYLE[status]
  return (
    <span
      className={cx(
        'inline-flex rounded-md px-2 py-0.5 text-[12px] whitespace-nowrap ring-1 ring-inset',
        s.cls,
      )}
    >
      {s.text}
    </span>
  )
}
