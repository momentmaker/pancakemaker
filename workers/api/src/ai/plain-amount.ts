import { parseAmount } from '@pancakemaker/ledger/amount'

export const AMOUNT_FORMAT =
  'in digits without commas, with a point before any decimals and at most two of them, like 12 or 12.50'

/** Null for a comma too, because an AI can mean 1.25 or 1250 by 1,250. */
export function parsePlainAmount(value: string): number | null {
  return value.includes(',') ? null : parseAmount(value)
}
