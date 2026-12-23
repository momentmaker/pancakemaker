import { useEffect, useState, type ReactNode } from 'react'
import { ReceiptFileButton } from './ReceiptFileButton'

const hasFiles = ({ dataTransfer }: DragEvent): boolean =>
  dataTransfer?.types.includes('Files') ?? false

const isFolder = (item: DataTransferItem): boolean => item.webkitGetAsEntry()?.isDirectory ?? false

interface FileDrop {
  isOver: boolean
  hadFolder: boolean
  forgetFolder: () => void
}

/**
 * Takes files dropped anywhere in the window, because the browser opens a file that just misses
 * a smaller area, and leaves the page.
 */
function useFileDrop(onFiles: (files: File[]) => void): FileDrop {
  const [isOver, setIsOver] = useState(false)
  const [hadFolder, setHadFolder] = useState(false)

  useEffect(() => {
    const dragOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      setIsOver(true)
    }
    const dragLeave = (event: DragEvent): void => {
      if (event.relatedTarget === null) setIsOver(false)
    }
    const drop = (event: DragEvent): void => {
      if (!hasFiles(event) || !event.dataTransfer) return
      event.preventDefault()
      setIsOver(false)
      const { files, items } = event.dataTransfer
      const folders = [...items].filter(({ kind }) => kind === 'file').map(isFolder)
      setHadFolder(folders.includes(true))
      const dropped = [...files].filter((_, index) => !folders[index])
      if (dropped.length > 0) onFiles(dropped)
    }
    window.addEventListener('dragover', dragOver)
    window.addEventListener('dragleave', dragLeave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', dragOver)
      window.removeEventListener('dragleave', dragLeave)
      window.removeEventListener('drop', drop)
    }
  }, [onFiles])

  return { isOver, hadFolder, forgetFolder: () => setHadFolder(false) }
}

interface ReceiptDropAreaProps {
  onFiles: (files: File[]) => void
  /** Hidden, it still takes dropped files, which a browser would open instead of this page. */
  isHidden: boolean
}

export function ReceiptDropArea({ onFiles, isHidden }: ReceiptDropAreaProps): ReactNode {
  const { isOver, hadFolder, forgetFolder } = useFileDrop(onFiles)
  const folderProblem = hadFolder && (
    <p role="alert" className="mt-2 text-sm text-neon-amber">
      A folder can’t be added. Open the folder and drop the files in it.
    </p>
  )
  if (isHidden) return folderProblem

  function choose(files: File[]): void {
    forgetFolder()
    onFiles(files)
  }

  return (
    <div
      className={`mt-4 rounded-lg border border-dashed px-4 py-6 text-center transition-colors ${
        isOver ? 'border-neon-cyan bg-bg-card' : 'border-border-dim'
      }`}
    >
      <ReceiptFileButton label="Choose files" multiple onFiles={choose} />
      <p className="mt-2 hidden text-sm text-text-secondary pointer-fine:block">
        or drop them anywhere on this page
      </p>
      {folderProblem}
    </div>
  )
}
