// Cutting service: downloads the GTFS feeds of GTFS_SOURCES once a day, reads them one at a time and writes each
// agency's lines cut by cell of the 1 km grid on the volume the proxy reads. It runs in its own container, with its
// own memory limit, next to the proxy: the proxy never opens a zip.
import { createHash } from 'node:crypto'
import { mkdir, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { readGtfsZip, type GtfsFeed } from '../../src/engine/gtfs.ts'
import { cutFeed, GTFS_FORMAT } from '../../src/engine/gtfsCell.ts'
import { GTFS_SOURCES, type GtfsAgencySource } from '../../src/engine/gtfsSources.ts'
import type { LngLat } from '../../src/engine/types.ts'
import { inQuebec, tileAt, tileKey } from '../../src/state/tiles.ts'
import {
  agencyFileName,
  GTFS_FILE_MAX_BYTES,
  GTFS_STATE_FILE,
  parseAgencyFile,
  readState,
  type GtfsAgencyFile,
  type GtfsAgencyState,
  type GtfsError,
  type GtfsState,
} from './gtfs-volume.ts'

/** An agency is downloaded again at most once per this delay, counted from its last attempt. */
export const DAY_MS = 86_400_000
export const DOWNLOAD_TIMEOUT_MS = 5 * 60_000
export const READ_TIMEOUT_MS = 180_000
export const MAX_REDIRECTS = 3
const REDIRECTS = [301, 302, 303, 307, 308]

class Rejected extends Error {
  readonly code: GtfsError
  constructor(code: GtfsError) {
    super(code)
    this.code = code
  }
}

export interface WorkerDeps {
  /** Folder of the volume shared with the proxy. */
  dir: string
  fetch?: typeof fetch
  now?: () => number
  sources?: readonly GtfsAgencySource[]
  /** Reads a zip; by default in a thread stopped after `READ_TIMEOUT_MS`. */
  read?: (zip: ArrayBuffer) => Promise<GtfsFeed>
  log?: (line: string) => void
}

type Download = { notModified: true } | { notModified: false; bytes: Uint8Array; etag?: string; lastModified?: string }

/** Whether a download may reach `url`: HTTPS, default port, no credentials, and a host of the agency's own list. */
const allowed = (url: URL, source: GtfsAgencySource) => url.protocol === 'https:' && url.port === '' && !url.username && !url.password && source.hosts.includes(url.hostname)

/**
 * Downloads the zip of `source`, following at most `MAX_REDIRECTS` redirects, each one checked like the first address.
 * The size is counted while reading, whatever `Content-Length` says. With `prev`, the request is conditional.
 */
async function download(source: GtfsAgencySource, prev: GtfsAgencyState | null, upstream: typeof fetch): Promise<Download> {
  const headers: Record<string, string> = {}
  if (prev?.etag) headers['if-none-match'] = prev.etag
  if (prev?.lastModified) headers['if-modified-since'] = prev.lastModified
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  let url = new URL(source.url)
  for (let hop = 0; ; hop++) {
    if (!allowed(url, source)) throw new Rejected('redirection')
    const response = await upstream(url.href, { redirect: 'manual', headers, signal }).catch(() => {
      throw new Rejected('telechargement')
    })
    // `cancel()` rejects on a stream already in error: the status and headers still decide the outcome.
    const discard = () => response.body?.cancel().catch(() => {})
    if (REDIRECTS.includes(response.status)) {
      await discard()
      const location = response.headers.get('location')
      if (!location || hop >= MAX_REDIRECTS || !URL.canParse(location, url)) throw new Rejected('redirection')
      url = new URL(location, url)
      continue
    }
    if (response.status === 304 && prev) {
      await discard()
      return { notModified: true }
    }
    if (response.status !== 200 || !response.body) {
      await discard()
      throw new Rejected('telechargement')
    }
    if (Number(response.headers.get('content-length')) > source.maxBytes) {
      await discard()
      throw new Rejected('taille')
    }
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for await (const chunk of response.body) {
        total += chunk.byteLength
        if (total > source.maxBytes) throw new Rejected('taille')
        chunks.push(chunk)
      }
    } catch (error) {
      throw error instanceof Rejected ? error : new Rejected('telechargement')
    }
    const bytes = new Uint8Array(total)
    let at = 0
    for (const chunk of chunks) {
      bytes.set(chunk, at)
      at += chunk.byteLength
    }
    return { notModified: false, bytes, etag: response.headers.get('etag') ?? undefined, lastModified: response.headers.get('last-modified') ?? undefined }
  }
}

/** Cell of a stop, or '' for a stop outside Quebec or without coordinates: the proxy never serves those. */
const cellOf = ([lon, lat]: LngLat) => {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return ''
  const tile = tileAt(lon, lat)
  return inQuebec(tile) ? tileKey(tile) : ''
}

/** Writes through a temporary file and a rename, so the proxy never reads half a file. */
async function writeAtomic(path: string, text: string) {
  await writeFile(`${path}.tmp`, text)
  await rename(`${path}.tmp`, path)
}

const exists = (path: string) => stat(path).then(() => true, () => false)
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10)

