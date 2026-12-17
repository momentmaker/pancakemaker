import { createInterface, type Interface } from 'node:readline/promises'
import { Writable } from 'node:stream'

export interface Prompter {
  readonly interactive: boolean
  ask(question: string): Promise<string>
  askSecret(question: string): Promise<string>
  close(): void
}

type PromptInput = NodeJS.ReadableStream & { isTTY?: boolean }

export function createPrompter(input: PromptInput, output: NodeJS.WritableStream): Prompter {
  const interactive = input.isTTY === true
  let lines: Interface | undefined

  function requireInteractive(): void {
    if (!interactive) {
      throw new Error('Tried to prompt without an interactive terminal')
    }
  }

  return {
    interactive,
    async ask(question) {
      requireInteractive()
      lines ??= createInterface({ input, output })
      return (await lines.question(question)).trim()
    },
    async askSecret(question) {
      requireInteractive()
      lines?.close()
      lines = undefined
      output.write(question)
      const muted = new Writable({ write: (_chunk, _encoding, done) => done() })
      const hidden = createInterface({ input, output: muted, terminal: true })
      try {
        return (await hidden.question('')).trim()
      } finally {
        hidden.close()
        output.write('\n')
      }
    },
    close() {
      lines?.close()
    },
  }
}
