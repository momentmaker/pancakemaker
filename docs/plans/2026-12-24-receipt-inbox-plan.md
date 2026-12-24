# Receipt Inbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person forwards a receipt to `receipts@pancakemaker.com` from the address they sign in with, and it waits in Receipts to review.

**Architecture:** Cloudflare Email Routing hands each email to the Worker that already serves the API. It proves the sender, takes the files or prints the email to a PDF, stores them, and adds the receipts to the sync log in the same database batch that marks the email as done. Devices and connected AIs get them with their next sync.

**Tech Stack:** Cloudflare Workers, D1, R2, Images and Browser Run, `postal-mime` 4.3.0, React 19, TypeScript, Vitest.

**Spec:** `2026-12-24-receipt-inbox-design.md`

## Global Constraints

- Same style, privacy and commit rules as in `2026-12-22-ai-connection-plan.md`.
- D1 migrations 0001 to 0008 are applied and never change. This plan adds `0009`. No browser migration.
- Logs hold a reason or an error name. Never an address, a subject or a file name.
- A stranger gets no answer, and only the header of their email is read.
- An error means "try again later": the handler throws, and the sender's mail service sends the email again. Only what a new try can't fix is a reply.
- Replies go only to the address of the account.
- Text from an email is escaped wherever it becomes HTML.
- Every step that changes the Cloudflare account or the domain needs the owner's OK at that time. So does each push, PR, merge and release.
- Every test is written first and seen to fail.

## Review Focus

1. **A photo from an iPhone that the email shows in its text.** A HEIC photo must be a receipt of its own, because the browser that makes the PDF can't show it. Pinned in Task 4.
2. **An email whose only attachment is the logo of a signature.** The email itself must be saved, not "no receipt found". Pinned in Task 8.
3. **The database saved everything, but its answer got lost.** The second try must add nothing, and the files must not be marked as removed. Pinned in Task 8.
4. **The Worker is stopped in the middle, so no clean-up runs.** A later try must finish the job with the same receipts. Pinned in Tasks 7 and 10.
5. **Subjects and names in other scripts or old encodings.** Japanese in ISO-2022-JP must be readable in the tray, the PDF and the reply. Pinned in Tasks 4 and 6.

## Order

| Part          | Tasks   | Branch and release                                 |
| ------------- | ------- | -------------------------------------------------- |
| Trial         | 1       | None. Results go into this file                    |
| Newer runtime | 2       | `chore/worker-runtime`, a patch release            |
| The inbox     | 3 to 11 | `feat/receipt-inbox`, a minor release, still unset |
| Turning it on | 12      | Cloudflare settings, with the owner                |
| Showing it    | 13      | `feat/show-inbox`, a patch release                 |

## Files

All new server code is in `workers/api/src/inbox/`.

| File                                          | Does                                                              |
| --------------------------------------------- | ----------------------------------------------------------------- |
| `setup.ts`                                    | Whether this server has what the inbox needs                      |
| `sender.ts`                                   | From the header to a proven address, or nothing                   |
| `email-content.ts`                            | From a parsed email to its files, layout pictures and description |
| `prepare-picture.ts`                          | Size and type through Cloudflare Images                           |
| `email-page.ts`                               | From an email to a page that loads nothing                        |
| `print-page.ts`                               | From the page to a PDF, with the daily limit                      |
| `inbox-record.ts`                             | Start, finish, give up, count and erase                           |
| `find-receipts.ts`                            | From an email to receipts that are ready to store                 |
| `save-email.ts`                               | Stores them, adds them to the sync log, cleans up after a failure |
| `reply.ts`                                    | Chooses the text and sends it                                     |
| `receive-email.ts`                            | The steps in order                                                |
| `test-emails.ts`, `test-media.ts`             | Made-up emails, and stand-ins for Images and Browser Run          |
| `migrations/0009_inbox_emails.sql`            | The table                                                         |
| `apps/web/src/components/CopyableAddress.tsx` | An address with a Copy button, taken out of `AiConnectionCard`    |
| `apps/web/src/components/InboxHint.tsx`       | The line in the tray and the text in Settings                     |

## Checked Before Writing This

These ran locally with invented data. Nothing touched Cloudflare.

- **`postal-mime`** read emails shaped like those of iPhone Mail, Gmail and Outlook. Its `related` flag is also set for pictures that the HTML never shows, so it isn't used. A picture belongs to the layout only if the HTML mentions `cid:` with its Content-ID.
- **The sender check** in Task 3 gave the right answer in 27 cases.
- **The page** in Task 6 made no network request in Chrome. The same email without it made requests of 14 kinds.
- **The queries** in Task 7 gave the right turn for a new, a repeated, a parallel, a given up and an over-limit email, tried with a limit of 3. The two for giving up are new in this plan and not tried yet.
- **The Worker's code** compiles with version 5 of Cloudflare's types, and so do the calls to Images and Browser Run in Tasks 5 and 6.

---

### Task 1: The trial

**Needs the owner's OK:** a temporary Worker `pancakemaker-inbox-trial` on their account, with Images and Browser Run and nothing else. No database, no files, no domain. It answers only on a long random path and is deleted at the end.

**Files:** Only in the scratch folder. The results go into this file under **Trial results**.

