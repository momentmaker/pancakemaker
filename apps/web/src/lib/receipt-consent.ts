export type ScanChoice = 'on' | 'off'

const choiceKey = (userId: string): string => `pancakemaker_receipt_scanning:${userId}`

export function getScanChoice(userId: string): ScanChoice | null {
  const saved = localStorage.getItem(choiceKey(userId))
  return saved === 'on' || saved === 'off' ? saved : null
}

export function setScanChoice(userId: string, choice: ScanChoice): void {
  localStorage.setItem(choiceKey(userId), choice)
}
