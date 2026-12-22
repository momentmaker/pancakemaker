import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FormInput, FormSelect } from './FormInput.js'
import { Modal } from './Modal.js'

const prototype = HTMLDialogElement.prototype
let closedWhileConnected: boolean[]

beforeEach(() => {
  closedWhileConnected = []
  prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true
  }
  prototype.close = function (this: HTMLDialogElement) {
    closedWhileConnected.push(this.isConnected)
    this.open = false
  }
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(prototype, 'showModal')
  Reflect.deleteProperty(prototype, 'close')
})

function dialog(onClose: () => void) {
  return (
    <Modal open title="Note" onClose={onClose}>
      text
    </Modal>
  )
}

describe('Modal', () => {
  it('closes its dialog before it is removed, without reporting a close', () => {
    // #given
    const onClose = vi.fn()
    const view = render(dialog(onClose))
    const element = screen.getByRole('dialog', { hidden: true })

    // #when
    view.unmount()
    fireEvent(element, new Event('close'))

    // #then
    expect(closedWhileConnected).toEqual([true])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('ignores the late close of a dialog that was opened again', () => {
    // #given
    const onClose = vi.fn()
    render(<StrictMode>{dialog(onClose)}</StrictMode>)

    // #when
    fireEvent(screen.getByRole('dialog', { hidden: true }), new Event('close'))

    // #then
    expect(onClose).not.toHaveBeenCalled()
  })

  it('reports a close by the user', () => {
    // #given
    const onClose = vi.fn()
    render(dialog(onClose))
    const element = screen.getByRole<HTMLDialogElement>('dialog', { hidden: true })

    // #when
    element.open = false
    fireEvent(element, new Event('close'))

    // #then
    expect(onClose).toHaveBeenCalledOnce()
  })

  describe('as the browser focuses its first button on opening', () => {
    beforeEach(() => {
      prototype.showModal = function (this: HTMLDialogElement) {
        this.open = true
        this.querySelector('button')?.focus()
      }
    })

    it('starts in the field that asks for it', () => {
      const form = (open: boolean) => (
        <Modal open={open} title="Add" onClose={vi.fn()}>
          <FormInput label="Name" autoFocus />
        </Modal>
      )
      const view = render(form(false))
      view.rerender(form(true))
      expect(document.activeElement).toBe(screen.getByLabelText('Name'))
    })

    it('starts in the list that asks for it', () => {
      render(
        <Modal open title="Add" onClose={vi.fn()}>
          <FormInput label="Name" />
          <FormSelect label="Category" value="" onChange={vi.fn()} options={[]} autoFocus />
        </Modal>,
      )
      expect(document.activeElement).toBe(screen.getByLabelText('Category'))
    })
  })
})
