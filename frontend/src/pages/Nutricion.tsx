import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo, useRef, useState } from 'react'
import { db, type ActivityLog, type FoodLog } from '../db/schema'
import { apiFetch } from '../lib/api'
import { computeTargets } from '../lib/tdee'
import { DAILY_SUPPLEMENTS, supplementTotals } from '../lib/supplements'

function fileToDataUrl(file: File, maxPx = 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const objectUrl = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      const scale = Math.min(1, maxPx / Math.max(img.width, img.height))
      const w = Math.round(img.width * scale)
      const h = Math.round(img.height * scale)
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
      resolve(canvas.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      // fallback: send original if canvas fails (e.g. HEIC on some browsers)
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.onerror = reject
      reader.readAsDataURL(file)
    }
    img.src = objectUrl
  })
}

interface GeminiEstimate {
  description: string | null
  calories: number
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  micronutrients: Record<string, number> | null
}

function wakeUpError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err)
  if (msg.includes('524') || msg.includes('La solicitud tardó') || msg.includes('AbortError')) {
    return new Error('El servidor se está iniciando (primera petición del día). Espera ~60s y vuelve a intentar.')
  }
  return err instanceof Error ? err : new Error(msg)
}

async function estimateViaBackend(
  description: string,
  weightG?: number | null,
  photos?: File[],
): Promise<GeminiEstimate> {
  const photoUrls: string[] = []
  for (const photo of photos ?? []) {
    photoUrls.push(await fileToDataUrl(photo))
  }
  try {
    const data = await apiFetch<{
      calories: number
      protein_g: number | null
      carbs_g: number | null
      fat_g: number | null
      micronutrients: Record<string, number> | null
    }>('/nutrition/estimate', {
      method: 'POST',
      body: JSON.stringify({ description, weight_g: weightG ?? null, photos: photoUrls }),
    }, 28_000)
    return { description: null, ...data }
  } catch (err) {
    throw wakeUpError(err)
  }
}

