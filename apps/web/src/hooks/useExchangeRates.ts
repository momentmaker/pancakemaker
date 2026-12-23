import { useState, useEffect, useCallback } from 'react'
import { useDatabase } from '../db/DatabaseContext.js'
import { getExchangeRates, upsertExchangeRates } from '@pancakemaker/ledger/queries'
import { convertAmount } from '../lib/currency.js'

const FRANKFURTER_API = 'https://api.frankfurter.dev/v1'
const CACHE_DURATION_MS = 6 * 60 * 60 * 1000
const NO_RATES = new Map<string, number>()

interface FrankfurterResponse {
  base: string
  date: string
  rates: Record<string, number>
}

export function useExchangeRates(baseCurrency: string) {
  const db = useDatabase()
  const [loaded, setLoaded] = useState<{ base: string; rates: Map<string, number> } | null>(null)
  const rates = loaded?.base === baseCurrency ? loaded.rates : NO_RATES
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function loadRates() {
      setLoading(true)
      try {
        const cached = await getExchangeRates(db, baseCurrency)
        if (cached.length > 0) {
          const map = new Map<string, number>()
          for (const { target_currency: currency, rate } of cached) {
            if (!map.has(currency)) map.set(currency, rate)
          }
          if (!cancelled) setLoaded({ base: baseCurrency, rates: map })

          const fetchedDate = new Date(cached[0].date + 'T00:00:00')
          const stale = Date.now() - fetchedDate.getTime() > CACHE_DURATION_MS
          if (!stale) {
            if (!cancelled) setLoading(false)
            return
          }
        }

        const res = await fetch(`${FRANKFURTER_API}/latest?base=${baseCurrency}`)
        if (!res.ok) {
          if (!cancelled) setLoading(false)
          return
        }

        const data = (await res.json()) as FrankfurterResponse
        await upsertExchangeRates(db, baseCurrency, data.date, data.rates)

        if (!cancelled) {
          const map = new Map<string, number>()
          for (const [currency, rate] of Object.entries(data.rates)) {
            map.set(currency, rate)
          }
          setLoaded({ base: baseCurrency, rates: map })
        }
      } catch {
        // keep any cached rates we already have
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    loadRates()
    return () => {
      cancelled = true
    }
  }, [db, baseCurrency])

  // Amounts with no rate count as 0: adding raw yen to dollars would be
  // silently wrong. Callers surface them with summarizeUnconverted.
  const convert = useCallback(
    (amount: number, fromCurrency: string, toCurrency = baseCurrency): number =>
      convertAmount(amount, fromCurrency, baseCurrency, rates, toCurrency) ?? 0,
    [rates, baseCurrency],
  )

  const canConvert = useCallback(
    (fromCurrency: string, toCurrency = baseCurrency): boolean =>
      convertAmount(1, fromCurrency, baseCurrency, rates, toCurrency) !== null,
    [rates, baseCurrency],
  )

  return { rates, loading, convert, canConvert }
}
