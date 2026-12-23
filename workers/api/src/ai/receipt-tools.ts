import type { CallToolResult, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { receiptStorage } from '../lib/receipt-files.js'
import { MAX_EXTERNAL_ID_LENGTH, MAX_FILE_NAME_LENGTH, MAX_VENDOR_LENGTH } from './edit-input.js'
import { BATCH, CHANGE, FAILED, ITEMS, options, SKIPS, STALE, version } from './edit-tools.js'
import type { EditOptions, EditResult } from './edits.js'
import { EXPECTED_DAYS } from './expected-receipts.js'
import { AMOUNT_FORMAT } from './plain-amount.js'
import { MAX_EXPECTED, type ExpectResult, type ReceiptToExpect } from './plan-expected.js'
import type { ReceiptLink, ReceiptRemoval } from './plan-receipts.js'
import { LINK_MINUTES, makeUploadLink } from './receipt-links.js'
import type { AiBindings } from './setup.js'
import { answer, toolRunner } from './tool-answers.js'

/** The receipts of one person, for a connection that can edit. */
export interface ReceiptLedger {
  userId: string
  connectionId: string
  expect(items: ReceiptToExpect[], options: EditOptions): Promise<ExpectResult>
  link(item: ReceiptLink, options: EditOptions): Promise<EditResult>
  remove(item: ReceiptRemoval, options: EditOptions): Promise<EditResult>
}

const expectInput = z.strictObject({
  items: z
    .array(
      z.strictObject({
        expense_id: z
          .string()
          .optional()
          .describe('ID of the expense. Give this or external_id, not both.'),
        external_id: z
          .string()
          .optional()
          .describe(
            'The external_id you gave the expense in add_expenses, up to ' +
              `${MAX_EXTERNAL_ID_LENGTH} characters, instead of expense_id.`,
          ),
        file_name: z
          .string()
          .describe(
            `The file’s original name, also for a converted or smaller copy, up to ${MAX_FILE_NAME_LENGTH} characters. Folders in front of it are left out. Only two different files with the same name for one expense need different ones.`,
          ),
        vendor: z
          .string()
          .optional()
          .describe(`Shop on the receipt, up to ${MAX_VENDOR_LENGTH} characters.`),
        date: z.string().optional().describe('Date on the receipt, like 2026-01-31.'),
        total: z
          .string()
          .optional()
          .describe(`Total on the receipt, 0 or more, ${AMOUNT_FORMAT}. Give currency too.`),
        currency: z.string().optional().describe('Currency code of the total, like USD.'),
        extra: z
          .boolean()
          .optional()
          .describe(
            'true for one more receipt of an expense that has one or waits for another file.',
          ),
      }),
    )
    .min(1)
    .max(MAX_EXPECTED)
    .describe(`1 to ${MAX_EXPECTED} of them, one for each file.`),
  ...options,
})

const receipt_id = z.string().describe('ID of the receipt.')

const linkInput = z.strictObject({
  receipt_id,
  expense_id: z.string().describe('ID of the expense to put it on.'),
  version,
  from_expense_id: z
    .string()
    .optional()
    .describe(
      'ID of the expense the receipt is on now, to move it from there. Leave it out if the receipt isn’t on an expense.',
    ),
  vendor: z
    .string()
    .optional()
    .describe(`Shop on the receipt, up to ${MAX_VENDOR_LENGTH} characters.`),
  date: z.string().optional().describe('Date on the receipt, like 2026-01-31.'),
  total: z
    .string()
    .optional()
    .describe(
      `Total on the receipt, 0 or more, ${AMOUNT_FORMAT}. Give currency too if the receipt has none.`,
    ),
  currency: z.string().optional().describe('Currency code of the total, like USD.'),
  extra: z
    .boolean()
    .optional()
    .describe('true for one more receipt of an expense that already has one.'),
  ...options,
})

const removalInput = z.strictObject({
  receipt_id,
  expense_id: z.string().describe('ID of the expense it is on.'),
  version,
  ...options,
})

async function expectReceipts(
  ledger: ReceiptLedger,
  env: AiBindings,
  { items, ...rest }: z.infer<typeof expectInput>,
): Promise<CallToolResult> {
  const { userId, connectionId } = ledger
  const result = await ledger.expect(items, rest)
  const receipt_storage = await receiptStorage(env, userId)
  if (result.status !== 'saved') return answer({ ...result, receipt_storage })

  const receipts = await Promise.all(
    result.receipts.map(async (receipt) => ({
      ...receipt,
      upload_link: await makeUploadLink(env, { userId, connectionId, expectedId: receipt.id! }),
    })),
  )
  return answer({
    ...result,
    receipts,
    links_last_minutes: LINK_MINUTES,
    page: `${env.APP_URL}/receipts/from-ai/${result.batch}`,
    receipt_storage,
  })
}

/** For a server that keeps receipts. Without a ledger, today's calls are used up. */
export function registerReceiptTools(
  server: McpServer,
  ledger: ReceiptLedger | null,
  env: AiBindings,
): void {
  const run = toolRunner(ledger, FAILED)

  server.registerTool(
    'expect_receipts',
    {
      title: 'Expect receipt files',
      description:
        `Says which receipt file belongs to which expense, for up to ${MAX_EXPECTED} files, and ` +
        'returns the ways to send them. The files themselves can’t go through this tool. Always ' +
        'give the original file_name, never a new one: files for different expenses can have the ' +
        'same name. The only exception is two different files with the same name for one expense: ' +
        'give one of them a name that differs, such as image-2.jpg, and extra. On the page, the ' +
        'person then picks the expense for that photo. ' +
        'If you can send files, send each with an HTTP PUT of its raw bytes to its upload_link: ' +
        'curl -T FILE "LINK". Send them one after another, not at the same time. A link takes one ' +
        'JPEG, PNG, WebP or PDF of at most 5 MB. Send a photo as a JPEG of up to 2,000 pixels on ' +
        'the long side. Work on a copy to convert a file or make it smaller, and never change or ' +
        'delete the person’s own files. file_name is still the original name; delete the copies ' +
        'you made once they are sent. A link works for ' +
        `${LINK_MINUTES} minutes without a sign-in, so don’t share it. The answer is attached, or ` +
        'in_tray when the expense was deleted meanwhile; an error says what to do. ' +
        'If you can’t send files, give the person page instead: they open it, signed in, and add ' +
        'all the files there. Files go to their expenses by their original file names. When some ' +
        'have the same name, the page shows the person each photo and asks which expense it’s ' +
        'for. It makes photos smaller and converts them where it can, and tells the person if it ' +
        'can’t, so don’t ask them to change photos first. A PDF can be at most 5 MB there too. ' +
        `Files can arrive for ${EXPECTED_DAYS} days. To go on after an interruption, call ` +
        'list_activity with the batch: waiting shows which files are still missing. For new ' +
        'links, repeat the call, with batch if it can still be continued: files that arrived are ' +
        'recognized by their expense and name, and skipped as already_received. Give the details ' +
        'again too, because each call replaces them. An expense waits for one file unless you set ' +
        'extra. Without it, another file_name replaces the file it waited for: replaces gives its ' +
        'name, and its link stops working. If the expense needs both, ask for that file again ' +
        'with extra. An expense that already has a receipt is refused without extra. ' +
        'Each file counts as one change and one log entry when ' +
        'you first ask for it, not when it arrives. receipt_storage, in bytes, is the space for ' +
        `receipts. ${ITEMS}${SKIPS}${BATCH}`,
      inputSchema: expectInput,
      annotations: CHANGE,
    },
    (input) => run('expect_receipts', (to) => expectReceipts(to, env, input)),
  )

  const change = (
    tool: string,
    save: (to: ReceiptLedger) => Promise<EditResult>,
  ): Promise<CallToolResult> => run(tool, async (to) => answer(await save(to)))

  server.registerTool(
    'link_receipt',
    {
      title: 'Link receipt',
      description:
        'Puts one receipt that is already in Pancakemaker on an expense, or moves it there from ' +
        'another one. list_receipts lists those that aren’t on an expense yet, and get_receipt ' +
        'shows what a receipt says. For a file that isn’t in Pancakemaker, use expect_receipts. ' +
        'To move a receipt, give the expense it is on as from_expense_id. An expense that already ' +
        'has a receipt is refused without extra. Vendor, date, total and currency replace what is ' +
        'stored; what you leave out stays. Give them for the expense the receipt is on to correct ' +
        'them there. A receipt that is there already, without anything new, is skipped as ' +
        'no_change. If the expense waits for a file from expect_receipts, it stops waiting for ' +
        'it, unless that file was asked for as extra. Returns the fields that changed, before and ' +
        'after. version is the new version of the expense the receipt is on now; for the one it ' +
        `was on, use search_expenses again. ${STALE}` +
        `If there is a problem, nothing is saved, and problems says why. ${BATCH}`,
      inputSchema: linkInput,
      annotations: CHANGE,
    },
    ({ summary, batch, preview, ...item }) =>
      change('link_receipt', (to) => to.link(item, { summary, batch, preview })),
  )

  server.registerTool(
    'remove_receipt',
    {
      title: 'Remove receipt',
      description:
        'Removes one receipt from its expense. Its file is erased after 30 days, and until then ' +
        'an undo brings it back. To put it on another expense instead, use link_receipt. The ' +
        'expense stays. Returns the receipt as it was before, and the new version of the expense. ' +
        `${STALE}If there is a problem, nothing is saved, and problems says why. ${BATCH}`,
      inputSchema: removalInput,
      annotations: CHANGE,
    },
    ({ summary, batch, preview, ...item }) =>
      change('remove_receipt', (to) => to.remove(item, { summary, batch, preview })),
  )
}
