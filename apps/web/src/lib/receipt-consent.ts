import { useSyncExternalStore } from 'react'

export type ScanChoice = 'on' | 'off'

const listeners = new Set<() => void>()

const choiceKey = (userId: string): string => `pancakemaker_receipt_scanning:${userId}`

export function getScanChoice(userId: string): ScanChoice | null {
  const saved = localStorage.getItem(choiceKey(userId))
  return saved === 'on' || saved === 'off' ? saved : null
}

export function setScanChoice(userId: string, choice: ScanChoice): void {
  localStorage.setItem(choiceKey(userId), choice)
  for (const listener of listeners) listener()
}

// `storage` reports a choice made in another tab.
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

export function useScanChoice(userId: string): ScanChoice | null {
  return useSyncExternalStore(subscribe, () => getScanChoice(userId))
}
