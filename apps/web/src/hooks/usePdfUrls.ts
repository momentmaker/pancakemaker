import { useEffect, useRef, useState } from 'react'
import { isPdf } from '../lib/receipt-image'
import type { ChosenFile } from '../lib/receipt-queue'

/**
 * A URL to open each PDF, by the key of its file. It lasts until the file leaves the page and
 * not only its list, because a tab can still show it.
 */
export function usePdfUrls(files: ChosenFile[]): ReadonlyMap<number, string> {
  const made = useRef(new Map<number, string>())
  const [urls, setUrls] = useState<ReadonlyMap<number, string>>(new Map())

  useEffect(() => {
    const keys = new Set(files.map(({ key }) => key))
    for (const [key, url] of made.current) {
      if (keys.has(key)) continue
      URL.revokeObjectURL(url)
      made.current.delete(key)
    }
    for (const { key, file } of files) {
      if (!isPdf(file) || made.current.has(key)) continue
      // The type is set, because a page in a file called .pdf would run as part of this app.
      const pdf = new Blob([file], { type: 'application/pdf' })
      made.current.set(key, URL.createObjectURL(pdf))
    }
    setUrls(new Map(made.current))
  }, [files])

  useEffect(() => {
    const all = made.current
    return () => {
      all.forEach((url) => URL.revokeObjectURL(url))
      all.clear()
    }
  }, [])

  return urls
}
