export class CliError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message)
    this.name = 'CliError'
  }
}

export class UsageError extends CliError {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

export class MissingInputError extends CliError {
  constructor(what: string, how: string) {
    super(`Missing ${what}. ${how}`)
    this.name = 'MissingInputError'
  }
}
