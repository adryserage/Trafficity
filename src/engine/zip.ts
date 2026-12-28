interface ZipEntry {
  name: string
  method: number
  data: Uint8Array<ArrayBuffer>
}

const DAMAGED = 'Archive zip abîmée ou incomplète. Téléchargez-la de nouveau.'
const ZIP64 = 'Format ZIP64 non pris en charge. Refaites l’archive avec un outil de compression courant.'
/** What a ZIP64 archive writes in place of an offset or a size kept in its own records. */
const IN_ZIP64 = 0xffffffff

/** Lists the entries of a zip archive (central directory), without decompressing anything. */
function zipEntries(buffer: ArrayBuffer): ZipEntry[] {
  try {
    return readDirectory(buffer)
  } catch (error) {
    // A cut or altered directory points outside the file.
    throw error instanceof RangeError ? new Error(DAMAGED, { cause: error }) : error
  }
}

function readDirectory(buffer: ArrayBuffer): ZipEntry[] {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  let end = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('Ce fichier n’est pas une archive zip.')
  const count = view.getUint16(end + 10, true)
  let p = view.getUint32(end + 16, true)
  if (p === IN_ZIP64) throw new Error(ZIP64)
  const decoder = new TextDecoder()
  const entries: ZipEntry[] = []
  for (let k = 0; k < count; k++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error(DAMAGED)
    const method = view.getUint16(p + 10, true)
    const compressed = view.getUint32(p + 20, true)
    const nameLength = view.getUint16(p + 28, true)
    const extraLength = view.getUint16(p + 30, true)
    const commentLength = view.getUint16(p + 32, true)
    const local = view.getUint32(p + 42, true)
    if (compressed === IN_ZIP64 || local === IN_ZIP64) throw new Error(ZIP64)
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength)).split('/').pop() ?? ''
    p += 46 + nameLength + extraLength + commentLength
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    // Without these checks, the shifted or shortened data of a stored entry would be read as if it were whole.
    if (view.getUint32(local, true) !== 0x04034b50 || dataStart + compressed > bytes.length) throw new Error(DAMAGED)
    entries.push({ name, method, data: bytes.subarray(dataStart, dataStart + compressed) })
  }
  return entries
}

function decompressed(entry: ZipEntry): ReadableStream<Uint8Array> {
  if (entry.method === 0) return new Blob([entry.data]).stream()
  if (entry.method !== 8) throw new Error(`Compression zip non prise en charge (${entry.method}).`)
  const reader = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  // The platform's own errors on damaged data are in English, or have no text at all.
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch (error) {
        controller.error(new Error(DAMAGED, { cause: error }))
      }
    },
    cancel: (reason) => reader.cancel(reason),
  })
}

/**
 * Streams the text of one zip entry in chunks, so a file of hundreds of megabytes is never held whole.
 * Returns null when the archive has no such entry.
 */
export function zipTextStream(buffer: ArrayBuffer, name: string): ReadableStream<string> | null {
  const entry = zipEntries(buffer).find((e) => e.name === name)
  return entry ? decompressed(entry).pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>) : null
}

/**
 * Reads the text files of a zip archive with the platform's own `DecompressionStream`; no dependency. Files are keyed by base
 * name: when two folders hold the same one, the first entry wins, as in `zipTextStream`. The result has no prototype, so
 * `__proto__` is a key like any other and a name the archive lacks reads as undefined, `constructor` included.
 */
export async function readZipText(buffer: ArrayBuffer, wanted: (name: string) => boolean): Promise<Record<string, string>> {
  const out: Record<string, string> = Object.create(null)
  const decoder = new TextDecoder()
  for (const entry of zipEntries(buffer)) {
    if (Object.hasOwn(out, entry.name) || !wanted(entry.name)) continue
    out[entry.name] = decoder.decode(await new Response(decompressed(entry)).arrayBuffer())
  }
  return out
}
