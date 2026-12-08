import { DEFAULT_DEMAND, type Zone } from './demand'
import { haversineM } from './geo'
import { inStudyArea, type StudyArea } from './studyArea'
import type { LngLat } from './types'

/** How a surveyed trip was made: driving a car, riding as a passenger, by bus or train, by bike, on foot, or anything else. */
export type OdMode = 'carDriver' | 'carPassenger' | 'transit' | 'bike' | 'walk' | 'other'
export const OD_MODES: OdMode[] = ['carDriver', 'carPassenger', 'transit', 'bike', 'walk', 'other']
/** Modes whose trips between two places of the sector go through the model's mode choice. Walking and other modes are left out. */
export const OD_PERSON_MODES: OdMode[] = ['carDriver', 'carPassenger', 'transit', 'bike']

/** A survey zone, located by its outline in WGS84 (closed ring, last point equal to the first). */
export interface OdZone {
  id: string
  ring: LngLat[]
}

/** Persons travelling from one survey zone to another, starting in this hour, for this purpose and by this mode. */
export interface OdRow {
  origin: string
  destination: string
  hour: number
  purpose: string
  mode: OdMode
  trips: number
}

export interface OdMatrix {
  source: string
  year: number
  importedAt: string
  zones: OdZone[]
  rows: OdRow[]
  /** Trips per day of the rows dropped at the cut, by the zone of their end that reaches the sector. Absent from matrices saved before it existed: read as 0. */
  dropped?: { zone: string; trips: number }[]
}

export const OD_MAX_TEXT_BYTES = 20 * 1024 * 1024
export const OD_MAX_SAVED_BYTES = 5 * 1024 * 1024
export const OD_MAX_ZONES = 5000
export const OD_MAX_ROWS = 500_000
export const OD_MAX_STRING = 200

const NOT_OD = 'Ce fichier n’est pas une matrice Origine-Destination Trafficity (format « trafficity-od »).'
export const OD_TOO_LARGE = 'Ce fichier dépasse 20 Mo. Gardez les zones autour du secteur étudié.'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= OD_MAX_STRING

function readPoint(p: unknown): LngLat | null {
  if (!Array.isArray(p) || p.length < 2) return null
  const [lon, lat] = p
  if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat)) return null
  return Math.abs(lon) <= 180 && Math.abs(lat) <= 90 ? [lon, lat] : null
}

function readZone(z: unknown, n: number): OdZone {
  if (!isObject(z) || !isText(z.id)) throw new Error(`Zone ${n} : identifiant manquant ou de plus de ${OD_MAX_STRING} caractères.`)
  const ring = Array.isArray(z.ring) ? z.ring.map(readPoint) : []
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (ring.length < 4 || ring.some((p) => p === null) || !first || !last || first[0] !== last[0] || first[1] !== last[1]) {
    throw new Error(`Zone ${n} (${z.id}) : contour illisible. Il faut au moins 4 points [longitude, latitude], le dernier égal au premier.`)
  }
  return { id: z.id, ring: ring as LngLat[] }
}

function readRow(r: unknown, n: number, ids: Set<string>): OdRow {
  const label = `Ligne ${n}`
  if (!isObject(r)) throw new Error(`${label} : illisible.`)
  for (const end of ['origin', 'destination'] as const) {
    const id = r[end]
    if (!isText(id)) throw new Error(`${label} : ${end === 'origin' ? 'origine' : 'destination'} manquante.`)
    if (!ids.has(id)) throw new Error(`${label} : la zone « ${id} » n’est pas dans la liste des zones.`)
  }
  if (!Number.isInteger(r.hour) || (r.hour as number) < 0 || (r.hour as number) > 23) throw new Error(`${label} : heure illisible (entier de 0 à 23).`)
  if (!isText(r.purpose)) throw new Error(`${label} : motif manquant ou de plus de ${OD_MAX_STRING} caractères.`)
  if (!OD_MODES.includes(r.mode as OdMode)) throw new Error(`${label} : mode inconnu. Modes acceptés : ${OD_MODES.join(', ')}.`)
  if (typeof r.trips !== 'number' || !Number.isFinite(r.trips) || r.trips < 0) throw new Error(`${label} : nombre de déplacements illisible (nombre positif ou nul).`)
  return { origin: r.origin as string, destination: r.destination as string, hour: r.hour as number, purpose: r.purpose, mode: r.mode as OdMode, trips: r.trips }
}

