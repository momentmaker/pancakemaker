export async function loadPdfViewer(): Promise<typeof import('./open-pdf')> {
  const viewer = await import('./open-pdf')
  await viewer.loadWorker()
  return viewer
}
