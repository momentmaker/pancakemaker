import { beforeEach, describe, expect, it } from 'vitest'
import { createTestD1 } from '../test-d1.js'
import { eraseOldEmails, finishEmail, giveUpEmail, startEmail, type Turn } from './inbox-record.js'

const NOW = new Date('2026-12-24T10:00:00Z')
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const later = (ms: number): Date => new Date(NOW.getTime() + ms)

let db: D1Database

beforeEach(() => {
  db = createTestD1().db
})

const start = (id: string, now = NOW, userId = 'user-1'): Promise<Turn> =>
  startEmail(db, { id, userId }, now)

const finish = (id: string, now = NOW): Promise<unknown> => db.batch([finishEmail(db, id, now)])

async function startMany(count: number, now = NOW): Promise<void> {
  for (let i = 0; i < count; i++) await start(`email-${i}`, now)
}

describe('the turn of an email', () => {
  it('is to start when it’s new', async () => {
    expect(await start('a')).toBe('start')
  })

  it('is busy while a first copy is at work', async () => {
    await start('a')

    expect(await start('a', later(10 * MINUTE))).toBe('busy')
  })

  it('is to start again when the first try was stopped', async () => {
    await start('a')

    expect(await start('a', later(10 * MINUTE + 1))).toBe('start')
  })

  it('is busy again after the new start', async () => {
    await start('a')
    await start('a', later(11 * MINUTE))

    expect(await start('a', later(12 * MINUTE))).toBe('busy')
  })

  it.each([MINUTE, DAY + MINUTE])('is done after it was finished, also %i ms later', async (ms) => {
    await start('a')
    await finish('a')

    expect(await start('a', later(ms))).toBe('done')
  })

  it('is to start at once after giving up', async () => {
    await start('a')
    await giveUpEmail(db, 'a', [], NOW)

    expect(await start('a')).toBe('start')
  })
})

describe('the daily limit', () => {
  it('lets the 50th email of a day start', async () => {
    await startMany(49)

    expect(await start('last')).toBe('start')
  })

  it('stops the 51st, and says that only once', async () => {
    await startMany(50)

    expect([await start('51'), await start('52')]).toEqual(['over_limit', 'over_limit_told'])
  })

  it('doesn’t start a copy of the 51st', async () => {
    await startMany(50)
    await start('51')

    expect(await start('51')).toBe('done')
  })

  it('lets one of the 50 try again', async () => {
    await startMany(50)

    expect(await start('email-7', later(11 * MINUTE))).toBe('start')
  })

  it('counts each person', async () => {
    await startMany(50)

    expect(await start('b', NOW, 'user-2')).toBe('start')
  })

  it('ends when the oldest is a day old', async () => {
    await startMany(50)

    expect([await start('b', later(DAY - 1)), await start('c', later(DAY))]).toEqual([
      'over_limit',
      'start',
    ])
  })

  it('says it again a day later', async () => {
    await startMany(50)
    await start('51')
    for (let i = 0; i < 50; i++) await start(`next-${i}`, later(DAY))

    expect(await start('52', later(DAY))).toBe('over_limit')
  })
})

describe('giving up', () => {
  const addFile = (id: string, userId = 'user-1'): Promise<unknown> =>
    db
      .prepare(
        `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at)
         VALUES (?, ?, 'image/jpeg', 8, ?)`,
      )
      .bind(id, userId, NOW.toISOString())
      .run()

  const removedFiles = async (): Promise<string[]> => {
    const { results } = await db
      .prepare('SELECT id FROM receipt_files WHERE deleted_at IS NOT NULL ORDER BY id')
      .bind()
      .all<{ id: string }>()
    return results.map(({ id }) => id)
  }

  beforeEach(async () => {
    await start('a')
    await addFile('file-1')
    await addFile('file-2')
    await addFile('file-3')
  })

  it('marks the files that it’s given as removed', async () => {
    await giveUpEmail(db, 'a', ['file-1', 'file-3'], NOW)

    expect(await removedFiles()).toEqual(['file-1', 'file-3'])
  })

  it('changes no file once the email is done', async () => {
    await finish('a')
    await giveUpEmail(db, 'a', ['file-1'], NOW)

    expect(await removedFiles()).toEqual([])
  })

  it('leaves an email done that is done', async () => {
    await finish('a')
    await giveUpEmail(db, 'a', ['file-1'], NOW)

    expect(await start('a')).toBe('done')
  })

  it('changes nothing once another try has started', async () => {
    await start('a', later(11 * MINUTE))
    await giveUpEmail(db, 'a', ['file-1'], NOW)

    expect([await removedFiles(), await start('a', later(12 * MINUTE))]).toEqual([[], 'busy'])
  })

  it('never touches the file of another person', async () => {
    await addFile('theirs', 'user-2')
    await giveUpEmail(db, 'a', ['theirs'], NOW)

    expect(await removedFiles()).toEqual([])
  })
})

describe('the clean-up', () => {
  it('erases emails after 30 days', async () => {
    await start('old')
    await start('recent', later(MINUTE))
    await eraseOldEmails(db, later(30 * DAY + 1))

    const { results } = await db.prepare('SELECT id FROM inbox_emails').bind().all()
    expect(results).toEqual([{ id: 'recent' }])
  })
})
