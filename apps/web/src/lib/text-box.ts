import type { Box } from './find-amount'

/** How far letters reach below and above their baseline, as parts of the font size. */
const DESCENT = 0.25
const ASCENT = 0.95

export interface TextRun {
  /** Where the text runs, where its letters point up, and where it starts, in the PDF's points. */
  transform: number[]
  width: number
  height: number
}

export interface PageView {
  width: number
  height: number
  convertToViewportPoint: (x: number, y: number) => number[]
}

function unit(x: number, y: number): [number, number] {
  const length = Math.hypot(x, y) || 1
  return [x / length, y / length]
}

/** The box around a text, also on a page that is stored turned. */
export function textBox({ transform, width, height }: TextRun, view: PageView): Box {
  const [a, b, c, d, startX, startY] = transform
  const [alongX, alongY] = unit(a, b)
  const [upX, upY] = unit(c, d)
  const corners = [0, width].flatMap((along) =>
    [-DESCENT * height, ASCENT * height].map((up) =>
      view.convertToViewportPoint(
        startX + alongX * along + upX * up,
        startY + alongY * along + upY * up,
      ),
    ),
  )
  const xs = corners.map(([x]) => x)
  const ys = corners.map(([, y]) => y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  return {
    left: left / view.width,
    top: top / view.height,
    width: (Math.max(...xs) - left) / view.width,
    height: (Math.max(...ys) - top) / view.height,
  }
}