- [x] **Step 1:** Write the Worker with three routes: `picture` (what `info` says, then the JPEG at quality 80, 70 and 60, with sizes and times), `pdf` (the page of Task 6 through Browser Run) and `email` (parses a whole email and converts its pictures one after another). Compatibility date 2026-03-24, `npx wrangler@4.170.0`.
- [x] **Step 2:** Make the inputs: a generated 12-megapixel picture saved with `sips` as JPEG, PNG and HEIC, one of them turned with an orientation tag; a cut off JPEG; a text file named `.jpg`; a receipt page with a layout, Japanese and Cyrillic text, a picture inside, links to pictures and styles, a script and a form; the same page with 8 MB of pictures; an email of 25 MB with 20 photos.
- [x] **Step 3:** Deploy, run them, and read the log for requests that the page made.

| Question                                                | Expected           | If not                                                                 |
| ------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------- |
| Does `info` read HEIC, and is the JPEG the right way up | Yes                | Stop and ask the owner: iPhone photos are the main case                |
| Which codes come back for the broken files              | 9402, 9412 or 9523 | Correct the list in Task 5                                             |
| Seconds for one photo                                   | Under 3            | Convert four at a time in Task 8                                       |
| Does the page load anything                             | No                 | Don't print emails with HTML until it doesn't                          |
| Do pictures inside the page show, with requests blocked | Yes                | Leave out the pattern and rely on the page's own policy, checked again |
| Does the 8 MB page print                                | Yes                | Lower `MAX_LAYOUT_BYTES` in Task 6                                     |
| Does the 25 MB email fit in memory                      | Yes                | Set a lower limit for one email and reply when it's over               |

- [x] **Step 4:** Delete the Worker and check that it's gone.
- [x] **Step 5:** Write the results here and correct the tasks they change. Commit: `docs: results of the receipt inbox trial`.

**Trial results,** from 2026-12-24. The Worker is deleted.

| Question            | Answer                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HEIC                | `info` and the conversion read it. Photos with a turn, JPEG and HEIC, come out upright. These were made on a Mac, so a real iPhone photo is still checked in Task 12                                                |
| Codes               | 9516 for a cut off HEIC and a damaged JPEG, which was missing in Task 5. 9412 for text, 9413 for 110 megapixels. A cut off JPEG is converted as far as it goes                                                      |
| Time for one photo  | 0.1 seconds for JPEG and 0.6 for HEIC, for each quality. A 12-megapixel photo has about 250 KB at quality 80, so one after another is fine                                                                          |
| Loading anything    | No. The page made no request, with and without the pattern. The same email without our page made none with the pattern and scripts off, and 7 kinds without both. So each protection works by itself, and both stay |
| Pictures in the PDF | They show with requests blocked. Japanese, Cyrillic, Korean, Chinese and Arabic text can be read                                                                                                                    |
| The 8 MB page       | Prints in 1 to 2 seconds. One of 11 took 71 seconds with only 1 second in the browser, and it didn't happen again with 5 at once. That's well within the 10 minutes of a try                                        |
| The 25 MB email     | Fits. With 20 photos it took 11 seconds                                                                                                                                                                             |

---

### Task 2: A newer runtime

A change of its own, released and checked before the inbox, because it affects everything the Worker does.

**Branch:** `chore/worker-runtime` from `main`.

**Files:** Modify `workers/api/wrangler.toml`, `workers/api/package.json`, `package-lock.json`, `packages/selfhost/src/setup.ts` with its test, `README.md` (two mentions of Node 22).

- `compatibility_date = "2026-03-24"`, exactly. Browser Run needs that date. Later ones change more than this plan needs, such as how modules load. The three flags stay.
- `"wrangler": "~4.170.0"` and `"@cloudflare/workers-types": "^5.20261129.1"`. Newer versions of Wrangler need Node 22.19.
- Self-hosted copies take the date from `wrangler.toml`, so they get it with their next setup.

- [ ] **Step 1: Write the failing test** in `setup.test.ts`: Node `22.11.0` is refused with a message that says `22.12`, and `22.12.0` and `24.0.0` are accepted. Run it. Expected: FAIL, because only the major version is compared.
- [ ] **Step 2:** Compare major and minor, and change the message and the README to Node 22.12 or later. Run it. Expected: PASS.
- [ ] **Step 3:** Change the date and the versions, `npm install`, then build and run every test. Expected: all pass.
- [ ] **Step 4: Try it locally** with `wrangler dev` and invented data: sign in with a code, push and pull from two browsers, upload and open a receipt, connect a test client over MCP, make a change with it and undo it, run the daily job (`--test-scheduled`, then `/cdn-cgi/local/scheduled`). Then `npx wrangler deploy --dry-run` with `wrangler.toml` and with a config made by `renderWorkerConfig`.
- [ ] **Step 5:** Commit: `chore: move the Worker to a newer runtime`. Push and open a PR after the owner's OK.
- [ ] **Step 6: After the release,** check the live site: `/health`, a sign-in email, a sync, opening a receipt, one read by the connected AI, and the Worker's errors. If something is wrong, `npx wrangler rollback` brings back the version before.

---

### Task 3: Who sent it

**Files:** Create `inbox/sender.ts` with its test and `inbox/test-emails.ts`. Modify `workers/api/package.json` (`postal-mime` `^4.3.0`) and `workers/api/tsconfig.json` (leave `src/inbox/test-*.ts` out of the build).

**Produces:**

```ts
export function headerBlock(raw: Uint8Array): Uint8Array // up to and with the first empty line
export function provenSender(headers: Header[]): string | null

// test-emails.ts
export interface TestPart {
  headers: string[]
  body: string | Uint8Array
}
export function rawEmail(headers: string[], ...parts: TestPart[]): Uint8Array
export const PROVEN: string // Cloudflare's header with dmarc=pass for example.com
```

