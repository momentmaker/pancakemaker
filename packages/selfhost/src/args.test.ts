import { describe, it, expect } from 'vitest'
import { parseCliArgs, signInLinkEmail } from './args.js'
import { UsageError } from './errors.js'

describe('parseCliArgs', () => {
  it('reads setup flags', () => {
    // #when
    const parsed = parseCliArgs([
      'setup',
      '--yes',
      '--email',
      'you@example.com',
      '--account-id',
      'acc-1',
      '--use-existing',
    ])

    // #then
    expect(parsed).toEqual({
      command: 'setup',
      positionals: [],
      options: {
        yes: true,
        email: 'you@example.com',
        accountId: 'acc-1',
        withEmail: false,
        useExisting: true,
      },
    })
  })

  it('keeps only the origin of --app-url', () => {
    // #when
    const parsed = parseCliArgs(['setup', '--app-url', 'https://money.example.com/some/path'])

    // #then
    expect(parsed.options.appUrl).toBe('https://money.example.com')
  })

  it('rejects an --app-url that isn’t https', () => {
    expect(() => parseCliArgs(['setup', '--app-url', 'http://money.example.com'])).toThrow(
      '--app-url must start with https://',
    )
  })

  it('rejects a worker name Cloudflare won’t accept', () => {
    expect(() => parseCliArgs(['setup', '--worker-name', 'My Worker'])).toThrow('--worker-name')
  })

  it('rejects an unknown command', () => {
    expect(() => parseCliArgs(['deploy'])).toThrow('Unknown command')
  })

  it('rejects an unknown flag', () => {
    expect(() => parseCliArgs(['setup', '--colour'])).toThrow(UsageError)
  })

  it('reads the email for sign-in-link', () => {
    // #when
    const parsed = parseCliArgs(['sign-in-link', 'you@example.com'])

    // #then
    expect(parsed.positionals).toEqual(['you@example.com'])
  })

  it('takes the sign-in-link email from --email too', () => {
    // #when
    const parsed = parseCliArgs(['sign-in-link', '--email', 'you@example.com'])

    // #then
    expect(signInLinkEmail(parsed)).toBe('you@example.com')
  })

  it('reads the receipt flags', () => {
    // #when
    const { options } = parseCliArgs(['setup', '--with-scanning', '--scans-per-month', '50'])

    // #then
    expect(options).toMatchObject({ withScanning: true, scansPerMonth: 50 })
  })

  it.each([
    ['--with-ai', { withAi: true }],
    ['--without-ai', { withoutAi: true }],
  ])('reads %s', (flag, expected) => {
    expect(parseCliArgs(['setup', flag]).options).toMatchObject(expected)
  })

  it('refuses --with-ai together with --without-ai', () => {
    expect(() => parseCliArgs(['setup', '--with-ai', '--without-ai'])).toThrow(UsageError)
  })

  it.each(['0', '1.5', 'many'])('refuses %s as a limit', (value) => {
    expect(() => parseCliArgs(['setup', '--receipt-storage-mb', value])).toThrow(
      '--receipt-storage-mb',
    )
  })
})
