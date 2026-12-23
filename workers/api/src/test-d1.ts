import { readdirSync, readFileSync } from 'node:fs'
import BetterSqlite3 from 'better-sqlite3'

export interface TestD1 {
  db: D1Database
  insertSyncEntry(entry: {
    id: string
    user_id: string
    server_timestamp: string
    table_name?: string
  }): void
  insertAuthToken(token: {
    id: string
    email: string
    token: string
    code?: string
    expiresAt?: string
  }): void
  authTokenCount(): number
}

/** A database on which something else happens right after the sign-in code or link is looked up. */
export function interruptTokenLookup(
  db: D1Database,
  interruption: () => Promise<unknown>,
): D1Database {
  return {
    ...db,
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => {
        const statement = db.prepare(sql).bind(...params)
        if (!sql.startsWith('SELECT id, email, expires_at')) return statement
        return {
          ...statement,
          first: async () => {
            const row = await statement.first()
            await interruption()
            return row
          },
        }
      },
    }),
  } as unknown as D1Database
}

export function readMigrations(): { file: string; sql: string }[] {
  const directory = new URL('../migrations/', import.meta.url)
  return readdirSync(directory)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => ({ file, sql: readFileSync(new URL(file, directory), 'utf8') }))
}

export function createTestD1(): TestD1 {
  const sqlite = new BetterSqlite3(':memory:')
  for (const { sql } of readMigrations()) sqlite.exec(sql)

  const boundStatement = (sql: string, params: unknown[]) => {
    const statement = sqlite.prepare(sql)
    return {
      all: async () => ({ results: statement.all(...params) }),
      first: async () => statement.get(...params) ?? null,
      run: async () => {
        statement.run(...params)
        return { success: true }
      },
      runNow: () => {
        if (statement.reader) return { results: statement.all(...params) }
        statement.run(...params)
        return { results: [] }
      },
    }
  }

  const db = {
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => boundStatement(sql, params),
    }),
    batch: async (statements: { runNow: () => unknown }[]) =>
      sqlite.transaction(() => statements.map((statement) => statement.runNow()))(),
  } as unknown as D1Database

  const insertSync = sqlite.prepare(
    `INSERT INTO sync_log (id, user_id, table_name, record_id, action, payload, local_timestamp, server_timestamp, synced_at)
     VALUES (?, ?, ?, ?, 'create', '{}', ?, ?, ?)`,
  )
  const insertToken = sqlite.prepare(
    `INSERT INTO auth_tokens (id, email, token, code, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z')`,
  )
  const countTokens = sqlite.prepare('SELECT COUNT(*) AS n FROM auth_tokens')

  return {
    db,
    insertSyncEntry: ({ id, user_id, server_timestamp, table_name = 'expenses' }) => {
      insertSync.run(
        id,
        user_id,
        table_name,
        id,
        server_timestamp,
        server_timestamp,
        server_timestamp,
      )
    },
    insertAuthToken: ({
      id,
      email,
      token,
      code = null,
      expiresAt = '2099-01-01T00:00:00.000Z',
    }) => {
      insertToken.run(id, email, token, code, expiresAt)
    },
    authTokenCount: () => (countTokens.get() as { n: number }).n,
  }
}
