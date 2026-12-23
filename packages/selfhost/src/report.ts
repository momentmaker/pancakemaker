import type { CheckResult } from './doctor.js'
import { CliError } from './errors.js'
import { StepError, type SetupResult } from './setup.js'
import { SIGN_IN_LINK_EXPIRY_MINUTES, type SignInLink } from './sign-in.js'

export function formatSignInLink(link: SignInLink): string[] {
  return [
    `Sign in as ${link.email} (works for ${SIGN_IN_LINK_EXPIRY_MINUTES} minutes):`,
    `  ${link.url}`,
    `  Or choose Sign in, enter ${link.email}, then the code ${link.code}.`,
  ]
}

export function formatSummary(result: SetupResult): string[] {
  return [
    '',
    '✓ Pancakemaker is running.',
    '',
    `  App: ${result.appUrl}`,
    `  API: ${result.apiUrl}`,
    ...(result.aiTurnedOff
      ? ['  AI connection: off. Every connected app has stopped working.']
      : []),
    ...result.warnings.flatMap((warning) => ['', `! ${warning}`]),
    ...(result.signInLink ? ['', ...formatSignInLink(result.signInLink)] : []),
    '',
    'Next:',
    '  • Install it on your phone: open the app address in your phone’s browser, then choose Add to Home Screen.',
    '  • Add another device: on a signed-in device, open Settings → Add a device.',
    '  • Add a family member: npm run sign-in-link -- their@email.com',
    ...(result.aiConnection
      ? ['  • Connect an AI app: on a signed-in device, open Settings → AI connection.']
      : []),
    '  • Check on it: npm run doctor',
    '  • Update later: git pull && npm install && npm run setup',
  ]
}

export function formatChecks(results: CheckResult[]): string[] {
  const lines = results.flatMap((result) =>
    result.ok
      ? [`✓ ${result.name}`]
      : [
          `✗ ${result.name}`,
          ...(result.detail ? result.detail.split('\n').map((line) => `    ${line}`) : []),
          ...(result.fix ? [`    Fix: ${result.fix}`] : []),
        ],
  )
  const failures = results.filter((result) => !result.ok).length
  return [
    ...lines,
    '',
    failures === 0
      ? 'Everything looks good.'
      : `${failures} check${failures === 1 ? '' : 's'} failed.`,
  ]
}

export function formatError(error: unknown): string[] {
  if (error instanceof CliError) {
    return [
      `✗ ${error.message}`,
      ...(error.hint ? [`  ${error.hint}`] : []),
      ...(error instanceof StepError ? ['', 'Run npm run doctor for a checkup.'] : []),
    ]
  }
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
  return [`✗ Unexpected error: ${detail}`]
}
