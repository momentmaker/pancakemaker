import type { Bindings } from '../types.js'

type InboxSettings = 'RECEIPTS' | 'IMAGES' | 'BROWSER'

export type InboxBindings = Bindings & Required<Pick<Bindings, InboxSettings>>

export function inboxIsSetUp(env: Bindings): env is InboxBindings {
  return Boolean(env.RECEIPTS && env.IMAGES && env.BROWSER)
}
