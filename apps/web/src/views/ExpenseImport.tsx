import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { FormInput } from '../components/FormInput'
import { useDatabase } from '../db/DatabaseContext'
import {
  findImportMatches,
  importMatchKey,
  saveExpenseImport,
  undoExpenseImport,
  type ImportMatch,
} from '../db/expense-import'
import {
  getCategoriesByRoute,
  getPanelsByRoute,
  type CategoryRow,
  type PanelRow,
} from '@pancakemaker/ledger/queries'
import { useAppState } from '../hooks/useAppState'
import { useUndo } from '../hooks/useUndo'
import { formatCurrency } from '@pancakemaker/ledger/format'
import {
  applyCsvMapping,
  draftExpense,
  makeImportPrompt,
  mappingForPancakemakerCsv,
  MAX_IMPORT_BYTES,
  parseImportCsv,
  parseImportResponse,
  type CsvMapping,
  type DraftTransaction,
  type ImportCsv,
  type ImportDraft,
} from '../lib/expense-import'
import { useSync } from '../sync/SyncContext'

const PAGE_SIZE = 25
const inputClass =
  'w-full rounded-md border border-border-dim bg-bg-primary px-3 py-2 text-sm text-text-primary'
const EMPTY_ROWS: DraftTransaction[] = []

interface ImportChoice {
  checked: boolean
  approvedMatchIds?: string[]
  allowEarlierDraft?: boolean
}

function mappingKey(userId: string, csv: ImportCsv) {
  return `pancakemaker-import-v1:${userId}:${JSON.stringify(csv.headers)}`
}

function readMapping(userId: string, csv: ImportCsv) {
  try {
    return localStorage.getItem(mappingKey(userId, csv))
  } catch {
    return null
  }
}

function writeMapping(userId: string, csv: ImportCsv, mapping: CsvMapping) {
  try {
    localStorage.setItem(mappingKey(userId, csv), JSON.stringify({ mapping }))
    return true
  } catch {
    return false
  }
}

function ImportRowEditor({
  row,
  index,
  onChange,
}: {
  row: DraftTransaction
  index: number
  onChange: (patch: Partial<DraftTransaction>) => void
}) {
  return (
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <FormInput
        label="Date"
        id={`import-date-${index}`}
        type="date"
        value={row.date ?? ''}
        onChange={(event) => onChange({ date: event.target.value || null })}
      />
      <FormInput
        label="Description"
        id={`import-description-${index}`}
        value={row.description ?? ''}
        maxLength={500}
        onChange={(event) => onChange({ description: event.target.value || null })}
      />
      <FormInput
        label="Amount"
        id={`import-amount-${index}`}
        inputMode="decimal"
        value={row.amount ?? ''}
        maxLength={32}
        onChange={(event) => onChange({ amount: event.target.value || null })}
      />
      <FormInput
        label="Currency code"
        id={`import-currency-${index}`}
        value={row.currency ?? ''}
        maxLength={3}
        onChange={(event) => onChange({ currency: event.target.value.toUpperCase() || null })}
      />
      <label className="space-y-1 text-xs text-text-secondary">
        <span>Transaction type</span>
        <select
          className={inputClass}
          value={row.type}
          onChange={(event) => onChange({ type: event.target.value as DraftTransaction['type'] })}
        >
          {['purchase', 'fee', 'refund', 'income', 'transfer', 'unknown'].map((type) => (
            <option key={type}>{type}</option>
          ))}
        </select>
      </label>
    </div>
  )
}

