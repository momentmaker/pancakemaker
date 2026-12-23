import { pickDefaultPanel } from '@pancakemaker/ledger/default-panel'
import { isImportDate } from '@pancakemaker/ledger/import-values'
import type { Database } from '@pancakemaker/ledger/interface'
import { getPanelsByRoute, type CategoryRow, type PanelRow } from '@pancakemaker/ledger/queries'
import { InvalidEditError } from './errors.js'
import { AMOUNT_FORMAT, parsePlainAmount } from './plain-amount.js'
import type { ExpenseView } from './reads.js'

export const MAX_DESCRIPTION_LENGTH = 500
export const MAX_TAGS = 20
const MAX_TAG_LENGTH = 50
export const MAX_EXTERNAL_ID_LENGTH = 200
export const MAX_NAME_LENGTH = 50
export const MAX_SUMMARY_LENGTH = 200
export const MAX_FILE_NAME_LENGTH = 255
export const MAX_VENDOR_LENGTH = 200

export interface Problem {
  message: string
  current?: ExpenseView
}

// Each check adds its problem and goes on, so that one answer can list them all.

export function readDate(value: string, problems: Problem[]): string {
  if (!isImportDate(value)) problems.push({ message: 'date must be a date like 2026-01-31' })
  return value
}

export function readAmount(value: string, problems: Problem[]): number {
  const cents = parsePlainAmount(value) ?? 0
  if (cents <= 0) {
    problems.push({ message: `amount must be more than 0, ${AMOUNT_FORMAT}` })
  }
  return cents
}

/** What a receipt says was paid, which can be nothing. */
export function readTotal(value: string, problems: Problem[]): number {
  const cents = parsePlainAmount(value) ?? -1
  if (cents < 0) problems.push({ message: `total must be 0 or more, ${AMOUNT_FORMAT}` })
  return cents
}

export function readCurrency(value: string, problems: Problem[]): string | undefined {
  if (/^[a-z]{3}$/i.test(value)) return value.toUpperCase()
  problems.push({ message: 'currency must be a code like USD' })
  return undefined
}

export function readDescription(value: string, problems: Problem[]): string | null {
  const description = value.trim()
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    problems.push({
      message: `description can have at most ${MAX_DESCRIPTION_LENGTH} characters`,
    })
  }
  return description || null
}

// An edit saves the description again, and the app refuses one this long even when it's unchanged.
export function checkStoredDescription(description: string | null, problems: Problem[]): void {
  if (description === null || description.length <= MAX_DESCRIPTION_LENGTH) return
  problems.push({
    message: `The stored description has more than ${MAX_DESCRIPTION_LENGTH} characters, and the app can’t save it again. Give a description of at most ${MAX_DESCRIPTION_LENGTH} characters too`,
  })
}

export function readTags(values: string[], problems: Problem[], current: string[] = []): string[] {
  const tags = [...new Set(values.map((tag) => tag.trim().replace(/^\+/, '').toLowerCase()))]
  const isTag = (tag: string): boolean => /^\S+$/.test(tag) && tag.length <= MAX_TAG_LENGTH
  if (tags.length > MAX_TAGS || !tags.every(isTag)) {
    problems.push({
      message: `A tag is one word of up to ${MAX_TAG_LENGTH} characters, and an expense can have up to ${MAX_TAGS}`,
    })
  }
  // An exported tag starts with +, as a formula can.
  if (tags.some((tag) => /[()"=|!]/.test(tag) && !current.includes(tag))) {
    problems.push({
      message:
        'A tag you add to an expense can’t contain ( ) " = | or !, because a spreadsheet could read an exported tag as a formula',
    })
  }
  return tags
}

const isLengthUpTo = (text: string, most: number): boolean => text.length > 0 && text.length <= most

export function readExternalId(value: string, problems: Problem[]): string | undefined {
  const externalId = value.trim()
  if (isLengthUpTo(externalId, MAX_EXTERNAL_ID_LENGTH)) return externalId
  problems.push({ message: `external_id must have 1 to ${MAX_EXTERNAL_ID_LENGTH} characters` })
  return undefined
}

/** The name of a file without the folders it was in. */
export function readFileName(value: string, problems: Problem[]): string | undefined {
  const name = value.replace(/^.*[/\\]/s, '').trim()
  if (isLengthUpTo(name, MAX_FILE_NAME_LENGTH)) return name
  problems.push({ message: `file_name must have 1 to ${MAX_FILE_NAME_LENGTH} characters` })
  return undefined
}

export function readVendor(value: string, problems: Problem[]): string | null {
  const vendor = value.trim()
  if (vendor.length > MAX_VENDOR_LENGTH) {
    problems.push({ message: `vendor can have at most ${MAX_VENDOR_LENGTH} characters` })
  }
  return vendor || null
}

export function readCategoryName(value: string, problems: Problem[]): string {
  const name = value.trim()
  if (!isLengthUpTo(name, MAX_NAME_LENGTH)) {
    problems.push({ message: `name must have 1 to ${MAX_NAME_LENGTH} characters` })
  }
  return name
}

export function readSummary(value: string | undefined): string {
  const summary = (value ?? '').trim()
  if (!isLengthUpTo(summary, MAX_SUMMARY_LENGTH)) {
    throw new InvalidEditError(
      `A new batch needs a summary of 1 to ${MAX_SUMMARY_LENGTH} characters`,
    )
  }
  return summary
}

export async function findCategory(
  tx: Database,
  id: string,
  problems: Problem[],
): Promise<CategoryRow | undefined> {
  const [category] = await tx.query<CategoryRow>('SELECT * FROM categories WHERE id = ?', [id])
  if (!category) {
    problems.push({ message: 'No category has this ID. Use get_overview to find it' })
  }
  return category
}

// A route or currency that is wrong itself is left out, because that is already a problem.
interface PanelWish {
  panelId?: string
  routeId?: string
  currency?: string
}

async function checkPanel(
  tx: Database,
  id: string,
  { routeId, currency }: PanelWish,
  problems: Problem[],
): Promise<void> {
  const [panel] = await tx.query<PanelRow>('SELECT * FROM panels WHERE id = ?', [id])
  if (!panel) {
    problems.push({ message: 'No panel has this ID. Use get_overview to find it' })
    return
  }
  const failed: [boolean, string][] = [
    [
      routeId !== undefined && panel.route_id !== routeId,
      'This panel is in the other route. Use a panel in the category’s route',
    ],
    [panel.is_archived === 1, 'This panel is archived. Use an active panel'],
    [panel.recurrence_type !== null, 'This panel repeats its expenses. Use a one-time panel'],
    [
      currency !== undefined && panel.currency !== currency,
      `This panel is in ${panel.currency}, not ${currency}. Use a panel in ${currency}`,
    ],
  ]
  for (const [isWrong, message] of failed) if (isWrong) problems.push({ message })
}

export async function choosePanel(
  tx: Database,
  wish: PanelWish,
  problems: Problem[],
): Promise<string | undefined> {
  const { panelId, routeId, currency } = wish
  if (panelId !== undefined) {
    await checkPanel(tx, panelId, wish, problems)
    return panelId
  }
  if (routeId === undefined || currency === undefined) return undefined
  const panel = pickDefaultPanel(await getPanelsByRoute(tx, routeId), routeId, currency)
  if (panel?.currency === currency) return panel.id
  problems.push({
    message: `This route has no active one-time panel in ${currency}. The person can add one in the app`,
  })
  return undefined
}
