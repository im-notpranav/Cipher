import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, ApiFailure, type Me, type Permission } from '../lib/api'
import { SessionContext, type SessionStatus } from '../lib/session'

// Dev only: the seed password, injected by vite.config.ts from CIPHER_DEMO_PASSWORD. Production
// builds compile this to undefined. A password typed in the switcher is kept in memory only.
const ENV_PASSWORD: string | undefined = import.meta.env.DEV
  ? import.meta.env.VITE_DEMO_PASSWORD || undefined
  : undefined
const AUTO_USER = 'arjun'

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading')
  const [me, setMe] = useState<Me | null>(null)
  const [demoPassword, setDemoPassword] = useState(ENV_PASSWORD)

  const signedIn = useCallback((who: Me) => {
    setMe(who)
    setStatus('signed-in')
  }, [])
  const signedOut = useCallback((e: unknown) => {
    setMe(null)
    setStatus(e instanceof ApiFailure && e.status === 0 ? 'offline' : 'signed-out')
  }, [])

  // GET /api/auth/me also issues the initial CSRF cookie that login needs.
  const refresh = useCallback(() => api.me().then(signedIn, signedOut), [signedIn, signedOut])

  useEffect(() => {
    api.me().then(signedIn, async (e: unknown) => {
      // No login screen in the demo: sign in as the first persona when the seed password is known.
      const employee = new URLSearchParams(window.location.search).get('employee') ?? AUTO_USER
      if (ENV_PASSWORD && !(e instanceof ApiFailure && e.status === 0)) {
        try {
          return signedIn(await api.login(employee, ENV_PASSWORD))
        } catch {
          /* fall through */
        }
      }
      signedOut(e)
    })
  }, [signedIn, signedOut])

  const signIn = useCallback(
    async (username: string, password: string, code?: string) => {
      const user = await api.login(username, password, code)
      signedIn(user)
      setDemoPassword(user.demo ? password : undefined)
    },
    [signedIn],
  )

  const switchTo = useCallback(
    async (username: string, password?: string) => {
      const secret = password ?? demoPassword
      if (!secret) throw new Error('NEEDS_PASSWORD')
      try {
        await api.logout()
      } catch {
        /* already signed out */
      }
      await api.me().catch(() => undefined) // issues a fresh CSRF cookie for the login
      try {
        signedIn(await api.login(username, secret))
        setDemoPassword(secret)
      } catch (e) {
        await refresh()
        throw e
      }
    },
    [demoPassword, signedIn, refresh],
  )

  const signOut = useCallback(async () => {
    try {
      await api.logout()
    } finally {
      await refresh()
    }
  }, [refresh])

  const expire = useCallback(() => {
    void refresh()
  }, [refresh])

  const can = useCallback((p: Permission) => !!me?.permissions.includes(p), [me])

  return (
    <SessionContext.Provider
      value={{ status, me, can, signIn, signOut, expire, switchTo, hasDemoPassword: !!demoPassword }}
    >
      {children}
    </SessionContext.Provider>
  )
}
