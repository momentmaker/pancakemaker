export class NothingSyncedError extends Error {
  constructor() {
    super('Open Pancakemaker on a device, sign in and sync first')
    this.name = 'NothingSyncedError'
  }
}

export class InvalidFilterError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidFilterError'
  }
}

export class InvalidEditError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidEditError'
  }
}

export class UnknownBatchError extends Error {
  constructor() {
    super('No batch has this ID')
    this.name = 'UnknownBatchError'
  }
}

export class EditingEndedError extends Error {
  constructor() {
    super(
      'This connection can’t edit any more, so nothing was saved. The person has to connect the ' +
        'app again in Pancakemaker, under Settings, before it can.',
    )
    this.name = 'EditingEndedError'
  }
}

export class HistoryTooLongError extends Error {
  constructor() {
    super(
      'This account has more history than an AI connection can read. Nothing was changed. The ' +
        'person can still export their expenses in Pancakemaker, under Settings.',
    )
    this.name = 'HistoryTooLongError'
  }
}

const ERRORS_FOR_THE_AI = new Set([
  'NothingSyncedError',
  'InvalidFilterError',
  'InvalidEditError',
  'UnknownBatchError',
  'EditingEndedError',
  'HistoryTooLongError',
])

// By name, because an error from the Durable Object isn't an instance of its class in the Worker.
export function isForTheAi(error: unknown): error is Error {
  return error instanceof Error && ERRORS_FOR_THE_AI.has(error.name)
}

export function isHistoryTooLong(error: unknown): boolean {
  return error instanceof Error && error.name === 'HistoryTooLongError'
}
