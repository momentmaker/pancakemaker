import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('index.html', () => {
  it('loads nothing from other websites', () => {
    // #given
    const page = new DOMParser().parseFromString(readFileSync('index.html', 'utf-8'), 'text/html')

    // #when
    const loaded = [
      ...page.querySelectorAll('script[src], img[src], link[href]:not([rel="canonical"])'),
    ].map((element) => element.getAttribute('src') ?? element.getAttribute('href'))

    // #then
    expect(loaded.filter((address) => /^(https?:)?\/\//.test(address ?? ''))).toEqual([])
  })
})
