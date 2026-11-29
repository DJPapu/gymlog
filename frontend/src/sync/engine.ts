import { db } from '../db/schema'
import { apiFetch } from '../lib/api'

const PULL_KEY = 'gymlog_last_pulled_at'

interface PushResponse {
  applied: number
  errors: string[]
  failed?: { table: string; record_id: string }[]
}

interface PullResponse {
  exercises: Record<string, unknown>[]
  routines: Record<string, unknown>[]
  routine_days: Record<string, unknown>[]
  routine_day_exercises: Record<string, unknown>[]
  sessions: Record<string, unknown>[]
  session_exercises: Record<string, unknown>[]
  sets: Record<string, unknown>[]
  profiles: Record<string, unknown>[]
  body_metrics: Record<string, unknown>[]
  food_logs: Record<string, unknown>[]
  activity_logs: Record<string, unknown>[]
  pulled_at: string
}

export async function syncPush(): Promise<number> {
  const entries = await db.outbox.orderBy('ts').toArray()
  if (entries.length === 0) return 0

  const resp = await apiFetch<PushResponse>('/sync/push', {
    method: 'POST',
    body: JSON.stringify({
      changes: entries.map((e) => ({
        table: e.table,
        op: e.op,
        record_id: e.record_id,
        payload: e.payload,
      })),
    }),
  })

  // Solo se quitan de la outbox los cambios que el servidor guardó. Los que fallaron
  // se quedan para reintentarlos en la próxima sincronización (antes se perdían).
  const failedKeys = new Set((resp.failed ?? []).map((f) => `${f.table}/${f.record_id}`))
  const doneIds = entries
    .filter((e) => !failedKeys.has(`${e.table}/${e.record_id}`))
    .map((e) => e.id!)
  await db.outbox.bulkDelete(doneIds)

  if (resp.errors.length > 0) {
    // Guardamos los errores para diagnóstico visible en la UI
    localStorage.setItem('gymlog_push_errors', JSON.stringify(resp.errors))
    console.warn('[sync] errores en push:', resp.errors)
    throw new Error(`[push-partial] ${resp.errors.slice(0, 2).join(' | ')}`)
  }

  localStorage.removeItem('gymlog_push_errors')
  return resp.applied
}

export async function syncPull(): Promise<void> {
  const since = localStorage.getItem(PULL_KEY)
  const url = since ? `/sync/pull?since=${encodeURIComponent(since)}` : '/sync/pull'
  const data = await apiFetch<PullResponse>(url)

  await db.transaction('rw', [
    db.exercises,
    db.routines,
    db.routine_days,
    db.routine_day_exercises,
    db.sessions,
    db.session_exercises,
    db.sets,
    db.profiles,
    db.body_metrics,
    db.food_logs,
    db.activity_logs,
  ], async () => {
    // LWW en el pull: solo sobreescribir si el servidor tiene un updated_at más reciente
    // que el registro local. Evita que un pull ciegamente revierta cambios locales que
    // aún no se han empujado al servidor (p.ej. ended_at de una sesión recién terminada).
    for (const r of data.exercises) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.exercises.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.exercises.put(r as never)
    }
    for (const r of data.routines) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.routines.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.routines.put(r as never)
    }
    for (const r of data.routine_days) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.routine_days.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.routine_days.put(r as never)
    }
    for (const r of data.routine_day_exercises) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.routine_day_exercises.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.routine_day_exercises.put(r as never)
    }
    for (const r of data.sessions) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.sessions.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.sessions.put(r as never)
    }
    for (const r of data.session_exercises) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.session_exercises.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.session_exercises.put(r as never)
    }
    for (const r of data.sets) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.sets.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.sets.put(r as never)
    }
    for (const r of (data.profiles ?? [])) {
      const rec = r as { user_id: string; updated_at: string }
      const local = await db.profiles.get(rec.user_id)
      if (!local || rec.updated_at > local.updated_at) await db.profiles.put(r as never)
    }
    for (const r of (data.body_metrics ?? [])) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.body_metrics.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.body_metrics.put(r as never)
    }
    for (const r of (data.food_logs ?? [])) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.food_logs.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.food_logs.put(r as never)
    }
    for (const r of (data.activity_logs ?? [])) {
      const rec = r as { id: string; updated_at: string }
      const local = await db.activity_logs.get(rec.id)
      if (!local || rec.updated_at > local.updated_at) await db.activity_logs.put(r as never)
    }
  })

  localStorage.setItem(PULL_KEY, data.pulled_at)
}

export async function sync(): Promise<void> {
  // Pull primero: el GET despierta Render y cachea el preflight CORS.
  // Así el POST del push encuentra el backend ya vivo y su preflight OPTIONS
  // resuelve rápido en lugar de colgar contra un servidor dormido.
  try {
    await syncPull()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`[pull] ${msg}`)
  }
  try {
    await syncPush()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`[push] ${msg}`)
  }
}
