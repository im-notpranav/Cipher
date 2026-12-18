import { useEffect, useMemo, useState } from 'react'
import { ShieldCheckIcon } from '@phosphor-icons/react'
import { MaskedValue } from '../../components/MaskedValue'
import { ActionTag, ErrorNote, Glass, Loading, PanelTitle, Segmented } from '../../components/ui'
import { api, ApiFailure, reasonText, type Cell, type PolicyDraft, type ResultColumn } from '../../lib/api'
import { cx } from '../../lib/cx'
import { detail } from '../../lib/roles'
import { useSession } from '../../lib/session'
import { asFailure, stable } from './shared'
import { Empty } from './RuleEditor'

/** The draft applied to the server's synthetic example value for each column. Never real data. */
export function Preview({
  connection,
  draft,
  version,
  valid,
  columns,
  allColumns,
  discoveryError,
}: {
  draft: PolicyDraft
  version: number
  valid: boolean
  columns?: string[]
  connection?: string
  allColumns: string[]
  discoveryError?: string
}) {
  const { expire } = useSession()
  const [all, setAll] = useState(false)
  const keys = useMemo(() => (all ? allColumns : (columns ?? [])).slice(0, 200), [all, allColumns, columns])
  const draftKey = stable(draft)
  const keysKey = keys.join(',')
  const [state, setState] = useState<{
    id: string
    data?: { columns: ResultColumn[]; rows: Cell[][] }
    error?: ApiFailure
  }>()
  const id = `${connection}|${draftKey}|${keysKey}`

  useEffect(() => {
    if (!valid || keys.length === 0) return
    let live = true
    const timer = window.setTimeout(() => {
      api.previewPolicy({ ...draft, version }, keys, connection).then(
        (data) => {
          if (live) setState({ id, data })
        },
        (e: unknown) => {
          if (!live) return
          const failure = asFailure(e)
          if (failure.status === 401) expire()
          setState({ id, error: failure })
        },
      )
    }, 250)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
    // draftKey and keysKey stand for draft and keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, valid, version, expire])

  const data = state?.data
  const stale = state?.id !== id

  return (
    <Glass className="overflow-hidden">
      <PanelTitle
        aside={
          <Segmented
            id="preview-scope"
            label="Preview columns"
            value={all ? 'all' : 'sensitive'}
            onChange={(v) => setAll(v === 'all')}
            options={[
              { value: 'sensitive', label: 'Sensitive' },
              { value: 'all', label: 'All' },
            ]}
          />
        }
      >
        Live preview
      </PanelTitle>
      {discoveryError ? (
        <ErrorNote
          code={discoveryError}
          text="The column list could not be loaded, so there is nothing to preview."
        />
      ) : !columns ? (
        <Loading rows={5} label="Loading columns" />
      ) : keys.length === 0 ? (
        <Empty>No columns to preview.</Empty>
      ) : state?.error && !stale ? (
        <ErrorNote code={state.error.error.reason_code} text={reasonText(state.error.error)} />
      ) : !data ? (
        <Loading rows={6} label="Rendering preview" />
      ) : (
        <div
          className={cx('max-h-[520px] overflow-y-auto transition-opacity', stale && 'opacity-60')}
          aria-busy={stale}
        >
          <table className="w-full border-collapse text-left">
            <tbody>
              {data.columns.map((c, i) => (
                <tr key={c.source ?? i} className="border-t hairline first:border-t-0 align-top">
                  <th scope="row" className="px-5 py-2 font-normal">
                    <span className="block font-mono text-[12px] text-ink-2">{c.source ?? c.name}</span>
                    <span className="mt-1 block">
                      <ActionTag action={c.action} detail={detail(c)} />
                    </span>
                  </th>
                  <td className="max-w-[260px] px-5 py-2 text-[13px] [overflow-wrap:anywhere]">
                    <MaskedValue
                      value={data.rows[0]?.[i] ?? null}
                      action={c.action}
                      currency={
                        c.labels.includes('FINANCIAL_CONFIDENTIAL') && typeof data.rows[0]?.[i] === 'number'
                      }
                      animateKey={`${c.action}${c.show_first}${c.show_last}`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="flex items-center gap-2 border-t hairline px-5 py-3 text-[12px] text-ink-3">
        <ShieldCheckIcon size={14} className="text-fin" /> Invented example values, masked with the draft.
        Nothing is saved until you save.
      </p>
    </Glass>
  )
}
