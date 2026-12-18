import { useEffect } from 'react'

/** Remove the initial cover as soon as session resolution finishes. */
export function useDismissBoot(ready: boolean) {
  useEffect(() => {
    if (!ready) return
    const cover = document.getElementById('boot')
    if (!cover) return
    cover.classList.add('boot-out')
    const timer = setTimeout(() => cover.remove(), 220)
    return () => clearTimeout(timer)
  }, [ready])
}