/** Checks a matrix field by field and rebuilds it, without the keys it does not know. Throws a message fit for the user. */
function readMatrix(data: Record<string, unknown>, importedAt: string): OdMatrix {
  if (!isText(data.source)) throw new Error(`Source de la matrice manquante ou de plus de ${OD_MAX_STRING} caractères.`)
  const year = data.year
  if (!Number.isInteger(year) || (year as number) < 1900 || (year as number) > 2100) throw new Error('Année de l’enquête illisible : un entier, par exemple 2023.')
  if (!Array.isArray(data.zones) || data.zones.length === 0) throw new Error('La matrice ne contient aucune zone.')
  if (data.zones.length > OD_MAX_ZONES) throw new Error(`La matrice contient ${data.zones.length} zones ; le maximum est ${OD_MAX_ZONES}.`)
  if (!Array.isArray(data.rows) || data.rows.length === 0) throw new Error('La matrice ne contient aucune ligne de déplacements.')
  if (data.rows.length > OD_MAX_ROWS) throw new Error(`La matrice contient ${data.rows.length} lignes ; le maximum est ${OD_MAX_ROWS}.`)
  const zones = data.zones.map((z, k) => readZone(z, k + 1))
  const ids = new Set<string>()
  zones.forEach((z, k) => {
    if (ids.has(z.id)) throw new Error(`Zone ${k + 1} : identifiant « ${z.id} » en double.`)
    ids.add(z.id)
  })
  const rows = data.rows.map((r, k) => readRow(r, k + 1, ids))
  return { source: data.source, year: year as number, importedAt, zones, rows }
}

/** Reads an Origin-Destination file in the `trafficity-od` format (docs/format-od.md). Throws a message fit for the user. */
export function parseOdFile(text: string): OdMatrix {
  if (text.length > OD_MAX_TEXT_BYTES) throw new Error(OD_TOO_LARGE)
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(NOT_OD)
  }
  if (!isObject(data) || data.format !== 'trafficity-od' || !Number.isInteger(data.version) || (data.version as number) < 1) throw new Error(NOT_OD)
  if ((data.version as number) > 1) throw new Error('Cette matrice suit une version plus récente du format. Mettez Trafficity à jour.')
  return readMatrix(data, new Date().toISOString())
}

function readDropped(value: unknown, ids: Set<string>): { zone: string; trips: number }[] {
  if (!Array.isArray(value)) throw new Error('déplacements retirés illisibles')
  return value.map((d) => {
    if (!isObject(d) || !isText(d.zone) || !ids.has(d.zone) || typeof d.trips !== 'number' || !Number.isFinite(d.trips) || d.trips < 0) throw new Error('déplacements retirés illisibles')
    return { zone: d.zone, trips: d.trips }
  })
}

const savedBytes = (od: OdMatrix) => new TextEncoder().encode(JSON.stringify(od)).length

/** Reads the matrix a project file keeps for a sector. Throws a message fit for the user. */
export function readSavedOd(value: unknown): OdMatrix {
  if (!isObject(value) || !isText(value.importedAt)) throw new Error('date d’import manquante')
  const od = readMatrix(value, value.importedAt)
  if (value.dropped !== undefined) od.dropped = readDropped(value.dropped, new Set(od.zones.map((z) => z.id)))
  if (savedBytes(od) > OD_MAX_SAVED_BYTES) throw new Error('plus de 5 Mo')
  return od
}

type Box = [number, number, number, number]

/** West, south, east and north of a ring. */
export function ringBox(ring: LngLat[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of ring) {
    box[0] = Math.min(box[0], x)
    box[1] = Math.min(box[1], y)
    box[2] = Math.max(box[2], x)
    box[3] = Math.max(box[3], y)
  }
  return box
}

/** Whether two boxes have a point in common, edges included. */
export const overlaps = (a: Box, b: Box) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
const inBox = (p: LngLat, b: Box) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]

function inRing(p: LngLat, ring: LngLat[]): boolean {
  let hit = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

/** Area centroid of a closed ring; the mean of its points when it has no area. */
function ringCenter(ring: LngLat[]): LngLat {
  let area = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i]
    const [x1, y1] = ring[i + 1]
    const cross = x0 * y1 - x1 * y0
    area += cross
    cx += (x0 + x1) * cross
    cy += (y0 + y1) * cross
  }
  if (Math.abs(area) > 1e-15) return [cx / (3 * area), cy / (3 * area)]
  const points = ring.slice(0, -1)
  return [points.reduce((s, p) => s + p[0], 0) / points.length, points.reduce((s, p) => s + p[1], 0) / points.length]
}

