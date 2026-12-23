import { describe, it, expect } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_NAMES,
  loadStateFile,
  parseState,
  resolveNames,
  saveStateFile,
  type SelfhostState,
} from './state.js'

const STATE: SelfhostState = {
  version: 1,
  accountId: 'acc-1',
  workerName: 'pancakemaker-api',
  databaseName: 'pancakemaker',
  databaseId: 'uuid-1',
  pagesProject: 'pancakemaker',
  appUrl: 'https://pancakemaker-abc.pages.dev',
  apiUrl: 'https://pancakemaker-api.me.workers.dev',
  emailEnabled: false,
}

describe('parseState', () => {
  it('reads a saved install', () => {
    expect(parseState(JSON.stringify(STATE))).toEqual(STATE)
  })

  it('explains that a damaged file isn’t valid JSON', () => {
    expect(() => parseState('{"version": 1,')).toThrow('.selfhost.json isn’t valid')
  })

  it('tells people which flags to repeat if they start over', () => {
    // #when
    const error = (() => {
      try {
        parseState('{')
      } catch (caught) {
        return caught as { hint?: string }
      }
    })()

    // #then
    expect(error?.hint).toContain('--worker-name')
    expect(error?.hint).toContain('--with-ai')
  })

  it('names the field that’s missing', () => {
    const { workerName: _removed, ...withoutWorker } = STATE
    expect(() => parseState(JSON.stringify(withoutWorker))).toThrow('workerName')
  })
})

describe('state files', () => {
  it('returns null when setup hasn’t run', async () => {
    // #given
    const dir = await mkdtemp(join(tmpdir(), 'selfhost-'))

    // #when
    const state = await loadStateFile(join(dir, '.selfhost.json'))

    // #then
    expect(state).toBeNull()
  })

  it('reads back what it saved', async () => {
    // #given
    const path = join(await mkdtemp(join(tmpdir(), 'selfhost-')), '.selfhost.json')
    await saveStateFile(path, STATE)

    // #when
    const state = await loadStateFile(path)

    // #then
    expect(state).toEqual(STATE)
  })
})

describe('receipt settings', () => {
  it('keeps receipt settings, and leaves them out of older files', () => {
    // #given
    const older = {
      version: 1,
      accountId: 'acc-1',
      workerName: 'w',
      databaseName: 'd',
      pagesProject: 'p',
      emailEnabled: false,
    }
    const receipts = { receiptsBucket: 'my-receipts', receiptScanning: true, scansPerMonth: 50 }

    // #then
    expect(parseState(JSON.stringify({ ...older, ...receipts }))).toMatchObject(receipts)
    expect(parseState(JSON.stringify(older)).receiptsBucket).toBeUndefined()
  })
})

describe('AI connection settings', () => {
  it.each([true, false])('reads back %s and the namespace after saving', async (aiConnection) => {
    // #given
    const path = join(await mkdtemp(join(tmpdir(), 'selfhost-')), '.selfhost.json')
    await saveStateFile(path, { ...STATE, aiConnection, aiNamespaceId: 'kv-1' })

    // #when
    const state = await loadStateFile(path)

    // #then
    expect(state).toMatchObject({ aiConnection, aiNamespaceId: 'kv-1' })
  })

  it('leaves the choice out when the AI connection was never turned on', () => {
    expect(parseState(JSON.stringify(STATE)).aiConnection).toBeUndefined()
  })
})

describe('resolveNames', () => {
  it('uses the defaults on a first install', () => {
    expect(resolveNames(null, {})).toEqual(DEFAULT_NAMES)
  })

  it('keeps saved names when no flags are given', () => {
    expect(resolveNames({ ...STATE, workerName: 'ledger-api' }, {}).workerName).toBe('ledger-api')
  })

  it('lets flags override saved names', () => {
    expect(resolveNames(STATE, { databaseName: 'ledger' }).databaseName).toBe('ledger')
  })
})
