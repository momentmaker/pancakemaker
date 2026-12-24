// Answers to open points of a year. They are about one expense only, so a copy of it has neither.
export const NO_RECEIPT_TAG = 'no-receipt'
export const NOT_DUPLICATE_TAG = 'not-duplicate'

export const isAnswerTag = (name: string): boolean =>
  [NO_RECEIPT_TAG, NOT_DUPLICATE_TAG].includes(name.toLowerCase())
