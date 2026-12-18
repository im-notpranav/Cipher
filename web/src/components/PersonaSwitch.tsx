import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CaretDownIcon, CheckIcon, SpinnerGapIcon } from '@phosphor-icons/react'
import { AnimatePresence, motion } from 'motion/react'
import { ApiFailure } from '../lib/api'
import { cx } from '../lib/cx'
import { initials, PERSONAS, ROLE_NAME } from '../lib/roles'
import { useSession } from '../lib/session'

/**
 * Top-bar persona menu for the demo. Picking a person signs in as that seeded user; the server
 * assigns the role from the account, the client never sends one.
 */
export function PersonaSwitch() {
  const { me, switchTo, hasDemoPassword } = useSession()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [ask, setAsk] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node))
        setOpen(false)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
    }
  }, [open])

  const go = async (username: string, secret?: string) => {
    if (username === me?.username) return setOpen(false)
    if (!hasDemoPassword && !secret) {
      setAsk(username)
      setError(null)
      return
    }
    setBusy(username)
    setError(null)
    try {
      await switchTo(username, secret)
      setOpen(false)
      setAsk(null)
      setPassword('')
    } catch (e) {
      setError(
        e instanceof ApiFailure && e.status === 401
          ? 'Wrong demo password.'
          : 'Switch failed. Is the API running?',
      )
    } finally {
      setBusy(null)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (ask && password) void go(ask, password)
  }

  if (!me) return null
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="glass flex items-center gap-3 rounded-2xl py-1.5 pr-3 pl-1.5 text-left"
      >
        <span
          className="grid h-8 w-8 place-items-center rounded-xl bg-accent font-mono text-[12px] font-medium text-accent-ink"
          aria-hidden
        >
          {initials(me.display_name)}
        </span>
        <span className="leading-tight">
          <span className="kicker block text-[10px]! leading-3!">{me.role_name}</span>
          <span className="block text-[13px] text-ink-1">{me.display_name}</span>
        </span>
        <CaretDownIcon size={14} className={cx('text-ink-3 transition-transform', open && 'rotate-180')} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.16 }}
            className="glass glass-strong absolute right-0 z-50 mt-2 w-[300px] origin-top-right p-1.5"
          >
            <p className="kicker px-3 pt-2 pb-1.5">Switch demo employee</p>
            {PERSONAS.map((p) => {
              const current = p.username === me.username
              return (
                <button
                  key={p.username}
                  role="menuitem"
                  type="button"
                  disabled={!!busy}
                  onClick={() => void go(p.username)}
                  className={cx(
                    'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors hover:bg-fg/6',
                    current && 'bg-accent/10',
                  )}
                >
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-fg/8 font-mono text-[11px] text-ink-1">
                    {initials(p.name)}
                  </span>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block text-[13px] text-ink-1">{p.name}</span>
                    <span className="block truncate text-[11.5px] text-ink-3">{ROLE_NAME[p.role]}</span>
                  </span>
                  {busy === p.username ? (
                    <SpinnerGapIcon size={15} className="animate-spin text-accent" />
                  ) : current ? (
                    <CheckIcon size={15} weight="bold" className="text-accent" />
                  ) : null}
                </button>
              )
            })}
            {ask && (
              <form onSubmit={submit} className="mt-1 border-t hairline px-3 pt-3 pb-2">
                <label htmlFor="demo-pw" className="text-[12px] text-ink-2">
                  Demo password (asked once per tab)
                </label>
                <div className="mt-1.5 flex gap-2">
                  <input
                    id="demo-pw"
                    type="password"
                    autoFocus
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="min-w-0 flex-1 rounded-lg bg-sink/20 px-2.5 py-1.5 text-[13px] text-ink-1 ring-1 ring-fg/10 ring-inset outline-none focus:ring-accent"
                  />
                  <button
                    type="submit"
                    disabled={!password || !!busy}
                    className="rounded-lg bg-accent px-3 text-[12.5px] font-medium text-accent-ink disabled:opacity-50"
                  >
                    Go
                  </button>
                </div>
              </form>
            )}
            {error && (
              <p role="alert" className="px-3 pt-1 pb-2 text-[12px] text-denied">
                {error}
              </p>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
