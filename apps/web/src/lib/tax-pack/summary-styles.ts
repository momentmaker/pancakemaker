export const SUMMARY_STYLES = `
:root { color-scheme: light; --ink: #1c1b1a; --soft: #6a6560; --line: #ddd6cc; --missing: #a13d14; --link: #0b5c6b; }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 62rem; padding: 2.5rem 1.25rem 4rem; background: #fff; color: var(--ink); font: 15px/1.5 system-ui, -apple-system, 'Segoe UI', sans-serif; }
h1 { margin: 0; font-size: 1.5rem; line-height: 1.25; }
h2 { margin: 3rem 0 .75rem; padding-bottom: .35rem; border-bottom: 2px solid var(--ink); font-size: 1.15rem; }
h3 { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 1rem; margin: 2rem 0 .25rem; font-size: 1rem; }
h3 span { font-variant-numeric: tabular-nums; }
header p { margin: .25rem 0 0; color: var(--soft); }
header .figure { margin: .5rem 0 .75rem; color: var(--ink); font-size: 2.25rem; font-weight: 650; line-height: 1.15; font-variant-numeric: tabular-nums; }
.figure small { font-size: 1rem; font-weight: 400; }
a { color: var(--link); text-underline-offset: 2px; }
small { color: var(--soft); font-size: .82em; }
.wide { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; margin-bottom: 1.75rem; font-variant-numeric: tabular-nums; }
th, td { padding: .4rem .75rem .4rem 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
th:last-child, td:last-child { padding-right: 0; }
thead th { color: var(--soft); font-size: .8rem; font-weight: 500; overflow-wrap: normal; }
tbody th { font-weight: 400; }
tfoot th, tfoot td { border-bottom: 0; border-top: 1px solid var(--ink); font-weight: 650; }
.totals { table-layout: fixed; }
.totals th:not(:first-child), .totals td, .amount { text-align: right; }
.expenses { table-layout: fixed; }
.date { width: 6.5rem; }
.paid { width: 11rem; }
.amount { width: 8rem; }
.receipts { width: 7.5rem; }
td small, .receipts > * { display: block; }
.paid span { white-space: nowrap; }
.missing { color: var(--missing); }
ul { margin: .25rem 0 0; padding-left: 1.1rem; }
@media screen and (max-width: 46rem) {
  .expenses, .expenses tbody { display: block; }
  .expenses thead { display: none; }
  .expenses tr { display: grid; grid-template-columns: 1fr auto; gap: 0 1rem; padding: .6rem 0; border-bottom: 1px solid var(--line); }
  .expenses td { width: auto; padding: 0; border: 0; }
  .expenses .description { grid-area: 1 / 1; }
  .expenses .amount { grid-area: 1 / 2; }
  .expenses .date { grid-area: 2 / 1; color: var(--soft); }
  .expenses .receipts { grid-area: 2 / 2 / span 2; text-align: right; }
  .expenses .paid { grid-area: 3 / 1; color: var(--soft); }
}
@page { margin: 16mm 14mm; }
@media print {
  body { max-width: none; padding: 0; font-size: 10pt; }
  h2 { margin-top: 1.75rem; }
  h2, h3 { break-after: avoid; }
  tr, li { break-inside: avoid; }
  tfoot { display: table-row-group; }
  .wide { overflow: visible; }
  a { color: inherit; }
}
`
