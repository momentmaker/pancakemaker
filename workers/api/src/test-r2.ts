export interface TestR2 {
  bucket: R2Bucket
  objects: Map<string, ArrayBuffer>
  failNextPut(): void
}

export function createTestR2(): TestR2 {
  const objects = new Map<string, ArrayBuffer>()
  let failing = false
  const bucket = {
    head: async (key: string) => (objects.has(key) ? { key } : null),
    get: async (key: string) => {
      const bytes = objects.get(key)
      return bytes ? { body: new Response(bytes).body, arrayBuffer: async () => bytes } : null
    },
    put: async (key: string, value: ArrayBuffer) => {
      if (failing) {
        failing = false
        throw new Error('R2 is unavailable')
      }
      objects.set(key, value)
      return { key }
    },
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) objects.delete(key)
    },
  } as unknown as R2Bucket
  return {
    bucket,
    objects,
    failNextPut: () => {
      failing = true
    },
  }
}
