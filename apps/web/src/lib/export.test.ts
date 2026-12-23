import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createUser,
  createRoute,
  createCategory,
  createPanel,
  createExpense,
  getExportRows,
  type ExportRow,
} from '@pancakemaker/ledger/queries'
import type { Database } from '@pancakemaker/ledger/interface'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { formatCSV, formatJSON, exportData, formatTaxEnvelope } from './export'
import { applyCsvMapping, mappingForPancakemakerCsv, parseImportCsv } from './expense-import'

const rows: ExportRow[] = [
  {
    date: '2026-01-15',
    amount: 1500,
    currency: 'USD',
    category: 'Health',
    panel: 'January 2026',
    route_type: 'personal',
    description: 'Gym membership',
    tags: '',
  },
  {
    date: '2026-01-14',
    amount: 2300,
    currency: 'EUR',
    category: 'Meals',
    panel: 'January 2026',
    route_type: 'personal',
    description: '',
    tags: '+japan-trip',
  },
]

describe('formatCSV', () => {
  it('produces header row and data rows', () => {
    const csv = formatCSV(rows)
    const lines = csv.split('\n')
    expect(lines[0]).toBe('Date,Amount,Currency,Category,Panel,Type,Description,Tags')
    expect(lines[1]).toBe('2026-01-15,15.00,USD,Health,January 2026,personal,Gym membership,')
    expect(lines[2]).toBe('2026-01-14,23.00,EUR,Meals,January 2026,personal,,+japan-trip')
  })

  it('converts amounts from cents to decimal', () => {
    const csv = formatCSV([{ ...rows[0], amount: 99 }])
    expect(csv.split('\n')[1]).toContain('0.99')
  })

  it('escapes fields containing commas', () => {
    const csv = formatCSV([{ ...rows[0], description: 'food, drink' }])
    expect(csv.split('\n')[1]).toContain('"food, drink"')
  })

  it('escapes fields containing quotes', () => {
    const csv = formatCSV([{ ...rows[0], description: 'the "best" gym' }])
    expect(csv.split('\n')[1]).toContain('"the ""best"" gym"')
  })

  it('keeps formula-like descriptions in a text cell and recovers the description on CSV import', () => {
    const description = '=1+2; memo\rnext line'
    const output = formatCSV([{ ...rows[0], description }])
    const csv = parseImportCsv(output)
    const mapping = mappingForPancakemakerCsv(csv)
    expect(mapping).not.toBeNull()
    expect(csv.records[0][6]).toBe(`\t${description}`)
    expect(applyCsvMapping(csv, mapping!).transactions[0].description).toBe(description)
  })

  it('keeps formula-like categories and panels in text cells', () => {
    const csv = formatCSV([{ ...rows[0], category: '=1+2', panel: '@Daily' }])
    expect(csv.split('\n')[1]).toBe(
      '2026-01-15,15.00,USD,"\t=1+2","\t@Daily",personal,Gym membership,',
    )
  })

  it('returns only header for empty rows', () => {
    const csv = formatCSV([])
    expect(csv).toBe('Date,Amount,Currency,Category,Panel,Type,Description,Tags')
  })
})

