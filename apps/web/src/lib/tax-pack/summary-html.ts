import { formatMonth } from '@pancakemaker/ledger/month'
import type { PackExpense, PackGroup, PackNote, PackTotals, TaxPackContents } from './contents'
import { wholeYear } from './file-names'
import { SUMMARY_STYLES } from './summary-styles'

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const escape = (text: string): string => text.replace(/[&<>"']/g, (char) => ESCAPES[char])

const amounts = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const formatAmount = (cents: number): string => amounts.format(cents / 100)
const formatMoney = (cents: number, currency: string): string =>
  `${formatAmount(cents)} ${escape(currency)}`

const formatDay = (date: string): string =>
  new Date(`${date}T00:00:00`).toLocaleDateString('en-US', { dateStyle: 'long' })

const countOf = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

const periodName = (period: TaxPackContents['period']): string =>
  wholeYear(period) ?? `${formatDay(period.from)} to ${formatDay(period.to)}`

const unconvertedText = ({ unconverted }: PackTotals): string =>
  unconverted.map(({ currency, amount }) => formatMoney(amount, currency)).join(' + ')

function totalsTable(
  pack: TaxPackContents,
  id: string,
  heading: string,
  groups: PackGroup[],
): string {
  const hasUnconverted = pack.totals.unconverted.length > 0
  const row = (name: string, totals: PackTotals): string =>
    `<tr><th scope="row"><bdi>${escape(name)}</bdi></th><td>${totals.count}</td><td>${formatAmount(totals.home)}</td>${
      hasUnconverted ? `<td>${unconvertedText(totals)}</td>` : ''
    }</tr>`
  return `<table id="${id}" class="totals">
<thead><tr><th scope="col">${heading}</th><th scope="col">Expenses</th><th scope="col">Amount in ${escape(pack.homeCurrency)}</th>${
    hasUnconverted ? '<th scope="col">Not converted</th>' : ''
  }</tr></thead>
<tbody>
${groups.map((group) => row(group.name, group)).join('\n')}
</tbody>
<tfoot>${row('Total', pack.totals)}</tfoot>
</table>`
}

const hasOtherCurrencies = ({ counts }: TaxPackContents): boolean =>
  counts.converted + counts.withoutRate > 0

function paidText(expense: PackExpense, homeCurrency: string): string {
  if (expense.currency === homeCurrency) return ''
  const paid = formatMoney(expense.amount, expense.currency)
  if (!expense.rate) return paid
  const day = expense.rate.date === expense.date ? '' : ` on <span>${expense.rate.date}</span>`
  return `${paid} <small>${expense.rate.rate} ${escape(expense.currency)} = 1 ${escape(homeCurrency)}${day}</small>`
}

const linkTo = (path: string): string => path.split('/').map(encodeURIComponent).join('/')

function receiptLinks({ files, notes }: PackExpense): string {
  const links = files.map(
    (path, index) =>
      `<a href="${escape(linkTo(path))}" target="_blank" rel="noopener">Receipt${index === 0 ? '' : ` ${index + 1}`}</a>`,
  )
  const missing = notes
    .filter((note) => note !== 'No rate')
    .map((note) => `<span class="missing">${note}</span>`)
  return [...links, ...missing].join(' ')
}

function expenseRow(pack: TaxPackContents, expense: PackExpense): string {
  const details = [
    expense.source === 'Business' ? '' : 'Personal, marked as deductible',
    expense.tags,
  ]
    .filter(Boolean)
    .map((detail) => ` <small>${escape(detail)}</small>`)
  return `<tr><td class="date">${expense.date}</td><td class="description"><bdi>${escape(expense.title)}</bdi>${details.join('')}</td>${
    hasOtherCurrencies(pack) ? `<td class="paid">${paidText(expense, pack.homeCurrency)}</td>` : ''
  }<td class="amount">${
    expense.homeAmount === null
      ? '<span class="missing">No rate</span>'
      : formatAmount(expense.homeAmount)
  }</td><td class="receipts">${receiptLinks(expense)}</td></tr>`
}

function categorySection(pack: TaxPackContents, category: PackGroup): string {
  const { homeCurrency } = pack
  const subtotal = [formatMoney(category.home, homeCurrency), unconvertedText(category)]
    .filter(Boolean)
    .join(' + ')
  const expenses = pack.expenses.filter((expense) => expense.category === category.name)
  return `<h3><bdi>${escape(category.name)}</bdi> <span>${subtotal}</span></h3>
<div class="wide"><table class="expenses">
<thead><tr><th scope="col" class="date">Date</th><th scope="col">Description</th>${
    hasOtherCurrencies(pack) ? '<th scope="col" class="paid">Paid in another currency</th>' : ''
  }<th scope="col" class="amount">Amount in ${escape(homeCurrency)}</th><th scope="col" class="receipts">Receipts</th></tr></thead>
<tbody>
${expenses.map((expense) => expenseRow(pack, expense)).join('\n')}
</tbody>
</table></div>`
}

const itemsWith = (pack: TaxPackContents, note: PackNote): string[] =>
  pack.expenses
    .filter(({ notes }) => notes.includes(note))
    .map(
      ({ date, title, amount, currency }) =>
        `<li>${date} <bdi>${escape(title)}</bdi> ${formatMoney(amount, currency)}</li>`,
    )

function attentionList(pack: TaxPackContents, heading: string, note: PackNote): string {
  const items = itemsWith(pack, note)
  if (items.length === 0) return ''
  return `<h3>${heading} (${items.length})</h3>
<ul>
${items.join('\n')}
</ul>`
}

function withoutAnyReceipt(pack: TaxPackContents): string {
  const items = itemsWith(pack, 'No receipt exists')
  if (items.length === 0) return ''
  return `
<section id="no-receipt">
<h2>No receipt exists</h2>
<p>For these, the person said that there is none.</p>
<ul>
${items.join('\n')}
</ul>
</section>`
}

export function formatSummaryHtml(pack: TaxPackContents): string {
  const { homeCurrency } = pack
  const name = periodName(pack.period)
  const lists = [
    attentionList(pack, 'Without a receipt', 'No receipt'),
    attentionList(pack, 'With receipts that couldn’t be included', 'Receipt not included'),
    attentionList(pack, 'Not converted, no exchange rate', 'No rate'),
  ].filter(Boolean)
  const notEnded =
    pack.madeOn < pack.period.to
      ? ' That was before the period ended, so later expenses aren’t in it.'
      : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Expenses for tax, ${name}</title>
<style>${SUMMARY_STYLES}</style>
</head>
<body>
<header>
<h1>Expenses for tax, ${name}</h1>
<p class="figure">${formatMoney(pack.totals.home, homeCurrency)}${pack.totals.unconverted.length > 0 ? ` <small>+ ${unconvertedText(pack.totals)}</small>` : ''}</p>
<p>${countOf(pack.totals.count, 'expense')}, ${countOf(pack.files.length, 'receipt')}. ${
    lists.length > 0 ? '<a href="#attention">Some need attention.</a>' : 'Nothing needs attention.'
  }</p>
<p>Made with Pancakemaker on ${formatDay(pack.madeOn)}.${notEnded} Amounts are in ${escape(homeCurrency)}. Income isn’t included.</p>
</header>
<main>
<section>
<h2>Totals</h2>
<div class="wide">${totalsTable(pack, 'categories', 'Category', pack.categories)}</div>
<div class="wide">${totalsTable(
    pack,
    'months',
    'Month',
    pack.months.map((month) => ({ ...month, name: formatMonth(month.name) })),
  )}</div>
</section>
<section id="expenses">
<h2>Expenses</h2>
${pack.categories.map((category) => categorySection(pack, category)).join('\n')}
</section>
<section id="attention">
<h2>Needs attention</h2>
${lists.length > 0 ? lists.join('\n') : `<p>Nothing. ${pack.counts.noReceiptExists > 0 ? 'Every other expense has its receipt, and all have' : 'Every expense has its receipt and'} an amount in ${escape(homeCurrency)}.</p>`}
</section>${withoutAnyReceipt(pack)}
</main>
</body>
</html>
`
}