/**
 * Keeps what a sector can use: the zones that reach one of its cells, the rows with at least one end there, and the zones those rows name.
 * A row with one end outside only counts for car drivers, and a row with both ends outside crosses the sector, which stays to the model:
 * both are dropped. The trips of a dropped row with one end in a zone that reaches a cell stay in `dropped`, by that zone, for the panel's
 * total of trips left out. Throws when no zone reaches the sector or when the result would weigh more than 5 Mo in the project.
 */
export function clipOdMatrix(od: OdMatrix, area: StudyArea): OdMatrix {
  const index = new Map(od.zones.map((z, k) => [z.id, k]))
  const touches = od.zones.map((z) => {
    const box = ringBox(z.ring)
    return area.some((cell) => overlaps(box, cell))
  })
  if (!touches.some(Boolean)) throw new Error('Aucune zone de cette matrice ne touche ce secteur.')
  const inside = (id: string) => touches[index.get(id) ?? -1] === true
  const dropped = new Map((od.dropped ?? []).map((d) => [d.zone, d.trips]))
  const rows = od.rows.filter((r) => {
    const o = inside(r.origin)
    const d = inside(r.destination)
    if (o && d) return true
    if ((o || d) && r.mode === 'carDriver') return true
    if (o || d) {
      const zone = o ? r.origin : r.destination
      dropped.set(zone, (dropped.get(zone) ?? 0) + r.trips)
    }
    return false
  })
  const named = new Set(rows.flatMap((r) => [r.origin, r.destination]))
  const zones = od.zones.filter((z, k) => touches[k] || named.has(z.id))
  const clipped: OdMatrix = { ...od, zones, rows }
  if (dropped.size > 0) clipped.dropped = [...dropped].map(([zone, trips]) => ({ zone, trips }))
  else delete clipped.dropped
  const bytes = savedBytes(clipped)
  if (bytes > OD_MAX_SAVED_BYTES) {
    throw new Error(`Même découpée au secteur, cette matrice pèse ${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo ; un projet en garde 5 Mo au plus. Regroupez des motifs ou des zones éloignées.`)
  }
  return clipped
}


/** Area of a closed ring in square degrees. Only ratios of areas are used: at the scale of a survey zone, they are the ratios in square metres. */
function ringArea(ring: LngLat[]): number {
  let twice = 0
  for (let i = 0; i < ring.length - 1; i++) twice += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
  return Math.abs(twice) / 2
}

/** The part of a closed ring inside a box, as a closed ring (empty when they do not meet). Sutherland-Hodgman: the box is convex. */
function clipToBox(ring: LngLat[], b: Box): LngLat[] {
  const atX = (p: LngLat, q: LngLat, x: number): LngLat => [x, p[1] + ((q[1] - p[1]) * (x - p[0])) / (q[0] - p[0])]
  const atY = (p: LngLat, q: LngLat, y: number): LngLat => [p[0] + ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]), y]
  const sides: [(p: LngLat) => boolean, (p: LngLat, q: LngLat) => LngLat][] = [
    [(p) => p[0] >= b[0], (p, q) => atX(p, q, b[0])],
    [(p) => p[0] <= b[2], (p, q) => atX(p, q, b[2])],
    [(p) => p[1] >= b[1], (p, q) => atY(p, q, b[1])],
    [(p) => p[1] <= b[3], (p, q) => atY(p, q, b[3])],
  ]
  let points = ring.slice(0, -1)
  for (const [keeps, cut] of sides) {
    const kept: LngLat[] = []
    points.forEach((q, k) => {
      const p = points[(k + points.length - 1) % points.length]
      if (keeps(q)) {
        if (!keeps(p)) kept.push(cut(p, q))
        kept.push(q)
      } else if (keeps(p)) kept.push(cut(p, q))
    })
    points = kept
  }
  return points.length > 0 ? [...points, points[0]] : []
}

/** Share of a zone's area that lies in the cells: 1 when every point of its outline is in one cell. The cells meet only along their edges. */
function partIn(ring: LngLat[], cells: StudyArea): number {
  if (cells.some((b) => ring.every((p) => inBox(p, b)))) return 1
  const area = ringArea(ring)
  return area > 0 ? Math.min(1, cells.reduce((sum, b) => sum + ringArea(clipToBox(ring, b)), 0) / area) : 0
}

/** Splits 1 among `items` by `weight`, by `fallback` when no item has any, or evenly. */
function spread(items: number[], weight: (i: number) => number, fallback = weight): [number, number][] {
  const pick = items.some((i) => weight(i) > 0) ? weight : fallback
  const total = items.reduce((s, i) => s + pick(i), 0)
  return items.map((i) => [i, total > 0 ? pick(i) / total : 1 / items.length])
}