/** Updates one agency. Any rejection leaves its previous file in place and records a short code. */
async function update(source: GtfsAgencySource, prev: GtfsAgencyState, deps: Required<WorkerDeps>): Promise<GtfsAgencyState> {
  const attempt = deps.now()
  const path = join(deps.dir, agencyFileName(source))
  const hasFile = await exists(path)
  const next: GtfsAgencyState = { ...prev, lastAttempt: new Date(attempt).toISOString() }
  try {
    const got = await download(source, hasFile ? prev : null, deps.fetch)
    if (got.notModified) {
      deps.log(`${source.id} : inchangé (304)`)
    } else {
      const lastModified = got.lastModified && Number.isFinite(Date.parse(got.lastModified)) ? got.lastModified : undefined
      const sha256 = createHash('sha256').update(got.bytes).digest('hex')
      if (hasFile && sha256 === prev.sha256) {
        deps.log(`${source.id} : fichier identique, non relu`)
      } else {
        if (got.bytes.byteLength < 4 || new DataView(got.bytes.buffer, got.bytes.byteOffset).getUint32(0, true) !== 0x04034b50) throw new Rejected('format')
        const feed = await deps.read(got.bytes.buffer as ArrayBuffer).catch(() => {
          throw new Rejected('format')
        })
        const cells = cutFeed(feed, cellOf)
        cells.delete('')
        const fileDate = isoDay(lastModified ? Date.parse(lastModified) : attempt)
        const file: GtfsAgencyFile = {
          format: GTFS_FORMAT,
          agency: { id: source.id, name: source.name, attribution: source.attribution, fileDate, serviceDate: feed.serviceDate },
          cells: Object.fromEntries(cells),
        }
        const text = JSON.stringify(file)
        if (Buffer.byteLength(text) > GTFS_FILE_MAX_BYTES) throw new Rejected('taille')
        if (!parseAgencyFile(text, source.id)) throw new Rejected('format')
        await writeAtomic(path, text)
        Object.assign(next, { fileDate, serviceDate: feed.serviceDate, sha256 })
        deps.log(`${source.id} : ${cells.size} cases, jour de service ${feed.serviceDate}`)
      }
      next.etag = got.etag
      next.lastModified = lastModified
    }
    next.lastSuccess = new Date(deps.now()).toISOString()
    delete next.error
  } catch (error) {
    if (!(error instanceof Rejected)) throw error
    next.error = error.code
    deps.log(`${source.id} : rejeté (${error.code})`)
  }
  return next
}

/** True once a day has passed since the last attempt, or when that attempt is dated after now (the clock moved back). */
function due(state: GtfsAgencyState | undefined, t: number): boolean {
  const age = state?.lastAttempt ? t - Date.parse(state.lastAttempt) : NaN
  return !(age >= 0 && age < DAY_MS)
}

/**
 * Updates every agency whose last attempt is a day old or more, one after the other. `etat.json` records the attempt
 * before the download, so a service stopped midway (out of memory, restart) waits a day before trying that agency again,
 * and once more with the result. Returns the time at which the next agency is due.
 */
export async function runOnce(options: WorkerDeps): Promise<number> {
  const deps: Required<WorkerDeps> = { fetch: globalThis.fetch, now: Date.now, sources: GTFS_SOURCES, read: readInThread, log: () => {}, ...options }
  await mkdir(deps.dir, { recursive: true })
  const previous = await readState(deps.dir, deps.sources)
  const state: GtfsState = {}
  for (const source of deps.sources) state[source.id] = previous[source.id] ?? {}
  for (const source of deps.sources) {
    if (!due(state[source.id], deps.now())) continue
    state[source.id] = { ...state[source.id], lastAttempt: new Date(deps.now()).toISOString() }
    await writeAtomic(join(deps.dir, GTFS_STATE_FILE), JSON.stringify(state))
    state[source.id] = await update(source, state[source.id], deps)
    await writeAtomic(join(deps.dir, GTFS_STATE_FILE), JSON.stringify(state))
  }
  return Math.min(...deps.sources.map((s) => Date.parse(state[s.id].lastAttempt ?? '') + DAY_MS).filter(Number.isFinite), deps.now() + DAY_MS)
}

const THREAD = 'trafficity-gtfs-read'

/** Reads a zip in a thread of this file, stopped after `timeoutMs`: a stuck read never blocks the next agencies. */
export function readInThread(zip: ArrayBuffer, timeoutMs = READ_TIMEOUT_MS): Promise<GtfsFeed> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { [THREAD]: true } })
    const timer = setTimeout(() => {
      reject(new Error('Lecture trop longue.'))
      void worker.terminate()
    }, timeoutMs)
    worker.once('message', (answer: { feed: GtfsFeed } | { error: string }) => {
      clearTimeout(timer)
      void worker.terminate()
      if ('feed' in answer) resolve(answer.feed)
      else reject(new Error(answer.error))
    })
    worker.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    worker.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Lecture arrêtée (code ${code}).`))
    })
    worker.postMessage(zip, [zip])
  })
}

/** Without `GTFS_ACTIVE=oui`, waits without any download, so that `restart: unless-stopped` does not loop. */
export async function main(env: Record<string, string | undefined>, log = (line: string) => console.log(line)): Promise<void> {
  if (env.GTFS_ACTIVE !== 'oui') {
    log('GTFS_ACTIVE ne vaut pas « oui » : aucun téléchargement.')
    setInterval(() => {}, 2 ** 31 - 1)
    return
  }
  const dir = env.GTFS_DIR || '/data/gtfs'
  for (;;) {
    let next = Date.now() + 3_600_000
    try {
      next = await runOnce({ dir, log })
    } catch (error) {
      log(`Mise à jour interrompue : ${error instanceof Error ? error.message : error}`)
    }
    await new Promise((resolve) => setTimeout(resolve, Math.max(60_000, next - Date.now())))
  }
}

if (!isMainThread && (workerData as Record<string, unknown> | null)?.[THREAD] === true) {
  parentPort!.once('message', (zip: ArrayBuffer) => {
    readGtfsZip(zip).then(
      (feed) => parentPort!.postMessage({ feed }),
      (error) => parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) }),
    )
  })
} else if (import.meta.main) {
  process.on('SIGTERM', () => process.exit(0))
  void main(process.env)
}
