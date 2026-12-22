import type { PanelRow } from '../db/queries'

function firstInOrder(panels: PanelRow[]): PanelRow | undefined {
  return [...panels].sort((a, b) => a.sort_order - b.sort_order)[0]
}

export function pickDefaultPanel(
  panels: PanelRow[] | undefined,
  routeId: string,
  currency?: string | null,
): PanelRow | undefined {
  const active = (panels ?? []).filter((p) => p.route_id === routeId && p.is_archived === 0)
  const usual = active.find((p) => p.is_default === 1) ?? firstInOrder(active)
  if (!currency || usual?.currency === currency) return usual
  const inCurrency = active.filter((p) => p.currency === currency && !p.recurrence_type)
  return firstInOrder(inCurrency) ?? usual
}
