import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { GtfsRoute } from '../../src/engine/gtfs.ts'
import { GTFS_FORMAT, parseGtfsCell, type GtfsCellAgency } from '../../src/engine/gtfsCell.ts'
import { GTFS_SOURCES, type GtfsAgencySource } from '../../src/engine/gtfsSources.ts'

// Files shared by the cutting service (gtfs-worker.ts), which writes them, and the proxy, which reads them on a
// read-only volume: `<id>.json` per agency of GTFS_SOURCES and `etat.json`. No name ever comes from a request.

/** Short codes of a failed update. Nothing else from an error reaches /api/status. */
export const GTFS_ERRORS = ['telechargement', 'redirection', 'taille', 'format'] as const
export type GtfsError = (typeof GTFS_ERRORS)[number]

/** What the cutting service keeps of one agency in `etat.json`. Dates are ISO strings. */
export interface GtfsAgencyState {
  fileDate?: string
  lastSuccess?: string
  lastAttempt?: string
  serviceDate?: string
  etag?: string
  lastModified?: string
  sha256?: string
  error?: GtfsError
}
export type GtfsState = Record<string, GtfsAgencyState>

/** File of one agency: its cells, keyed by `tileKey`. */
export interface GtfsAgencyFile {
  format: typeof GTFS_FORMAT
  agency: Omit<GtfsCellAgency, 'routes'>
  cells: Record<string, GtfsRoute[]>
}

export interface GtfsAgencyStatus {
  fileDate: string | null
  lastSuccess: string | null
  serviceDate: string | null
  /** `perime`: last success more than `GTFS_STALE_MS` ago; `jamais`: no valid file yet. */
  state: 'ok' | 'perime' | 'jamais'
  error?: GtfsError
}

export const GTFS_STATE_FILE = 'etat.json'
export const GTFS_FILE_MAX_BYTES = 32 * 1_048_576
const STATE_MAX_BYTES = 1_048_576
/** The proxy reads the volume again at most this often. */
export const GTFS_RELOAD_MS = 60_000
export const GTFS_STALE_MS = 36 * 3_600_000

export const agencyFileName = (source: GtfsAgencySource) => `${source.id}.json`

/**
 * Checks the file of one agency: format, agency of the expected id, and each cell as `parseGtfsCell` would check the
 * answer that holds it. Gives the JSON of the agency's part of each cell, ready to serve, or null.
 */
export function parseAgencyFile(text: string, id: string): Map<string, string> | null {
  let file: unknown
  try {
    file = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof file !== 'object' || file === null) return null
  const { format, agency, cells } = file as Partial<GtfsAgencyFile>
  if (format !== GTFS_FORMAT || typeof agency !== 'object' || agency === null || agency.id !== id) return null
  if (typeof cells !== 'object' || cells === null || Array.isArray(cells)) return null
  const out = new Map<string, string>()
  for (const [cell, routes] of Object.entries(cells)) {
    const parsed = parseGtfsCell({ format: GTFS_FORMAT, cell, agencies: [{ ...agency, routes }] })
    if (typeof parsed === 'string' || parsed.agencies[0].routes.length === 0) return null
    out.set(cell, JSON.stringify(parsed.agencies[0]))
  }
  return out
}

const isoText = (v: unknown) => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v))
const shortText = (v: unknown) => typeof v === 'string' && v.length <= 300

/** Reads `etat.json` leniently: unknown agencies and fields of the wrong kind are dropped. */
export function parseState(text: string, sources: readonly GtfsAgencySource[] = GTFS_SOURCES): GtfsState {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return {}
  }
  const state: GtfsState = {}
  if (typeof raw !== 'object' || raw === null) return state
  for (const { id } of sources) {
    const entry = (raw as Record<string, unknown>)[id]
    if (typeof entry !== 'object' || entry === null) continue
    const e = entry as Record<string, unknown>
    const out: GtfsAgencyState = {}
    for (const key of ['fileDate', 'lastSuccess', 'lastAttempt', 'serviceDate'] as const) if (isoText(e[key])) out[key] = e[key] as string
    for (const key of ['etag', 'lastModified', 'sha256'] as const) if (shortText(e[key])) out[key] = e[key] as string
    if (GTFS_ERRORS.includes(e.error as GtfsError)) out.error = e.error as GtfsError
    state[id] = out
  }
  return state
}

/** Reads `etat.json` from the volume; an absent, too large or unreadable file gives an empty state. */
export async function readState(dir: string, sources: readonly GtfsAgencySource[] = GTFS_SOURCES): Promise<GtfsState> {
  try {
    const path = join(dir, GTFS_STATE_FILE)
    if ((await stat(path)).size > STATE_MAX_BYTES) return {}
    return parseState(await readFile(path, 'utf8'), sources)
  } catch {
    return {}
  }
}

export interface GtfsVolume {
  /** JSON of each agency's part of the cell, in the order of `GTFS_SOURCES`. Empty when no agency has a stop there. */
  cell(key: string): Promise<string[]>
  status(): Promise<Record<string, GtfsAgencyStatus>>
}

/**
 * The proxy's view of the volume, read again at most once per `GTFS_RELOAD_MS`. A file that is too large or fails its
 * checks is never served: the agency keeps the last valid file read, if any.
 */
export function createGtfsVolume(dir: string, { now = Date.now, sources = GTFS_SOURCES }: { now?: () => number; sources?: readonly GtfsAgencySource[] } = {}): GtfsVolume {
  const files = new Map<string, { mtimeMs: number; size: number; cells: Map<string, string> | null }>()
  let state: GtfsState = {}
  let loadedAt: number | undefined
  let pending: Promise<void> | undefined

  async function load(): Promise<void> {
    const age = loadedAt === undefined ? NaN : now() - loadedAt
    if (age >= 0 && age < GTFS_RELOAD_MS) return
    pending ??= (async () => {
      for (const source of sources) {
        const path = join(dir, agencyFileName(source))
        try {
          const { mtimeMs, size } = await stat(path)
          const old = files.get(source.id)
          if (old && old.mtimeMs === mtimeMs && old.size === size) continue
          const cells = size <= GTFS_FILE_MAX_BYTES ? parseAgencyFile(await readFile(path, 'utf8'), source.id) : null
          files.set(source.id, { mtimeMs, size, cells: cells ?? old?.cells ?? null })
        } catch {
          // Absent or unreadable: the agency keeps what was read before.
        }
      }
      state = await readState(dir, sources)
      loadedAt = now()
    })().finally(() => (pending = undefined))
    return pending
  }

  return {
    async cell(key) {
      await load()
      const out: string[] = []
      for (const source of sources) {
        const part = files.get(source.id)?.cells?.get(key)
        if (part) out.push(part)
      }
      return out
    },
    async status() {
      await load()
      const out: Record<string, GtfsAgencyStatus> = {}
      for (const source of sources) {
        const s = state[source.id] ?? {}
        const age = s.lastSuccess ? now() - Date.parse(s.lastSuccess) : NaN
        const served = Boolean(files.get(source.id)?.cells)
        out[source.id] = {
          fileDate: s.fileDate ?? null,
          lastSuccess: s.lastSuccess ?? null,
          serviceDate: s.serviceDate ?? null,
          state: !served || !s.lastSuccess ? 'jamais' : age >= 0 && age <= GTFS_STALE_MS ? 'ok' : 'perime',
          ...(s.error ? { error: s.error } : {}),
        }
      }
      return out
    },
  }
}