/** Where a survey zone's trips land in this run. Each list pairs an engine zone with its share of the zone's trips. */
export interface Place {
  /** Share of the zone's trips that start or end on the sector's cells: its area in the sector when it holds a cell, else 0. */
  inside: number
  /** Cells by homes, for trips leaving the zone; the shares add up to `inside`. */
  leave: [number, number][]
  /** Cells by activity, for trips reaching the zone; the shares add up to `inside`. */
  reach: [number, number][]
  /** Gateways where cars enter the sector, by their entering traffic, for the zone's trips outside the sector that come in as cars. */
  entries: [number, number][]
  /** Open gateways where cars leave the sector, by their leaving traffic, for the zone's trips inside the sector that go out as cars. */
  exits: [number, number][]
}

/**
 * Each cell belongs to the survey zone that holds its centre. A zone with cells keeps the share of its area that lies in the sector, at each
 * end of a trip; the rest of the zone goes through the gateways inside its outline, or the gateway nearest its centre when none is. Cars
 * entering the sector use the gateways cars can enter, by their entering traffic; cars leaving it use the open gateways, by their leaving
 * traffic. A gateway cars can only leave by is never an entry, and one they can only enter by is never an exit. A zone without a cell and
 * centred outside the sector hangs whole on the gateways nearest its centre. A zone without a cell centred in the sector (a park) has no
 * building for its trips to start or end at: it gets nothing. A zone with cells whose share in the sector reaches `whole` counts as whole in
 * the sector: a hand-drawn outline a few metres past the edge opens no gateway.
 */
export function placeZones(zones: Zone[], od: OdMatrix, area: StudyArea, whole: number): Place[] {
  const boxes = od.zones.map((z) => ringBox(z.ring))
  const cells: number[][] = od.zones.map(() => [])
  zones.forEach((z, i) => {
    if (z.kind !== 'internal') return
    const k = od.zones.findIndex((oz, k) => inBox(z.center, boxes[k]) && inRing(z.center, oz.ring))
    if (k >= 0) cells[k].push(i)
  })
  const gateways = zones.flatMap((z, i) => (z.kind === 'gateway' ? [i] : []))
  const open = gateways.filter((g) => zones[g].open)
  const enterable = gateways.filter((g) => zones[g].throughDaily > 0)
  const nearest = (p: LngLat, list: number[]): number[] => {
    let best = -1
    let bestD = Infinity
    for (const g of list) {
      const d = haversineM(p, zones[g].center)
      if (d < bestD) {
        bestD = d
        best = g
      }
    }
    return best >= 0 ? [best] : []
  }
  const entering = (g: number) => zones[g].throughDaily
  const leaving = (g: number) => zones[g].exitDaily
  const within = (k: number, oz: OdMatrix['zones'][number], list: number[]) => list.filter((g) => inBox(zones[g].center, boxes[k]) && inRing(zones[g].center, oz.ring))
  return od.zones.map((oz, k) => {
    const center = ringCenter(oz.ring)
    if (cells[k].length === 0) {
      const outside = !inStudyArea(area, center[0], center[1])
      return { inside: 0, leave: [], reach: [], entries: outside ? spread(nearest(center, enterable), entering) : [], exits: outside ? spread(nearest(center, open), leaving) : [] }
    }
    const part = partIn(oz.ring, area)
    const inside = part >= whole ? 1 : part
    const scaled = (list: [number, number][], by: number) => list.map(([i, w]): [number, number] => [i, w * by])
    const via = (list: number[], weight: (g: number) => number) => {
      const held = within(k, oz, list)
      return inside < 1 ? scaled(spread(held.length > 0 ? held : nearest(center, list), weight), 1 - inside) : []
    }
    return {
      inside,
      leave: scaled(spread(cells[k], (i) => zones[i].homes, (i) => zones[i].activity), inside),
      reach: scaled(spread(cells[k], (i) => zones[i].activity, (i) => zones[i].homes), inside),
      entries: via(enterable, entering),
      exits: via(open, leaving),
    }
  })
}

const shareSum = (list: [number, number][]) => list.reduce((s, [, w]) => s + w, 0)

/** Trips per day the run uses from the matrix, with the same split as `odOverride`. `parts` lists the zones cut by the sector edge. */
export interface OdTotals {
  /** Persons between cells. */
  persons: number
  /** Cars between a cell and a gateway. */
  cars: number
  /** Trips with an end on the sector's cells that the run leaves out: walking, other modes, trips within one cell, trips to the outside other than by car or without a gateway. */
  ignored: number
  purposes: string[]
  parts: { id: string; part: number }[]
}

