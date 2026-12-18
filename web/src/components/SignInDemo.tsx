import { useState } from 'react'
import { ArrowLeftIcon, ArrowSquareOutIcon, CheckIcon, CopyIcon } from '@phosphor-icons/react'
import { cx } from '../lib/cx'
import { initials, PERSONAS, ROLE_NAME } from '../lib/roles'
import { Button, Glass, SqlBlock } from './ui'
import { examples } from './signInQueries'

type Employee = (typeof PERSONAS)[number]

export default function SignInDemo({
  initialUser,
  onClose,
}: {
  initialUser: string
  onClose: (username: string) => void
}) {
  const [employee, setEmployee] = useState(PERSONAS.find((p) => p.username === initialUser) ?? PERSONAS[0])
  return (
    <main className="mx-auto max-w-[1080px] px-4 pt-6 pb-16 md:px-8 md:pt-[6vh]">
      <div className="mb-6 flex items-center justify-between gap-3">
        <Button variant="ghost" onClick={() => onClose(employee.username)}>
          <ArrowLeftIcon size={15} /> Sign in
        </Button>
        <span className="font-mono text-[12px] text-ink-2">Cipher / Presentation</span>
      </div>
      <h1 className="font-display text-[40px] leading-tight text-ink-1 md:text-[54px]">
        Demo <em className="text-accent">queries</em>
      </h1>
      <p className="mt-1 mb-6 text-[14px] text-ink-2">
        Choose an employee, copy a query and open Cipher in a second tab. Sign out there before changing
        employees.
      </p>
      <div className="grid items-start gap-5 md:grid-cols-[240px_minmax(0,1fr)]">
        <Glass
          aria-label="Demo employees"
          className="grid grid-cols-2 gap-1 p-2 sm:grid-cols-3 md:grid-cols-1"
        >
          {PERSONAS.map((p) => (
            <button
              key={p.username}
              aria-pressed={p === employee}
              onClick={() => setEmployee(p)}
              className={cx(
                'flex items-center gap-3 rounded-xl px-3 py-3 text-left',
                p === employee ? 'bg-accent/10 ring-1 ring-accent/30 ring-inset' : 'hover:bg-ink-1/5',
              )}
            >
              <span
                aria-hidden
                className={cx(
                  'hidden h-9 w-9 shrink-0 place-items-center rounded-xl font-mono text-[12px] md:grid',
                  p === employee ? 'bg-accent text-accent-ink' : 'text-ink-2 ring-1 ring-ink-2/20',
                )}
              >
                {initials(p.name)}
              </span>
              <span>
                <span className="block text-[13px] font-medium text-ink-1">{ROLE_NAME[p.role]}</span>
                <span className="block text-[12px] text-ink-2">{p.name}</span>
              </span>
            </button>
          ))}
        </Glass>
        <QueryPair key={employee.username} employee={employee} />
      </div>
    </main>
  )
}

function QueryPair({ employee }: { employee: Employee }) {
  const [index, setIndex] = useState(0)
  const pair = examples[employee.role]
  const compare = employee.role === 'security_admin'
  const destination = compare ? 'Compare' : 'Console'
  const example = pair[index]
  return (
    <Glass className="min-w-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b hairline px-5 py-4">
        <h2 className="text-[14px] font-medium text-ink-1">
          {employee.name} · {ROLE_NAME[employee.role]}
        </h2>
        <span className="text-[12px] text-ink-2">
          {compare ? 'Synthetic example rows' : 'SQLite demo bank'}
        </span>
      </div>
      <div className="grid gap-4 p-4 md:p-5">
        <div className="flex flex-wrap gap-2">
          {pair.map((q, i) => (
            <Button
              key={q.title}
              variant={index === i ? 'primary' : 'ghost'}
              aria-pressed={index === i}
              onClick={() => setIndex(i)}
            >
              {q.title}
            </Button>
          ))}
        </div>
        <p aria-live="polite" className="text-[14px] leading-relaxed text-ink-1">
          {example.explanation}
        </p>
        <QueryCode key={index} sql={example.sql} />
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="max-w-[40ch] text-[13px] leading-relaxed text-ink-2">
            Sign in as <strong className="font-mono text-ink-1">{employee.username}</strong>. Paste the SQL
            and press {compare ? 'Compare' : 'Run'}.
          </p>
          <a
            href={`?employee=${employee.username}#/${destination.toLowerCase()}`}
            target="_blank"
            rel="noopener"
            className="inline-flex items-center gap-2 rounded-xl px-3 py-2 text-[13px] font-medium text-accent ring-1 ring-accent/30 hover:bg-accent/10"
          >
            Open {destination} <ArrowSquareOutIcon size={16} />
          </a>
        </div>
      </div>
    </Glass>
  )
}

function QueryCode({ sql }: { sql: string }) {
  const [status, setStatus] = useState<'ready' | 'copied' | 'manual'>('ready')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sql)
      setStatus('copied')
    } catch {
      setStatus('manual')
    }
  }
  return (
    <div className="min-w-0 rounded-xl bg-abyss/70 ring-1 ring-ink-2/15">
      <div className="flex items-center justify-between border-b hairline py-2 pr-2 pl-4">
        <span className="font-mono text-[12px] text-ink-2">SQL</span>
        <Button variant="ghost" onClick={copy} aria-live="polite">
          {status === 'copied' ? (
            <>
              <CheckIcon size={15} /> Copied
            </>
          ) : (
            <>
              <CopyIcon size={15} /> Copy SQL
            </>
          )}
        </Button>
      </div>
      <SqlBlock sql={sql} className="p-4 whitespace-pre-wrap [overflow-wrap:anywhere] select-all" />
      {status === 'manual' && (
        <p role="alert" className="px-4 pb-4 text-[13px] text-ink-1">
          Select the SQL above and copy it manually.
        </p>
      )}
    </div>
  )
}
