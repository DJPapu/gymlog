import { useCallback, useEffect, useState } from 'react'
import { apiFetch, wakeUpBackend } from '../lib/api'
import {
  friendlyPasskeyError, loginWithPasskey, passkeysSupported, prepareLogin, prepareRegistration,
  registerPasskey, type PreparedChallenge,
} from '../lib/passkey'
import { setSessionToken } from '../lib/session'

const CHALLENGE_MAX_AGE_MS = 4 * 60 * 1000 // el servidor los caduca a los 5 min

function defaultDeviceName(): string {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return 'Android'
  if (/Windows/.test(ua)) return 'PC Windows'
  if (/Mac/.test(ua)) return 'Mac'
  return 'Dispositivo'
}

export default function LoginScreen({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [loginPrep, setLoginPrep] = useState<PreparedChallenge | null>(null)
  const [regPrep, setRegPrep] = useState<PreparedChallenge | null>(null)
  const [setupRequired, setSetupRequired] = useState(true)
  const [code, setCode] = useState('')
  const [deviceName, setDeviceName] = useState(defaultDeviceName())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refreshLogin = useCallback(async () => {
    try {
      setLoginPrep(await prepareLogin())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    wakeUpBackend()
    void refreshLogin()
    apiFetch<{ has_credentials: boolean; setup_code_required: boolean }>('/auth/status', {}, 60_000, false)
      .then((s) => {
        setSetupRequired(s.setup_code_required)
        if (!s.has_credentials) setMode('register')
      })
      .catch(() => { /* el login sigue disponible */ })
    const id = setInterval(() => void refreshLogin(), CHALLENGE_MAX_AGE_MS)
    return () => clearInterval(id)
  }, [refreshLogin])

  // Importante: llamar a Face ID directamente desde el toque, sin esperar a la red antes.
  async function doLogin() {
    if (!loginPrep) return
    setBusy(true)
    setError(null)
    try {
      const token = await loginWithPasskey(loginPrep)
      setSessionToken(token)
      onLoggedIn()
    } catch (e) {
      setError(friendlyPasskeyError(e))
      void refreshLogin()
    } finally {
      setBusy(false)
    }
  }

  async function prepareReg() {
    setBusy(true)
    setError(null)
    try {
      setRegPrep(await prepareRegistration(code.trim(), deviceName.trim()))
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^API \d+: /, '') : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function doRegister() {
    if (!regPrep) return
    setBusy(true)
    setError(null)
    try {
      const token = await registerPasskey(regPrep)
      setSessionToken(token)
      onLoggedIn()
    } catch (e) {
      setError(friendlyPasskeyError(e))
      setRegPrep(null)
    } finally {
      setBusy(false)
    }
  }

  if (!passkeysSupported()) {
    return (
      <Shell>
        <p className="text-sm text-gray-300 text-center">
          Este navegador no admite passkeys. Abre GymLog en Safari (iPhone) o en Chrome/Edge actualizados.
        </p>
      </Shell>
    )
  }

  return (
    <Shell>
      {mode === 'login' ? (
        <div className="space-y-4">
          <button
            onClick={doLogin}
            disabled={busy || !loginPrep}
            className="w-full bg-white text-gray-900 font-semibold py-3.5 rounded-2xl text-base disabled:opacity-50"
          >
            {busy ? 'Verificando…' : !loginPrep ? 'Conectando con el servidor…' : 'Entrar con Face ID'}
          </button>
          <button
            onClick={() => { setMode('register'); setError(null) }}
            className="w-full text-sm text-gray-400 underline"
          >
            Registrar este dispositivo
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-gray-300">
            Registra este dispositivo una vez. A partir de ahí entrarás con Face ID (o la huella / Windows Hello).
          </p>
          {setupRequired && (
            <input
              type="password"
              value={code}
              onChange={(e) => { setCode(e.target.value); setRegPrep(null) }}
              placeholder="Código de alta"
              autoComplete="off"
              className="w-full bg-gray-800 text-white rounded-xl px-3 py-3 text-base"
            />
          )}
          <input
            value={deviceName}
            onChange={(e) => { setDeviceName(e.target.value); setRegPrep(null) }}
            placeholder="Nombre del dispositivo"
            className="w-full bg-gray-800 text-white rounded-xl px-3 py-3 text-base"
          />
          {!regPrep ? (
            <button
              onClick={prepareReg}
              disabled={busy || (setupRequired && !code.trim())}
              className="w-full bg-white text-gray-900 font-semibold py-3.5 rounded-2xl disabled:opacity-50"
            >
              {busy ? 'Comprobando…' : 'Continuar'}
            </button>
          ) : (
            <button
              onClick={doRegister}
              disabled={busy}
              className="w-full bg-emerald-400 text-gray-900 font-semibold py-3.5 rounded-2xl disabled:opacity-50"
            >
              {busy ? 'Registrando…' : 'Activar Face ID en este dispositivo'}
            </button>
          )}
          <button
            onClick={() => { setMode('login'); setError(null); setRegPrep(null) }}
            className="w-full text-sm text-gray-400 underline"
          >
            Ya está registrado: entrar
          </button>
        </div>
      )}
      {error && <p className="mt-4 text-sm text-red-400 text-center break-words">{error}</p>}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="fixed inset-0 bg-black flex flex-col items-center justify-center px-6"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="w-full max-w-sm">
        <h1 className="text-3xl font-bold text-white text-center mb-1">GymLog</h1>
        <p className="text-sm text-gray-400 text-center mb-8">Acceso protegido</p>
        {children}
      </div>
    </div>
  )
}
