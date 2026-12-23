import { parseCents } from './import-values.js'

export const AMOUNT_HELP = 'Enter an amount like 1,234.56.'

export function parseAmount(value: string): number | null {
  return parseCents(value.trim(), '.', ',')
}
