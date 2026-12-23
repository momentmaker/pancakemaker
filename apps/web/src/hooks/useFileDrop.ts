import { useEffect, useState } from 'react'

const hasFiles = ({ dataTransfer }: DragEvent): boolean =>
  dataTransfer?.types.includes('Files') ?? false

const isFolder = (item: DataTransferItem): boolean => item.webkitGetAsEntry()?.isDirectory ?? false

interface FileDrop {
  isOver: boolean
  hadFolder: boolean
}

/**
 * Takes files dropped anywhere in the window, because the browser opens a file that just misses
 * a smaller area, and leaves the page.
 */
export function useFileDrop(onFiles: (files: File[]) => void): FileDrop {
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

  return { isOver, hadFolder }
}
