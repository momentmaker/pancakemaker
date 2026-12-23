import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { MAX_BATCH_CHANGES, UNDO_DAYS } from './batches.js'
import { MAX_CHANGES_PER_DAY } from './connections.js'
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_EXTERNAL_ID_LENGTH,
  MAX_NAME_LENGTH,
  MAX_SUMMARY_LENGTH,
  MAX_TAGS,
} from './edit-input.js'
import {
  MAX_ITEMS,
  type EditOptions,
  type EditResult,
  type ExpenseChange,
  type ExpenseRef,
  type NewCategory,
  type NewExpense,
} from './edits.js'
import { answer, toolRunner } from './tool-answers.js'
import type { UndoResult } from './undo.js'

/** The server copy of one person's expenses, for a connection that can edit. */
export interface EditLedger {
  addExpenses(items: NewExpense[], options: EditOptions): Promise<EditResult>
  updateExpenses(items: ExpenseChange[], options: EditOptions): Promise<EditResult>
  deleteExpenses(items: ExpenseRef[], options: EditOptions): Promise<EditResult>
  createCategory(item: NewCategory, options: EditOptions): Promise<EditResult>
  undo(batch: string): Promise<UndoResult>
}

const FAILED =
  'Something went wrong. Check list_activity before trying again, because it may have been saved.'

const count = (value: number): string => value.toLocaleString('en-US')

const EDIT = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
const REMOVE = { ...EDIT, destructiveHint: true }

const options = {
  summary: z
    .string()
    .optional()
    .describe(
      `One line that tells the person what this job does, up to ${MAX_SUMMARY_LENGTH} characters, ` +
        'like Add October from Example Bank. Needed on the first call that saves. Leave it out when ' +
        'you give batch.',
    ),
  batch: z
    .string()
    .optional()
    .describe(
      'The batch that an earlier call of this job returned, so that the person can undo the whole ' +
        'job at once. It lasts 24 hours and works only for the AI app that started it. Leave it out ' +
        'to start a new one.',
    ),
  preview: z
    .boolean()
    .optional()
    .describe('true returns what would change and saves nothing. IDs and versions are null then.'),
}

const listOf = <T extends z.ZodType>(item: T) =>
  z.array(item).min(1).max(MAX_ITEMS).describe(`1 to ${MAX_ITEMS} of them.`)

const version = z
  .string()
  .describe('version of the expense from search_expenses or from an earlier answer.')

const additionsInput = z.strictObject({
  items: listOf(
    z.strictObject({
      date: z.string().describe('Date like 2026-01-31.'),
      amount: z.string().describe('Decimal string greater than 0, like 12.50.'),
      currency: z.string().describe('Currency code it was paid in, like USD.'),
      category_id: z.string().describe('ID of a category from get_overview. It sets the route.'),
      panel_id: z
        .string()
        .optional()
        .describe(
          'ID of an active, one-time panel in the category’s route and in this currency. The app ' +
            'picks the usual one if left out.',
        ),
      description: z
        .string()
        .optional()
        .describe(
          `Up to ${MAX_DESCRIPTION_LENGTH} characters. A + in it doesn’t add a tag; use tags.`,
        ),
      tags: z
        .array(z.string())
        .optional()
        .describe(`Up to ${MAX_TAGS} tags of one word each, with or without the +.`),
      external_id: z
        .string()
        .optional()
        .describe(
          'ID of this expense in its source, such as a bank’s transaction ID, up to ' +
            `${MAX_EXTERNAL_ID_LENGTH} characters. It makes a repeat safe. Put the source’s name in ` +
            'it, like example-bank-123, so that two sources can’t share one.',
        ),
      allow_duplicate: z
        .boolean()
        .optional()
        .describe('true adds it although it may be a duplicate. Ask the person first.'),
    }),
  ),
  ...options,
})

const changesInput = z.strictObject({
  items: listOf(
    z.strictObject({
      id: z.string().describe('ID of the expense.'),
      version,
      date: z.string().optional().describe('New date like 2026-01-31.'),
      amount: z
        .string()
        .optional()
        .describe('New amount in the same currency, greater than 0, like 12.50.'),
      category_id: z
        .string()
        .optional()
        .describe(
          'ID of the new category. In the other route, the expense also moves to that route’s ' +
            'usual panel, unless you give panel_id.',
        ),
      panel_id: z
        .string()
        .optional()
        .describe('ID of another active, one-time panel in the same currency.'),
      description: z
        .string()
        .optional()
        .describe(
          `New description, up to ${MAX_DESCRIPTION_LENGTH} characters. An empty one removes it.`,
        ),
      tags: z
        .array(z.string())
        .optional()
        .describe(
          `Replaces all tags of the expense, up to ${MAX_TAGS}. An empty list removes them.`,
        ),
    }),
  ),
  ...options,
})

const deletionsInput = z.strictObject({
  items: listOf(z.strictObject({ id: z.string().describe('ID of the expense.'), version })),
  ...options,
})

const categoryInput = z.strictObject({
  route: z.enum(['personal', 'business']).describe('The route to add it to.'),
  name: z.string().describe(`Name, up to ${MAX_NAME_LENGTH} characters.`),
  ...options,
})