describe('formatTaxEnvelope', () => {
  const business = (category: string, amount: number, date: string): ExportRow => ({
    date,
    amount,
    currency: 'USD',
    category,
    panel: 'Daily',
    route_type: 'business',
    description: category.toLowerCase(),
    tags: '',
  })
  const envelopeRows: ExportRow[] = [
    business('Software', 2000, '2026-02-01'),
    business('Software', 3000, '2026-03-01'),
    business('Travel', 50000, '2026-03-05'),
    { ...rows[0], description: 'phone bill', tags: '+deductible' },
    { ...rows[0], description: 'gym' },
  ]

  it('names the period at the top', () => {
    const csv = formatTaxEnvelope(envelopeRows, { from: '2026-01-01', to: '2026-03-31' })
    expect(csv.split('\n')[0]).toBe('pancakemaker tax envelope,2026-01-01,2026-03-31')
  })

  it('totals each category, largest first', () => {
    const lines = formatTaxEnvelope(envelopeRows, {}).split('\n')
    const start = lines.indexOf('Category,Expenses,Total,Currency')
    expect(lines.slice(start + 1, start + 4)).toEqual([
      'Travel,1,500.00,USD',
      'Software,2,50.00,USD',
      'Health,1,15.00,USD',
    ])
  })

  it('keeps business expenses and personal ones tagged +deductible, nothing else', () => {
    const lines = formatTaxEnvelope(envelopeRows, {}).split('\n')
    const items = lines.slice(
      lines.indexOf('Date,Amount,Currency,Category,Panel,Source,Description,Tags') + 1,
    )
    expect(items.map((l) => l.split(',')[6])).toEqual([
      'travel',
      'software',
      'software',
      'phone bill',
    ])
  })

  it('marks why a personal expense was included', () => {
    const csv = formatTaxEnvelope(envelopeRows, {})
    expect(csv).toContain('Personal +deductible,phone bill')
  })

  it('keeps formula-like categories and panels in text cells, in the summary too', () => {
    const csv = formatTaxEnvelope(
      [{ ...business('=1+2', 500, '2026-01-20'), panel: '-Daily', description: 'Train' }],
      {},
    )
    expect(csv).toContain('\n"\t=1+2",1,5.00,USD\n')
    expect(csv).toContain('\n2026-01-20,5.00,USD,"\t=1+2","\t-Daily",Business,Train,')
  })

  it('quotes formula-like descriptions as text in the itemized CSV', () => {
    expect(
      formatTaxEnvelope(
        [{ ...business('Travel', 500, '2026-01-20'), description: '  @amount' }],
        {},
      ),
    ).toContain('"\t  @amount"')
  })
})

describe('formatJSON', () => {
  it('produces array of objects with decimal amounts', () => {
    const json = formatJSON(rows)
    const parsed = JSON.parse(json)
    expect(parsed).toHaveLength(2)
    expect(parsed[0].amount).toBe(15)
    expect(parsed[0].type).toBe('personal')
  })

  it('returns empty array for no rows', () => {
    const json = formatJSON([])
    expect(JSON.parse(json)).toEqual([])
  })
})

describe('exportData', () => {
  let db: Database
  let userId: string
  let blobContents: string[]
  let lastDownload: string | null
  const OrigBlob = globalThis.Blob
  const origCreate = URL.createObjectURL
  const origRevoke = URL.revokeObjectURL

  beforeEach(async () => {
    db = createTestDatabase()
    await runMigrations(db)
    const user = await createUser(db, 'export@example.com', 'USD')
    userId = user.id
    const route = await createRoute(db, userId, 'personal')
    const category = await createCategory(db, route.id, 'Health', '#00ffcc', 0)
    const panel = await createPanel(db, route.id, 'Daily', 'USD', 0)
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
      description: 'Gym',
    })

    // jsdom's Blob has no .text(); capture the content passed to its constructor.
    blobContents = []
    globalThis.Blob = class extends OrigBlob {
      constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
        super(parts, options)
        blobContents.push(typeof parts?.[0] === 'string' ? parts[0] : '')
      }
    } as unknown as typeof Blob

    lastDownload = null
    URL.createObjectURL = vi.fn(() => 'blob:test') as unknown as typeof URL.createObjectURL
    URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      lastDownload = this.download
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
    globalThis.Blob = OrigBlob
    URL.createObjectURL = origCreate
    URL.revokeObjectURL = origRevoke
  })

  it('downloads CSV content matching formatCSV(getExportRows) with a .csv name', async () => {
    await exportData(db, userId, 'csv')
    expect(lastDownload).toMatch(/^pancakemaker-.*\.csv$/)
    expect(blobContents[0]).toBe(formatCSV(await getExportRows(db, userId)))
  })

  it('names the file with the local date', async () => {
    // #given
    vi.stubEnv('TZ', 'America/Los_Angeles')
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T04:00:00Z') })

    // #when
    await exportData(db, userId, 'csv')

    // #then
    expect(lastDownload).toBe('pancakemaker-2026-12-31.csv')
  })

  it('downloads JSON content matching formatJSON(getExportRows) with a .json name', async () => {
    await exportData(db, userId, 'json')
    expect(lastDownload).toMatch(/^pancakemaker-.*\.json$/)
    expect(blobContents[0]).toBe(formatJSON(await getExportRows(db, userId)))
  })
})
