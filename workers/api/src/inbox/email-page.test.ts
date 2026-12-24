import { describe, expect, it } from 'vitest'
import { emailPage, hasNumber, type EmailText } from './email-page.js'

const page = (email: Partial<EmailText>): string | null =>
  emailPage({ from: '', date: '', subject: '', html: '', text: '', layout: [], ...email })

const picture = (contentId: string, size = 3): EmailText['layout'][number] => ({
  name: 'a.png',
  contentId,
  type: 'image/png',
  bytes: new Uint8Array(size),
})

describe('the top of the page', () => {
  it('has who sent the email, when, and the subject', () => {
    const sent = page({ from: 'A <a@example.com>', date: 'Thu', subject: 'Receipt', text: 'Hi' })

    expect(sent).toContain(
      '<p><b>From:</b> A &#60;a@example.com&#62;</p><p><b>Date:</b> Thu</p><p><b>Subject:</b> Receipt</p>',
    )
  })

  it('shows HTML in the subject as text', () => {
    expect(page({ subject: '<b>x</b>', text: 'Hi' })).toContain('&#60;b&#62;x&#60;/b&#62;')
  })

  it('leaves out a line without a value', () => {
    expect(page({ date: 'Thu', text: 'Hi' })).not.toContain('Subject:')
  })
})

describe('the content', () => {
  it('shows a picture that came with the email', () => {
    expect(page({ html: '<img src="cid:logo%40x">', layout: [picture('logo@x')] })).toContain(
      '<img src="data:image/png;base64,AAAA">',
    )
  })

  it('leaves a picture that didn’t come as it is', () => {
    expect(page({ html: '<p>5.00</p><img src="cid:logo@x">' })).toContain('<img src="cid:logo@x">')
  })

  it('leaves out pictures over 8 MB in all', () => {
    const large = 5 * 1024 * 1024
    const shown = page({
      html: '<img src="cid:a@x"><img src="cid:b@x"><img src="cid:c@x">',
      layout: [picture('a@x', large), picture('b@x', large), picture('c@x')],
    })

    expect(shown?.match(/cid:\w@x/g)).toEqual(['cid:b@x'])
  })

  it('has no tag that could send the browser somewhere else', () => {
    const shown = page({
      html: '<META http-equiv="refresh" content="0;url=https://example.com/"><base href="https://example.com/"><link rel="preload" href="https://example.com/x"><p>5.00</p>',
    })

    expect(shown).not.toContain('example.com')
  })

  it('has no such tag that only appears when another is taken out', () => {
    const shown = page({ html: '<me<meta>ta http-equiv="refresh" content="0"><p>5.00</p>' })

    expect(shown).not.toContain('<meta http-equiv="refresh"')
  })

  it('has its rules before everything that an email could bring', () => {
    expect(page({ text: 'Hi' })).toMatch(
      /^<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:;/,
    )
  })

  it.each(['合計 500円', 'Итого 500 ₽'])('keeps %s', (text) => {
    expect(page({ html: `<p>${text}</p>` })).toContain(`<p>${text}</p>`)
  })

  it('is the text if there is no HTML', () => {
    expect(page({ text: 'Total\n<5.00>' })).toContain('<div id="plain">Total\n&#60;5.00&#62;</div>')
  })

  it.each(['<p>&nbsp;</p>', '<style>p { color: red }</style>', '<!-- x --><br>'])(
    'is the text if the HTML shows nothing: %s',
    (html) => {
      expect(page({ html, text: 'Total' })).toContain('<div id="plain">Total</div>')
    },
  )
})

describe('an email with nothing to show', () => {
  it.each([
    ['nothing at all', {}],
    ['only spaces', { html: '<div>&nbsp;&#8203;</div>', text: ' \n ' }],
    ['only a style sheet', { html: '<style>p { color: red }</style>' }],
    ['only a subject', { subject: 'Receipt' }],
  ])('has no page with %s', (_, email) => {
    expect(page(email)).toBeNull()
  })
})

describe('hasNumber', () => {
  it.each(['<p>Total 5.00</p>', '<td>¥1,200</td>', '<p>٣٫٥٠</p>'])('finds one in %s', (html) => {
    expect(hasNumber(html)).toBe(true)
  })

  it.each([
    '',
    'Sent from my iPhone',
    '<h1 style="margin:0"><img src="cid:1@x" alt="IMG_1.jpeg"></h1>',
    '<style>p { margin: 0 }</style><!-- 5.00 --><p>Hi&#8203;</p>',
  ])('finds none in %j', (html) => {
    expect(hasNumber(html)).toBe(false)
  })
})
