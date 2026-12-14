import type { Database } from './interface.js'
import {
  createExpense,
  logSyncEntry,
  type CreateExpenseInput,
  type ReviewedExpense,
} from './queries.js'
import { saveExpenseReview, type ExpenseReviewPatch } from './expense-reviews.js'
import { tagExpense } from './lenses.js'
import { splitTags } from '../lib/keyboard/capture.js'

export interface NewExpenseInput extends CreateExpenseInput {
  review?: ExpenseReviewPatch
}

// The one path for a brand-new expense: `+tags` in the note become tags, and
// everything written is queued for sync.
export async function saveNewExpense(
  db: Database,
  userId: string,
  input: NewExpenseInput,
  options: { parseTags: boolean } = { parseTags: true },
): Promise<ReviewedExpense> {
  const { text, tags } = options.parseTags
    ? splitTags(input.description ?? '')
    : { text: input.description, tags: [] }
  let saved!: ReviewedExpense
  await db.transaction(async (tx) => {
    const expense = await createExpense(tx, { ...input, description: text || undefined })
    await logSyncEntry(tx, userId, 'expenses', expense.id, 'create', { ...expense })
    if (tags.length > 0) await tagExpense(tx, userId, expense.id, tags)
    const review =
      input.review && Object.values(input.review).some((value) => value != null)
        ? await saveExpenseReview(tx, userId, expense, input.review)
        : null
    saved = {
      ...expense,
      buy_again: review?.buy_again ?? null,
      planned_uses: review?.planned_uses ?? null,
      actual_uses: review?.actual_uses ?? null,
    }
  })
  return saved
}
