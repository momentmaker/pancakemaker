import { spawn } from 'node:child_process'
import { CliError } from './errors.js'

export interface RunOptions {
  cwd: string
  env?: Record<string, string>
  input?: string
  interactive?: boolean
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

export type CommandRunner = (
  command: string,
  args: string[],
  options: RunOptions,
) => Promise<RunResult>

export const runCommand: CommandRunner = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: [
        options.interactive ? 'inherit' : 'pipe',
        'pipe',
        options.interactive ? 'inherit' : 'pipe',
      ],
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      stdout += text
      if (options.interactive) process.stdout.write(text)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
    if (!options.interactive) {
      child.stdin?.end(options.input ?? '')
    }
  })

export function npmCommand(args: string[]): { command: string; args: string[] } {
  const npmCli = process.env.npm_execpath
  if (!npmCli) {
    throw new CliError('Run this through npm, for example: npm run setup')
  }
  return { command: process.execPath, args: [npmCli, ...args] }
}
