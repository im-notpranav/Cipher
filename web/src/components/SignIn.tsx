import { lazy, Suspense, useState, type FormEvent } from 'react'
import { motion, useReducedMotion, useSpring } from 'motion/react'
import { LogoMark } from './Logo'
import { ArrowRightIcon, PlugsIcon, PresentationChartIcon } from '@phosphor-icons/react'
import { ApiFailure, reasonText } from '../lib/api'
import { cx } from '../lib/cx'
import { initials, PERSONAS, ROLE_NAME } from '../lib/roles'
import { useSession } from '../lib/session'
import { Button, EmptyState, Glass, Loading } from './ui'

// Temporary presentation guide. Production builds omit the guide and its SQL.
const Demo =
  import.meta.env.DEV && import.meta.env.VITE_QUERY_DEMO === '1' ? lazy(() => import('./SignInDemo')) : null

export function SignIn() {
  const reduced = useReducedMotion()
  const x = useSpring(0, { stiffness: 115, damping: 21 })
  const y = useSpring(0, { stiffness: 115, damping: 21 })
  const [field, setField] = useState(0)
  const { status, signIn } = useSession()
  const [username, setUsername] = useState(() => {
    const employee = Demo && new URLSearchParams(window.location.search).get('employee')
    return PERSONAS.find((p) => p.username === employee)?.username ?? (Demo ? 'arjun' : '')
  })
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showDemo, setShowDemo] = useState(
    () => new URLSearchParams(window.location.search).get('demo') === 'queries',
  )

  if (Demo && showDemo) {
    return (
      <Suspense fallback={<Loading rows={4} />}>
        <Demo
          initialUser={username}
          onClose={(selected) => {
            setUsername(selected)
            setError(null)
            setShowDemo(false)
          }}
        />
      </Suspense>
    )
  }

  if (status === 'offline') {
    return (
      <Glass className="mx-auto mt-[12vh] max-w-[560px]">
        <EmptyState
          icon={<PlugsIcon size={20} />}
          title="The Cipher server isn't running"
          body="Start the API with `cipher serve` (port 8000), then reload this page. The web app never talks to a database directly."
          action={
            <Button variant="ghost" onClick={() => window.location.reload()}>
              Reload
            </Button>
          }
        />
      </Glass>
    )
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await signIn(username, password, code)
    } catch (err) {
      setError(
        err instanceof ApiFailure
          ? err.status === 401
            ? 'Check your username, password and authenticator code.'
            : reasonText(err.error)
          : 'Sign-in failed.',
      )
      setPassword('')
    } finally {
      setBusy(false)
    }
  }

  const signInColumn = !Demo && 'md:ml-auto md:w-1/2 md:max-w-md'
  return (
    <div
      className="relative mx-auto w-full max-w-[960px] px-5 pt-[6vh] pb-16 md:pt-[12vh]"
      onPointerMove={(e) => {
        if (reduced || Demo || e.pointerType !== 'mouse') return
        const rect = e.currentTarget.getBoundingClientRect()
        x.set(((e.clientX - rect.left) / rect.width - 0.5) * 32)
        y.set(((e.clientY - rect.top) / rect.height - 0.5) * 32)
      }}
      onPointerLeave={() => {
        x.set(0)
        y.set(0)
      }}
    >
      {!Demo && (
        <div
          aria-hidden
          className="pointer-events-none absolute top-[6vh] left-5 grid size-14 place-items-center md:top-1/2 md:w-[42%] md:h-auto md:aspect-square md:-translate-y-1/2"
        >
          <motion.div
            className="absolute inset-0 rounded-full bg-radial from-accent/20 to-transparent to-70% [@media(prefers-reduced-transparency:reduce)]:hidden"
            style={reduced ? undefined : { x, y }}
          />
          <motion.div
            data-login-orbit=""
            className="absolute inset-[4%] rounded-full border border-dashed border-accent/25"
            initial={false}
            animate={{ rotate: reduced ? 0 : busy ? 360 : field * 72 }}
            transition={{ duration: reduced ? 0 : 0.65, ease: [0.2, 0.8, 0.2, 1] }}
          >
            {[0, 120, 240].map((angle) => (
              <div key={angle} className="absolute inset-0" style={{ transform: `rotate(${angle + 25}deg)` }}>
                <span className="absolute top-0 left-1/2 size-1 -translate-1/2 rounded-full bg-accent md:size-2 md:ring-4 md:ring-accent/10" />
              </div>
            ))}
          </motion.div>
          <div className="absolute inset-[15%] rounded-full border border-accent/20" />
          <motion.div
            className="relative w-[60%] md:w-[52%]"
            style={reduced ? undefined : { x, y }}
            initial={false}
            animate={{ scale: reduced || !field ? 1 : 1.06 }}
          >
            <LogoMark className="h-auto w-full" />
          </motion.div>
        </div>
      )}
      <div
        className={cx(
          'flex items-center justify-between gap-3',
          signInColumn,
          !Demo && 'h-14 pl-18 md:h-auto md:pl-0',
        )}
      >
        <p className="kicker text-ink-2">Employee access</p>
        {Demo && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setPassword('')
              setShowDemo(true)
            }}
          >
            <PresentationChartIcon size={17} className="text-accent" /> Demo queries
          </Button>
        )}
      </div>
      <h1
        className={cx(
          'mt-4 font-display text-[44px] leading-[1.05] text-ink-1 md:mt-3 md:text-[56px]',
          signInColumn,
        )}
      >
        Sign in to <em>Cipher</em>
      </h1>
      <p className={cx('mt-3 max-w-md text-[14px] leading-relaxed text-ink-2', signInColumn)}>
        Use your employee credentials and the current code from your authenticator. Demo accounts can leave
        the code blank.
      </p>

      <form
        onSubmit={submit}
        onFocus={(e) => {
          if (Demo) return
          const index = ['username', 'current-password', 'one-time-code'].indexOf(
            e.target.getAttribute('autocomplete') ?? '',
          )
          setField(index + 1)
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setField(0)
        }}
        className={cx('mt-8', Demo ? 'grid gap-6 md:grid-cols-[1.3fr_1fr]' : signInColumn)}
      >
        {Demo && (
          <Glass className="overflow-hidden">
            <fieldset>
              <legend className="sr-only">Demo employee</legend>
              <ul className="divide-y divide-fg/6">
                {PERSONAS.map((p) => (
                  <li key={p.username}>
                    <label
                      className={cx(
                        'flex cursor-pointer items-center gap-4 px-5 py-3.5 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-accent/60 has-focus-visible:ring-inset',
                        username === p.username ? 'bg-fg/[0.06]' : 'hover:bg-fg/[0.03]',
                      )}
                    >
                      <input
                        type="radio"
                        name="persona"
                        value={p.username}
                        checked={username === p.username}
                        onChange={() => setUsername(p.username)}
                        className="sr-only"
                      />
                      <span
                        className={cx(
                          'grid h-9 w-9 shrink-0 place-items-center rounded-xl font-mono text-[12px] ring-1 ring-inset',
                          username === p.username
                            ? 'bg-accent/12 text-accent ring-accent/30'
                            : 'text-ink-2 ring-fg/10',
                        )}
                        aria-hidden
                      >
                        {initials(p.name)}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[13.5px] text-ink-1">
                          {p.name} <span className="text-ink-3">· {ROLE_NAME[p.role]}</span>
                        </span>
                        <span className="block truncate text-[12px] text-ink-3">{p.sees}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          </Glass>
        )}

        <Glass className="flex flex-col gap-4 self-start px-5 py-5">
          <label className="block">
            <span className="text-[12.5px] text-ink-2">Username</span>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              className="mt-1.5 w-full rounded-xl bg-sink/30 px-3 py-2 font-mono text-[13px] text-ink-1 ring-1 ring-fg/10 outline-none ring-inset focus:ring-accent/60"
            />
          </label>
          <label className="block">
            <span className="text-[12.5px] text-ink-2">Password</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
              className="mt-1.5 w-full rounded-xl bg-sink/30 px-3 py-2 font-mono text-[13px] text-ink-1 ring-1 ring-fg/10 outline-none ring-inset focus:ring-accent/60"
            />
          </label>
          <label className="text-[12.5px] text-ink-2">
            Authenticator code
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="mt-1.5 w-full rounded-xl bg-sink/30 px-3 py-2 font-mono text-[13px] text-ink-1 ring-1 ring-fg/10 outline-none ring-inset focus:ring-accent/60"
            />
          </label>
          {error && (
            <p role="alert" className="text-[12.5px] text-denied">
              {error}
            </p>
          )}
          <Button type="submit" disabled={busy} className="justify-center">
            {busy ? (
              'Signing in…'
            ) : (
              <>
                Sign in <ArrowRightIcon size={14} />
              </>
            )}
          </Button>
          <p className="text-[12px] leading-relaxed text-ink-2">
            Five failed attempts lock a username for 10 minutes.
          </p>
        </Glass>
      </form>
    </div>
  )
}