const undoInput = z.strictObject({
  batch: z.string().describe('ID of a batch from list_activity or from an earlier answer.'),
})

const SAVING =
  'Everything in the call is saved or nothing is: if one item has a problem, status is ' +
  'nothing_saved and problems says what is wrong with which item. item is an item’s place in the ' +
  'call, counted from 0. The answer has the batch; pass it on in the next call of the same job, ' +
  `for up to 24 hours. A batch holds up to ${count(MAX_BATCH_CHANGES)} changes, and a person’s AI ` +
  `apps can make ${count(MAX_CHANGES_PER_DAY)} a day. Both limits also apply to a preview. `

const STALE =
  'version changes when anything about the expense changes, its receipts and tags included. If an ' +
  'item is refused because the expense changed, look at current, which is how it is now, before ' +
  'trying again. '

/** Without a ledger, today's calls are used up. */
export function registerEditTools(server: McpServer, ledger: EditLedger | null): void {
  const run = toolRunner(ledger, FAILED)

  server.registerTool(
    'add_expenses',
    {
      title: 'Add expenses',
      description:
        `Adds up to ${MAX_ITEMS} expenses. Returns each as it was saved, with the id and version ` +
        `for update_expenses and delete_expenses. ${SAVING}` +
        'Give external_id whenever the source has an ID: an expense already added with it is ' +
        'skipped as already_added, so the call can be repeated. It stays taken after the expense ' +
        'is deleted, whoever deleted it, and is then skipped as deleted. After an undo of the ' +
        'addition it can be used again, unless the expense was deleted before that. Before repeating a call without external_id, check ' +
        'list_activity, because the first one may have been saved. To correct something you just ' +
        'added, use update_expenses instead of adding it again. An existing expense with the same ' +
        'currency and amount within 5 days is a possible duplicate, and then nothing is saved. ' +
        'Show the person both, and only if they agree repeat the call with allow_duplicate on ' +
        'that item. Expenses of the same call or batch aren’t compared with each other. Amounts ' +
        'are greater than 0; there are no refunds or negative amounts. Currencies aren’t ' +
        'converted.',
      inputSchema: additionsInput,
      annotations: { ...EDIT, idempotentHint: false },
    },
    ({ items, ...rest }) =>
      run('add_expenses', async (to) => answer(await to.addExpenses(items, rest))),
  )

  server.registerTool(
    'update_expenses',
    {
      title: 'Update expenses',
      description:
        `Changes the date, amount, description, category, panel or tags of up to ${MAX_ITEMS} ` +
        'expenses. Give only what should change. Returns the fields that changed, before and ' +
        `after, and the new version. An item that changes nothing is skipped as no_change. ${SAVING}` +
        `${STALE}An expense can’t change its currency, and nothing is converted. On a charge of a ` +
        'recurring series, only the amount, description, category and tags can change. New charges ' +
        'copy the amount, description and category of the newest one, so changing the newest ' +
        'charge of a series also changes the ones after it.',
      inputSchema: changesInput,
      annotations: EDIT,
    },
    ({ items, ...rest }) =>
      run('update_expenses', async (to) => answer(await to.updateExpenses(items, rest))),
  )

  server.registerTool(
    'delete_expenses',
    {
      title: 'Delete expenses',
      description:
        `Deletes up to ${MAX_ITEMS} expenses with their receipts. Returns what was deleted. ` +
        `${SAVING}${STALE}The first charge of a recurring series that still runs can’t be deleted ` +
        'here, because that would stop the series. The person can undo a deletion for ' +
        `${UNDO_DAYS} days, but receipt files are erased after 30.`,
      inputSchema: deletionsInput,
      annotations: REMOVE,
    },
    ({ items, ...rest }) =>
      run('delete_expenses', async (to) => answer(await to.deleteExpenses(items, rest))),
  )

  server.registerTool(
    'create_category',
    {
      title: 'Create category',
      description:
        'Adds one category to the personal or business route. Returns it with the id to use as ' +
        'category_id. Look at get_overview first: a name the route already has is refused, and the ' +
        `problem gives the ID of that category. ${SAVING}A category can’t be renamed or deleted ` +
        'here; the person does that in the app.',
      inputSchema: categoryInput,
      annotations: EDIT,
    },
    ({ route, name, ...rest }) =>
      run('create_category', async (to) => answer(await to.createCategory({ route, name }, rest))),
  )

  server.registerTool(
    'undo_batch',
    {
      title: 'Undo batch',
      description:
        'Undoes everything a batch changed. Use it only when the person asks for it. Deletes what ' +
        'the batch added and puts back what it changed or deleted. What was changed since then is ' +
        'kept and listed in kept with the reason; if that is everything, nothing is saved. ' +
        'Returns how many changes are undone; list_activity says how many aren’t. To undo several ' +
        'batches, start with the newest. It works for every AI app’s batches of this person, for ' +
        `${UNDO_DAYS} days. Receipt files are erased 30 days after they were removed, so those ` +
        'don’t come back; receipts_erased counts them. An undo can’t be undone.',
      inputSchema: undoInput,
      annotations: REMOVE,
    },
    ({ batch }) => run('undo_batch', async (to) => answer(await to.undo(batch))),
  )
}
