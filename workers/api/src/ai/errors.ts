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

const ERRORS_FOR_THE_AI = new Set(['NothingSyncedError', 'InvalidFilterError', 'InvalidEditError'])

// By name, because an error from the Durable Object isn't an instance of its class in the Worker.
export function isForTheAi(error: unknown): error is Error {
  return error instanceof Error && ERRORS_FOR_THE_AI.has(error.name)
}
