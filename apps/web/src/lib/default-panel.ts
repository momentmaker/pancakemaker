import type { PanelRow } from '../db/queries'

function firstInOrder(panels: PanelRow[]): PanelRow | undefined {
  return [...panels].sort((a, b) => a.sort_order - b.sort_order)[0]
}

// Where a one-time expense goes. A recurring panel would repeat it every period.
export function pickDefaultPanel(
  panels: PanelRow[] | undefined,
  routeId: string,
  currency?: string | null,
): PanelRow | undefined {
  const oneTime = (panels ?? []).filter(
    (p) => p.route_id === routeId && p.is_archived === 0 && !p.recurrence_type,
  )
  const usual = oneTime.find((p) => p.is_default === 1) ?? firstInOrder(oneTime)
  if (!currency || usual?.currency === currency) return usual
  return firstInOrder(oneTime.filter((p) => p.currency === currency)) ?? usual
}
