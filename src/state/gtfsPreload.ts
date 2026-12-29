import { osmProxyUrl } from '../config'
import { GTFS_CELL_MAX_BYTES, GTFS_FORMAT, GTFS_FORMAT_HEADER, parseGtfsCell, type GtfsCell, type GtfsCellAgency } from '../engine/gtfsCell'
import type { GtfsRoute } from '../engine/gtfs'
import type { LngLat } from '../engine/types'
import { tileBbox, tileKey, type Tile } from './tiles'

/** Where the app asks the timetables of a 1 km cell. Another source plugs in here without touching the merge of the cells. */
export interface GtfsSource {
  /** Named in the notice when it fails. */
  label: string
  /** The timetables of the cell, checked by `parseGtfsCell`. Rejects with a readable message. */
  cell(tile: Tile, signal: AbortSignal): Promise<GtfsCell>
}

/** Off by default: only `VITE_GTFS_PRELOAD=1` lets the app ask for timetables. */
export const gtfsPreloadEnabled = (): boolean => import.meta.env?.VITE_GTFS_PRELOAD === '1'

let chosen: GtfsSource | null = null

/** Puts `source` in place of the proxy's; null puts the proxy back. */
export function setGtfsSource(source: GtfsSource | null): void {
  chosen = source
}

/** The source to ask, or null: preload off, or no proxy address (`npm run dev` without a proxy). */
export function gtfsSource(): GtfsSource | null {
  if (!gtfsPreloadEnabled()) return null
  if (chosen) return chosen
  const base = osmProxyUrl()
  return base ? proxySource(base) : null
}

/** Reads the body of `response`, counted while it arrives and refused past `maxBytes`. No body reads as an empty text. */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error(`réponse de plus de ${maxBytes / 1_000_000} Mo.`)
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxBytes) {
      void reader.cancel()
      throw new Error(`réponse de plus de ${maxBytes / 1_000_000} Mo.`)
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/** The project's OSM proxy, at the address the app already asks for OpenStreetMap: `GET /api/gtfs?bbox=…`. */
function proxySource(base: string): GtfsSource {
  return {
    label: 'serveur OpenStreetMap du projet',
    async cell(tile, signal) {
      const response = await fetch(`${base}/api/gtfs?bbox=${tileBbox(tile).join(',')}`, { signal }).catch(() => {
        throw new Error('serveur injoignable.')
      })
      if (!response.ok) throw new Error(`le serveur a répondu ${response.status}.`)
      const format = response.headers.get(GTFS_FORMAT_HEADER)
      if (format !== String(GTFS_FORMAT)) {
        throw new Error(Number(format) > GTFS_FORMAT ? 'horaires d’une version plus récente de Trafficity : mettez l’application à jour.' : 'format des horaires inconnu.')
      }
      let value: unknown
      try {
        value = JSON.parse(await readCapped(response, GTFS_CELL_MAX_BYTES))
      } catch (error) {
        // A body cut on the way gives the browser's own `TypeError`, in English.
        if (error instanceof SyntaxError || error instanceof TypeError) throw new Error('réponse illisible.')
        throw error
      }
      const cell = parseGtfsCell(value)
      if (typeof cell === 'string') throw new Error(cell)
      if (cell.cell !== tileKey(tile)) throw new Error('réponse pour une autre case.')
      return cell
    },
  }
}

const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The most recent file first, then the latest typical day: the copy of an agency that names it. */
const fresher = (a: GtfsCellAgency, b: GtfsCellAgency) => byCodeUnits(b.fileDate, a.fileDate) || byCodeUnits(b.serviceDate, a.serviceDate)

/**
 * The agencies of the cells of a sector or a group, as one feed each: a line once per (`agency.id`, `route.id`), with the
 * stops of every cell, none twice. The result depends neither on the order of the cells nor on a cell given twice. When
 * the cells hold an agency from different files, the most recent file names the agency and gives each line it holds its
 * number, names and timetable; the stops of every file stay. Agencies and lines come in the order of the cells, by key,
 * so a single cell keeps its own order.
 */
export function mergeCells(cells: GtfsCell[]): GtfsCellAgency[] {
  const sorted = [...cells].sort((a, b) => byCodeUnits(a.cell, b.cell) || byCodeUnits(JSON.stringify(a), JSON.stringify(b)))
  const merged = new Map<string, { head: GtfsCellAgency; routes: Map<string, { from: GtfsCellAgency; route: GtfsRoute; stops: Map<string, LngLat> }> }>()
  for (const cell of sorted) {
    for (const agency of cell.agencies) {
      let into = merged.get(agency.id)
      if (!into) merged.set(agency.id, (into = { head: agency, routes: new Map() }))
      else if (fresher(agency, into.head) < 0) into.head = agency
      for (const route of agency.routes) {
        let line = into.routes.get(route.id)
        if (!line) into.routes.set(route.id, (line = { from: agency, route, stops: new Map() }))
        else if (fresher(agency, line.from) < 0) Object.assign(line, { from: agency, route })
        for (const p of route.stops) if (!line.stops.has(`${p[0]},${p[1]}`)) line.stops.set(`${p[0]},${p[1]}`, [p[0], p[1]])
      }
    }
  }
  return [...merged.values()].map(({ head, routes }) => ({
    id: head.id,
    name: head.name,
    attribution: head.attribution,
    fileDate: head.fileDate,
    serviceDate: head.serviceDate,
    routes: [...routes.values()].map(({ route, stops }) => ({ ...route, passagesByHour: [...route.passagesByHour], stops: [...stops.values()] })),
  }))
}
