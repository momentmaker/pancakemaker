import { useState, type ReactNode } from 'react'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localDateString } from '@pancakemaker/ledger/month'
import { createReceipt } from '@pancakemaker/ledger/receipts'
import { AppStateContext, type AppState } from '../hooks/useAppState.js'
import { ReceiptsContext, type ReceiptsContextValue } from '../hooks/useReceipts.js'
import { yearToClose } from '../lib/closing-year.js'
import { getMadePack } from '../lib/made-packs.js'
import type { FinishedTaxPack, TaxPackQuestion, TaxPackRun } from '../lib/tax-pack/make-tax-pack.js'
import { testExpense, testPack, testReceipt } from '../lib/tax-pack/test-pack.js'
import { storeToken, storeUserEmail } from '../sync/api-client.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'

const exportData = vi.fn().mockResolvedValue(undefined)
const downloadFile = vi.fn()
vi.mock('../lib/export', async (original) => ({
  ...(await original<object>()),
  exportData: (...args: unknown[]) => exportData(...args),
  downloadFile: (...args: unknown[]) => downloadFile(...args),
}))

let runs: TaxPackRun[]
vi.mock('../lib/tax-pack/make-tax-pack', () => ({
  makeTaxPack: async (run: TaxPackRun) => {
    runs.push(run)
  },
}))

const { ExportCard } = await import('./ExportCard.js')

const press = (name: string | RegExp): void => {
  fireEvent.click(screen.getByRole('button', { name }))
}

function start(receipts?: Partial<ReceiptsContextValue> | null) {
  const rendered = renderWithProviders(
    receipts === undefined ? (
      <ExportCard />
    ) : (
      <ReceiptsContext.Provider value={receipts as ReceiptsContextValue | null}>
        <ExportCard />
      </ReceiptsContext.Provider>
    ),
  )
  press('Tax Pack')
  return { ...rendered, run: runs[0] }
}

function finishedPack(change: Partial<FinishedTaxPack> = {}): FinishedTaxPack {
  return {
    contents: testPack([
      testExpense({ receipts: [testReceipt('r1'), testReceipt('r2')] }),
      testExpense(),
    ]),
    expenses: [testExpense()],
    file: { size: 48 * 1024 * 1024 } as Blob,
    unsynced: false,
    noFileAccess: null,
    ...change,
  }
}

const showReady = (run: TaxPackRun, change: Partial<FinishedTaxPack> = {}): void =>
  act(() => run.show({ name: 'ready', pack: finishedPack(change) }))