- [ ] **Step 1: Write the failing tests.**
  - Accepted, all giving `a@example.com`: the plain case; `A@Example.COM`; a folded header; a result without `header.from`; a name with a quoted `,`. `o'brien+x@example.com` is kept as it is.
  - Null: `dmarc=fail`, `dmarc=none`, `dmarc=passed`, no header; a pass in the second header under a fail in the first; a header from `mx.example.net`; `dmarc=pass` inside a comment or a quoted text; a quote that doesn't end; two DMARC results; `header.from=other.com`; two From headers; two addresses in one; a group; no From; `a@`.
  - `"a@example.com" <b@example.com>` gives `b@example.com`, also with an encoded name.
  - `headerBlock` stops at the first empty line with `\r\n` and with `\n`, and gives everything if there is none.
- [ ] **Step 2:** Run `npx vitest run src/inbox/sender.test.ts`. Expected: FAIL, no such module.
- [ ] **Step 3: Implement.**

```ts
import { addressParser, type Header } from 'postal-mime'

const CHECKED_BY = 'mx.cloudflare.net'
const ADDRESS = /^[^\s@"<>(),;:\\[\]]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/
const LINE_FEED = 10
const CARRIAGE_RETURN = 13

export function headerBlock(raw: Uint8Array): Uint8Array {
  for (let i = raw.indexOf(LINE_FEED); i !== -1; i = raw.indexOf(LINE_FEED, i + 1)) {
    const next = raw[i + 1] === CARRIAGE_RETURN ? i + 2 : i + 1
    if (raw[next] === LINE_FEED) return raw.subarray(0, next + 1)
  }
  return raw
}

/** Null when a quote or comment doesn't end. */
function withoutQuotesAndComments(value: string): string | null {
  let plain = ''
  let depth = 0
  let quoted = false
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (char === '\\' && (quoted || depth > 0)) i++
    else if (quoted) quoted = char !== '"'
    else if (char === '"' && depth === 0) quoted = true
    else if (char === '(') depth++
    else if (char === ')' && --depth < 0) return null
    else if (char !== ')' && depth === 0) plain += char
  }
  return quoted || depth > 0 ? null : plain
}

/** Only the first result counts, and only from Cloudflare: a sender can write any other. */
function passedDmarc(headers: Header[], domain: string): boolean {
  const first = headers.find((header) => header.key === 'authentication-results')
  const plain = first && withoutQuotesAndComments(first.value)
  if (!plain) return false
  const [server, ...results] = plain
    .toLowerCase()
    .split(';')
    .map((part) => part.trim())
  if (server.split(/\s/)[0] !== CHECKED_BY) return false
  const dmarc = results.filter((result) => /^dmarc\s*=/.test(result))
  if (dmarc.length !== 1 || !/^dmarc\s*=\s*pass(?:\s|$)/.test(dmarc[0])) return false
  const checked = dmarc[0].match(/\sheader\.from\s*=\s*(\S*)/)?.[1]
  return checked === undefined || checked === domain
}

/** The From address in lowercase, if Cloudflare says that its domain sent the email. */
export function provenSender(headers: Header[]): string | null {
  const from = headers.filter((header) => header.key === 'from')
  const addresses = from.flatMap((header) => addressParser(header.value))
  if (from.length !== 1 || addresses.length !== 1) return null
  const address = addresses[0].address?.toLowerCase() ?? ''
  const domain = address.match(ADDRESS)?.[1]
  return domain && passedDmarc(headers, domain) ? address : null
}
```

- [ ] **Step 4:** Run the test again. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): check who sent an email`.

---

### Task 4: What's in it

**Files:** Create `inbox/email-content.ts` with its test. Modify `inbox/test-emails.ts`.

**Produces:**

```ts
export interface EmailFile {
  name: string // 'A file without a name' if it has none
  kind: 'pdf' | 'picture' | 'unreadable'
  bytes: Uint8Array
}
export interface LayoutPicture {
  contentId: string // without < and >
  type: string
  bytes: Uint8Array
}
export function emailFiles(email: Email): { files: EmailFile[]; layout: LayoutPicture[] }
export function mentionedContentIds(html: string): Set<string>
export function replaceContentIds(
  html: string,
  sourceOf: (id: string) => string | undefined,
): string
export function subjectText(subject: string | undefined): string | null
export function emailId(userId: string, email: Email): Promise<string>
export function fileHash(bytes: Uint8Array): Promise<string>
```

**Rules:**

- The kind comes from the first bytes: `%PDF-`, JPEG, PNG, WebP, and HEIC by its `ftyp` brand (`heic`, `heix`, `heim`, `heis`, `hevc`, `hevx`, `mif1`, `msf1`). GIF counts only for the layout.
- A file with other bytes is `unreadable` if its type or name says PDF, JPEG, PNG, WebP or HEIC. Otherwise it's ignored.
- A picture is part of the layout if the HTML mentions `cid:` with its Content-ID, also when that is URL-encoded. HEIC never is, because the browser that makes the PDF can't show it.
- `subjectText` removes `Fwd:`, `Fw:` and `Re:` from the start as often as they come, turns line breaks and runs of spaces into one space, and cuts at 200 characters without splitting one. Nothing left gives null.
- `emailId` is `derivedId` of the account, Message-ID, Date, subject, HTML, text and the hash of each attachment, in one `JSON.stringify`. Nothing that changes on the way, such as `Received`.

- [ ] **Step 1: Write the failing tests** with whole raw emails.
  - Files: a forwarded PDF; a PDF sent as `application/octet-stream` and named `bill`; three photos of an iPhone with `Content-Disposition: inline`; a bare PDF without any text part; a layout with two logos (no files, two layout pictures); a logo that is in the same group but not in the HTML (one file); a HEIC photo that the HTML shows (one file, **Review Focus 1**); a text file named `scan.pdf` and an empty PDF (`unreadable`); a calendar entry, a Word file and an attached `.eml` (ignored).
  - `subjectText`: `Fwd: Re: FW: Your receipt` → `Your receipt`; `Refund: June` stays; `Fwd:` → null; a line break in the middle; 300 emoji; `=?ISO-2022-JP?B?…?=` for `領収書` → `領収書` (**Review Focus 5**).
  - `emailId`: the same with other `Received` and `Authentication-Results` headers; different for another account, another Date, and another byte in an attachment.
- [ ] **Step 2:** Run it. Expected: FAIL, no such module.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): find the receipts in an email`.

