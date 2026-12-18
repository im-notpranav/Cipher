import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, ApiFailure, type Me, type Permission } from '../lib/api'
import { SessionContext, type SessionStatus } from '../lib/session'

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading')
  const [me, setMe] = useState<Me | null>(null)

  const signedIn = useCallback((who: Me) => { setMe(who); setStatus('signed-in') }, [])
  const signedOut = useCallback((e: unknown) => {
    setMe(null)
    setStatus(e instanceof ApiFailure && e.status === 0 ? 'offline' : 'signed-out')
  }, [])

  // GET /api/auth/me also issues the initial CSRF cookie that login needs.
  const refresh = useCallback(() => api.me().then(signedIn, signedOut), [signedIn, signedOut])

  useEffect(() => {
    api.me().then(signedIn, signedOut)
  }, [signedIn, signedOut])

  const signIn = useCallback(async (username: string, password: string) => {
    signedIn(await api.login(username, password))
  }, [signedIn])

  const signOut = useCallback(async () => {
    try { await api.logout() } finally { await refresh() }
  }, [refresh])

  const expire = useCallback(() => { void refresh() }, [refresh])

  const can = useCallback((p: Permission) => !!me?.permissions.includes(p), [me])

  return (
    <SessionContext.Provider value={{ status, me, can, signIn, signOut, expire }}>
      {children}
    </SessionContext.Provider>
  )
}
