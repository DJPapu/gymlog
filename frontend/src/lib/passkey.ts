// Passkeys (WebAuthn): en iPhone se validan con Face ID, en PC con Windows Hello/Touch ID.
import { apiFetch } from './api'

type Json = Record<string, unknown>

function b64uToBuf(s: string): ArrayBuffer {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes.buffer
}

function bufToB64u(buf: ArrayBuffer | null): string | null {
  if (!buf) return null
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function passkeysSupported(): boolean {
  return typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials
}

export interface PreparedChallenge {
  challengeId: string
  options: Json
  fetchedAt: number
}

// ── Login ────────────────────────────────────────────────────────────────────

/** Pide el reto al servidor ANTES del toque del usuario: Safari exige que Face ID se
 *  lance directamente desde el gesto, sin esperas de red de por medio. */
export async function prepareLogin(): Promise<PreparedChallenge> {
  const r = await apiFetch<{ challenge_id: string; options: Json }>(
    '/auth/login/options', { method: 'POST', body: '{}' }, 60_000, false,
  )
  return { challengeId: r.challenge_id, options: r.options, fetchedAt: Date.now() }
}

export async function loginWithPasskey(prep: PreparedChallenge): Promise<string> {
  const o = prep.options as {
    challenge: string; rpId: string; timeout?: number; userVerification?: UserVerificationRequirement
    allowCredentials?: { id: string; type: 'public-key' }[]
  }
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: b64uToBuf(o.challenge),
      rpId: o.rpId,
      timeout: o.timeout,
      userVerification: o.userVerification ?? 'required',
      allowCredentials: (o.allowCredentials ?? []).map((c) => ({ id: b64uToBuf(c.id), type: c.type })),
    },
  })) as PublicKeyCredential | null
  if (!cred) throw new Error('Cancelado')
  const res = cred.response as AuthenticatorAssertionResponse
  const r = await apiFetch<{ token: string }>('/auth/login/verify', {
    method: 'POST',
    body: JSON.stringify({
      challenge_id: prep.challengeId,
      credential: {
        id: cred.id,
        rawId: bufToB64u(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: bufToB64u(res.clientDataJSON),
          authenticatorData: bufToB64u(res.authenticatorData),
          signature: bufToB64u(res.signature),
          userHandle: bufToB64u(res.userHandle),
        },
      },
    }),
  }, 60_000, false)
  return r.token
}

// ── Alta de dispositivo ──────────────────────────────────────────────────────

export async function prepareRegistration(setupCode: string, deviceName: string): Promise<PreparedChallenge> {
  const r = await apiFetch<{ challenge_id: string; options: Json }>('/auth/register/options', {
    method: 'POST',
    body: JSON.stringify({ setup_code: setupCode || null, device_name: deviceName || null }),
  }, 60_000, false)
  return { challengeId: r.challenge_id, options: r.options, fetchedAt: Date.now() }
}

export async function registerPasskey(prep: PreparedChallenge): Promise<string> {
  const o = prep.options as {
    challenge: string; timeout?: number
    rp: { id: string; name: string }
    user: { id: string; name: string; displayName: string }
    pubKeyCredParams: { type: 'public-key'; alg: number }[]
    excludeCredentials?: { id: string; type: 'public-key' }[]
    authenticatorSelection?: AuthenticatorSelectionCriteria
    attestation?: AttestationConveyancePreference
  }
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: b64uToBuf(o.challenge),
      rp: o.rp,
      user: { id: b64uToBuf(o.user.id), name: o.user.name, displayName: o.user.displayName },
      pubKeyCredParams: o.pubKeyCredParams,
      timeout: o.timeout,
      excludeCredentials: (o.excludeCredentials ?? []).map((c) => ({ id: b64uToBuf(c.id), type: c.type })),
      authenticatorSelection: o.authenticatorSelection,
      attestation: o.attestation ?? 'none',
    },
  })) as PublicKeyCredential | null
  if (!cred) throw new Error('Cancelado')
  const res = cred.response as AuthenticatorAttestationResponse
  const r = await apiFetch<{ token: string }>('/auth/register/verify', {
    method: 'POST',
    body: JSON.stringify({
      challenge_id: prep.challengeId,
      credential: {
        id: cred.id,
        rawId: bufToB64u(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: bufToB64u(res.clientDataJSON),
          attestationObject: bufToB64u(res.attestationObject),
        },
      },
    }),
  }, 60_000, false)
  return r.token
}

export function friendlyPasskeyError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ''
  if (name === 'NotAllowedError') return 'Cancelado o tiempo agotado. Vuelve a intentarlo.'
  if (name === 'InvalidStateError') return 'Este dispositivo ya está registrado. Usa "Entrar con Face ID".'
  if (name === 'SecurityError') return 'Este dominio no permite passkeys.'
  return err instanceof Error ? err.message : String(err)
}