---

### Task 5: Pictures

**Files:** Create `inbox/prepare-picture.ts` with its test, `inbox/setup.ts` and `inbox/test-media.ts`. Modify `src/types.ts` (`IMAGES?: ImagesBinding`, `BROWSER?: BrowserRun`, `INBOX_ADDRESS?: string`) and `wrangler.toml` (`[images]` with binding `IMAGES`, `[browser]` with binding `BROWSER`).

**Produces:**

```ts
// setup.ts, in the style of ai/setup.ts
export type InboxBindings = Bindings & Required<Pick<Bindings, 'RECEIPTS' | 'IMAGES' | 'BROWSER'>>
export function inboxIsSetUp(env: Bindings): env is InboxBindings

// prepare-picture.ts
export type PreparedPicture = ArrayBuffer | 'small' | 'unreadable'
export function preparePicture(images: ImagesBinding, bytes: Uint8Array): Promise<PreparedPicture>

// test-media.ts
export function testPicture(
  type: 'jpeg' | 'png' | 'heic',
  size?: { width?: number; height?: number; bytes?: number[] },
): Uint8Array
export function createTestImages(): { images: ImagesBinding; failNext(code: number): void }
export function createTestBrowser(): {
  browser: BrowserRun
  pages: BrowserRunPDFOptions[]
  failNext(status: number): void
}
```

`testPicture` writes its size into the bytes after the signature, and the stand-in reads it from there. `bytes` are the sizes of the JPEG at quality 80, 70 and 60.

- [ ] **Step 1: Write the failing tests.** 299 × 299 is `small`; 300 × 299 and 180 × 1,400 aren't. The JPEG at 80 is used if it has 500 KB or less, otherwise 70, otherwise 60 at any size. It asks for at most 2,000 × 2,000 without enlarging, and a white background. Errors 9402, 9412, 9413, 9516, 9520 and 9523 give `unreadable`, from `info` and from the conversion. Error 9422 and one without a code are thrown.
- [ ] **Step 2:** Run it. Expected: FAIL, no such module.
- [ ] **Step 3: Implement.**

```ts
const MAX_SIDE = 2000
const MIN_SIDE = 300
const TARGET_BYTES = 500 * 1024
const QUALITIES = [80, 70, 60]
const FILE_ERRORS = new Set([9402, 9412, 9413, 9516, 9520, 9523])

const streamOf = (bytes: Uint8Array): ReadableStream<Uint8Array> => new Response(bytes).body!

const isFileError = (error: unknown): boolean =>
  error instanceof Error && FILE_ERRORS.has((error as Error & { code?: number }).code ?? 0)

async function toJpeg(
  images: ImagesBinding,
  bytes: Uint8Array,
  quality: number,
): Promise<ArrayBuffer> {
  const result = await images
    .input(streamOf(bytes))
    .transform({ width: MAX_SIDE, height: MAX_SIDE, fit: 'scale-down' })
    .output({ format: 'image/jpeg', quality, background: '#ffffff' })
  return result.response().arrayBuffer()
}

export async function preparePicture(
  images: ImagesBinding,
  bytes: Uint8Array,
): Promise<PreparedPicture> {
  try {
    const info = await images.info(streamOf(bytes))
    if (!('width' in info)) return 'unreadable'
    if (info.width < MIN_SIDE && info.height < MIN_SIDE) return 'small'
    let jpeg = await toJpeg(images, bytes, QUALITIES[0])
    for (const quality of QUALITIES.slice(1)) {
      if (jpeg.byteLength <= TARGET_BYTES) break
      jpeg = await toJpeg(images, bytes, quality)
    }
    return jpeg
  } catch (error) {
    if (isFileError(error)) return 'unreadable'
    throw error
  }
}
```

- [ ] **Step 4:** Run it. Expected: PASS. Build the Worker.
- [ ] **Step 5:** Commit: `feat(api): prepare emailed pictures`.

---

### Task 6: An email as a PDF

**Files:** Create `inbox/email-page.ts` and `inbox/print-page.ts` with their tests. Modify `lib/scan-usage.ts` (export `take` and `day`).

**Consumes:** `LayoutPicture`, `replaceContentIds`, `createTestBrowser`.

**Produces:**

```ts
export interface EmailText {
  from: string
  date: string
  subject: string
  html: string
  text: string
  layout: LayoutPicture[]
}
export function emailPage(email: EmailText): string | null // null if there is nothing to show
export function printPage(env: InboxBindings, html: string, now: Date): Promise<ArrayBuffer>
```

