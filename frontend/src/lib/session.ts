// Token de sesión obtenido al iniciar sesión con Face ID (passkey).
const KEY = 'gymlog_session'
export const AUTH_REQUIRED_EVENT = 'gymlog-auth-required'

function read(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function getSessionToken(): string | null {
  const t = read()
  if (t) return t
  // En desarrollo local (backend con SQLite) se acepta el token de desarrollo.
  return import.meta.env.DEV ? 'dev-local-user' : null
}

export function hasSession(): boolean {
  return getSessionToken() !== null
}

export function setSessionToken(token: string): void {
  try {
    localStorage.setItem(KEY, token)
  } catch {
    /* sin almacenamiento: la sesión dura lo que la pestaña */
  }
}

/** Borra la sesión y avisa a la app para que muestre la pantalla de login. */
export function clearSession(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT))
}
