import type { CallToolResult } from '@modelcontextprotocol/server'
import { limitsReset, MAX_CALLS_PER_DAY } from './connections.js'
import { isForTheAi } from './errors.js'

export const textBlock = (text: string): { type: 'text'; text: string } => ({ type: 'text', text })

export const answer = (value: unknown): CallToolResult => ({
  content: [textBlock(JSON.stringify(value))],
})

export const refusal = (message: string): CallToolResult => ({
  content: [textBlock(message)],
  isError: true,
})

function limitMessage(now: Date): string {
  const calls = MAX_CALLS_PER_DAY.toLocaleString('en-US')
  return `Today’s limit of ${calls} calls is used up. It resets at ${limitsReset(now)}.`
}

export type RunTool<Ledger> = (
  tool: string,
  work: (ledger: Ledger) => Promise<CallToolResult>,
) => Promise<CallToolResult>

/** Without a ledger, today's calls are used up, and every tool says so. */
export function toolRunner<Ledger>(ledger: Ledger | null, failure: string): RunTool<Ledger> {
  return async (tool, work) => {
    if (!ledger) return refusal(limitMessage(new Date()))
    try {
      return await work(ledger)
    } catch (error) {
      if (isForTheAi(error)) return refusal(error.message)
      const name = error instanceof Error ? error.name : 'unknown'
      console.error('An AI tool failed', { tool, error: name })
      return refusal(failure)
    }
  }
}
