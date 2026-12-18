import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from 'react'
import {
  ColumnsIcon,
  DotsThreeIcon,
  UsersIcon,
  FingerprintIcon,
  ListChecksIcon,
  MagnifyingGlassIcon,
  ShieldCheckIcon,
  SquaresFourIcon,
  TerminalWindowIcon,
  type IconProps,
} from '@phosphor-icons/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { LogoMark, LogoType } from './components/Logo'
import { PersonaSwitch } from './components/PersonaSwitch'
import { SignIn } from './components/SignIn'
import { ThemeToggle } from './components/ThemeToggle'
import { Segmented } from './components/ui'
import { Desk } from './screens/Desk'
import { Activity, Cases, Learn } from './screens/Operations'
import type { Workspace } from './lib/work'
import { api, call, type Me, type Connection } from './lib/api'
import { useDismissBoot } from './lib/boot'
import { cx } from './lib/cx'
import { ENGINE_NAME } from './lib/roles'
import { useLoad, useSession } from './lib/session'
const Audit = lazy(() => import('./screens/Audit').then((m) => ({ default: m.Audit })))
const Compare = lazy(() => import('./screens/Compare').then((m) => ({ default: m.Compare })))
const Console = lazy(() => import('./screens/Console').then((m) => ({ default: m.Console })))
const Discovery = lazy(() => import('./screens/Discovery').then((m) => ({ default: m.Discovery })))
const Integrity = lazy(() => import('./screens/Integrity').then((m) => ({ default: m.Integrity })))
const Overview = lazy(() => import('./screens/Overview').then((m) => ({ default: m.Overview })))
const Policies = lazy(() => import('./screens/Policies').then((m) => ({ default: m.Policies })))

type Route =
  | 'desk'
  | 'cases'
  | 'learn'
  | 'activity'
  | 'employees'
  | 'overview'
  | 'discovery'
  | 'console'
  | 'compare'
  | 'policies'
  | 'audit'
  | 'integrity'

const NAV: { id: Route; label: string; icon: ComponentType<IconProps> }[] = [
  { id: 'desk', label: 'Workspace', icon: MagnifyingGlassIcon },
  { id: 'cases', label: 'Cases & access', icon: ListChecksIcon },
  { id: 'activity', label: 'Privacy timeline', icon: FingerprintIcon },
  { id: 'employees', label: 'Employee permissions', icon: UsersIcon },
  { id: 'learn', label: 'Masking Playground', icon: ShieldCheckIcon },
  { id: 'overview', label: 'Overview', icon: SquaresFourIcon },
  { id: 'discovery', label: 'Discovery', icon: MagnifyingGlassIcon },
  { id: 'console', label: 'Console', icon: TerminalWindowIcon },
  { id: 'compare', label: 'Compare', icon: ColumnsIcon },
  { id: 'policies', label: 'Policies', icon: ShieldCheckIcon },
  { id: 'audit', label: 'Audit', icon: ListChecksIcon },
  { id: 'integrity', label: 'Integrity', icon: FingerprintIcon },
]

function allowed(user: Me, id: Route) {
  const admin = user.role === 'security_admin',
    audit = user.role === 'auditor'
  switch (id) {
    case 'desk':
      return !admin
    case 'cases':
      return user.role !== 'analyst'
    case 'console':
      return user.sql_enabled
    case 'learn':
      return true
    case 'employees':
    case 'compare':
      return admin
    case 'discovery':
      return admin || user.role === 'kyc_officer'
    default:
      return admin || audit
  }
}
const readRoute = (): Route => {
  const h = window.location.hash.replace('#/', '') as Route
  return NAV.some((n) => n.id === h) ? h : 'desk'
}

export default function App() {
  const { status, me } = useSession()
  useDismissBoot(status !== 'loading')
  return (
    <div className="relative min-h-[100dvh]">
      <div className="aurora" aria-hidden>
        <span className="ember" />
      </div>
      <div className="grain" aria-hidden />
      <div className="relative z-10">
        {status === 'signed-in' ? <Shell key={me?.username} /> : status === 'loading' ? null : <SignIn />}
      </div>
    </div>
  )
}

