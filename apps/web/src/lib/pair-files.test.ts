import { describe, expect, it } from 'vitest'
import { pairFiles } from './pair-files.js'

const files = (...names: string[]): { name: string }[] => names.map((name) => ({ name }))

const waiting = (...names: string[]): { id: string; file_name: string }[] =>
  names.map((file_name, index) => ({ id: `expected-${index}`, file_name }))

describe('pairFiles', () => {
  it('pairs each file with the expense that has its name', () => {
    // #when
    const result = pairFiles(files('tea.pdf', 'books.jpg'), waiting('books.jpg', 'tea.pdf'))

    // #then
    expect(result).toEqual({
      paired: new Map([
        [0, 'expected-1'],
        [1, 'expected-0'],
      ]),
      unpaired: [],
    })
  })

  it('pairs nothing without files', () => {
    expect(pairFiles([], waiting('tea.pdf'))).toEqual({ paired: new Map(), unpaired: [] })
  })

  it('leaves every file unpaired when nothing waits', () => {
    expect(pairFiles(files('tea.pdf'), [])).toEqual({ paired: new Map(), unpaired: [0] })
  })

  it('leaves files that share a name unpaired', () => {
    // #when
    const result = pairFiles(
      files('image.jpg', 'tea.pdf', 'image.jpg'),
      waiting('image.jpg', 'tea.pdf'),
    )

    // #then
    expect(result).toEqual({ paired: new Map([[1, 'expected-1']]), unpaired: [0, 2] })
  })

  it('leaves a file unpaired when two expenses wait for its name', () => {
    expect(pairFiles(files('image.jpg'), waiting('image.jpg', 'image.jpg')).unpaired).toEqual([0])
  })

  it('takes two kinds of image with one name for the same name', () => {
    expect(pairFiles(files('image.heic', 'image.jpg'), waiting('image.jpg')).unpaired).toEqual([
      0, 1,
    ])
  })

  it.each([
    ['another case', 'TEA.PDF', 'tea.pdf'],
    ['an accent written as two characters', 'cafe\u0301.pdf', 'caf\u00e9.pdf'],
    ['a photo that the phone saved as a JPEG', 'IMG_1.HEIC', 'img_1.jpg'],
    ['a longer JPEG extension', 'tea.jpeg', 'tea.jpg'],
    ['another kind of image', 'tea.webp', 'tea.png'],
    ['the newer photo extension', 'tea.heif', 'tea.heic'],
    ['spaces around the name', ' tea.pdf', 'tea.pdf '],
  ])('pairs %s', (_, name, expected) => {
    expect(pairFiles(files(name), waiting(expected)).paired).toEqual(new Map([[0, 'expected-0']]))
  })

  it.each([
    ['a PDF with an image', 'tea.pdf', 'tea.jpg'],
    ['an image with a PDF', 'tea.jpg', 'tea.pdf'],
    ['an image with a name without an extension', 'tea.jpg', 'tea'],
    ['a name that only contains the other one', 'tea.jpg', 'green tea.jpg'],
    ['names with and without an accent', 'cafe.pdf', 'café.pdf'],
  ])('never pairs %s', (_, name, expected) => {
    expect(pairFiles(files(name), waiting(expected)).unpaired).toEqual([0])
  })
})