async function estimateActivity(description: string, weightKg: number): Promise<number> {
  try {
    const data = await apiFetch<{ calories_burned: number }>(
      '/nutrition/estimate-activity',
      { method: 'POST', body: JSON.stringify({ description, weight_kg: weightKg }) },
      25_000,
    )
    return data.calories_burned
  } catch (err) {
    throw wakeUpError(err)
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

type Meal = FoodLog['meal']

const MEALS: { key: Meal; label: string }[] = [
  { key: 'desayuno', label: 'Desayuno' },
  { key: 'almuerzo', label: 'Almuerzo' },
  { key: 'cena', label: 'Cena' },
  { key: 'snack', label: 'Snack' },
]

function todayISO() {
  return new Date().toISOString().slice(0, 10)
}

function addDays(iso: string, n: number) {
  const d = new Date(iso)
  d.setDate(d.getDate() + n)
  return d.toISOString().slice(0, 10)
}

function formatDate(iso: string) {
  const today = todayISO()
  if (iso === today) return 'Hoy'
  if (iso === addDays(today, -1)) return 'Ayer'
  return new Date(iso + 'T12:00:00').toLocaleDateString('es-ES', {
    weekday: 'short', day: 'numeric', month: 'short',
  })
}

// ── Macro progress bar ────────────────────────────────────────────────────────

function MacroBar({
  label, value, target, unit, color,
}: {
  label: string; value: number; target: number; unit: string; color: string
}) {
  const pct = target > 0 ? Math.min((value / target) * 100, 100) : 0
  const over = target > 0 && value > target
  return (
    <div className="flex-1 min-w-0">
      <div className="flex justify-between text-xs text-gray-500 mb-1">
        <span>{label}</span>
        <span className={over ? 'text-red-500 font-semibold' : ''}>
          {Math.round(value)}<span className="text-gray-400">/{target}{unit}</span>
        </span>
      </div>
      <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${over ? 'bg-red-400' : color}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

// ── Meal templates ────────────────────────────────────────────────────────────

type TemplateIngredient = {
  name: string
  calories: number; protein_g: number; carbs_g: number; fat_g: number
  micronutrients?: Record<string, number>
}

const MEAL_TEMPLATES: {
  label: string; desc: string; meal: Meal
  calories: number; protein_g: number; carbs_g: number; fat_g: number
  micronutrients?: Record<string, number>
  ingredients: TemplateIngredient[]
}[] = [
  {
    label: 'Desayuno',
    desc: 'Desayuno habitual (café con leche, 2 huevos, pollo, queso Edam, arándanos)',
    meal: 'desayuno',
    calories: 344, protein_g: 30, carbs_g: 11.4, fat_g: 19.3,
    micronutrients: {
      iron_mg: 2.3, calcium_mg: 325, magnesium_mg: 51,
      vitamin_d_mcg: 2.3, vitamin_b12_mcg: 1.75,
      zinc_mg: 2.9, potassium_mg: 490, vitamin_c_mg: 5.5,
    },
    ingredients: [
      { name: 'Café con leche (70 ml leche entera)', calories: 50, protein_g: 1.7, carbs_g: 3.3, fat_g: 2.6,
        micronutrients: { iron_mg: 0.02, calcium_mg: 88, magnesium_mg: 21, vitamin_d_mcg: 0.03, vitamin_b12_mcg: 0.3, zinc_mg: 0.3, potassium_mg: 193, vitamin_c_mg: 0.5 } },
      { name: '2 huevos revueltos', calories: 158, protein_g: 14.6, carbs_g: 0.7, fat_g: 11.0,
        micronutrients: { iron_mg: 1.9, calcium_mg: 62, magnesium_mg: 13, vitamin_d_mcg: 2.2, vitamin_b12_mcg: 1.0, zinc_mg: 1.4, potassium_mg: 152 } },
      { name: '28 g pechuga de pollo asada', calories: 35, protein_g: 7.5, carbs_g: 0, fat_g: 0.4,
        micronutrients: { iron_mg: 0.1, calcium_mg: 4, magnesium_mg: 7, vitamin_b12_mcg: 0.1, zinc_mg: 0.2, potassium_mg: 90 } },
      { name: '23 g queso Edam 40%', calories: 74, protein_g: 5.8, carbs_g: 0.4, fat_g: 5.3,
        micronutrients: { iron_mg: 0.1, calcium_mg: 168, magnesium_mg: 7, vitamin_d_mcg: 0.05, vitamin_b12_mcg: 0.35, zinc_mg: 0.9, potassium_mg: 18 } },
      { name: '50 g arándanos', calories: 27, protein_g: 0.4, carbs_g: 7.0, fat_g: 0,
        micronutrients: { iron_mg: 0.15, calcium_mg: 3, magnesium_mg: 3, zinc_mg: 0.1, potassium_mg: 39, vitamin_c_mg: 5 } },
    ],
  },
  {
    label: 'Batido Proteico',
    desc: 'Batido proteico (35 g whey isolate + 200 ml leche entera + 100 ml claras)',
    meal: 'snack',
    calories: 310, protein_g: 48.6, carbs_g: 10.7, fat_g: 8,
    micronutrients: {
      iron_mg: 0.5, calcium_mg: 400, magnesium_mg: 53,
      vitamin_d_mcg: 0.1, vitamin_b12_mcg: 1.2,
      zinc_mg: 1.0, potassium_mg: 610, vitamin_c_mg: 2,
    },
    ingredients: [
      { name: '35 g whey isolate CFM', calories: 134, protein_g: 31.5, carbs_g: 1.5, fat_g: 0.5,
        micronutrients: { iron_mg: 0.3, calcium_mg: 150, magnesium_mg: 20, vitamin_b12_mcg: 0.2, zinc_mg: 0.2, potassium_mg: 150 } },
      { name: '200 ml leche entera', calories: 130, protein_g: 6.4, carbs_g: 9.2, fat_g: 7.4,
        micronutrients: { iron_mg: 0.06, calcium_mg: 240, magnesium_mg: 22, vitamin_d_mcg: 0.1, vitamin_b12_mcg: 0.9, zinc_mg: 0.8, potassium_mg: 300, vitamin_c_mg: 2 } },
      { name: '100 ml clara de huevo', calories: 46, protein_g: 10.7, carbs_g: 0, fat_g: 0.1,
        micronutrients: { iron_mg: 0.1, calcium_mg: 7, magnesium_mg: 11, vitamin_b12_mcg: 0.1, potassium_mg: 160 } },
    ],
  },
  {
    label: 'Merienda',
    desc: 'Café con leche (100 ml café + 100 ml leche entera) + 1 plátano',
    meal: 'snack',
    calories: 173, protein_g: 4.5, carbs_g: 32.1, fat_g: 4,
    micronutrients: {
      iron_mg: 0.3, calcium_mg: 126, magnesium_mg: 50,
      vitamin_d_mcg: 0.05, vitamin_b12_mcg: 0.45,
      zinc_mg: 0.6, potassium_mg: 630, vitamin_c_mg: 11.4,
    },
    ingredients: [
      { name: 'Café con leche (100 ml leche entera)', calories: 65, protein_g: 3.3, carbs_g: 4.7, fat_g: 3.5,
        micronutrients: { iron_mg: 0.05, calcium_mg: 122, magnesium_mg: 18, vitamin_d_mcg: 0.05, vitamin_b12_mcg: 0.45, zinc_mg: 0.4, potassium_mg: 199, vitamin_c_mg: 1 } },
      { name: '1 plátano (120 g)', calories: 108, protein_g: 1.2, carbs_g: 27.4, fat_g: 0.5,
        micronutrients: { iron_mg: 0.3, calcium_mg: 6, magnesium_mg: 32, zinc_mg: 0.18, potassium_mg: 430, vitamin_c_mg: 10.4 } },
    ],
  },
  {
    label: 'Batido Chocolate',
    desc: 'Batido de chocolate proteico (30 g whey chocolate + 200 ml leche entera)',
    meal: 'snack',
    calories: 239, protein_g: 29, carbs_g: 10.8, fat_g: 8.6,
    micronutrients: {
      iron_mg: 0.8, calcium_mg: 360, magnesium_mg: 47,
      vitamin_d_mcg: 0.1, vitamin_b12_mcg: 1.1,
      zinc_mg: 1.1, potassium_mg: 480, vitamin_c_mg: 2,
    },
    ingredients: [
      { name: '30 g whey chocolate', calories: 111, protein_g: 22.8, carbs_g: 1.4, fat_g: 1.4,
        micronutrients: { iron_mg: 0.7, calcium_mg: 120, magnesium_mg: 25, vitamin_b12_mcg: 0.2, zinc_mg: 0.3, potassium_mg: 180 } },
      { name: '200 ml leche entera', calories: 128, protein_g: 6.2, carbs_g: 9.4, fat_g: 7.2,
        micronutrients: { iron_mg: 0.06, calcium_mg: 240, magnesium_mg: 22, vitamin_d_mcg: 0.1, vitamin_b12_mcg: 0.9, zinc_mg: 0.8, potassium_mg: 300, vitamin_c_mg: 2 } },
    ],
  },
]

// ── Micronutrient targets ─────────────────────────────────────────────────────

type MicroKey = 'iron_mg' | 'calcium_mg' | 'magnesium_mg' | 'vitamin_d_mcg' | 'vitamin_b12_mcg' | 'zinc_mg' | 'potassium_mg' | 'vitamin_c_mg'

const MICRO_TARGETS: Record<MicroKey, { label: string; unit: string; target: number; color: string }> = {
  iron_mg:         { label: 'Hierro',   unit: 'mg',  target: 8,    color: 'bg-red-400' },
  calcium_mg:      { label: 'Calcio',   unit: 'mg',  target: 1000, color: 'bg-sky-400' },
  magnesium_mg:    { label: 'Magnesio', unit: 'mg',  target: 400,  color: 'bg-emerald-400' },
  vitamin_d_mcg:   { label: 'Vit. D',  unit: 'mcg', target: 15,   color: 'bg-yellow-400' },
  vitamin_b12_mcg: { label: 'Vit. B12',unit: 'mcg', target: 2.4,  color: 'bg-purple-400' },
  zinc_mg:         { label: 'Zinc',     unit: 'mg',  target: 11,   color: 'bg-orange-400' },
  potassium_mg:    { label: 'Potasio',  unit: 'mg',  target: 3500, color: 'bg-indigo-400' },
  vitamin_c_mg:    { label: 'Vit. C',  unit: 'mg',  target: 90,   color: 'bg-pink-400' },
}

// ── Photo slot ────────────────────────────────────────────────────────────────

function PhotoSlot({
  label, file, onCapture, onRemove,
}: {
  label: string; file: File | null; onCapture: (f: File) => void; onRemove: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const previewUrl = file ? URL.createObjectURL(file) : null

  return (
    <div className="flex-1">
      <input
        ref={ref}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) onCapture(f)
          e.target.value = ''
        }}
      />
      {file && previewUrl ? (
        <div className="relative">
          <img
            src={previewUrl}
            alt={label}
            className="w-full h-20 object-cover rounded-xl border border-gray-200"
          />
          <button
            onClick={onRemove}
            className="absolute top-1 right-1 w-5 h-5 bg-black/50 text-white rounded-full text-xs flex items-center justify-center"
          >
            ✕
          </button>
          <p className="text-center text-xs text-gray-400 mt-0.5">{label}</p>
        </div>
      ) : (
        <button
          onClick={() => ref.current?.click()}
          className="w-full h-20 rounded-xl border-2 border-dashed border-gray-200 flex flex-col items-center justify-center gap-1 text-gray-400 hover:border-indigo-300 hover:text-indigo-500 transition-colors"
        >
          <span className="text-2xl leading-none">📷</span>
          <span className="text-xs">{label}</span>
        </button>
      )}
    </div>
  )
}

// ── Add food form ──────────────────────────────────────────────────────────────

function AddFoodForm({
  date, defaultMeal, onDone,
}: {
  date: string; defaultMeal: Meal; onDone: () => void
}) {
  const [meal, setMeal] = useState<Meal>(defaultMeal)
  const [loggedAt, setLoggedAt] = useState(date)
  const [desc, setDesc] = useState('')
  const [weightG, setWeightG] = useState('')
  const [cals, setCals] = useState('')
  const [proteinG, setProteinG] = useState('')
  const [carbsG, setCarbsG] = useState('')
  const [fatG, setFatG] = useState('')
  const [estimating, setEstimating] = useState(false)
  const [estimateErr, setEstimateErr] = useState<string | null>(null)
  const [photo1, setPhoto1] = useState<File | null>(null)
  const [photo2, setPhoto2] = useState<File | null>(null)
  const [usedAI, setUsedAI] = useState(false)
  const [micronutrients, setMicronutrients] = useState<Record<string, number> | null>(null)
  const [templateDesc, setTemplateDesc] = useState<string | null>(null)
  const [templatePanel, setTemplatePanel] = useState<typeof MEAL_TEMPLATES[0] | null>(null)
  const [unchecked, setUnchecked] = useState<Set<number>>(new Set())

  const hasPhotos = photo1 !== null || photo2 !== null
  const canEstimate = hasPhotos || desc.trim().length > 0

  function openTemplatePanel(t: typeof MEAL_TEMPLATES[0]) {
    setTemplatePanel(t)
    setUnchecked(new Set())
  }

  function applyFromPanel() {
    if (!templatePanel) return
    const active = templatePanel.ingredients.filter((_, i) => !unchecked.has(i))
    const r1 = (n: number) => Math.round(n * 10) / 10
    const cal = Math.round(active.reduce((s, i) => s + i.calories, 0))
    const prot = r1(active.reduce((s, i) => s + i.protein_g, 0))
    const carbs = r1(active.reduce((s, i) => s + i.carbs_g, 0))
    const fat = r1(active.reduce((s, i) => s + i.fat_g, 0))
    const micro: Record<string, number> = {}
    for (const ing of active) {
      for (const [k, v] of Object.entries(ing.micronutrients ?? {})) {
        micro[k] = Math.round(((micro[k] ?? 0) + v) * 100) / 100
      }
    }
    // Si se desmarcó algo, la descripción lista solo lo que se tomó (la usa el informe de IA)
    const description = unchecked.size === 0
      ? templatePanel.desc
      : `${templatePanel.label}: ${active.map((i) => i.name).join(' + ')}`
    setMeal(templatePanel.meal)
    setDesc(description)
    setCals(String(cal))
    setProteinG(String(prot))
    setCarbsG(String(carbs))
    setFatG(String(fat))
    setWeightG('')
    setUsedAI(false)
    setMicronutrients(Object.keys(micro).length ? micro : null)
    setTemplateDesc(description)
    setTemplatePanel(null)
    setUnchecked(new Set())
  }

  async function estimate() {
    if (!canEstimate) return
    setEstimating(true)
    setEstimateErr(null)
    try {
      const photos = [photo1, photo2].filter(Boolean) as File[]
      const res = await estimateViaBackend(
        desc.trim(),
        weightG ? parseFloat(weightG) : null,
        photos,
      )
      if (res.description && !desc.trim()) setDesc(res.description)
      setCals(String(res.calories))
      if (res.protein_g != null) setProteinG(String(res.protein_g))
      if (res.carbs_g != null) setCarbsG(String(res.carbs_g))
      if (res.fat_g != null) setFatG(String(res.fat_g))
      if (res.micronutrients) setMicronutrients(res.micronutrients)
      setTemplateDesc(null)
      setUsedAI(true)
    } catch (e) {
      setEstimateErr(e instanceof Error ? e.message : 'Error al estimar')
    } finally {
      setEstimating(false)
    }
  }

  async function save() {
    const calories = parseFloat(cals)
    if (!desc.trim() || isNaN(calories)) return
    const now = new Date().toISOString()
    const entry: FoodLog = {
      id: crypto.randomUUID(),
      user_id: '',
      logged_at: loggedAt || date,
      meal,
      description: desc.trim(),
      weight_g: weightG ? parseFloat(weightG) : null,
      calories_kcal: calories,
      protein_g: proteinG ? parseFloat(proteinG) : null,
      carbs_g: carbsG ? parseFloat(carbsG) : null,
      fat_g: fatG ? parseFloat(fatG) : null,
      micronutrients: micronutrients,
      source: usedAI ? 'gemini' : 'manual',
      notes: null,
      updated_at: now,
      deleted_at: null,
    }
    await db.food_logs.put(entry)
    await db.outbox.add({ table: 'food_logs', record_id: entry.id, op: 'upsert', payload: entry, ts: now })
    onDone()
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 space-y-3">
      {/* Meal tabs */}
      <div className="flex gap-1">
        {MEALS.map((m) => (
          <button
            key={m.key}
            onClick={() => setMeal(m.key)}
            className={`flex-1 text-xs py-1.5 rounded-lg font-medium transition-colors ${
              meal === m.key
                ? 'bg-indigo-600 text-white'
                : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {/* Quick templates */}
      <div className="flex gap-1.5 flex-wrap">
        {MEAL_TEMPLATES.map((t) => (
          <button
            key={t.label}
            onClick={() => openTemplatePanel(t)}
            className={`text-xs px-3 py-1 rounded-full transition-colors font-medium ${
              templatePanel?.label === t.label
                ? 'bg-indigo-600 text-white'
                : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 active:bg-indigo-200'
            }`}
          >
            ⚡ {t.label}
          </button>
        ))}
      </div>

      {/* Ingredient panel */}
      {templatePanel && (
        <div className="border border-indigo-100 bg-indigo-50/40 rounded-2xl p-3 space-y-1.5">
          <p className="text-xs font-semibold text-indigo-700 mb-2">{templatePanel.label} — desmarca lo que no hayas tomado</p>
          {templatePanel.ingredients.map((ing, i) => {
            const active = !unchecked.has(i)
            return (
              <label key={i} className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={active}
                  onChange={() => setUnchecked((prev) => {
                    const next = new Set(prev)
                    next.has(i) ? next.delete(i) : next.add(i)
                    return next
                  })}
                  className="accent-indigo-600 w-4 h-4 shrink-0"
                />
                <span className={`text-xs flex-1 ${active ? 'text-gray-700' : 'line-through text-gray-400'}`}>
                  {ing.name}
                </span>
                <span className={`text-xs tabular-nums shrink-0 ${active ? 'text-gray-500' : 'text-gray-300'}`}>
                  {ing.calories} kcal
                </span>
              </label>
            )
          })}
          {/* Live totals */}
          {(() => {
            const active = templatePanel.ingredients.filter((_, i) => !unchecked.has(i))
            const cal = Math.round(active.reduce((s, i) => s + i.calories, 0))
            const prot = Math.round(active.reduce((s, i) => s + i.protein_g, 0) * 10) / 10
            const carbs = Math.round(active.reduce((s, i) => s + i.carbs_g, 0) * 10) / 10
            const fat = Math.round(active.reduce((s, i) => s + i.fat_g, 0) * 10) / 10
            return (
              <div className="border-t border-indigo-100 pt-2 mt-1">
                <p className="text-xs text-gray-600 font-semibold">
                  Total: <span className="text-gray-900">{cal} kcal</span>
                  <span className="font-normal text-gray-500 ml-2">{prot}g prot · {carbs}g HC · {fat}g grasa</span>
                </p>
              </div>
            )
          })()}
          <div className="flex gap-2 pt-1">
            <button
              onClick={() => { setTemplatePanel(null); setUnchecked(new Set()) }}
              className="flex-1 text-xs py-1.5 rounded-xl border border-gray-200 text-gray-500 hover:bg-gray-100"
            >
              Cancelar
            </button>
            <button
              onClick={applyFromPanel}
              className="flex-1 text-xs py-1.5 rounded-xl bg-indigo-600 text-white font-semibold hover:bg-indigo-500"
            >
              Usar estos valores
            </button>
          </div>
        </div>
      )}

      {/* Date — solo visible si difiere del día actual */}
      <div className="flex items-center gap-2">
        <label className="text-xs text-gray-400 shrink-0">Fecha</label>
        <input
          type="date"
          value={loggedAt}
          max={todayISO()}
          onChange={(e) => setLoggedAt(e.target.value || date)}
          className="flex-1 bg-gray-50 border border-gray-200 rounded-xl px-3 py-1.5 text-sm text-gray-700 focus:outline-none focus:border-indigo-400"
        />
        {loggedAt !== todayISO() && (
          <button
            onClick={() => setLoggedAt(todayISO())}
            className="text-xs text-gray-400 hover:text-gray-600"
          >
            Hoy
          </button>
        )}
      </div>

      {/* Photo slots */}
      <div className="flex gap-2">
        <PhotoSlot
          label="Comida"
          file={photo1}
          onCapture={setPhoto1}
          onRemove={() => setPhoto1(null)}
        />
        <PhotoSlot
          label="Etiqueta"
          file={photo2}
          onCapture={setPhoto2}
          onRemove={() => setPhoto2(null)}
        />
      </div>

      {/* Description + weight */}
      <div className="flex gap-2">
        <input
          value={desc}
          onChange={(e) => {
            setDesc(e.target.value)
            if (templateDesc !== null && e.target.value.trim() !== templateDesc) {
              setMicronutrients(null)
              setTemplateDesc(null)
            }
          }}
          placeholder={hasPhotos ? 'Descripción opcional…' : 'Descripción (p.ej. 2 huevos revueltos)'}
          className="flex-1 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-sm text-gray-800 placeholder-gray-400 focus:outline-none focus:border-indigo-400"
        />
        <input
          value={weightG}
          onChange={(e) => setWeightG(e.target.value)}
          placeholder="g"
          inputMode="decimal"
          className="w-16 bg-gray-50 border border-gray-200 rounded-xl px-2 py-2 text-sm text-gray-800 text-center focus:outline-none focus:border-indigo-400"
        />
      </div>

      {/* Gemini estimate button */}
      <button
        onClick={estimate}
        disabled={estimating || !canEstimate}
        className="w-full text-sm py-2 rounded-xl bg-violet-50 text-violet-700 font-medium disabled:opacity-40 hover:bg-violet-100 transition-colors"
      >
        {estimating
          ? 'Estimando…'
          : hasPhotos
            ? '✨ Analizar foto con IA'
            : '✨ Estimar con IA'}
      </button>
      {estimateErr && <p className="text-xs text-red-500">{estimateErr}</p>}

      {/* Macros */}
      <div className="grid grid-cols-4 gap-2">
        {[
          { label: 'kcal', val: cals, set: setCals, color: 'text-orange-600' },
          { label: 'prot g', val: proteinG, set: setProteinG, color: 'text-blue-600' },
          { label: 'carbs g', val: carbsG, set: setCarbsG, color: 'text-amber-600' },
          { label: 'grasa g', val: fatG, set: setFatG, color: 'text-pink-600' },
        ].map(({ label, val, set, color }) => (
          <div key={label} className="flex flex-col items-center gap-1">
            <label className={`text-xs font-medium ${color}`}>{label}</label>
            <input
              value={val}
              onChange={(e) => set(e.target.value)}
              inputMode="decimal"
              className="w-full bg-gray-50 border border-gray-200 rounded-lg px-1 py-1.5 text-sm text-gray-800 text-center focus:outline-none focus:border-indigo-400"
            />
          </div>
        ))}
      </div>

      {/* Micronutrients estimated preview */}
      {micronutrients && Object.keys(micronutrients).length > 0 && (
        <div className="bg-gray-50 rounded-xl p-3">
          <p className="text-xs text-gray-500 font-medium mb-2">Micronutrientes estimados</p>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {(Object.entries(MICRO_TARGETS) as [MicroKey, typeof MICRO_TARGETS[MicroKey]][]).map(([key, meta]) => {
              const val = micronutrients[key]
              if (!val) return null
              return (
                <span key={key} className="text-xs text-gray-600">
                  {meta.label}: <span className="font-medium">{val < 1 ? val.toFixed(1) : Math.round(val)}{meta.unit}</span>
                </span>
              )
            })}
          </div>
        </div>
      )}

      {/* Actions */}
      <div className="flex gap-2">
        <button
          onClick={onDone}
          className="flex-1 py-2 text-sm text-gray-500 bg-gray-100 rounded-xl hover:bg-gray-200 transition-colors"
        >
          Cancelar
        </button>
        <button
          onClick={save}
          disabled={!desc.trim() || !cals}
          className="flex-1 py-2 text-sm text-white bg-indigo-600 rounded-xl font-medium disabled:opacity-40 hover:bg-indigo-500 transition-colors"
        >
          Guardar
        </button>
      </div>
    </div>
  )
}

// ── Food log item ──────────────────────────────────────────────────────────────

function FoodItem({ log }: { log: FoodLog }) {
  async function remove() {
    const now = new Date().toISOString()
    await db.food_logs.update(log.id, { deleted_at: now, updated_at: now })
    await db.outbox.add({
      table: 'food_logs', record_id: log.id, op: 'upsert',
      payload: { ...log, deleted_at: now, updated_at: now }, ts: now,
    })
  }

  return (
    <div className="flex items-center justify-between py-2 group">
      <div className="flex-1 min-w-0 mr-2">
        <p className="text-sm text-gray-800 truncate">{log.description}</p>
        <p className="text-xs text-gray-400">
          {Math.round(log.calories_kcal)} kcal
          {log.protein_g != null && ` · ${log.protein_g}g prot`}
          {log.weight_g != null && ` · ${log.weight_g}g`}
          {log.source === 'gemini' && ' · ✨'}
        </p>
      </div>
      <button
        onClick={remove}
        className="opacity-0 group-hover:opacity-100 text-red-400 hover:text-red-600 text-xs px-2 py-1 transition-opacity"
      >
        ✕
      </button>
    </div>
  )
}

// ── Add activity form ─────────────────────────────────────────────────────────

function AddActivityForm({ date, onDone }: { date: string; onDone: () => void }) {
  const [desc, setDesc] = useState('')
  const [cals, setCals] = useState('')
  const [estimating, setEstimating] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const latestMetric = useLiveQuery(
    () => db.body_metrics.orderBy('measured_at').filter((m) => !m.deleted_at && m.weight_kg != null).last(),
    []
  )
  const weightKg = latestMetric?.weight_kg ?? 75

  async function estimate() {
    if (!desc.trim()) return
    setEstimating(true)
    setErr(null)
    try {
      const burned = await estimateActivity(desc.trim(), weightKg)
      setCals(String(burned))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error al estimar')
    } finally {
      setEstimating(false)
    }
  }

  async function save() {
    const calories = parseInt(cals, 10)
    if (!desc.trim() || isNaN(calories)) return
    const now = new Date().toISOString()
    const entry: ActivityLog = {
      id: crypto.randomUUID(),
      user_id: '',
      logged_at: date,
      description: desc.trim(),
      duration_min: null,
      calories_burned: calories,
      notes: null,
      updated_at: now,
      deleted_at: null,
    }
    await db.activity_logs.put(entry)
    await db.outbox.add({ table: 'activity_logs', record_id: entry.id, op: 'upsert', payload: entry, ts: now })
    onDone()
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 space-y-3">
      <p className="text-sm font-semibold text-gray-700">Añadir actividad extra</p>
      <input
        value={desc}
        onChange={(e) => setDesc(e.target.value)}
        placeholder="Ej: Caminata 30 minutos"
        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-sm text-gray-800 placeholder-gray-400 focus:outline-none focus:border-indigo-400"
      />
      <div className="flex gap-2">
        <input
          value={cals}
          onChange={(e) => setCals(e.target.value)}
          placeholder="kcal quemadas"
          inputMode="decimal"
          className="flex-1 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-sm text-gray-800 placeholder-gray-400 focus:outline-none focus:border-indigo-400"
        />
        <button
          onClick={estimate}
          disabled={estimating || !desc.trim()}
          className="px-3 py-2 text-sm rounded-xl bg-violet-50 text-violet-700 font-medium disabled:opacity-40 hover:bg-violet-100 transition-colors whitespace-nowrap"
        >
          {estimating ? 'Estimando…' : '✨ Estimar IA'}
        </button>
      </div>
      {err && <p className="text-xs text-red-500">{err}</p>}
      <div className="flex gap-2">
        <button
          onClick={onDone}
          className="flex-1 py-2 text-sm text-gray-500 bg-gray-100 rounded-xl hover:bg-gray-200 transition-colors"
        >
          Cancelar
        </button>
        <button
          onClick={save}
          disabled={!desc.trim() || !cals}
          className="flex-1 py-2 text-sm text-white bg-indigo-600 rounded-xl font-medium disabled:opacity-40 hover:bg-indigo-500 transition-colors"
        >
          Guardar
        </button>
      </div>
    </div>
  )
}

// ── Activity log item ─────────────────────────────────────────────────────────

function ActivityItem({ log }: { log: ActivityLog }) {
  async function remove() {
    const now = new Date().toISOString()
    await db.activity_logs.update(log.id, { deleted_at: now, updated_at: now })
    await db.outbox.add({
      table: 'activity_logs', record_id: log.id, op: 'upsert',
      payload: { ...log, deleted_at: now, updated_at: now }, ts: now,
    })
  }

  return (
    <div className="flex items-center justify-between py-2 group">
      <div className="flex-1 min-w-0 mr-2">
        <p className="text-sm text-gray-800 truncate">{log.description}</p>
        <p className="text-xs text-gray-400">
          {log.calories_burned} kcal quemadas
          {log.duration_min != null && ` · ${log.duration_min} min`}
        </p>
      </div>
      <button
        onClick={remove}
        className="opacity-0 group-hover:opacity-100 text-red-400 hover:text-red-600 text-xs px-2 py-1 transition-opacity"
      >
        ✕
      </button>
    </div>
  )
}

// ── Day balance card ──────────────────────────────────────────────────────────

function DayBalance({ date }: { date: string }) {
  const foodLogs = useLiveQuery(
    () => db.food_logs.where('logged_at').equals(date).filter((l) => !l.deleted_at).toArray(),
    [date]
  )
  const sessions = useLiveQuery(
    () => db.sessions.filter((s) => !s.deleted_at && s.started_at.startsWith(date)).toArray(),
    [date]
  )
  const activityLogs = useLiveQuery(
    () => db.activity_logs.where('logged_at').equals(date).filter((l) => !l.deleted_at).toArray(),
    [date]
  )
  const latestMetric = useLiveQuery(
    () => db.body_metrics.orderBy('measured_at').filter((m) => !m.deleted_at && m.weight_kg != null).last(),
    []
  )

  const intake = (foodLogs ?? []).reduce((s, l) => s + l.calories_kcal, 0)
  const weightKg = latestMetric?.weight_kg ?? 75

  const gymCals = (sessions ?? [])
    .filter((s) => s.ended_at != null)
    .reduce((s, session) => {
      const durationHours = (new Date(session.ended_at!).getTime() - new Date(session.started_at).getTime()) / 3600000
      return s + Math.round(5 * weightKg * durationHours)
    }, 0)

  const extraCals = (activityLogs ?? []).reduce((s, l) => s + l.calories_burned, 0)

  const base = 2600
  const totalExpenditure = base + gymCals + extraCals
  const balance = Math.round(intake) - totalExpenditure

  const intakePct = totalExpenditure > 0 ? Math.min((intake / totalExpenditure) * 100, 120) : 0

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 space-y-2">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Balance calórico</p>

      <div className="flex justify-between text-sm">
        <span className="text-gray-600">Ingesta</span>
        <span className="font-semibold text-gray-800">{Math.round(intake)} kcal</span>
      </div>

      <div className="space-y-0.5">
        <div className="flex justify-between text-sm">
          <span className="text-gray-600">Gasto</span>
          <span className="font-semibold text-gray-800">{totalExpenditure} kcal</span>
        </div>
        <div className="flex justify-between text-xs text-gray-400 pl-3">
          <span>Base</span>
          <span>{base} kcal</span>
        </div>
        {gymCals > 0 && (
          <div className="flex justify-between text-xs text-gray-400 pl-3">
            <span>Gimnasio</span>
            <span>{gymCals} kcal</span>
          </div>
        )}
        {extraCals > 0 && (
          <div className="flex justify-between text-xs text-gray-400 pl-3">
            <span>Extras</span>
            <span>{extraCals} kcal</span>
          </div>
        )}
      </div>

      <div className="h-px bg-gray-100" />

      <div className="flex justify-between text-sm">
        <span className="text-gray-600 font-medium">Balance</span>
        <span className={`font-bold ${balance > 0 ? 'text-amber-500' : 'text-indigo-600'}`}>
          {balance > 0 ? '+' : ''}{balance} kcal
        </span>
      </div>

      <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${balance > 0 ? 'bg-amber-400' : 'bg-indigo-400'}`}
          style={{ width: `${intakePct}%` }}
        />
      </div>
    </div>
  )
}

// ── Day micronutrients card ───────────────────────────────────────────────────

function DayMicronutrients({ logs }: { logs: FoodLog[] | undefined }) {
  const [open, setOpen] = useState(false)

  const supp = useMemo(() => supplementTotals(), [])
  const totals = useMemo(() => {
    // Base diaria: suplementos que se toman todos los días
    const result: Partial<Record<MicroKey, number>> = {}
    for (const key of Object.keys(MICRO_TARGETS) as MicroKey[]) {
      if (supp[key]) result[key] = supp[key]
    }
    for (const log of logs ?? []) {
      if (!log.micronutrients) continue
      for (const key of Object.keys(MICRO_TARGETS) as MicroKey[]) {
        const val = log.micronutrients[key]
        if (val != null) result[key] = (result[key] ?? 0) + val
      }
    }
    return result
  }, [logs, supp])

  const hasAny = Object.values(totals).some((v) => v != null && v > 0)

  if (!hasAny && !open) {
    return (
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-4 py-3 flex items-center justify-between">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Micronutrientes</p>
        <span className="text-xs text-gray-400">Sin datos — estima con IA para ver</span>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between"
      >
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Micronutrientes del día</p>
        <span className="text-xs text-gray-400">{open ? '▲' : '▼'}</span>
      </button>

      {open && (
        <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
          {(Object.entries(MICRO_TARGETS) as [MicroKey, typeof MICRO_TARGETS[MicroKey]][]).map(([key, meta]) => {
            const val = totals[key] ?? 0
            const pct = Math.min((val / meta.target) * 100, 100)
            const over = val > meta.target
            const display = val < 1 ? val.toFixed(1) : Math.round(val)
            return (
              <div key={key}>
                <div className="flex justify-between text-xs text-gray-500 mb-0.5">
                  <span>{meta.label}</span>
                  <span className={over ? 'text-emerald-600 font-semibold' : ''}>
                    {display}<span className="text-gray-400">/{meta.target}{meta.unit}</span>
                  </span>
                </div>
                <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${over ? 'bg-emerald-500' : meta.color}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )
          })}
          <div className="col-span-2 mt-1 pt-3 border-t border-gray-100 text-xs text-gray-500 space-y-1">
            <p className="font-semibold text-gray-600">Incluye suplementos diarios</p>
            {DAILY_SUPPLEMENTS.map((s) => (
              <p key={s.name}>
                <span className="text-gray-700">{s.name}</span> ({s.dose})
                {Object.keys(s.nutrients).length > 0 && (
                  <> · {Object.entries(s.nutrients).map(([k, v]) => `${MICRO_TARGETS[k as MicroKey]?.label ?? k} ${v} ${MICRO_TARGETS[k as MicroKey]?.unit ?? ''}`).join(', ')}</>
                )}
                {s.extras.length > 0 && <> · {s.extras.join(', ')}</>}
              </p>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function Nutricion() {
  const [date, setDate] = useState(todayISO())
  const [addingMeal, setAddingMeal] = useState<Meal | null>(null)
  const [addingActivity, setAddingActivity] = useState(false)

  const profile = useLiveQuery(() => db.profiles.toCollection().first(), [])
  const latestMetric = useLiveQuery(
    () => db.body_metrics.orderBy('measured_at').filter((m) => !m.deleted_at && m.weight_kg != null).last(),
    []
  )
  const logs = useLiveQuery(
    () => db.food_logs.where('logged_at').equals(date).filter((l) => !l.deleted_at).toArray(),
    [date]
  )
  const activityLogs = useLiveQuery(
    () => db.activity_logs.where('logged_at').equals(date).filter((l) => !l.deleted_at).toArray(),
    [date]
  )

  const targets = profile && latestMetric != null
    ? computeTargets(profile, latestMetric)
    : null

  const totals = (logs ?? []).reduce(
    (acc, l) => ({
      calories: acc.calories + l.calories_kcal,
      protein_g: acc.protein_g + (l.protein_g ?? 0),
      carbs_g: acc.carbs_g + (l.carbs_g ?? 0),
      fat_g: acc.fat_g + (l.fat_g ?? 0),
    }),
    { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }
  )

  const canGoForward = date < todayISO()

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="px-4 pt-4 pb-2 flex-shrink-0">
        <div className="flex items-center justify-between mb-3">
          <button
            onClick={() => setDate(addDays(date, -1))}
            className="w-9 h-9 rounded-full bg-gray-100 flex items-center justify-center text-gray-500 hover:bg-gray-200"
          >
            ‹
          </button>
          <span className="text-base font-semibold text-gray-800">{formatDate(date)}</span>
          <button
            onClick={() => canGoForward && setDate(addDays(date, 1))}
            disabled={!canGoForward}
            className="w-9 h-9 rounded-full bg-gray-100 flex items-center justify-center text-gray-500 hover:bg-gray-200 disabled:opacity-30"
          >
            ›
          </button>
        </div>

        {/* Summary card */}
        {targets ? (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-3">
            <div className="flex items-baseline justify-between mb-2">
              <span className="text-2xl font-bold text-gray-900">{Math.round(totals.calories)}</span>
              <span className="text-sm text-gray-400">/ {targets.calories} kcal</span>
            </div>
            <div className="h-2 bg-gray-100 rounded-full overflow-hidden mb-3">
              <div
                className={`h-full rounded-full transition-all ${
                  totals.calories > targets.calories ? 'bg-red-400' : 'bg-orange-400'
                }`}
                style={{ width: `${Math.min((totals.calories / targets.calories) * 100, 100)}%` }}
              />
            </div>
            <div className="flex gap-3">
              <MacroBar label="Proteína" value={totals.protein_g} target={targets.protein_g} unit="g" color="bg-blue-400" />
              <MacroBar label="Carbos" value={totals.carbs_g} target={targets.carbs_g} unit="g" color="bg-amber-400" />
              <MacroBar label="Grasa" value={totals.fat_g} target={targets.fat_g} unit="g" color="bg-pink-400" />
            </div>
          </div>
        ) : (
          <div className="bg-gray-50 rounded-2xl p-3 text-center text-sm text-gray-400">
            {!profile?.height_cm || !profile?.birth_date || !profile?.sex || !profile?.goal
              ? 'Completa tu perfil (peso, altura, fecha de nacimiento, sexo y objetivo) para ver los objetivos nutricionales.'
              : !latestMetric?.weight_kg
                ? 'Registra tu peso en Perfil para ver los objetivos nutricionales.'
                : 'Calculando objetivos…'}
          </div>
        )}
      </div>

      {/* Meal sections */}
      <div className="flex-1 overflow-y-auto px-4 pb-6 space-y-4">
        {/* Balance calórico */}
        <DayBalance date={date} />

        {/* Micronutrientes del día */}
        <DayMicronutrients logs={logs} />

        {addingMeal === null && (
          <button
            onClick={() => setAddingMeal('desayuno')}
            className="w-full py-3 rounded-2xl border-2 border-dashed border-gray-200 text-sm text-gray-400 hover:border-indigo-300 hover:text-indigo-500 transition-colors"
          >
            + Añadir alimento
          </button>
        )}

        {addingMeal !== null && (
          <AddFoodForm
            date={date}
            defaultMeal={addingMeal}
            onDone={() => setAddingMeal(null)}
          />
        )}

        {MEALS.map(({ key, label }) => {
          const items = (logs ?? []).filter((l) => l.meal === key)
          if (items.length === 0) return null
          const mealCals = items.reduce((s, l) => s + l.calories_kcal, 0)
          return (
            <div key={key} className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
              <div
                className="flex items-center justify-between px-4 py-2 border-b border-gray-50 cursor-pointer"
                onClick={() => setAddingMeal(key)}
              >
                <span className="text-sm font-semibold text-gray-700">{label}</span>
                <span className="text-xs text-gray-400">{Math.round(mealCals)} kcal · + añadir</span>
              </div>
              <div className="px-4 divide-y divide-gray-50">
                {items.map((log) => <FoodItem key={log.id} log={log} />)}
              </div>
            </div>
          )
        })}

        {(logs ?? []).length === 0 && addingMeal === null && (
          <p className="text-center text-sm text-gray-400 py-4">
            Sin registros para {formatDate(date).toLowerCase()}.<br />
            Pulsa «+ Añadir alimento» para empezar.
          </p>
        )}

        {/* Actividades extra */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2 border-b border-gray-50">
            <span className="text-sm font-semibold text-gray-700">Actividades extra</span>
            <button
              onClick={() => setAddingActivity((v) => !v)}
              className="text-xs text-indigo-600 hover:text-indigo-800 font-medium"
            >
              {addingActivity ? 'Cancelar' : '+ añadir'}
            </button>
          </div>

          {addingActivity && (
            <div className="p-4">
              <AddActivityForm date={date} onDone={() => setAddingActivity(false)} />
            </div>
          )}

          {(activityLogs ?? []).length > 0 ? (
            <div className="px-4 divide-y divide-gray-50">
              {(activityLogs ?? []).map((log) => <ActivityItem key={log.id} log={log} />)}
            </div>
          ) : (
            !addingActivity && (
              <p className="text-center text-xs text-gray-400 py-3">
                Sin actividades registradas para hoy.
              </p>
            )
          )}
        </div>
      </div>
    </div>
  )
}
