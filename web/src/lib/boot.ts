import { useEffect } from 'react'

/** Shortest time the boot loader stays up, counted from navigation start, so it never just flickers. */
const MIN_VISIBLE_MS = 700
/** Matches the #boot fade in index.html. */
const FADE_MS = 450

/**
 * Fade out and remove the boot loader (#boot in index.html) once `ready` is true.
 * The loader is static HTML, so it shows from the first paint, before React or the CSS bundle load.
 */
export function useDismissBoot(ready: boolean) {
  useEffect(() => {
    if (!ready) return
    const el = document.getElementById('boot')
    if (!el) return
    const timer = window.setTimeout(() => {
      el.classList.add('boot-out')
      window.setTimeout(() => el.remove(), FADE_MS + 50)
    }, Math.max(0, MIN_VISIBLE_MS - performance.now()))
    return () => window.clearTimeout(timer)
  }, [ready])
}
