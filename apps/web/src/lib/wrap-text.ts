/**
 * Breaks a text into lines between words, or inside a word that is wider than a line. With `most`,
 * the last line that is allowed ends in "…" when there is more.
 */
export function wrapText(text: string, fits: (text: string) => boolean, most = Infinity): string[] {
  const lines: string[] = []
  let line: string[] = []
  const characters = new Intl.Segmenter('en', { granularity: 'grapheme' })
  for (const { segment } of characters.segment(text.replace(/\s+/g, ' ').trim())) {
    if (line.length > 0 && !fits([...line, segment].join(''))) {
      if (lines.length + 1 === most) {
        while (line.length > 1 && !fits(`${line.join('').trimEnd()}…`)) line.pop()
        return [...lines, `${line.join('').trimEnd()}…`]
      }
      const space = segment === ' ' ? line.length : line.lastIndexOf(' ')
      const end = space > 0 ? space : line.length
      lines.push(line.slice(0, end).join(''))
      line = line.slice(end + 1)
    }
    if (segment !== ' ' || line.length > 0) line.push(segment)
  }
  return line.length > 0 ? [...lines, line.join('')] : lines
}