- [ ] **Step 1: Write the failing tests for the page.** It starts with From, Date and Subject, escaped (`<b>x</b>` in the subject shows as text), and leaves out a line without a value. `cid:` sources become `data:` ones, also when the ID is URL-encoded. An unknown one stays as it is. Pictures over 8 MB in all are left out. `meta`, `base` and `link` tags are gone, because the page's policy doesn't stop a refresh. The policy is the first thing after the character set. An email with only text shows it escaped, with its line breaks. HTML without letters, digits or layout pictures falls back to the text. Null for an empty email, one with only `&nbsp;`, and one with only a style sheet. Japanese and Cyrillic text stays.
- [ ] **Step 2: Write the failing tests for the PDF.** The options are exactly those below. The answer's bytes come back. Status 429 and 500, and a 200 that isn't a PDF, are thrown. The 300th page of a day prints, the 301st throws without a call to the browser, and the next day prints again. A failed one counts, so that repeated tries can't use up the browser hours.
- [ ] **Step 3:** Run both. Expected: FAIL, no such modules.
- [ ] **Step 4: Implement the page.**

```ts
import { Buffer } from 'node:buffer'
import type { LayoutPicture } from './email-content.js'

const MAX_LAYOUT_BYTES = 8 * 1024 * 1024
const POLICY =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
const STYLE = `
  #sent-as { font: 13px/1.5 system-ui, sans-serif; color: #000; border-bottom: 1px solid #999; margin: 0 0 16px; padding: 0 0 12px; }
  #sent-as p { margin: 0; overflow-wrap: anywhere; }
  #plain { font: 13px/1.5 system-ui, sans-serif; white-space: pre-wrap; overflow-wrap: anywhere; }
  img { max-width: 100%; }
  iframe, object, embed, video, audio { display: none; }`

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

function hasText(html: string): boolean {
  const text = html
    .replace(/<(style|script|title)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->|<[^>]*>/gi, ' ')
    .replace(/&(?:nbsp|zwnj|zwj|shy|#\d+|#x[\da-f]+);/gi, ' ')
  return /[\p{L}\p{N}]/u.test(text)
}

function withPictures(html: string, layout: LayoutPicture[]): string {
  const sources = new Map<string, string>()
  let left = MAX_LAYOUT_BYTES
  for (const { contentId, type, bytes } of layout) {
    if (bytes.byteLength > left) continue
    left -= bytes.byteLength
    sources.set(contentId, `data:${type};base64,${Buffer.from(bytes).toString('base64')}`)
  }
  return replaceContentIds(html, (id) => sources.get(id))
}
```

`replaceContentIds(html, sourceOf)` and `mentionedContentIds(html)` share one pattern and one decoder, `/cid:([^"'\s)>]+)/gi` with `decodeURIComponent` that keeps a malformed ID as it is. Both live in `email-content.ts`, so that the two files can't disagree about what belongs to the layout.

- [ ] **Step 5: Implement the PDF.**

```ts
const SCOPE = 'inbox-pdfs'
const PDFS_PER_DAY = 300

export async function printPage(env: InboxBindings, html: string, now: Date): Promise<ArrayBuffer> {
  if (!(await take(env.DB, SCOPE, day(now), PDFS_PER_DAY))) {
    throw new Error('Inbox: today’s PDFs are used up')
  }
  const answer = await env.BROWSER.quickAction('pdf', {
    html,
    setJavaScriptEnabled: false,
    allowRequestPattern: ['/^data:/'],
    cacheTTL: 0,
    gotoOptions: { waitUntil: 'load', timeout: 20_000 },
    pdfOptions: {
      format: 'a4',
      printBackground: true,
      margin: { top: '12mm', right: '12mm', bottom: '12mm', left: '12mm' },
    },
  })
  const pdf = await answer.arrayBuffer()
  if (!answer.ok || detectContentType(new Uint8Array(pdf)) !== 'application/pdf') {
    throw new Error(`Inbox: the browser answered ${answer.status} without a PDF`)
  }
  return pdf
}
```

- [ ] **Step 6:** Run both. Expected: PASS.
- [ ] **Step 7:** Open the page of a made-up email with every kind of link in local Chrome, as before this plan, and check that it makes no request.
- [ ] **Step 8:** Commit: `feat(api): turn an email into a PDF`.

---

### Task 7: The record

**Files:** Create `migrations/0009_inbox_emails.sql`, `inbox/inbox-record.ts` with its test. Modify `src/worker.ts` (the daily job) and `worker.test.ts`.

**Produces:**

```ts
export type Turn = 'start' | 'done' | 'busy' | 'over_limit' | 'over_limit_told'
export function startEmail(
  db: D1Database,
  email: { id: string; userId: string },
  now: Date,
): Promise<Turn>
export function finishEmail(db: D1Database, id: string, now: Date): D1PreparedStatement
export function giveUpEmail(db: D1Database, id: string, fileIds: string[], now: Date): Promise<void>
export function eraseOldEmails(db: D1Database, now: Date): Promise<void>
```

- [ ] **Step 1: Write the failing tests.**
  - A new email starts. The same one is `busy` for 10 minutes, then starts again, which is what happens after the Worker was stopped (**Review Focus 4**). After `finishEmail` it's `done`, also a day later. After `giveUpEmail` it starts at once.
  - The 50th in 24 hours starts, the 51st is `over_limit`, the 52nd `over_limit_told`. A second try of one of the 50 still starts. Another person isn't affected. When the oldest is 24 hours old, a new one starts.
  - `giveUpEmail` marks the given files as removed. If the email is done, it changes nothing (**Review Focus 3**). It never touches the file of another person.
  - `eraseOldEmails` erases rows older than 30 days and keeps the others. The daily job runs it, and its failure doesn't stop the other clean-ups.
