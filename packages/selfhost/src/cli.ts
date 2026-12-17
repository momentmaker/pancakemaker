import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, signInLinkEmail } from './args.js'
import { runDoctor } from './doctor.js'
import { CliError, UsageError } from './errors.js'
import { repoPaths, type RepoPaths } from './paths.js'
import { npmCommand, runCommand } from './process.js'
import { createPrompter } from './prompts.js'
import { formatChecks, formatError, formatSignInLink, formatSummary } from './report.js'
import { runSetup, type SetupFiles } from './setup.js'
import { createSignInLink } from './sign-in.js'
import { loadStateFile, saveStateFile } from './state.js'
import { createWrangler, resolveWranglerBin, type Wrangler } from './wrangler.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

function print(lines: string[]): void {
  process.stdout.write(`${lines.join('\n')}\n`)
}

function createFiles(paths: RepoPaths): SetupFiles {
  return {
    loadState: () => loadStateFile(paths.stateFile),
    saveState: (state) => saveStateFile(paths.stateFile, state),
    readWranglerToml: () => readFile(paths.wranglerToml, 'utf8'),
    writeWorkerConfig: (content) => writeFile(paths.workerConfigFile, content),
  }
}

function createWebBuilder(paths: RepoPaths): (apiUrl: string) => Promise<void> {
  return async (apiUrl) => {
    const npm = npmCommand(['run', 'build', '-w', '@pancakemaker/web'])
    const result = await runCommand(npm.command, npm.args, {
      cwd: paths.root,
      env: { VITE_API_URL: apiUrl },
      interactive: true,
    })
    if (result.code !== 0) {
      throw new CliError('Building the frontend failed. See the output above.')
    }
  }
}

async function signInLinkCommand(
  wrangler: Wrangler,
  files: SetupFiles,
  email: string | undefined,
): Promise<number> {
  if (!email) {
    throw new UsageError(
      'Pass the email to create a link for, for example: npm run sign-in-link -- you@example.com',
    )
  }
  const state = await files.loadState()
  if (!state?.appUrl) {
    throw new CliError('No finished self-hosted install found here. Run npm run setup first.')
  }
  wrangler.useAccount(state.accountId)
  const link = await createSignInLink(
    { wrangler, now: () => new Date() },
    { databaseName: state.databaseName, appUrl: state.appUrl, email },
  )
  print(formatSignInLink(link))
  return 0
}

async function main(argv: string[]): Promise<number> {
  const parsed = parseCliArgs(argv)
  const { command, options } = parsed
  const paths = repoPaths(ROOT)
  const files = createFiles(paths)
  const wrangler = createWrangler({
    run: runCommand,
    nodePath: process.execPath,
    wranglerBin: resolveWranglerBin(paths.workerDir),
    paths,
  })

  if (command === 'doctor') {
    const results = await runDoctor({ wrangler, fetch, loadState: files.loadState })
    print(formatChecks(results))
    return results.every((result) => result.ok) ? 0 : 1
  }

  if (command === 'sign-in-link') {
    return signInLinkCommand(wrangler, files, signInLinkEmail(parsed))
  }

  const prompter = createPrompter(process.stdin, process.stdout)
  try {
    const result = await runSetup(
      {
        wrangler,
        prompter,
        files,
        buildWeb: createWebBuilder(paths),
        fetch,
        log: (line) => print([line]),
        now: () => new Date(),
        sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
        env: process.env,
        nodeVersion: process.version,
        webDist: paths.webDist,
        generateSecret: () => randomBytes(32).toString('base64url'),
      },
      options,
    )
    print(formatSummary(result))
    return 0
  } finally {
    prompter.close()
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    print(formatError(error))
    process.exitCode = 1
  },
)
