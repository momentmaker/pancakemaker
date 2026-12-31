import { useEffect, useMemo, useState } from 'react'
import { findAmount, type AmountMark, type PageText } from '../lib/find-amount'
import type { PdfPage } from '../lib/open-pdf'

/** Where a PDF says this amount. A photo or a scanned page has no text to search. */
export function useAmountMark(pages: PdfPage[] | null, amount: number | null): AmountMark | null {
  const [texts, setTexts] = useState<PageText[][]>([])

  useEffect(() => {
    if (!pages) return
    let active = true
    Promise.all(pages.map((page) => page.texts()))
      .then((next) => {
        if (active) setTexts(next)
      })
      .catch((error: unknown) => {
        if (active) console.error('Couldn’t read the text of the PDF', error)
      })
    return () => {
      active = false
      setTexts([])
    }
  }, [pages])

  return useMemo(() => (amount === null ? null : findAmount(texts, amount)), [texts, amount])
}
