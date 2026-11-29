// URL directa del backend en Render (sólo para diagnóstico / wake button UI).
export const BACKEND_ORIGIN = 'https://gymlog-5y6y.onrender.com'

// En producción: /api — Cloudflare Pages Function proxea a Render (sin CORS ni preflight).
// En dev: VITE_API_URL o localhost:8000.
const API_URL = import.meta.env.DEV
  ? (import.meta.env.VITE_API_URL as string | undefined ?? `http://${window.location.hostname}:8000`)
  : '/api'

import { clearSession, getSessionToken } from './session'

function getAuthHeaders(method = 'GET', withAuth = true): Record<string, string> {
  const headers: Record<string, string> = {}
  const token = withAuth ? getSessionToken() : null
  if (token) headers.Authorization = `Bearer ${token}`
  if (method !== 'GET') headers['Content-Type'] = 'application/json'
  return headers
}

export function wakeUpBackend(): void {
  fetch(`${BACKEND_ORIGIN}/api/health`, { mode: 'no-cors' })
    .catch(() => { /* fire-and-forget */ })
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 90_000,
  withAuth = true,
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase()
  const headers = getAuthHeaders(method, withAuth)
  const url = `${API_URL}${path}`

  const controller = new AbortController()
  const timeoutId = setTimeout(
    () => controller.abort(new DOMException(`La solicitud tardó más de ${timeoutMs / 1000}s. El servidor puede estar iniciándose; inténtalo de nuevo.`, 'TimeoutError')),
    timeoutMs,
  )

  let res: Response
  try {
    res = await fetch(url, { ...init, headers: { ...headers, ...init.headers }, signal: controller.signal })
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new Error(err.message || `La solicitud tardó demasiado (>${timeoutMs / 1000}s). Inténtalo de nuevo.`)
    }
    throw new Error(`Fetch failed (${url}): ${err}`)
  } finally {
    clearTimeout(timeoutId)
  }
  if (res.status === 401 && withAuth) {
    // Sesión caducada o inválida: volver a la pantalla de login (Face ID)
    clearSession()
  }
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`API ${res.status}: ${text}`)
  }
  return res.json() as Promise<T>
}
