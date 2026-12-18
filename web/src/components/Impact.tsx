import { type MaskRule } from '../lib/api'
import { ruleDetail } from '../lib/roles'
interface Change {
  employees?: string[]
  role: string
  column: string
  before: MaskRule
  after: MaskRule
}
export function Impact({ changes }: { changes: Change[] }) {
  const affected = [...new Set(changes.flatMap((c) => c.employees ?? []))]
  const full = changes.filter((c) => c.after.action === 'FULL').length
  return (
    <div className="stack">
      <strong>
        {changes.length} effective rule changes · {full} grant full visibility
      </strong>
      {affected.length > 0 && <p>Affected employees · {affected.join(', ')}</p>}
      <div className="max-h-56 overflow-auto">
        {changes.map((c) => (
          <p key={c.role + c.column}>
            {c.role} · {c.column} · {c.before.action} {ruleDetail(c.before)} to {c.after.action}{' '}
            {ruleDetail(c.after)}
          </p>
        ))}
      </div>
    </div>
  )
}