function Shell() {
  const { me, signOut } = useSession()
  const [requested, setRoute] = useState<Route>(readRoute)
  const route = allowed(me!, requested) ? requested : me!.role === 'security_admin' ? 'overview' : 'desk'
  const work = useLoad('workspace', () => call<Workspace>('/work'))
  const [compact, collapse] = useState(false)
  const [pinned, pin] = useState<Route[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('pins-' + me!.username) ?? '[]')
    } catch {
      return []
    }
  })
  function togglePin(id: Route) {
    const next = pinned.includes(id) ? pinned.filter((v) => v !== id) : [...pinned, id]
    pin(next)
    try {
      localStorage.setItem('pins-' + me!.username, JSON.stringify(next))
    } catch {
      return
    }
  }
  const dialog = useRef<HTMLDialogElement>(null)
  const [filter, search] = useState('')
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        dialog.current?.showModal()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const reload = work.reload
  const previousRoute = useRef(route)
  useEffect(() => {
    if (previousRoute.current !== route) {
      previousRoute.current = route
      reload()
    }
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === 'visible') reload()
      },
      route === 'cases' ? 3000 : 20000,
    )
    return () => clearInterval(timer)
  }, [route, reload])
  const pending =
    work.data?.grants.filter((g) => g.status === (me?.role === 'security_admin' ? 'pending' : 'active'))
      .length ?? 0
  const reduce = useReducedMotion()
  const connections = useLoad('connections', api.connections)
  const [picked, setPicked] = useState<string | null>(null)
  const list = connections.data ?? []
  const connection: Connection | undefined = list.find((c) => c.id === picked) ?? list[0]

  useEffect(() => {
    const onHash = () => setRoute(readRoute())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  return (
    <div className="mx-auto flex max-w-[1480px] flex-col md:flex-row">
      <dialog ref={dialog} className="sheet work m-auto w-[min(92vw,440px)] text-ink-1 backdrop:bg-sink/50">
        <input
          placeholder="Find a tool"
          aria-label="Find a tool"
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
        {NAV.filter((n) => allowed(me!, n.id) && n.label.toLowerCase().includes(filter.toLowerCase())).map(
          (n) => (
            <button
              key={n.id}
              onClick={() => {
                location.hash = '/' + n.id
                dialog.current?.close()
                search('')
              }}
            >
              {n.label}
            </button>
          ),
        )}
        <button onClick={() => togglePin(route)}>
          {pinned.includes(route) ? 'Unpin' : 'Pin'} current tool
        </button>
        <button onClick={() => dialog.current?.close()}>Close</button>
      </dialog>
      <Rail pinned={pinned} route={route} compact={compact} user={me!} />
      <nav
        aria-label="Main"
        className="fixed bottom-0 inset-x-0 z-40 flex border-t hairline bg-panel pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {NAV.filter(
          (n) =>
            allowed(me!, n.id) &&
            (me?.role === 'security_admin'
              ? ['overview', 'discovery', 'compare']
              : ['desk', 'cases', 'learn']
            ).includes(n.id),
        ).map(({ id, label, icon: Icon }) => (
          <a
            key={id}
            href={'#/' + id}
            aria-label={label}
            aria-current={route === id ? 'page' : undefined}
            className={cx(
              'flex flex-1 flex-col items-center gap-1 py-2 text-xs',
              route === id ? 'text-accent' : 'text-ink-2',
            )}
          >
            <Icon size={21} />
            {{ desk: 'Workspace', learn: 'Playground', cases: 'Cases' }[id as 'desk' | 'learn' | 'cases'] ??
              label}
          </a>
        ))}
        <button
          className="flex flex-1 flex-col items-center gap-1 py-2 text-xs text-ink-2"
          onClick={() => {
            search('')
            dialog.current?.showModal()
          }}
        >
          <DotsThreeIcon size={21} />
          More
        </button>
      </nav>
      <div className="min-w-0 flex-1 px-4 pb-28 md:pb-16 md:px-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3 text-sm text-ink-2">
            <button className="hidden md:block" onClick={() => collapse(!compact)}>
              {compact ? 'Expand' : 'Collapse'}
            </button>
            <span className="md:hidden">
              <LogoMark size={30} />
            </span>
            <button className="hidden md:block" onClick={() => dialog.current?.showModal()}>
              Find tools · Ctrl K
            </button>
            {pending > 0 && allowed(me!, 'cases') && (
              <a className="text-accent" href="#/cases">
                {pending} {me?.role === 'security_admin' ? 'pending' : 'active'}
              </a>
            )}
          </div>
          <TopBar
            connections={
              ['cases', 'learn', 'activity', 'employees'].includes(route) ||
              (route === 'desk' && list.length < 2)
                ? []
                : list
            }
            value={connection?.id}
            onChange={setPicked}
          />
          <button className="text-sm text-ink-2" onClick={() => void signOut()}>
            {!me?.demo && me?.display_name + ' · '}Sign out
          </button>
        </div>
        <Suspense fallback={<p role="status">Loading workspace…</p>}>
          <AnimatePresence mode="wait">
            <motion.main
              key={route}
              initial={reduce ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0 } }}
              transition={{ duration: reduce ? 0 : 0.14, ease: [0.2, 0.8, 0.2, 1] }}
            >
              {route === 'learn' && <Learn />}
              {['desk', 'cases', 'activity', 'employees'].includes(route) &&
                (!work.data || work.error ? (
                  <div role="status">
                    {work.error ? (
                      <button onClick={reload}>Workspace unavailable. Retry</button>
                    ) : (
                      'Loading your workspace…'
                    )}
                  </div>
                ) : route === 'desk' ? (
                  <Desk
                    key={connection?.id ?? 'bank-sqlite'}
                    connection={connection?.id ?? 'bank-sqlite'}
                    work={work.data}
                    refresh={reload}
                  />
                ) : route === 'cases' ? (
                  <Cases work={work.data} refresh={reload} />
                ) : (
                  <Activity adminPage={route === 'employees'} work={work.data} refresh={reload} />
                ))}
              {route === 'overview' && <Overview connection={connection} />}
              {route === 'console' && <Console connection={connection} />}
              {route === 'compare' && <Compare connection={connection} />}
              {route === 'discovery' && <Discovery connection={connection} />}
              {route === 'policies' && <Policies connection={connection} />}
              {route === 'audit' && <Audit />}
              {route === 'integrity' && <Integrity />}
            </motion.main>
          </AnimatePresence>
        </Suspense>
      </div>
    </div>
  )
}