- [ ] **Step 2:** Run it. Expected: FAIL, no such module.
- [ ] **Step 3: Implement.**

```sql
CREATE TABLE IF NOT EXISTS inbox_emails (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  started_at TEXT,
  done_at TEXT,
  over_limit INTEGER NOT NULL DEFAULT 0 CHECK(over_limit IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_inbox_emails_user ON inbox_emails(user_id, received_at);
CREATE INDEX IF NOT EXISTS idx_inbox_emails_received ON inbox_emails(received_at);
```

```ts
// Starting: one statement, so that two copies can't both start.
;`INSERT INTO inbox_emails (id, user_id, received_at, started_at)
 SELECT ?, ?, ?, ?
 WHERE (SELECT COUNT(*) FROM inbox_emails
        WHERE user_id = ? AND over_limit = 0 AND received_at > ? AND id <> ?) < ?
 ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at
   WHERE inbox_emails.done_at IS NULL
     AND (inbox_emails.started_at IS NULL OR inbox_emails.started_at < ?)
 RETURNING id`
// If it didn't start and has no row, it's over the limit. One row a day means one reply a day.
`INSERT INTO inbox_emails (id, user_id, received_at, done_at, over_limit)
 SELECT ?, ?, ?, ?, 1
 WHERE NOT EXISTS (SELECT 1 FROM inbox_emails
                   WHERE user_id = ? AND over_limit = 1 AND received_at > ?)
 ON CONFLICT(id) DO NOTHING
 RETURNING id`
// Giving up, both in one batch, and only while the email isn't done.
`UPDATE receipt_files SET deleted_at = ?
 WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
   AND user_id = (SELECT user_id FROM inbox_emails WHERE id = ? AND done_at IS NULL)``UPDATE inbox_emails SET started_at = NULL WHERE id = ? AND done_at IS NULL`
```

- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): remember which emails are done`.

---

### Task 8: Saving

**Files:** Create `inbox/find-receipts.ts` and `inbox/save-email.ts` with their tests. Modify `packages/ledger/src/receipts.ts` with its test.

**Produces:**

```ts
// ledger: the only place that knows what a new receipt looks like
export function newReceiptRow(input: NewReceipt, now: string): ReceiptRow
// NewReceipt['details'] also takes `description`

// find-receipts.ts
export type Problem = 'too_many' | 'too_large' | 'unreadable' | 'storage_full'
export interface NotSaved {
  name: string
  problem: Problem
}
export interface FoundReceipt {
  id: string
  name: string
  bytes: ArrayBuffer
  contentType: ReceiptContentType
}
export interface Found {
  receipts: FoundReceipt[]
  notSaved: NotSaved[]
}
export function findReceipts(
  env: InboxBindings,
  email: Email,
  id: string,
  now: Date,
): Promise<Found>

// save-email.ts
export interface InboxEmail {
  id: string
  userId: string
  email: Email
}
export interface Saved {
  saved: number
  notSaved: NotSaved[]
}
export function saveEmail(env: InboxBindings, email: InboxEmail, now: Date): Promise<Saved>
```

**How it works:**

- `findReceipts` prepares everything and stores nothing. It goes through the files in order. The ID of each is `derivedId` of the email's ID and the hash of the original bytes, so the same file twice counts once. A small picture is skipped. After 20 receipts, the rest are `too_many` without being prepared. A PDF over 5 MB is `too_large`.
- Only if that gives no receipt and no problem, the email itself is printed, with the name `The email itself` and an ID from the email's ID and `email`. If its PDF is over 5 MB, it's `too_large`. If there's nothing to print, the result is empty.
- `saveEmail` stores each with `storeReceiptFile(…, { replace: true })`. `storage_full` is a problem of that file, and the next one is still tried, because it may be smaller. Any other refusal is thrown.
- The receipts and `finishEmail` go into one `db.batch` with `appendToLog`. The entry's ID is `derivedId` of `inbox-entry:` and the receipt's ID.
- Any error calls `giveUpEmail` with the IDs of all receipts and is thrown again. If giving up fails too, only its error name is logged, and the first error is the one thrown.
- `storeReceiptFile` says that two calls for one ID must not overlap. So nothing is stored if more than 8 minutes have passed since `now`, while another try can only start after 10.

- [ ] **Step 1: Write the failing ledger test:** `createReceipt` stores exactly the row that `newReceiptRow` gives, with and without details, and logs the same.
- [ ] **Step 2:** Run it from `packages/ledger`. Expected: FAIL, no such export. Implement it, use it in `createReceipt`, and run the tests of the ledger, the app and the Worker's `ai` folder. Expected: PASS. Commit: `refactor(ledger): make new receipts in one place`.
- [ ] **Step 3: Write the failing tests for finding.** One PDF; three photos; a photo and a Word file; a photo and the logo of a signature (one receipt); only the logo of a signature (the email as a PDF, **Review Focus 2**); the same PDF twice; 21 photos (20 and one `too_many`); a PDF of 5 MB and one of a byte more; only an unreadable file (reported, and the email isn't printed); only text; nothing at all; a printed email over 5 MB; an error of Images and of the browser is thrown.
- [ ] **Step 4: Write the failing tests for saving,** with the real migrations, `storeReceiptFile` and `appendToLog`.
  - A device that syncs has the receipts in the tray, with the subject as the description and `scan_status` `none`. A connected AI's copy lists them.
  - Storage with room for two of three: two are saved, one is `storage_full`, and a smaller fourth is saved.
  - R2 fails on the second file, then on nothing: the first try throws and marks the first file as removed, the second saves both, none twice, and none is marked.
  - The batch fails: the same.
  - The batch works but reports an error: the receipts stay, the files aren't marked, and a new try is `done` (**Review Focus 3**).
  - Giving up fails as well: the first error is the one thrown.
  - 9 minutes after the start: nothing is stored.
- [ ] **Step 5:** Run them. Expected: FAIL, no such modules.
- [ ] **Step 6:** Implement both files.
- [ ] **Step 7:** Run them. Expected: PASS.
- [ ] **Step 8:** Commit: `feat(api): save emailed receipts`.

---

### Task 9: Replies

**Files:** Create `inbox/reply.ts` with its test.

**Produces:**

```ts
export interface Reply {
  subject: string
  html: string
}
export function replyFor(emailSubject: string | null, result: Saved | 'over_limit'): Reply | null
export function isAutomatic(headers: Header[], envelopeSender: string): boolean
export function sendReply(env: Bindings, to: string, reply: Reply): Promise<void> // never throws
```

**Texts,** with `About “Your order”` as the first line if there is a subject:

| When                 | Subject                     | Text                                                                                                                     |
| -------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Nothing found        | No receipt found            | We found no PDF, picture or text in this email, so nothing was saved.                                                    |
| None saved           | Your receipts weren’t saved | These weren’t saved: and the list                                                                                        |
| Some saved           | Some receipts weren’t saved | 2 are in Receipts to review. These weren’t saved: and the list                                                           |
| Over the daily limit | Your receipts weren’t saved | You can send 50 emails in 24 hours. This one and any others until tomorrow aren’t saved, so please send them again then. |

| Problem        | In the list, after the name                            |
| -------------- | ------------------------------------------------------ |
| `too_large`    | is larger than 5 MB                                    |
| `unreadable`   | can’t be read. Use a PDF, JPEG, PNG, WebP or HEIC file |
| `too_many`     | is more than the 20 receipts one email can have        |
| `storage_full` | doesn’t fit, because your receipt storage is full      |

- [ ] **Step 1: Write the failing tests.** Each row of both tables. Null if all were saved. `<img src=x>.pdf` and a subject with HTML are escaped. Automatic: `Auto-Submitted: auto-replied`, `Precedence: bulk`, `junk`, `list` and `auto_reply`, and an empty envelope sender. Not automatic: `Auto-Submitted: no` and none of these headers. `sendReply` sends from `EMAIL_FROM`. If Resend fails or isn't set up, it logs the error's name without the address and doesn't throw.
- [ ] **Step 2:** Run it. Expected: FAIL, no such module.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): say what an email didn't save`.