beforeEach(async () => {
  exportData.mockClear()
  downloadFile.mockClear()
  runs = []
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('ExportCard', () => {
  it('exports everything when no dates are set', async () => {
    renderWithProviders(<ExportCard />)
    await act(async () => press('Download CSV'))
    expect(exportData.mock.calls[0].slice(2)).toEqual(['csv', {}])
  })

  it('fills in last year from its shortcut', async () => {
    renderWithProviders(<ExportCard />)
    press('Last year')
    await act(async () => press('Download CSV'))
    const lastYear = new Date().getFullYear() - 1
    expect(exportData.mock.calls[0].slice(2)).toEqual([
      'csv',
      { from: `${lastYear}-01-01`, to: `${lastYear}-12-31` },
    ])
  })

  it('uses dates typed into the range', async () => {
    renderWithProviders(<ExportCard />)
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-04-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-06-30' } })
    await act(async () => press('Download JSON'))
    expect(exportData.mock.calls[0].slice(2)).toEqual([
      'json',
      { from: '2026-04-01', to: '2026-06-30' },
    ])
  })
})

describe('Tax Pack', () => {
  it('is made for the chosen dates in the home currency', () => {
    // #given
    renderWithProviders(<ExportCard />)
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-04-01' } })

    // #when
    press('Tax Pack')

    // #then
    expect(runs[0]).toMatchObject({
      range: { from: '2026-04-01' },
      homeCurrency: 'USD',
      userId: getTestDb().state.userId,
    })
  })

  it('shows how far it is', () => {
    // #given
    const { run } = start()

    // #when
    act(() => run.show({ name: 'files', done: 60, total: 198 }))

    // #then
    expect(screen.getByText('Getting receipts: 60 of 198')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '60')
  })

  it('stops on Cancel', () => {
    // #given
    const { run } = start()
    act(() => run.show({ name: 'files', done: 60, total: 198 }))

    // #when
    press('Cancel')

    // #then
    expect(run.signal.aborted).toBe(true)
    expect(screen.queryByText(/Getting receipts/)).not.toBeInTheDocument()
  })

  it('ends the run on Cancel at a question, which lets go of the files so far', async () => {
    // #given
    const { run } = start()
    let asked!: Promise<string>
    act(() => {
      asked = run.ask({ name: 'missing-files', missing: 3, total: 198 })
    })

    // #when
    press('Cancel')

    // #then
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' })
  })

  it.each(['Cancel', 'Try again'])('keeps the person’s place after %s', (name) => {
    // #given
    const { run } = start()
    act(() => void run.ask({ name: 'no-rates' }).catch(() => undefined))
    screen.getByRole('button', { name }).focus()

    // #when
    press(name)
    if (name !== 'Cancel') act(() => run.show({ name: 'working', message: 'Working…' }))

    // #then
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    expect(document.activeElement).toContainElement(screen.getByRole('status'))
    expect(document.body).not.toHaveFocus()
  })

  it('leads to what is left to do for the year', () => {
    start()
    const year = yearToClose(localDateString())
    const link = screen.getByRole('link', { name: `See what is left to do for ${year} →` })
    expect(link.getAttribute('href')).toBe(`/year/${year}/close`)
  })

  it('remembers the pack of a year once it is saved, not before', () => {
    // #given
    const { userId } = getTestDb().state
    showReady(start().run)
    expect(getMadePack(userId, '2026')).toBeNull()

    // #when
    press('Save')

    // #then
    expect(Object.keys(getMadePack(userId, '2026')!.expenses)).toHaveLength(1)
  })

  it('says what is in the finished pack and saves it under its name', () => {
    // #given
    const { run } = start()
    const pack = finishedPack()

    // #when
    act(() => run.show({ name: 'ready', pack }))
    press('Save')

    // #then
    expect(
      screen.getByText('2 expenses, 2 receipts, 1 without a receipt, 48 MB'),
    ).toBeInTheDocument()
    expect(downloadFile).toHaveBeenCalledWith(
      pack.file,
      'pancakemaker-tax-2026.zip',
      'application/zip',
    )
  })

  it('counts the files and rates that are missing', () => {
    // #given
    const { run } = start()

    // #when
    showReady(run, {
      contents: testPack(
        [testExpense({ currency: 'TWD', receipts: [testReceipt('r1'), testReceipt('r2')] })],
        { missingFiles: new Set(['r1']) },
      ),
    })

    // #then
    expect(
      screen.getByText('1 expense, 1 receipt, 1 receipt not included, 1 not converted, 48 MB'),
    ).toBeInTheDocument()
  })

  it.each<[TaxPackQuestion, RegExp, string, 'retry' | 'continue']>([
    [{ name: 'no-rates' }, /exchange rates/, 'Try again', 'retry'],
    [{ name: 'no-rates' }, /exchange rates/, 'Continue without rates', 'continue'],
    [{ name: 'missing-files', missing: 3, total: 198 }, /3 of 198 receipts/, 'Try again', 'retry'],
    [
      { name: 'missing-files', missing: 3, total: 198 },
      /3 of 198 receipts/,
      'Continue without them',
      'continue',
    ],
    [{ name: 'large', bytes: 320 * 1024 * 1024 }, /320 MB/, 'Continue', 'continue'],
  ])('asks about %o and passes on the answer', async (question, text, button, answer) => {
    // #given
    const { run } = start()
    let asked!: Promise<string>
    act(() => {
      asked = run.ask(question)
    })
    expect(screen.getByText(text)).toBeInTheDocument()

    // #when
    press(button)

    // #then
    expect(await asked).toBe(answer)
  })

  it.each([
    ['empty', /No Business expenses/],
    ['failed', /Couldn’t make the Tax Pack/],
  ] as const)('says so when it ends %s', (name, text) => {
    // #given
    const { run } = start()

    // #when
    act(() => run.show({ name }))

    // #then
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  it.each([
    [{ unsynced: true }, /changes from your other devices may be missing/],
    [{ noFileAccess: 'signed-out' as const }, /Sign in/],
    [{ noFileAccess: 'not-set-up' as const }, /server doesn’t store receipts/],
  ])('says why something may be missing: %o', (change, text) => {
    // #given
    const { run } = start()

    // #when
    showReady(run, change)

    // #then
    expect(screen.getByText(text)).toBeInTheDocument()
  })

  it('links to the receipts that aren’t on an expense yet', async () => {
    // #given
    const { db, state } = getTestDb()
    await createReceipt(db, state.userId, {
      id: 'r1',
      expenseKey: null,
      contentType: 'image/jpeg',
      byteSize: 10,
    })
    const { run } = start({ signedIn: true, waiting: [] })

    // #when
    showReady(run)

    // #then
    expect(
      await screen.findByRole('link', { name: '1 receipt isn’t on an expense yet' }),
    ).toHaveAttribute('href', '/receipts')
  })

  it.each([
    ['other dates', () => press('Last year')],
    [
      'another first day',
      () => fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-04-01' } }),
    ],
  ])('takes the finished pack away for %s', (_name, change) => {
    // #given
    const { run } = start()
    showReady(run)

    // #when
    change()

    // #then
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  it('stops the first pack when another one is started', () => {
    // #given
    const { run } = start()

    // #when
    press('Tax Pack')

    // #then
    expect(runs.map(({ signal }) => signal.aborted)).toEqual([true, false])
    expect(run).toBe(runs[0])
  })

  it('stops when the person leaves', () => {
    // #given
    const { run, unmount } = start()

    // #when
    unmount()

    // #then
    expect(run.signal.aborted).toBe(true)
  })

  it.each([{ userId: 'another-person' }, { baseCurrency: 'EUR' }])(
    'stops when the person or their home currency changes to %o',
    (change) => {
      // #given
      let setState!: (state: AppState) => void
      function Changing(): ReactNode {
        const [state, set] = useState(getTestDb().state)
        setState = set
        return (
          <AppStateContext.Provider value={state}>
            <ExportCard />
          </AppStateContext.Provider>
        )
      }
      renderWithProviders(<Changing />)
      press('Tax Pack')

      // #when
      act(() => setState({ ...getTestDb().state, ...change }))

      // #then
      expect(runs[0].signal.aborted).toBe(true)
    },
  )

  it('has nothing to sync on a device that never signed in', async () => {
    expect(await start().run.sync()).toBe(true)
  })

  it('knows that changes may be missing when signed out', async () => {
    // #given
    storeUserEmail('a@example.com')

    // #then
    expect(await start().run.sync()).toBe(false)
  })

  it('knows that changes may be missing when a sync fails', async () => {
    // #given
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))
    storeToken('test-token')
    const { run } = start()

    // #then
    let isSynced: boolean | undefined
    await act(async () => {
      isSynced = await run.sync()
    })
    expect(isSynced).toBe(false)
  })

  it.each([
    { access: 'signed-out', when: 'signed out', token: null, receipts: {}, answer: 404 },
    { access: 'ok', when: 'receipts are set up', receipts: { signedIn: true, waiting: [] } },
    { access: 'not-set-up', when: 'the server is too old', receipts: null, answer: 404 },
    { access: 'not-set-up', when: 'the server has no storage', receipts: null, stores: false },
    { access: 'ok', when: 'the settings weren’t loaded yet', receipts: null, stores: true },
    { access: 'ok', when: 'the server couldn’t be asked', receipts: null, answer: 500 },
  ])(
    'has file access “$access” when $when',
    async ({ access, token, receipts, answer, stores }) => {
      // #given
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        async () =>
          new Response(JSON.stringify({ receipts: stores }), {
            status: answer ?? (stores === undefined ? 500 : 200),
          }),
      )
      if (token !== null) storeToken('test-token')

      // #then
      expect(await start(receipts).run.fileAccess()).toBe(access)
    },
  )

  it('is focused when the command palette opens it', async () => {
    // #given
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll

    // #when
    renderWithProviders(<ExportCard />, '/settings#tax-pack')

    // #then
    await waitFor(() => expect(screen.getByRole('button', { name: 'Tax Pack' })).toHaveFocus())
    expect(scroll).toHaveBeenCalledOnce()
  })
})
