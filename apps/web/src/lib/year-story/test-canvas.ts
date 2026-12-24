export interface DrawnText {
  text: string
  x: number
  y: number
  width: number
  size: number
}

/** A drawing surface that remembers the text put on it. Jsdom has none of its own. */
export function recordingContext(): { context: CanvasRenderingContext2D; drawn: DrawnText[] } {
  const drawn: DrawnText[] = []
  const state: Record<string, unknown> = { font: '' }
  const size = (): number => Number(/(\d+)px/.exec(String(state.font))?.[1])
  const measure = (text: string): number => [...text].length * size() * 0.5
  const methods: Record<string, unknown> = {
    measureText: (text: string) => ({ width: measure(text) }),
    fillText: (text: string, x: number, y: number) =>
      drawn.push({ text, x, y, width: measure(text), size: size() }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
  }
  const context = new Proxy(state, {
    get: (target, key: string) => methods[key] ?? target[key] ?? (() => undefined),
    set: (target, key: string, value) => {
      target[key] = value
      return true
    },
  })
  return { context: context as unknown as CanvasRenderingContext2D, drawn }
}
