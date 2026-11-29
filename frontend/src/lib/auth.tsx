import type { User } from '@supabase/supabase-js'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import LoginScreen from '../components/LoginScreen'
import { AUTH_REQUIRED_EVENT, hasSession } from './session'

interface AuthCtx {
  user: User
  session: null
  loading: boolean
}

const FIXED_USER = {
  id: import.meta.env.VITE_USER_ID ?? 'local-user-dev',
  email: (import.meta.env.VITE_ADMIN_EMAIL as string | undefined) ?? '',
  user_metadata: { full_name: (import.meta.env.VITE_USER_NAME as string | undefined) ?? 'Valentin' },
} as unknown as User

const AuthContext = createContext<AuthCtx>({ user: FIXED_USER, session: null, loading: false })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loggedIn, setLoggedIn] = useState(hasSession())

  useEffect(() => {
    const onAuthRequired = () => setLoggedIn(hasSession())
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired)
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired)
  }, [])

  if (!loggedIn) return <LoginScreen onLoggedIn={() => setLoggedIn(true)} />

  return (
    <AuthContext.Provider value={{ user: FIXED_USER, session: null, loading: false }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}
