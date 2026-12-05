// Suplementos que se toman TODOS los días (2 cápsulas/perlas de cada uno).
// Se suman como base a los micronutrientes de cada día en la pantalla Nutrición.
// Valores tomados de las etiquetas, ya multiplicados por la dosis diaria.
// Mantener sincronizado con DAILY_SUPPLEMENTS en backend/app/routers/admin.py.

export interface DailySupplement {
  name: string
  dose: string
  /** Aportes que la app ya sigue (mismas claves que FoodLog.micronutrients). */
  nutrients: Record<string, number>
  /** Otros aportes que la app no sigue como barra, solo informativos. */
  extras: string[]
}

export const DAILY_SUPPLEMENTS: DailySupplement[] = [
  {
    name: 'Bisglicinato de magnesio + B5, B6 y C',
    dose: '2 cápsulas',
    nutrients: { magnesium_mg: 440, vitamin_c_mg: 80 },
    extras: ['Vit. B5 6 mg', 'Vit. B6 1,4 mg'],
  },
  {
    name: 'L-teanina',
    dose: '2 cápsulas',
    nutrients: {},
    extras: ['L-teanina 800 mg', 'Vit. B6 1 mg', 'Piperina 2 mg'],
  },
  {
    name: 'Omega-3 (aceite de pescado)',
    dose: '2 perlas',
    nutrients: {},
    extras: ['Omega-3 600 mg (EPA 360 mg + DHA 240 mg)'],
  },
  {
    name: 'Vitamina D3 + K2',
    dose: '1 comprimido',
    nutrients: { vitamin_d_mcg: 100 }, // 4.000 UI
    extras: ['Vit. K2 100 µg'],
  },
]

/** Suma diaria de los aportes de todos los suplementos (por clave de micronutriente). */
export function supplementTotals(): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const s of DAILY_SUPPLEMENTS) {
    for (const [k, v] of Object.entries(s.nutrients)) totals[k] = (totals[k] ?? 0) + v
  }
  return totals
}
