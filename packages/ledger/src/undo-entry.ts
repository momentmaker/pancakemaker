export interface UndoEntry {
  message: string
  undo: () => Promise<void>
}