---

### Task 10: The handler

**Files:** Create `inbox/receive-email.ts` with its test. Modify `src/worker.ts` (`email`).

**Produces:** `receiveEmail(message: ForwardableEmailMessage, env: Bindings, now: Date): Promise<void>`

- [ ] **Step 1: Write the failing tests** through `worker.email` with raw emails.
  - **The whole way:** a forwarded PDF, then `GET /sync/pull` as that person. The receipt is in the tray of a device, its file opens through the API, and the AI's `list_receipts` shows it.
  - **Dropped without a trace:** not proven, no account, and an account's address in the name only. No row, no file, no reply, and the log has only `not_proven` or `no_account`. A body that would break the parser isn't read.
  - **Twice:** the same email again adds nothing and sends no second reply. Two at the same moment: one works, the other throws. The Worker stopped after storing the files, then 11 minutes later the same email: each receipt once, and no file is marked as removed (**Review Focus 4**).
  - **Refused for now:** R2, the database, Images and the browser failing each make it throw, send no reply, and leave an email that a new try finishes.
  - **Replies:** nothing found, one of two saved, and the 51st email send one each. The 52nd, an automatic email, and one where all was saved send none. A failing Resend doesn't throw, and the receipts stay.
  - **Not set up:** without `IMAGES`, `BROWSER` or `RECEIPTS`, the email is rejected for good and nothing is read.
- [ ] **Step 2:** Run it. Expected: FAIL, no `email` on the Worker.
- [ ] **Step 3: Implement.**

```ts
export async function receiveEmail(
  message: ForwardableEmailMessage,
  env: Bindings,
  now: Date,
): Promise<void> {
  if (!inboxIsSetUp(env)) {
    message.setReject('This address does not receive email')
    return
  }
  const raw = new Uint8Array(await new Response(message.raw).arrayBuffer())
  const { headers } = await PostalMime.parse(headerBlock(raw))
  const address = provenSender(headers)
  const userId = address && (await findAccount(env.DB, address))
  if (!address || !userId) {
    console.log('Inbox: email dropped', { reason: address ? 'no_account' : 'not_proven' })
    return
  }

  const email = await PostalMime.parse(raw)
  const id = await emailId(userId, email)
  const turn = await startEmail(env.DB, { id, userId }, now)
  if (turn === 'done' || turn === 'over_limit_told') return
  if (turn === 'busy') throw new Error('Inbox: this email is being worked on')

  const result = turn === 'over_limit' ? turn : await saveEmail(env, { id, userId, email }, now)
  const reply = replyFor(subjectText(email.subject), result)
  if (reply && !isAutomatic(headers, message.from)) await sendReply(env, address, reply)
}
```

- [ ] **Step 4:** Run it, then every test of the Worker. Expected: PASS.
- [ ] **Step 5: Try it locally.** Start `wrangler dev` with an empty local database and an invented account, and send made-up emails to `/cdn-cgi/local/email`, each with a `Message-ID` and Cloudflare's result as its first header: a PDF, photos, only text, and the same one twice. Open the app and see them in the tray.
- [ ] **Step 6:** Commit: `feat(api): receive receipts by email`.

