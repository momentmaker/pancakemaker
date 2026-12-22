import type { Rates } from './receipt-draft'

const TIMEOUT_MS = 5000
const NO_RATES: Rates = new Map()

export async function getRatesOn(date: string, base: string): Promise<Rates> {
  try {
    const res = await fetch(`https://api.frankfurter.dev/v1/${date}?base=${base}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) return NO_RATES
    const { rates } = (await res.json()) as { rates: Record<string, number> }
    return new Map(Object.entries(rates))
  } catch {
    return NO_RATES
  }
}
