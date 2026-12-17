import { describe, it, expect } from 'vitest'
import { PassThrough } from 'node:stream'
import { createPrompter } from './prompts.js'

describe('createPrompter', () => {
  it('isn’t interactive when input isn’t a terminal', () => {
    expect(createPrompter(new PassThrough(), new PassThrough()).interactive).toBe(false)
  })

  it('refuses to ask when input isn’t a terminal', async () => {
    // #given
    const prompter = createPrompter(new PassThrough(), new PassThrough())

    // #then
    await expect(prompter.ask('Email? ')).rejects.toThrow('interactive terminal')
  })

  it('reads a typed answer without surrounding spaces', async () => {
    // #given
    const input = Object.assign(new PassThrough(), { isTTY: true })
    const prompter = createPrompter(input, new PassThrough())

    // #when
    const answer = prompter.ask('Email? ')
    input.write('  you@example.com  \n')

    // #then
    expect(await answer).toBe('you@example.com')
    prompter.close()
  })

  it('stops reading the terminal after each answer', async () => {
    // #given
    const input = Object.assign(new PassThrough(), { isTTY: true })
    const prompter = createPrompter(input, new PassThrough())

    // #when
    const answer = prompter.ask('Email? ')
    input.write('you@example.com\n')
    await answer

    // #then
    expect(input.listenerCount('data')).toBe(0)
  })
})
