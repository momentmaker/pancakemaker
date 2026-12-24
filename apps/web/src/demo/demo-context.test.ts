import { afterEach, expect, it, vi } from 'vitest'
import { appAddress } from './demo-context.js'

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['demo.pancakemaker.com', 'https://pancakemaker.com/'],
  ['pancakemaker.com', '/'],
])('leads from the demo at %s to the app at %s', (hostname, address) => {
  vi.stubGlobal('window', { location: { hostname } })
  expect(appAddress()).toBe(address)
})
