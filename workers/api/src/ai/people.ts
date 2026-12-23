import type { AiLedger } from './ai-ledger.js'
import type { Person } from './ledger-copy.js'
import type { AiBindings } from './setup.js'

export function findPerson(db: D1Database, id: string): Promise<Person | null> {
  return db
    .prepare('SELECT id, email, base_currency, created_at FROM users WHERE id = ?')
    .bind(id)
    .first<Person>()
}

/** The server copy of this person's expenses. */
export function copyOf(env: AiBindings, person: Person): DurableObjectStub<AiLedger> {
  return env.AI_LEDGER.get(env.AI_LEDGER.idFromName(person.id))
}
