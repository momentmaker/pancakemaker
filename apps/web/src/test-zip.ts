/** Reads a ZIP that isn't compressed, by its own list of files. */
export async function readZip(zip: Blob): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(await zip.arrayBuffer())
  const view = new DataView(bytes.buffer)
  const end = bytes.length - 22
  const files = new Map<string, Uint8Array>()
  let entry = view.getUint32(end + 16, true)
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    const size = view.getUint32(entry + 24, true)
    const nameLength = view.getUint16(entry + 28, true)
    const extraLength = view.getUint16(entry + 30, true)
    const start = view.getUint32(entry + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(entry + 46, entry + 46 + nameLength))
    const data = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true)
    files.set(name, bytes.slice(data, data + size))
    entry += 46 + nameLength + extraLength
  }
  return files
}