export default function ExpenseImport() {
  const db = useDatabase()
  const { userId, personalRouteId, businessRouteId } = useAppState()
  const { dataVersion, markPending, notifyLocalChange, triggerSync } = useSync()
  const undo = useUndo()
  const fileInput = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [importedMonth, setImportedMonth] = useState<string | null>(null)
  const [csv, setCsv] = useState<ImportCsv | null>(null)
  const [fileName, setFileName] = useState('')
  const [example, setExample] = useState('')
  const [showPrompt, setShowPrompt] = useState(false)
  const [response, setResponse] = useState('')
  const [mapping, setMapping] = useState<CsvMapping | null>(null)
  const [draft, setDraft] = useState<ImportDraft | null>(null)
  const [page, setPage] = useState(0)
  const [choices, setChoices] = useState<Record<number, ImportChoice>>({})
  const [confirmationVersion, setConfirmationVersion] = useState<number | null>(null)
  const confirmed = confirmationVersion === dataVersion
  const [refresh, setRefresh] = useState(0)
  const [snapshot, setSnapshot] = useState<{
    rows: DraftTransaction[]
    version: number
    refresh: number
    matches: Map<string, ImportMatch[]> | null
  } | null>(null)
  const [destinations, setDestinations] = useState<{
    panels: PanelRow[]
    categories: CategoryRow[]
  } | null>(null)
  const [panelId, setPanelId] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const rows = draft?.transactions ?? EMPTY_ROWS
  const panel = destinations?.panels.find(({ id }) => id === panelId)
  const categories =
    destinations?.categories.filter(({ route_id }) => route_id === panel?.route_id) ?? []
  const matches =
    snapshot?.rows === rows && snapshot.version === dataVersion && snapshot.refresh === refresh
      ? snapshot.matches
      : null
  const matchFailed =
    snapshot?.rows === rows &&
    snapshot.version === dataVersion &&
    snapshot.refresh === refresh &&
    snapshot.matches === null
  const prompt = useMemo(() => makeImportPrompt(csv, example), [csv, example])
  const knownMapping = csv ? mappingForPancakemakerCsv(csv) : null
  const cached = csv ? readMapping(userId, csv) : null

  useEffect(() => {
    let active = true
    Promise.all([
      getPanelsByRoute(db, personalRouteId),
      getPanelsByRoute(db, businessRouteId),
      getCategoriesByRoute(db, personalRouteId),
      getCategoriesByRoute(db, businessRouteId),
    ])
      .then(([personal, business, personalCategories, businessCategories]) => {
        if (!active) return
        setDestinations({
          panels: [...personal, ...business].filter((item) => item.recurrence_type === null),
          categories: [...personalCategories, ...businessCategories],
        })
      })
      .catch(() => {
        if (active) setError('Couldn’t load your import destinations.')
      })
    return () => {
      active = false
    }
  }, [db, personalRouteId, businessRouteId, dataVersion])

  useEffect(() => {
    if (rows.length === 0) return
    let active = true
    const timer = setTimeout(() => {
      findImportMatches(db, userId, rows)
        .then((found) => {
          if (active) setSnapshot({ rows, version: dataVersion, refresh, matches: found })
        })
        .catch(() => {
          if (active) setSnapshot({ rows, version: dataVersion, refresh, matches: null })
        })
    }, 150)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [db, userId, rows, dataVersion, refresh])

  const preview = useMemo(() => {
    const seen = new Set<string>()
    const notesBySource = new Map<string, string[]>()
    for (const { source, note } of draft?.review ?? []) {
      const notes = notesBySource.get(source) ?? []
      notes.push(note)
      notesBySource.set(source, notes)
    }
    return rows.map((row, index) => {
      const expense = draftExpense(row)
      const key = expense ? importMatchKey(expense) : null
      const existing = key ? (matches?.get(key) ?? []) : []
      const repeated = key !== null && seen.has(key)
      if (key) seen.add(key)
      const notes = notesBySource.get(row.source) ?? []
      const eligible = !!expense && expense.currency === panel?.currency && matches !== null
      const choice = choices[index]
      const checked =
        eligible &&
        (choice?.checked ?? notes.length === 0) &&
        existing.every(({ id }) => choice?.approvedMatchIds?.includes(id)) &&
        (!repeated || choice?.allowEarlierDraft === true)
      return {
        row,
        index,
        expense,
        existing,
        repeated,
        notes,
        eligible,
        approvedMatchIds: choice?.approvedMatchIds,
        allowEarlierDraft: choice?.allowEarlierDraft,
        checked,
      }
    })
  }, [rows, draft?.review, matches, panel?.currency, choices])
  const selected = preview.filter(({ checked }) => checked)
  const sources = new Set(rows.map(({ source }) => source))
  const unresolved = draft?.review.filter(({ source }) => !sources.has(source)) ?? []
  const lastPage = Math.max(0, Math.ceil(preview.length / PAGE_SIZE) - 1)

  function resetPreview() {
    setDraft(null)
    setMapping(null)
    setConfirmationVersion(null)
    setChoices({})
    setPage(0)
    setStatus('')
    setImportedMonth(null)
  }

  async function loadCsv(file: File | undefined) {
    resetPreview()
    setCsv(null)
    setFileName('')
    setExample('')
    setResponse('')
    setError('')
    if (!file) return
    setBusy(true)
    try {
      if (file.size > MAX_IMPORT_BYTES) throw new Error('Choose a CSV under 2 MB.')
      setCsv(parseImportCsv(await file.text()))
      setFileName(file.name)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t read the CSV.')
      if (fileInput.current) fileInput.current.value = ''
    } finally {
      setBusy(false)
    }
  }

  function previewResponse(text: string) {
    resetPreview()
    setError('')
    try {
      const result = parseImportResponse(text)
      if (result.kind === 'mapping') {
        if (!csv) throw new Error('Open the original CSV before using a mapping.')
        setDraft(applyCsvMapping(csv, result.mapping))
        setMapping(result.mapping)
      } else {
        setDraft(result.draft)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t read the AI response.')
    }
  }

  function editRow(index: number, patch: Partial<DraftTransaction>) {
    setDraft(
      (current) =>
        current && {
          ...current,
          transactions: current.transactions.map((row, i) =>
            i === index ? { ...row, ...patch } : row,
          ),
        },
    )
    setChoices((current) => ({ ...current, [index]: { checked: false } }))
    setConfirmationVersion(null)
  }

  async function copyPrompt() {
    setShowPrompt(true)
    try {
      await navigator.clipboard.writeText(prompt)
      setStatus('Prompt copied.')
    } catch {
      setStatus('Select the prompt text to copy it.')
    }
  }

  async function importSelected() {
    if (saving.current || !confirmed || !categoryId || !panelId || selected.length === 0) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      const ids = await saveExpenseImport(db, userId, { panelId, categoryId }, selected)
      const saved = csv && mapping ? writeMapping(userId, csv, mapping) : false
      const message = `Imported ${ids.length} ${ids.length === 1 ? 'expense' : 'expenses'}.`
      const importedIndexes = new Set(selected.map(({ index }) => index))
      const importedSources = new Set(selected.map(({ row }) => row.source))
      const remaining: DraftTransaction[] = []
      const remainingChoices: Record<number, ImportChoice> = {}
      rows.forEach((row, index) => {
        if (importedIndexes.has(index)) return
        if (choices[index]?.checked === false)
          remainingChoices[remaining.length] = { checked: false }
        remaining.push(row)
      })
      const remainingSources = new Set(remaining.map(({ source }) => source))
      const remainingReview =
        draft?.review.filter(
          ({ source }) => !importedSources.has(source) || remainingSources.has(source),
        ) ?? []
      resetPreview()
      if (remaining.length > 0 || remainingReview.length > 0) {
        setDraft({
          transactions: remaining,
          review: remainingReview,
        })
        setChoices(remainingChoices)
        setMapping(mapping)
      } else {
        setResponse('')
      }
      setStatus(saved ? `${message} CSV mapping saved on this device.` : message)
      setImportedMonth(
        selected
          .flatMap(({ expense }) => (expense ? [expense.date.slice(0, 7)] : []))
          .sort()
          .at(-1) ?? null,
      )
      undo?.offerUndo({
        message,
        undo: async () => {
          try {
            await undoExpenseImport(db, userId, ids)
            setStatus('Import undone.')
            setImportedMonth(null)
            markPending()
            notifyLocalChange(['expenses'])
            void triggerSync()
          } catch {
            setError(
              'Couldn’t undo the import. Your imported expenses are still in the destination panel.',
            )
          }
        },
      })
      markPending()
      notifyLocalChange(['expenses'])
      void triggerSync()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t import the selected expenses.')
      setConfirmationVersion(null)
      setRefresh((value) => value + 1)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return (
    <div>
      <Link to="/settings" className="font-mono text-xs text-text-muted hover:text-neon-cyan">
        ← Settings
      </Link>
      <h1 className="mt-2 font-mono text-2xl font-bold text-neon-cyan">Import expenses</h1>
      <p className="mt-2 text-sm text-text-muted">
        Use your own AI to map a CSV or turn a statement, receipt, or notes into a draft. Review the
        results here before saving.
      </p>
      <fieldset disabled={busy} className="mt-4 min-w-0 space-y-4">
        <Card className="space-y-3">
          <FormInput
            label="Original CSV or TSV (optional)"
            type="file"
            accept=".csv,.tsv,text/csv,text/tab-separated-values"
            onChange={(event) => {
              fileInput.current = event.currentTarget
              void loadCsv(event.currentTarget.files?.[0])
            }}
          />
          {csv && (
            <>
              <p className="break-all text-xs text-text-muted">
                {fileName} · {csv.records.length} records. The prompt includes the headers.
              </p>
              <FormInput
                label="Redacted examples for the AI (optional)"
                value={example}
                maxLength={1000}
                onChange={(event) => setExample(event.target.value)}
              />
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={copyPrompt}>
              Copy AI prompt
            </Button>
            {cached && (
              <Button
                variant="secondary"
                onClick={() => {
                  setResponse(cached)
                  previewResponse(cached)
                }}
              >
                Use saved mapping
              </Button>
            )}
            {knownMapping && !cached && (
              <Button
                variant="secondary"
                onClick={() => previewResponse(JSON.stringify({ mapping: knownMapping }))}
              >
                Preview Pancakemaker CSV
              </Button>
            )}
            {csv && (
              <Button
                variant="ghost"
                onClick={() => {
                  if (fileInput.current) fileInput.current.value = ''
                  void loadCsv(undefined)
                }}
              >
                Remove CSV
              </Button>
            )}
          </div>
          {showPrompt && (
            <textarea
              aria-label="AI prompt"
              readOnly
              value={prompt}
              rows={6}
              className={inputClass}
            />
          )}
          <label className="block space-y-1 text-xs text-text-secondary">
            <span>AI response (JSON)</span>
            <textarea
              value={response}
              rows={5}
              className={`${inputClass} font-mono`}
              onChange={(event) => {
                resetPreview()
                setResponse(event.target.value)
                setError('')
              }}
            />
          </label>
          <Button onClick={() => previewResponse(response)} disabled={!response.trim()}>
            Preview import
          </Button>
        </Card>

        {draft && (
          <Card className="space-y-4">
            <h2 className="font-mono text-sm font-semibold text-text-secondary">Review expenses</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs text-text-secondary">
                <span>Destination panel</span>
                <select
                  className={inputClass}
                  value={panelId}
                  onChange={(event) => {
                    setPanelId(event.target.value)
                    setCategoryId('')
                    setChoices({})
                    setConfirmationVersion(null)
                  }}
                >
                  <option value="">Choose a non-recurring panel</option>
                  {destinations?.panels.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.route_id === personalRouteId ? 'Personal' : 'Business'} · {item.name} (
                      {item.currency})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs text-text-secondary">
                <span>Category for selected expenses</span>
                <select
                  className={inputClass}
                  value={categoryId}
                  disabled={!panel}
                  onChange={(event) => {
                    setCategoryId(event.target.value)
                    setConfirmationVersion(null)
                  }}
                >
                  <option value="">Choose a category</option>
                  {categories.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="text-sm text-text-muted">
              {selected.length} selected of {rows.length} draft transactions. Choose a panel in the
              transaction currency.
            </p>
            {rows.length > 0 &&
              !matches &&
              (matchFailed ? (
                <Button variant="secondary" onClick={() => setRefresh((value) => value + 1)}>
                  Retry matching existing expenses
                </Button>
              ) : (
                <p role="status" className="text-sm text-text-muted">
                  Checking for possible matches…
                </p>
              ))}
            {unresolved.length > 0 && (
              <details>
                <summary className="cursor-pointer text-sm text-neon-amber">
                  {unresolved.length} {unresolved.length === 1 ? 'source' : 'sources'} to check
                </summary>
                <ul className="mt-2 space-y-1 text-xs text-text-muted">
                  {unresolved.map(({ source, note }, i) => (
                    <li key={i}>
                      <strong>{source}</strong> · {note}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {preview
              .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
              .map(({ row, index, expense, existing, repeated, notes, eligible, checked }) => {
                const csvRecord = mapping
                  ? csv?.records[Number(row.source.replace('CSV record ', '')) - 1]
                  : undefined
                return (
                  <div key={index} className="space-y-2 border-t border-border-dim pt-3 text-sm">
                    <label className="flex items-start gap-3">
                      <input
                        className="mt-1"
                        type="checkbox"
                        disabled={!eligible}
                        checked={checked}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked
                          setChoices((current) => ({
                            ...current,
                            [index]: {
                              checked,
                              approvedMatchIds: checked ? existing.map(({ id }) => id) : undefined,
                              allowEarlierDraft: checked && repeated,
                            },
                          }))
                          setConfirmationVersion(null)
                        }}
                      />
                      <span className="min-w-0 break-words">
                        <strong>{row.description || 'Untitled expense'}</strong> ·{' '}
                        {expense
                          ? formatCurrency(expense.amount, expense.currency)
                          : (row.amount ?? 'Amount unclear')}
                        <small className="block text-text-muted">
                          {row.date ?? 'Date unclear'} · {row.currency ?? 'Currency unclear'} ·{' '}
                          {row.source}
                        </small>
                      </span>
                    </label>
                    {!expense && (
                      <p className="text-xs text-neon-amber">
                        {row.type === 'purchase' || row.type === 'fee'
                          ? 'Check date, amount, and currency.'
                          : `Review only · ${row.type}`}
                      </p>
                    )}
                    {existing.length > 0 && (
                      <p className="break-words text-xs text-neon-amber">
                        Possible match ·{' '}
                        {existing
                          .map(
                            (item) =>
                              `${item.description || 'Untitled expense'} (${item.panel_name})`,
                          )
                          .join(', ')}
                      </p>
                    )}
                    {repeated && (
                      <p className="text-xs text-neon-amber">
                        Same amount, date, and currency as an earlier draft row.
                      </p>
                    )}
                    {notes.map((note, i) => (
                      <p key={i} className="break-words text-xs text-neon-amber">
                        {note}
                      </p>
                    ))}
                    <details>
                      <summary className="cursor-pointer text-xs text-text-secondary">
                        Review or edit
                      </summary>
                      {csvRecord && (
                        <dl className="mt-2 text-xs text-text-muted">
                          {csv?.headers.map((header, i) => (
                            <div key={header} className="flex flex-wrap gap-x-2">
                              <dt className="font-semibold">{header}</dt>
                              <dd className="min-w-0 break-all">{csvRecord[i]}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                      <ImportRowEditor
                        row={row}
                        index={index}
                        onChange={(patch) => editRow(index, patch)}
                      />
                    </details>
                  </div>
                )
              })}
            {lastPage > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                <Button variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>
                  Previous page
                </Button>
                <span>
                  Page {page + 1} of {lastPage + 1}
                </span>
                <Button
                  variant="ghost"
                  disabled={page === lastPage}
                  onClick={() => setPage(page + 1)}
                >
                  Next page
                </Button>
              </div>
            )}
            {selected.length > 0 && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) =>
                    setConfirmationVersion(event.target.checked ? dataVersion : null)
                  }
                />
                I reviewed the selected rows and they are expenses.
              </label>
            )}
            <Button
              disabled={
                !confirmed ||
                selected.length === 0 ||
                !categories.some(({ id }) => id === categoryId)
              }
              onClick={importSelected}
            >
              Import {selected.length} selected
            </Button>
          </Card>
        )}
      </fieldset>
      <div className="mt-3 space-y-2">
        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}
        {status && (
          <p role="status" className="text-sm text-neon-cyan">
            {status}
          </p>
        )}
        {importedMonth && (
          <Link
            to={`/review?month=${importedMonth}`}
            className="text-sm text-neon-cyan hover:underline"
          >
            Open monthly review →
          </Link>
        )}
      </div>
    </div>
  )
}
