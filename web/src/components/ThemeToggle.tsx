import { useEffect, useState, type MouseEvent } from 'react'
import { MoonIcon, SunIcon } from '@phosphor-icons/react'
import { motion } from 'motion/react'
import { flushSync } from 'react-dom'

type Theme = 'dark' | 'light'

const KEY = 'cipher-theme'
/** Browser chrome colour per theme: --color-abyss in index.css. */
const CHROME: Record<Theme, string> = { dark: '#05080d', light: '#edf2f6' }
/** Matches the .theme-fading transition in index.css. */
const FADE_MS = 320

const readTheme = (): Theme => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')

/** Set the theme on <html> and the browser chrome. index.html applies the saved one before first paint. */
const paint = (t: Theme) => {
  document.documentElement.dataset.theme = t
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', CHROME[t])
}

const save = (t: Theme) => {
  try {
    localStorage.setItem(KEY, t)
  } catch {
    /* private mode: theme lasts for this page only */
  }
}

let running: ViewTransition | null = null

/**
 * Light/dark switch. The new theme spreads out of the button as a soft-edged circle
 * (View Transitions API, see index.css). Without the API, colours crossfade instead.
 *
 * While the swap is captured, `.theme-swapping` turns off every CSS transition, so elements with
 * `transition-colors` land on their new colours at once instead of fading behind the reveal.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readTheme)
  const next: Theme = theme === 'dark' ? 'light' : 'dark'

  // Another tab changed the theme: follow it without animation.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== KEY || (e.newValue !== 'light' && e.newValue !== 'dark')) return
      paint(e.newValue)
      setTheme(e.newValue)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    const html = document.documentElement
    const swap = () =>
      flushSync(() => {
        paint(next)
        setTheme(next)
      })
    save(next)

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      swap()
      return
    }
    if (!document.startViewTransition) {
      html.classList.add('theme-fading')
      swap()
      window.setTimeout(() => html.classList.remove('theme-fading'), FADE_MS + 40)
      return
    }

    const r = e.currentTarget.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    html.style.setProperty('--vt-x', `${x}px`)
    html.style.setProperty('--vt-y', `${y}px`)
    html.style.setProperty(
      '--vt-r',
      `${Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))}px`,
    )
    html.classList.add('theme-swapping')
    const vt = document.startViewTransition(swap)
    running = vt
    // A second click mid-reveal starts a new transition; only the latest one clears the class.
    const done = () => {
      if (running === vt) {
        running = null
        html.classList.remove('theme-swapping')
      }
    }
    vt.finished.then(done, done)
    // A skipped transition rejects `ready`; the theme still changed, so there is nothing to report.
    vt.ready.catch(() => {})
  }

  const light = theme === 'light'
  return (
    <button
      type="button"
      onClick={toggle}
      role="switch"
      aria-checked={light}
      aria-label="Light theme"
      title={`Switch to ${next} theme`}
      className="glass relative grid h-11 w-[76px] shrink-0 items-center rounded-2xl px-1.5"
    >
      <motion.span
        aria-hidden
        className="grid h-8 w-8 place-items-center rounded-xl bg-accent text-accent-ink shadow-[0_6px_18px_-6px_var(--color-accent)]"
        animate={{ x: light ? 32 : 0, borderRadius: light ? '12px' : '16px' }}
        transition={{ type: 'spring', stiffness: 520, damping: 26, mass: 0.7 }}
      >
        {light ? <SunIcon size={16} weight="fill" /> : <MoonIcon size={16} weight="fill" />}
      </motion.span>
    </button>
  )
}
