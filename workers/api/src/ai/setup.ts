import type { Bindings } from '../types.js'

type AiSettings = 'AI_LEDGER' | 'OAUTH_KV' | 'API_URL'

export type AiBindings = Bindings & Required<Pick<Bindings, AiSettings>>

export function aiIsSetUp(env: Bindings): env is AiBindings {
  return Boolean(env.AI_LEDGER && env.OAUTH_KV && env.API_URL)
}
