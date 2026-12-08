/**
 * A zip archive of text files, each one deflated as in a workbook (`.xlsx`) unless `methodOf` says it is stored (0). Built
 * for the tests: the CRC fields stay at zero, since the reader of `zip.ts` does not check them. No import, so the tests of
 * `interne/` can load it under Node.
 */
export async function zipOf(files: Record<string, string>, methodOf: (path: string) => 0 | 8 = () => 8): Promise<ArrayBuffer> {
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const [path, text] of Object.entries(files)) {
    const name = new TextEncoder().encode(path)
    const raw = new TextEncoder().encode(text)
    const method = methodOf(path)
    const data = method === 0 ? raw : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
    const local = new Uint8Array(30 + name.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(8, method, true)
    lv.setUint32(18, data.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, name.length, true)
    local.set(name, 30)
    const head = new Uint8Array(46 + name.length)
    const hv = new DataView(head.buffer)
    hv.setUint32(0, 0x02014b50, true)
    hv.setUint16(10, method, true)
    hv.setUint32(20, data.length, true)
    hv.setUint32(24, raw.length, true)
    hv.setUint16(28, name.length, true)
    hv.setUint32(42, offset, true)
    head.set(name, 46)
    parts.push(local, data)
    central.push(head)
    offset += local.length + data.length
  }
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, central.length, true)
  ev.setUint16(10, central.length, true)
  ev.setUint32(12, central.reduce((n, c) => n + c.length, 0), true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + central.reduce((n, c) => n + c.length, 0) + end.length)
  let at = 0
  for (const part of [...parts, ...central, end]) {
    out.set(part, at)
    at += part.length
  }
  return out.buffer
}

/** Where each hand-made part of the test workbook sits in a real `.xlsx`. */
export const WORKBOOK_PATHS: Record<string, string> = {
  'workbook.xml': 'xl/workbook.xml',
  'workbook.xml.rels': 'xl/_rels/workbook.xml.rels',
  'sheet1.xml': 'xl/worksheets/sheet1.xml',
  'sheet2.xml': 'xl/worksheets/sheet2.xml',
  'sharedStrings.xml': 'xl/sharedStrings.xml',
}
