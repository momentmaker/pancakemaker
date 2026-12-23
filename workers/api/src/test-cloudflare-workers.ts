/** Stands in for what only exists inside the Workers runtime. */
export class WorkerEntrypoint {}
export class DurableObject {}

Object.assign(globalThis, {
  Cloudflare: { compatibilityFlags: { global_fetch_strictly_public: true } },
})
