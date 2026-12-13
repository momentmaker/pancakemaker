import { describe, expect, it } from 'vitest'
import {
  applyCsvMapping,
  draftExpense,
  makeImportPrompt,
  mappingForPancakemakerCsv,
  parseImportCsv,
  parseImportResponse,
  type CsvMapping,
} from './expense-import'

const mapping: CsvMapping = {
  dateColumn: 'Date',
  dateOrder: 'DMY',
  descriptionColumn: 'Memo',
  amount: { kind: 'split', debit: 'Debit', credit: 'Credit' },
  decimalSeparator: ',',
  groupSeparator: '.',
  currencyColumn: 'Currency',
  currency: null,
  typeColumn: 'Kind',
  typeValues: [
    { value: 'CARD', type: 'purchase' },
    { value: 'REFUND', type: 'refund' },
  ],
}

describe('expense import', () => {
  it('applies a mapping to original quoted records, keeping credits for review', () => {
    const csv = parseImportCsv(
      'Date;Memo;Debit;Credit;Currency;Kind\r\n04/03/2026;"Hotel; room";1.234,56;;EUR;CARD\r\n05/03/2026;Hotel;;10,00;EUR;REFUND',
    )
    const result = parseImportResponse(JSON.stringify({ mapping }))
    if (result.kind !== 'mapping') throw new Error('Expected a mapping')
    const draft = applyCsvMapping(csv, result.mapping)
    expect(draftExpense(draft.transactions[0])).toEqual({
      date: '2026-03-04',
      description: 'Hotel; room',
      amount: 123456,
      currency: 'EUR',
    })
    expect(draft.transactions[1]).toMatchObject({ type: 'refund', amount: '10.00' })
    expect(draftExpense(draft.transactions[1])).toBeNull()
  })

  it('flags malformed dates, unsupported precision, missing currency, and short records', () => {
    const csv = parseImportCsv(
      'Date;Memo;Debit;Credit;Currency;Kind\n31/02/2026;Hotel;1,235;;EUR;CARD\n01/03/2026;Cafe;5,00;;$;CARD\n01/03/2026;short',
    )
    const draft = applyCsvMapping(csv, mapping)
    expect(draft.transactions.every((row) => draftExpense(row) === null)).toBe(true)
    expect(draft.review.map(({ source }) => source)).toEqual([
      'CSV record 1',
      'CSV record 2',
      'CSV record 3',
    ])
  })

  it('copies headers and only the examples the user typed into a CSV prompt', () => {
    const csv = parseImportCsv('Date,Memo,Amount\n2026-01-02,PRIVATE,1.00')
    const prompt = makeImportPrompt(csv, '2026-01-02,EXAMPLE,1.00')
    expect(prompt).toContain('["Date","Memo","Amount"]')
    expect(prompt).toContain('EXAMPLE')
    expect(prompt).not.toContain('PRIVATE')
  })

  it('accepts a fenced draft and recognizes exports from Pancakemaker', () => {
    expect(parseImportResponse('```json\n{"transactions":[],"review":[]}\n```').kind).toBe('draft')
    const csv = parseImportCsv(
      'Date,Amount,Currency,Category,Panel,Type,Description,Tags\n2026-01-02,1.00,USD,Travel,Daily,personal,Train,',
    )
    const known = mappingForPancakemakerCsv(csv)
    expect(known && draftExpense(applyCsvMapping(csv, known).transactions[0])).toMatchObject({
      amount: 100,
      description: 'Train',
    })
  })

  it('accepts an ISO transaction timestamp and common decimal and grouping variants', () => {
    const csv = parseImportCsv(
      'Date;Memo;Debit;Credit;Currency;Kind\n2026-03-04T23:45:00-05:00;Train;,50;;EUR;CARD\n05/03/2026;Hotel;1\u202f200,00;;EUR;CARD',
    )
    const draft = applyCsvMapping(csv, { ...mapping, groupSeparator: ' ' })
    expect(draft.transactions.map((row) => draftExpense(row))).toMatchObject([
      { date: '2026-03-04', amount: 50 },
      { date: '2026-03-05', amount: 120000 },
    ])
  })
})
