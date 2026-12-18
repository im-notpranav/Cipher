import { useEffectEvent, useCallback, createContext, useContext, useEffect, useState } from 'react'
import { ApiFailure, type Me, type Permission } from './api'

/**
 * The signed-in employee, as the server reports it. The client never chooses or sends a role:
 * switching persona means signing out and signing in as another user.
 * The provider lives in components/SessionProvider.tsx.
 */
export type SessionStatus = 'loading' | 'signed-out' | 'signed-in' | 'offline'

export interface Session {
  status: SessionStatus
  me: Me | null
  can: (p: Permission) => boolean
  signIn: (username: string, password: string, code?: string) => Promise<void>
  signOut: () => Promise<void>
  /**
   * Demo persona switch: end this session and sign in as another seeded user. The server still
   * assigns the role from the account. Throws `NEEDS_PASSWORD` when no demo password is known yet.
   */
  switchTo: (username: string, password?: string) => Promise<void>
  /** True once a demo password is known, so persona switches need no typing. */
  hasDemoPassword: boolean
  /** Call when any request returns 401: the session expired on the server. */
  expire: () => void
}

export const SessionContext = createContext<Session | null>(null)

export function useSession(): Session {
  const s = useContext(SessionContext)
  if (!s) throw new Error('useSession outside SessionProvider')
  return s
}

const asFailure = (e: unknown) =>
  e instanceof ApiFailure ? e : new ApiFailure(0, { reason_code: 'ENGINE_ERROR', message: 'Request failed' })

/**
 * Load one resource. A new `key` (or `reload()`) starts a new request; `run` is read per key, so
 * callers can pass inline closures. A 401 ends the session instead of showing an error.
 */
export function useLoad<T>(key: string, run: () => Promise<T>, enabled = true) {
  const { expire } = useSession()
  const execute = useEffectEvent(run)
  const [tick, setTick] = useState(0)
  const [result, setResult] = useState<{ id: string; key: string; data?: T; error?: ApiFailure }>()
  const id = `${key}#${tick}`

  useEffect(() => {
    if (!enabled) return
    let live = true
    execute().then(
      (data) => {
        if (live) setResult({ id, key, data })
      },
      (error: unknown) => {
        if (!live) return
        const failure = asFailure(error)
        if (failure.status === 401) expire()
        setResult({ id, key, error: failure })
      },
    )
    return () => {
      live = false
    }
  }, [id, key, enabled, expire])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  const current = result?.id === id ? result : undefined
  return {
    data: result?.key === key ? result.data : undefined,
    error: current?.error,
    loading: enabled && !current,
    reload,
  }
}