function Wordmark() {
  return (
    <a href="#/overview" aria-label="Cipher, overview" className="flex items-center gap-2.5 rounded-md">
      <LogoMark size={34} />
      <LogoType />
    </a>
  )
}

function Rail({
  route,
  compact,
  user,
  pinned,
}: {
  pinned: Route[]
  route: Route
  compact: boolean
  user: Me
}) {
  return (
    <nav
      style={{ '--rail': compact ? '82px' : '216px' } as React.CSSProperties}
      aria-label="Main"
      className="sticky top-0 z-20 hidden md:flex overflow-y-auto shrink-0 flex-col gap-4 border-b hairline bg-abyss/60 px-4 pt-4 pb-3 backdrop-blur-xl md:h-[100dvh] md:w-[var(--rail)] md:border-r md:border-b-0 md:bg-transparent md:px-5 md:pt-7 md:backdrop-blur-none"
    >
      <div className={compact ? 'md:hidden' : ''}>
        <Wordmark />
      </div>
      <ul className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto md:mx-0 md:mt-6 md:flex-col md:overflow-visible">
        {NAV.filter((n) => allowed(user, n.id))
          .sort((a, b) => Number(pinned.includes(b.id)) - Number(pinned.includes(a.id)))
          .map(({ id, label, icon: Icon }) => {
            const active = id === route
            return (
              <li key={id} className="shrink-0">
                <a
                  href={`#/${id}`}
                  aria-label={label}
                  title={label}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'relative flex items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] transition-colors duration-200',
                    active ? 'text-ink-1' : 'text-ink-2 hover:text-ink-1',
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="rail-active"
                      className="absolute inset-0 rounded-xl bg-[var(--glass-strong)] shadow-[var(--shadow)] ring-1 ring-[var(--glass-edge)] ring-inset"
                      transition={{ type: 'spring', stiffness: 420, damping: 36 }}
                    />
                  )}
                  <Icon
                    size={18}
                    weight={active ? 'fill' : 'regular'}
                    className={cx('relative', active && 'text-accent')}
                  />
                  <span className={compact ? 'relative md:hidden' : 'relative'}>{label}</span>
                </a>
              </li>
            )
          })}
      </ul>
      <p className={compact ? 'hidden' : 'mt-auto hidden text-xs leading-relaxed text-ink-2 md:block'}>
        Saffron Bank · Read-only
        <br />
        {user.role_name}
      </p>
    </nav>
  )
}

function TopBar({
  connections,
  value,
  onChange,
}: {
  connections: Connection[]
  value?: string
  onChange: (id: string) => void
}) {
  const { me } = useSession()
  return (
    <div className="relative z-30 flex flex-wrap items-center justify-between gap-3 py-3 md:py-7">
      {connections.length > 0 && value ? (
        <Segmented
          id="engine"
          label="Database"
          value={value}
          onChange={onChange}
          options={connections.map((c) => ({ value: c.id, label: ENGINE_NAME[c.engine] ?? c.engine }))}
        />
      ) : (
        <span />
      )}
      <div className="flex items-center gap-2.5">
        <ThemeToggle />
        {me?.demo && <PersonaSwitch />}
      </div>
    </div>
  )
}
