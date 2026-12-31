import { describe, expect, it } from 'vitest'
import { textBox, type PageView } from './text-box.js'

const WIDTH = 600
const HEIGHT = 800
/** 100 long and 10 high. It starts 200 from the left and 300 from the top, as it is seen. */
const SEEN = { left: 200 / WIDTH, top: 290.5 / HEIGHT, width: 100 / WIDTH, height: 12 / HEIGHT }

const view = (convert: PageView['convertToViewportPoint']): PageView => ({
  width: WIDTH,
  height: HEIGHT,
  convertToViewportPoint: convert,
})

describe('textBox', () => {
  it.each([
    ['upright', [10, 0, 0, 10, 200, 500], view((x, y) => [x, HEIGHT - y])],
    ['turned a quarter', [0, 10, -10, 0, 300, 200], view((x, y) => [y, x])],
    ['upside down', [-10, 0, 0, -10, 400, 300], view((x, y) => [WIDTH - x, y])],
    ['turned three quarters', [0, -10, 10, 0, 500, 400], view((x, y) => [WIDTH - y, HEIGHT - x])],
  ])('is around the text of a page that is stored %s', (_, transform, page) => {
    // #when
    const box = textBox({ transform, width: 100, height: 10 }, page)

    // #then
    expect(box.left).toBeCloseTo(SEEN.left)
    expect(box.top).toBeCloseTo(SEEN.top)
    expect(box.width).toBeCloseTo(SEEN.width)
    expect(box.height).toBeCloseTo(SEEN.height)
  })
})
