import { expect, it } from 'vitest'
import { closingYear, yearToClose } from './closing-year.js'

it.each([
  ['2026-12-14', null, '2025'],
  ['2026-12-15', '2026', '2026'],
  ['2026-12-31', '2026', '2026'],
  ['2027-01-01', '2026', '2026'],
  ['2027-04-15', '2026', '2026'],
  ['2027-04-16', null, '2026'],
])('on %s the year being closed is %s, and the last one to close is %s', (today, now, last) => {
  expect([closingYear(today), yearToClose(today)]).toEqual([now, last])
})
