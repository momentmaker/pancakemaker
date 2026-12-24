import { beforeEach, describe, expect, it } from 'vitest'
import { createTestD1 } from '../test-d1.js'
import type { Bindings } from '../types.js'
import { printPage } from './print-page.js'
import type { InboxBindings } from './setup.js'
import { createTestBrowser, type TestBrowser } from './test-media.js'

const NOW = new Date('2026-12-24T10:00:00Z')
const TOMORROW = new Date('2026-12-25T00:00:00Z')
const PAGE = '<p>Total 5.00</p>'

describe('printPage', () => {
  let env: InboxBindings
  let browser: TestBrowser

  beforeEach(() => {
    browser = createTestBrowser()
    env = { DB: createTestD1().db, BROWSER: browser.browser } as Bindings as InboxBindings
  })

  const printTimes = async (times: number): Promise<void> => {
    for (let i = 0; i < times; i++) await printPage(env, `user-${i}`, PAGE, NOW)
  }

  it('gives the PDF of the page', async () => {
    const pdf = await printPage(env, 'user-1', PAGE, NOW)

    expect(new TextDecoder().decode(pdf)).toBe(`%PDF-1.7\n${PAGE}`)
  })

  it('lets the browser load nothing and run nothing', async () => {
    await printPage(env, 'user-1', PAGE, NOW)

    expect(browser.prints).toEqual([
      {
        html: PAGE,
        setJavaScriptEnabled: false,
        allowRequestPattern: ['/^data:/'],
        cacheTTL: 0,
        gotoOptions: { waitUntil: 'load', timeout: 20_000 },
        pdfOptions: {
          format: 'a4',
          printBackground: true,
          margin: { top: '12mm', right: '12mm', bottom: '12mm', left: '12mm' },
        },
      },
    ])
  })

  it.each([
    [429, undefined],
    [500, undefined],
    [200, '<html>Error</html>'],
    [500, '%PDF-1.7'],
  ])('leaves it to another try after status %i with %s', async (status, body) => {
    browser.failNext(status, body)

    await expect(printPage(env, 'user-1', PAGE, NOW)).rejects.toThrow(
      `the browser answered ${status} without a PDF`,
    )
  })

  it('stops after 50 pages a day for one person, and goes on for others', async () => {
    for (let i = 0; i < 50; i++) await printPage(env, 'user-1', PAGE, NOW)

    await expect(printPage(env, 'user-1', PAGE, NOW)).rejects.toThrow('today’s PDFs are used up')
    await expect(printPage(env, 'user-2', PAGE, NOW)).resolves.toBeInstanceOf(ArrayBuffer)
  })

  it('stops after 300 pages a day, without asking the browser', async () => {
    await printTimes(300)

    await expect(printPage(env, 'user-1', PAGE, NOW)).rejects.toThrow('today’s PDFs are used up')
    expect(browser.prints).toHaveLength(300)
  })

  it('prints again the next day', async () => {
    await printTimes(300)

    await expect(printPage(env, 'user-1', PAGE, TOMORROW)).resolves.toBeInstanceOf(ArrayBuffer)
  })

  it('counts a page that failed, so that new tries can’t use up the browser', async () => {
    browser.failNext(500)
    await printPage(env, 'user-1', PAGE, NOW).catch(() => null)
    await printTimes(299)

    await expect(printPage(env, 'user-1', PAGE, NOW)).rejects.toThrow('today’s PDFs are used up')
  })
})
