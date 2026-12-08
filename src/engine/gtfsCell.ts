import type { GtfsFeed, GtfsRoute } from './gtfs.ts'
import type { LngLat } from './types.ts'

/** Version of the answer of `GET /api/gtfs`, sent in `GTFS_FORMAT_HEADER`: an app that knows another version leaves the answer aside. */
export const GTFS_FORMAT = 1
export const GTFS_FORMAT_HEADER = 'x-gtfs-format'

/** Caps on an answer, which is untrusted data. The body itself is read up to `GTFS_CELL_MAX_BYTES`. */
export const GTFS_CELL_MAX_BYTES = 2_000_000
export const GTFS_MAX_AGENCIES = 32
export const GTFS_MAX_ROUTES = 2_000
export const GTFS_MAX_STOPS = 5_000
export const GTFS_MAX_TEXT = 300

export interface GtfsCellAgency {
  /** Identifier of the agency in `GTFS_SOURCES`. */
  id: string
  name: string
  attribution: string
  /** Date of the zip (YYYY-MM-DD): its `Last-Modified`, or the day it was downloaded. */
  fileDate: string
  /** Typical weekday the reader picked (YYYY-MM-DD). */
  serviceDate: string
  /** Lines with at least one stop in the cell, with their stops in the cell only. `id` is the feed's `route_id`, unique within the agency. */
  routes: GtfsRoute[]
}

export interface GtfsCell {
  format: 1
  /** `tileKey` of the cell. */
  cell: string
  agencies: GtfsCellAgency[]
}

const AGENCY_ID = /^[a-z0-9-]{1,32}$/
const CELL = /^-?\d{1,7}:-?\d{1,7}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown, min = 0): v is string => typeof v === 'string' && v.length >= min && v.length <= GTFS_MAX_TEXT
const isDate = (v: unknown): v is string => {
  if (typeof v !== 'string' || !DATE.test(v)) return false
  const t = Date.parse(`${v}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(v)
}
/** A finite number of 0 or more. */
export const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const isPoint = (v: unknown): v is LngLat =>
  Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number' && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90

function parseRoute(v: unknown): GtfsRoute | string {
  if (!isObject(v)) return 'ligne qui n’est pas un objet'
  const { id, shortName, longName, passagesByHour, minPerKm, stops } = v
  if (!isText(id, 1) || !isText(shortName) || !isText(longName)) return 'identifiant ou nom de ligne invalide'
  if (!Array.isArray(passagesByHour) || passagesByHour.length !== 24 || !passagesByHour.every(isCount)) return `passages par heure invalides pour la ligne ${id}`
  if (minPerKm !== null && !isCount(minPerKm)) return `rythme invalide pour la ligne ${id}`
  if (!Array.isArray(stops) || stops.length === 0 || stops.length > GTFS_MAX_STOPS || !stops.every(isPoint)) return `arrêts invalides pour la ligne ${id}`
  return { id, shortName, longName, passagesByHour: [...passagesByHour], minPerKm, stops: stops.map(([lon, lat]) => [lon, lat] as LngLat) }
}

function parseAgency(v: unknown): GtfsCellAgency | string {
  if (!isObject(v)) return 'société qui n’est pas un objet'
  const { id, name, attribution, fileDate, serviceDate, routes } = v
  if (typeof id !== 'string' || !AGENCY_ID.test(id)) return 'identifiant de société invalide'
  if (!isText(name, 1) || !isText(attribution)) return `nom ou mention invalide pour ${id}`
  if (!isDate(fileDate) || !isDate(serviceDate)) return `date invalide pour ${id}`
  if (!Array.isArray(routes) || routes.length > GTFS_MAX_ROUTES) return `lignes invalides pour ${id}`
  const out: GtfsRoute[] = []
  const seen = new Set<string>()
  for (const r of routes) {
    const route = parseRoute(r)
    if (typeof route === 'string') return route
    if (seen.has(route.id)) return `ligne ${route.id} en double pour ${id}`
    seen.add(route.id)
    out.push(route)
  }
  return { id, name, attribution, fileDate, serviceDate, routes: out }
}

/**
 * Checks an answer of `GET /api/gtfs` and returns a copy that holds only the known fields, or a message saying what is wrong.
 * Every list and text is capped; numbers are finite and not negative; an agency and, within it, a line appear once.
 */
export function parseGtfsCell(value: unknown): GtfsCell | string {
  const fail = (reason: string) => `Horaires GTFS illisibles : ${reason}.`
  if (!isObject(value) || value.format !== GTFS_FORMAT) return fail(`format autre que ${GTFS_FORMAT}`)
  if (typeof value.cell !== 'string' || !CELL.test(value.cell)) return fail('case invalide')
  if (!Array.isArray(value.agencies) || value.agencies.length > GTFS_MAX_AGENCIES) return fail('liste des sociétés invalide')
  const agencies: GtfsCellAgency[] = []
  const seen = new Set<string>()
  for (const a of value.agencies) {
    const agency = parseAgency(a)
    if (typeof agency === 'string') return fail(agency)
    if (seen.has(agency.id)) return fail(`société ${agency.id} en double`)
    seen.add(agency.id)
    agencies.push(agency)
  }
  return { format: GTFS_FORMAT, cell: value.cell, agencies }
}

/**
 * Cuts a feed by cell: each line goes to every cell that holds at least one of its stops, with the stops of that cell
 * only, in their order, and its other fields unchanged. A `route_id` repeated in `routes.txt` keeps its first line.
 */
export function cutFeed(feed: GtfsFeed, cellOf: (p: LngLat) => string): Map<string, GtfsRoute[]> {
  const cells = new Map<string, GtfsRoute[]>()
  const seen = new Set<string>()
  for (const route of feed.routes) {
    if (seen.has(route.id)) continue
    seen.add(route.id)
    const byCell = new Map<string, LngLat[]>()
    for (const p of route.stops) {
      const key = cellOf(p)
      const stops = byCell.get(key)
      if (stops) stops.push(p)
      else byCell.set(key, [p])
    }
    for (const [key, stops] of byCell) {
      const part: GtfsRoute = { ...route, passagesByHour: [...route.passagesByHour], stops }
      const routes = cells.get(key)
      if (routes) routes.push(part)
      else cells.set(key, [part])
    }
  }
  return cells
}
