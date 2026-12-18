import { useEffect, useRef, useState, type ComponentType } from 'react'
import {
  ColumnsIcon, FingerprintIcon, ListChecksIcon, MagnifyingGlassIcon, ShieldCheckIcon,
  SquaresFourIcon, TerminalWindowIcon, type IconProps,
} from '@phosphor-icons/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { LogoMark, LogoType } from './components/Logo'
import { PersonaSwitch } from './components/PersonaSwitch'
import { SignIn } from './components/SignIn'
import { ThemeToggle } from './components/ThemeToggle'
import { Segmented } from './components/ui'
import { api, type Connection } from './lib/api'
import { useDismissBoot } from './lib/boot'
import { cx } from './lib/cx'
import { ENGINE_NAME } from './lib/roles'
import { useLoad, useSession } from './lib/session'
import { Audit } from './screens/Audit'
import { Compare } from './screens/Compare'
import { Console } from './screens/Console'
import { Discovery } from './screens/Discovery'
import { Integrity } from './screens/Integrity'
import { Overview } from './screens/Overview'
import { Policies } from './screens/Policies'

type Route = 'overview' | 'discovery' | 'console' | 'compare' | 'policies' | 'audit' | 'integrity'

const NAV: { id: Route; label: string; icon: ComponentType<IconProps> }[] = [
  { id: 'overview', label: 'Overview', icon: SquaresFourIcon },
  { id: 'discovery', label: 'Discovery', icon: MagnifyingGlassIcon },
  { id: 'console', label: 'Console', icon: TerminalWindowIcon },
  { id: 'compare', label: 'Compare', icon: ColumnsIcon },
  { id: 'policies', label: 'Policies', icon: ShieldCheckIcon },
  { id: 'audit', label: 'Audit', icon: ListChecksIcon },
  { id: 'integrity', label: 'Integrity', icon: FingerprintIcon },
]

const readRoute = (): Route => {
  const h = window.location.hash.replace('#/', '') as Route
  return NAV.some((n) => n.id === h) ? h : 'overview'
}

export default function App() {
  const { status, me } = useSession()
  useDismissBoot(status !== 'loading')
  return (
    <div className="relative min-h-[100dvh]">
      <div className="aurora" aria-hidden><span className="ember" /></div>
      <div className="grain" aria-hidden />
      <div className="relative z-10">
        {status === 'signed-in' ? <Shell key={me?.username} /> : status === 'loading' ? null : <SignIn />}
      </div>
    </div>
  )
}

function Shell() {
  const [route, setRoute] = useState<Route>(readRoute)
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
      <Rail route={route} />
      <div className="min-w-0 flex-1 px-4 pb-16 md:px-8">
        <TopBar connections={list} value={connection?.id} onChange={setPicked} />
        <AnimatePresence mode="wait">
          <motion.main
            key={route}
            initial={reduce ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}
          >
            {route === 'overview' && <Overview connection={connection} />}
            {route === 'console' && <Console connection={connection} />}
            {route === 'compare' && <Compare connection={connection} />}
            {route === 'discovery' && <Discovery connection={connection} />}
            {route === 'policies' && <Policies connection={connection} />}
            {route === 'audit' && <Audit />}
            {route === 'integrity' && <Integrity />}
          </motion.main>
        </AnimatePresence>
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

function Rail({ route }: { route: Route }) {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    // Phone layout: keep the active tab visible in the horizontal nav.
    const el = list.current?.querySelector<HTMLElement>('[aria-current="page"]')
    if (el && list.current!.scrollWidth > list.current!.clientWidth) {
      list.current!.scrollTo({ left: el.offsetLeft - 16, behavior: 'smooth' })
    }
  }, [route])
  return (
    <nav
      aria-label="Main"
      className="sticky top-0 z-20 flex shrink-0 flex-col gap-4 border-b hairline bg-abyss/60 px-4 pt-4 pb-3 backdrop-blur-xl md:h-[100dvh] md:w-[216px] md:border-r md:border-b-0 md:bg-transparent md:px-5 md:pt-7 md:backdrop-blur-none"
    >
      <Wordmark />
      <ul ref={list} className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto md:mx-0 md:mt-6 md:flex-col md:overflow-visible">
        {NAV.map(({ id, label, icon: Icon }) => {
          const active = id === route
          return (
            <li key={id} className="shrink-0">
              <a
                href={`#/${id}`}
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
                <Icon size={18} weight={active ? 'fill' : 'regular'} className={cx('relative', active && 'text-accent')} />
                <span className="relative">{label}</span>
              </a>
            </li>
          )
        })}
      </ul>
      <p className="mt-auto hidden text-[11.5px] leading-relaxed text-ink-3 md:block">
        Source databases are read-only. Every query is parsed, rewritten and audited.
      </p>
    </nav>
  )
}

function TopBar({ connections, value, onChange }: { connections: Connection[]; value?: string; onChange: (id: string) => void }) {
  return (
    <div className="relative z-30 flex flex-wrap items-center justify-between gap-3 py-5 md:py-7">
      {connections.length > 0 && value ? (
        <Segmented
          id="engine"
          label="Database"
          value={value}
          onChange={onChange}
          options={connections.map((c) => ({ value: c.id, label: ENGINE_NAME[c.engine] ?? c.engine }))}
        />
      ) : <span />}
      <div className="flex items-center gap-2.5">
        <ThemeToggle />
        <PersonaSwitch />
      </div>
    </div>
  )
}
