import { useContext, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { ToastHostContext } from '../hooks/useUndo'

interface ModalProps {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  busy?: boolean
  wide?: boolean
}

export function Modal({ open, onClose, title, children, busy, wide }: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const setToastHost = useContext(ToastHostContext)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      // Opening a dialog moves focus to its first button, whatever had it before.
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    } else {
      if (typeof dialog.close === 'function') dialog.close()
    }
  }, [open])

  // A dialog removed while open drops focus to the body. Closing it first returns focus.
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    return () => {
      if (dialog?.open && typeof dialog.close === 'function') dialog.close()
    }
  }, [])

  return (
    <dialog
      ref={dialogRef}
      aria-label={title}
      onCancel={(event) => {
        if (busy) event.preventDefault()
      }}
      // The close event arrives late. By then the dialog may be gone or open again.
      onClose={({ currentTarget }) => {
        if (currentTarget.isConnected && !currentTarget.open) onClose()
      }}
      className={`m-auto w-full ${wide ? 'max-w-3xl' : 'max-w-md'} rounded-lg border border-border-dim bg-bg-secondary p-0 text-text-primary backdrop:bg-black/60 backdrop:backdrop-blur-sm`}
    >
      <div className="flex items-center justify-between border-b border-border-dim px-5 py-4">
        <h2 className="font-mono text-lg font-semibold text-neon-cyan">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="rounded p-1 text-text-muted transition-colors hover:text-text-primary"
          aria-label="Close"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path
              d="M15 5L5 15M5 5l10 10"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
      <div className="px-5 py-4">{children}</div>
      {open && setToastHost && <div ref={setToastHost} />}
    </dialog>
  )
}
