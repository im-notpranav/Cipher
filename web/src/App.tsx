import { useEffect, useRef, useState, type ComponentType } from 'react'
import {
  ColumnsIcon, FingerprintIcon, ListChecksIcon, MagnifyingGlassIcon, ShieldCheckIcon,
  SignOutIcon, SquaresFourIcon, TerminalWindowIcon, type IconProps,
} from '@phosphor-icons/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { SignIn } from './components/SignIn'
import { EmptyState, Glass, Segmented } from './components/ui'
import { api, type Connection } from './lib/api'
import { cx } from './lib/cx'
import { ENGINE_NAME, initials } from './lib/roles'
import { useLoad, useSession } from './lib/session'
import { Compare } from './screens/Compare'
import { Console } from './screens/Console'
import { Discovery } from './screens/Discovery'
import { Overview } from './screens/Overview'
import { Policies } from './screens/Policies'

type Route = 'overview' | 'discovery' | 'console' | 'compare' | 'policies' | 'audit' | 'integrity'

const NAV: { id: Route; label: string; icon: ComponentType<IconProps>; phase?: string }[] = [
  { id: 'overview', label: 'Overview', icon: SquaresFourIcon },
  { id: 'discovery', label: 'Discovery', icon: MagnifyingGlassIcon },
  { id: 'console', label: 'Console', icon: TerminalWindowIcon },
  { id: 'compare', label: 'Compare', icon: ColumnsIcon },
  { id: 'policies', label: 'Policies', icon: ShieldCheckIcon },
  { id: 'audit', label: 'Audit', icon: ListChecksIcon, phase: 'The audit explorer and chain verification are being wired next.' },
  { id: 'integrity', label: 'Integrity', icon: FingerprintIcon, phase: 'The before and after fingerprint report is being wired next.' },
]

const readRoute = (): Route => {
  const h = window.location.hash.replace('#/', '') as Route
  return NAV.some((n) => n.id === h) ? h : 'overview'
}

export default function App() {
  const { status } = useSession()
  return (
    <div className="relative min-h-[100dvh]">
      <div className="aurora" aria-hidden><span className="ember" /></div>
      <div className="grain" aria-hidden />
      <div className="relative z-10">
        {status === 'signed-in' ? <Shell /> : status === 'loading' ? null : <SignIn />}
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

  const current = NAV.find((n) => n.id === route)!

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
            {current.phase && (
              <Glass className="mt-2">
                <EmptyState icon={<current.icon size={20} />} title={current.label} body={current.phase} />
              </Glass>
            )}
          </motion.main>
        </AnimatePresence>
      </div>
    </div>
  )
}

function Wordmark() {
  return (
    <a href="#/overview" className="flex items-baseline gap-2 rounded-md">
      <span className="font-display text-[28px] leading-none text-ink-1 italic">Cipher</span>
      <span className="mb-0.5 h-1.5 w-3 self-end rounded-[2px] bg-accent" aria-hidden />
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
        {NAV.map(({ id, label, icon: Icon, phase }) => {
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
                    className="absolute inset-0 rounded-xl bg-white/[0.07] ring-1 ring-white/10 ring-inset"
                    transition={{ type: 'spring', stiffness: 420, damping: 36 }}
                  />
                )}
                <Icon size={18} weight={active ? 'fill' : 'regular'} className={cx('relative', active && 'text-accent')} />
                <span className="relative">{label}</span>
                {phase && <span className="relative ml-auto hidden h-1 w-1 rounded-full bg-ink-3/60 md:block" title="Being wired next" />}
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
  const { me, signOut } = useSession()
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-5 md:py-7">
      {connections.length > 0 && value ? (
        <Segmented
          id="engine"
          label="Database"
          value={value}
          onChange={onChange}
          options={connections.map((c) => ({ value: c.id, label: ENGINE_NAME[c.engine] ?? c.engine }))}
        />
      ) : <span />}
      <div className="glass flex items-center gap-3 rounded-2xl py-1.5 pr-1.5 pl-1.5">
        <span className="grid h-8 w-8 place-items-center rounded-xl bg-accent/12 font-mono text-[12px] text-accent ring-1 ring-accent/25 ring-inset" aria-hidden>
          {initials(me!.display_name)}
        </span>
        <span className="text-[13px] leading-tight">
          <span className="block text-ink-1">{me!.display_name}</span>
          <span className="block text-[11.5px] text-ink-3">{me!.role_name}</span>
        </span>
        <button
          onClick={() => void signOut()}
          className="ml-1 grid h-8 w-8 place-items-center rounded-xl text-ink-2 transition-colors hover:bg-white/6 hover:text-ink-1"
          aria-label="Sign out"
          title="Sign out"
        >
          <SignOutIcon size={16} />
        </button>
      </div>
    </div>
  )
}