---

### Task 11: In the app

**Files:** Create `CopyableAddress.tsx` and `InboxHint.tsx`. Modify `packages/shared/src/constants/receipts.ts`, `workers/api/src/routes/receipts.ts` with its test, `AiConnectionCard.tsx`, `ReceiptSettingsCard.tsx`, `views/Receipts.tsx`, `hooks/useReceiptCapture.test.tsx`.

**Produces:**

```ts
interface ReceiptsConfig {
  // …
  inboxAddress?: string | null // missing in the config that a device saved before this
}
export function CopyableAddress(props: { address: string }): ReactNode
export function InboxLine(props: { address: string }): ReactNode // the tray
export function InboxSettings(props: { address: string }): ReactNode // Settings
```

**Texts,** where `a@example.com` is `getStoredUserEmail()`, or `the address you sign in with` if the device doesn't know it:

- **Tray,** under the title: `Or email them to receipts@pancakemaker.com from a@example.com.` The address is a `mailto:` link.
- **Settings:** `Email receipts from a@example.com to this address. They wait in Receipts to review.`, the address with **Copy**, then `If your address is on your own domain, the domain needs a DMARC record. Without one, your emails are dropped without an answer.`

- [ ] **Step 1: Write the failing tests.** Server: the config has `INBOX_ADDRESS`, or null if it isn't set or empty. App: both texts with the address, with and without a known email; neither if the address is null or missing; the link opens `mailto:`; **Copy** copies it. The tray shows the subject of an emailed receipt, the vendor instead once it's known, and `New receipt` with neither. The review form starts with the subject as the description.
- [ ] **Step 2:** Run them. Expected: FAIL for the new texts and the title.
- [ ] **Step 3:** Move `Address` out of `AiConnectionCard` unchanged as `CopyableAddress`. Its own tests must still pass. Then implement the rest. The title is `[row.vendor ?? row.description, total, row.receipt_date]`.
- [ ] **Step 4:** Run every test, build, check with Prettier. Expected: all pass.
- [ ] **Step 5:** Look at both in a browser at 375 px and on a desktop, with a long address and a subject of 200 characters.
- [ ] **Step 6:** Commit: `feat(web): show where to email receipts`.
- [ ] **Step 7:** One fresh review of the whole branch, then fix what it finds. Push and open a PR after the owner's OK.

---

### Task 12: Turning it on

Each numbered step needs the owner's OK at that time. Nothing shows in the app yet.

1. **Release** with `INBOX_ADDRESS` not set. If the deploy is refused because its token may not use Images or Browser Run, nothing changed on the live site. The owner adds the permission and it runs again. Check `/health`, a sync and the Worker's errors.
2. **Email for the domain.** Turn on Email Routing for `pancakemaker.com`, which adds MX, SPF and DKIM records. Compare all DNS records before and after: `send.`, `resend._domainkey.` and `_dmarc.` must be the same. Then request one sign-in email and check that it arrives in the inbox, not in spam.
3. **Two rules:** `receipts@` and `receipt@` go to the Worker `pancakemaker-api`. No rule for other addresses.
4. **Real emails** from the owner's phone and computer, checking the tray and the log after each:

| The owner sends                                             | Expected                                 |
| ----------------------------------------------------------- | ---------------------------------------- |
| A forwarded receipt with a PDF                              | The PDF                                  |
| A forwarded receipt without one                             | The email as a PDF that can be read      |
| Photos app → Share → Mail, with the phone's usual signature | The photo, the right way up              |
| Files app → Share → Mail                                    | The file                                 |
| One email to both addresses                                 | One receipt, after a while without error |
| A photo dragged into the text in Mail on a Mac              | The photo                                |
| A screenshot pasted into the text in Gmail, next to a PDF   | Both                                     |
| One from an address on a subdomain, if there is one         | The receipt                              |
| One with a From address on another domain than the sender's | Nothing                                  |
| One from an address without an account                      | Nothing, `no_account` in the log         |

Also check with the first email what Cloudflare's result header looks like. The sender check needs a DMARC result that names the domain of the From address. If the real header has none, every email is dropped as `not_proven`, and the check has to change before going on.

To stop it at any time, switch off the two rules.

**So far (2026-12-24):** steps 1 to 3 are done, and the DNS records that existed before are the same. A receipt without a file, forwarded from Gmail, was in the tray as a readable PDF after 17 seconds. So Cloudflare's real result header names the domain, as the sender check needs. The other real emails, such as photos and files from a phone, were skipped before the release by the owner's decision. They are covered by tests and by the trial in Task 1, but not by a real email.

---

### Task 13: Showing it

**Branch:** `feat/show-inbox` from `main`.

**Files:** Modify `wrangler.toml` (`INBOX_ADDRESS = "receipts@pancakemaker.com"`), `README.md` (the receipts line, and that self-hosted copies don't have it), `apps/web/public/ai-guide.md` (how to email a receipt, who can send, what happens without a DMARC record, the limits), `CHANGELOG.md` with the release.

- [x] **Step 1:** Make the changes and check every sentence in the guide against the app.
- [ ] **Step 2:** Commit: `feat: open the receipt inbox`. Push, PR and release after the owner's OK.
- [ ] **Step 3:** On the live site, check the tray line and the Settings card on a phone and a desktop, and send one email from the link in the tray.
- [ ] **Step 4:** After a week, look at the number of pictures, browser hours and errors in Cloudflare.