/** `whole`: share in the sector from which a zone counts as whole in it (`DemandParams.odWholeZoneShare`). */
export function odTotals(zones: Zone[], od: OdMatrix, area: StudyArea, whole = DEFAULT_DEMAND.odWholeZoneShare): OdTotals {
  const places = placeZones(zones, od, area, whole)
  const entries = places.map((p) => shareSum(p.entries))
  const exits = places.map((p) => shareSum(p.exits))
  // A trip that starts and ends in the same cell takes no street: the run leaves it out, like the gravity model.
  const sameCell = places.map((p) => p.leave.reduce((s, [, w], k) => s + w * p.reach[k][1], 0))
  const index = new Map(od.zones.map((z, k) => [z.id, k]))
  const totals: OdTotals = {
    persons: 0,
    cars: 0,
    ignored: 0,
    purposes: [...new Set(od.rows.map((r) => r.purpose))],
    parts: od.zones.flatMap((z, k) => (places[k].leave.length > 0 && places[k].inside < 1 ? [{ id: z.id, part: places[k].inside }] : [])),
  }
  for (const row of od.rows) {
    const o = index.get(row.origin)
    const d = index.get(row.destination)
    if (o === undefined || d === undefined) continue
    const a = places[o].inside
    const b = places[d].inside
    const persons = OD_PERSON_MODES.includes(row.mode) ? row.trips * (a * b - (o === d ? sameCell[o] : 0)) : 0
    const cars = row.mode === 'carDriver' ? row.trips * (a * exits[d] + entries[o] * b) : 0
    totals.persons += persons
    totals.cars += cars
    totals.ignored += row.trips * (1 - (1 - a) * (1 - b)) - persons - cars
  }
  // Rows dropped at the cut had their other end away from the sector: none of their trips enter the run, like a kept row to a zone without a cell.
  for (const { zone, trips } of od.dropped ?? []) {
    const k = index.get(zone)
    if (k !== undefined) totals.ignored += trips * places[k].inside
  }
  return totals
}

export interface OdOverride {
  /** n × n, 1 where the pair follows the matrix instead of the gravity model. */
  covered: Uint8Array
  /** 24 × (n × n): persons per hour between internal zones. */
  person: Float64Array[]
  /** 24 × (n × n): cars per hour between a gateway and an internal zone. */
  external: Float64Array[]
}

/**
 * Puts a survey matrix on the engine's zones of this run, as `placeZones` splits it. Persons go between cells, car drivers between a cell and
 * a gateway. Pairs of covered cells follow the matrix, and so do pairs of a covered cell and a gateway once the matrix puts trips outside the
 * sector; every other pair keeps the gravity model, and so does the traffic crossing the sector.
 */
export function odOverride(zones: Zone[], od: OdMatrix, area: StudyArea, whole = DEFAULT_DEMAND.odWholeZoneShare): OdOverride {
  const n = zones.length
  const covered = new Uint8Array(n * n)
  const person = Array.from({ length: 24 }, () => new Float64Array(n * n))
  const external = Array.from({ length: 24 }, () => new Float64Array(n * n))
  const places = placeZones(zones, od, area, whole)

  const index = new Map(od.zones.map((z, k) => [z.id, k]))
  for (const row of od.rows) {
    const o = index.get(row.origin)
    const d = index.get(row.destination)
    if (o === undefined || d === undefined || row.trips <= 0) continue
    const from = places[o]
    const to = places[d]
    if (OD_PERSON_MODES.includes(row.mode)) {
      const m = person[row.hour]
      for (const [i, wi] of from.leave) for (const [j, wj] of to.reach) if (i !== j) m[i * n + j] += row.trips * wi * wj
    }
    if (row.mode === 'carDriver') {
      const m = external[row.hour]
      for (const [i, wi] of from.leave) for (const [g, wg] of to.exits) m[i * n + g] += row.trips * wi * wg
      for (const [g, wg] of from.entries) for (const [j, wj] of to.reach) m[g * n + j] += row.trips * wg * wj
    }
  }

  const inside = new Uint8Array(n)
  for (const p of places) for (const [i] of p.leave) inside[i] = 1
  const outsideKnown = places.some((p) => p.entries.length > 0 || p.exits.length > 0)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue
      const gi = zones[i].kind === 'gateway'
      const gj = zones[j].kind === 'gateway'
      if ((inside[i] && inside[j]) || (outsideKnown && ((inside[i] && gj) || (gi && inside[j])))) covered[i * n + j] = 1
    }
  }
  return { covered, person, external }
}
