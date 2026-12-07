import { LocalProjection, polylineLengthM } from './geo'
import { turnLanesFromTags } from './turnLanes'
import { parseHighway, parseTruckAccess, ROAD_CLASSES } from './roadClasses'
import { DEFAULT_CYCLE_S, DEFAULT_MAIN_GREEN, type ActivityKind, type ActivityPoint, type CalmingKind, type PoleKind, type StopControl, type TurnBan, type BikeInfra, type BikeStation, type Building, type BuildingKind, type BusStop, type Crossing, type LanduseZone, type LngLat, type Network, type ParkingKind, type ParkingLot, type ParkingSide, type StreetParking, type RoadClass, type RoadNode, type Segment, type SignalPlan, type SignalSource, type TransitLine } from './types'

import { OSM_PROXY_URL, OVERPASS_URLS } from '../config'
import { contextQuery, streetsQuery, type Bbox } from './overpassQueries'
import { QUERY_HASH_HEADER, queryHash } from './queryHash'
import { boxAround, clipToArea, inStudyArea, studyCells, type StudyArea } from './studyArea'

/** Overpass servers, tried in order (see `config.ts`). */
export const OVERPASS_ENDPOINTS = OVERPASS_URLS

export { contextQuery, streetsQuery } from './overpassQueries'
export { clipToBox } from './studyArea'

/** Typical answer sizes for a dense 1 km² (Plateau-Mont-Royal, measured): used to turn bytes received into a percentage. */
export const EXPECTED_BYTES = { streets: 1_100_000, context: 2_100_000 }

interface OverpassNode {
  type: 'node'
  id: number
  lat: number
  lon: number
  tags?: Record<string, string>
}

interface OverpassWay {
  type: 'way'
  id: number
  nodes: number[]
  geometry?: { lat: number; lon: number }[]
  tags?: Record<string, string>
}

interface OverpassRelation {
  type: 'relation'
  id: number
  members: { type: string; ref: number; role: string }[]
  tags?: Record<string, string>
}

export interface OverpassResponse {
  elements: (OverpassNode | OverpassWay | OverpassRelation)[]
  /** Set by Overpass when the query failed midway (timeout, memory): `elements` is then partial. */
  remark?: string
}

async function readWithProgress(response: Response, onBytes: (bytes: number) => void): Promise<string> {
  if (!response.body) return response.text()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    received += value.length
    onBytes(received)
  }
  const all = new Uint8Array(received)
  let offset = 0
  for (const c of chunks) {
    all.set(c, offset)
    offset += c.length
  }
  return new TextDecoder().decode(all)
}

/** Per-server limit in ms, above the query's `[timeout:90]` so a server still computing is not cut off. */
export const OVERPASS_SERVER_TIMEOUT_MS = 100_000

/** Asks one server at a time and moves to the next only when the previous fails (error status, network error, truncated JSON or no complete answer within `timeoutMs`). */
export async function fetchOverpass(
  query: string,
  onBytes: (bytes: number) => void = () => {},
  timeoutMs: number = OVERPASS_SERVER_TIMEOUT_MS,
): Promise<OverpassResponse> {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(endpoint, { method: 'POST', body: new URLSearchParams({ data: query }), signal: controller.signal })
      if (!response.ok) continue
      return JSON.parse(await readWithProgress(response, onBytes)) as OverpassResponse
    } catch {
      continue
    } finally {
      clearTimeout(timer)
    }
  }
  throw new Error('Les serveurs OpenStreetMap ne répondent pas pour le moment. Réessayez dans une minute.')
}

export type QueryKind = 'streets' | 'context'

/** Names of the two kinds in the OSM proxy's `type` parameter. */
const PROXY_TYPE: Record<QueryKind, string> = { streets: 'rues', context: 'contexte' }

/**
 * One kind of data for one 1 km cell. With `VITE_OSM_PROXY_URL` (web demo), asks our proxy, which builds the
 * Overpass query itself: no Overpass QL leaves the browser. Without it, sends the query to the Overpass servers.
 */
export async function fetchCell(
  kind: QueryKind,
  bbox: Bbox,
  onBytes: (bytes: number) => void = () => {},
  { proxyUrl = OSM_PROXY_URL, timeoutMs = OVERPASS_SERVER_TIMEOUT_MS } = {},
): Promise<OverpassResponse> {
  if (!proxyUrl) return fetchOverpass(kind === 'streets' ? streetsQuery(bbox) : contextQuery(bbox), onBytes, timeoutMs)
  const unavailable = () => new Error('Le serveur OpenStreetMap ne répond pas pour le moment. Réessayez dans une minute.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${proxyUrl}/api/cell?type=${PROXY_TYPE[kind]}&bbox=${bbox.join(',')}`, { signal: controller.signal }).catch(() => null)
    if (response?.status === 429) throw new Error('Trop d’imports en peu de temps. Attendez une minute, puis réessayez.')
    if (!response?.ok) throw unavailable()
    const proxyHash = response.headers.get(QUERY_HASH_HEADER)
    if (proxyHash && proxyHash !== queryHash(kind === 'streets' ? streetsQuery(bbox) : contextQuery(bbox))) {
      throw new Error('Le serveur OpenStreetMap n’est pas à jour avec cette version de l’application : les données reçues seraient incomplètes. Réessayez plus tard.')
    }
    const text = await readWithProgress(response, onBytes).catch(() => {
      throw unavailable()
    })
    try {
      return JSON.parse(text) as OverpassResponse
    } catch {
      throw unavailable()
    }
  } finally {
    clearTimeout(timer)
  }
}

export function parseMaxspeed(value: string | undefined): number | null {
  if (!value) return null
  const zones: Record<string, number> = { 'CA:urban': 50, 'CA:rural': 80, 'CA:QC:urban': 50, 'CA:QC:rural': 90, walk: 10 }
  if (value in zones) return zones[value]
  const match = /^(\d+(?:\.\d+)?)\s*(mph|km\/h|kmh)?/.exec(value.trim())
  if (!match) return null
  const speed = Number(match[1])
  return match[2] === 'mph' ? Math.round(speed * 1.609) : speed
}

type Travel = 'both' | 'forward' | 'backward'

function carTravel(tags: Record<string, string>, motorway: boolean): Travel {
  const oneway = tags.oneway
  if (oneway === '-1' || oneway === 'reverse') return 'backward'
  if (oneway === 'yes' || oneway === '1' || oneway === 'true') return 'forward'
  if (oneway === 'no') return 'both'
  if (tags.junction === 'roundabout' || tags.junction === 'circular' || motorway) return 'forward'
  return 'both'
}

/** Car lanes in one direction. `bus` reserved lanes are taken out of a mapped lane count, never out of the class default. */
function lanes(tags: Record<string, string>, travel: Travel, fallback: number, forward: boolean, bus = 0): number {
  if (travel === (forward ? 'backward' : 'forward')) return 0
  const directional = Number(tags[forward ? 'lanes:forward' : 'lanes:backward'])
  if (Number.isFinite(directional) && directional > 0) return Math.max(1, directional - bus)
  const total = Number(tags.lanes)
  if (Number.isFinite(total) && total > 0) return Math.max(1, (travel === 'both' ? Math.max(1, Math.floor(total / 2)) : total) - bus)
  return fallback
}

const positiveInt = (v: string | undefined): number => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** Lanes reserved for buses in each direction, from `busway*` and `lanes:bus*`. Two-way streets with only a total `lanes:bus` split it evenly. On a one-way street, `busway=opposite_lane` and the `lanes:bus` of the opposing direction are contraflow lanes and stay in the opposing direction. */
export function busLanes(tags: Record<string, string>, travel: Travel): { forward: number; backward: number } {
  const isLane = (v: string | undefined) => v === 'lane'
  const dirF = positiveInt(tags['lanes:bus:forward'])
  const dirB = positiveInt(tags['lanes:bus:backward'])
  const total = positiveInt(tags['lanes:bus'])
  if (travel !== 'both') {
    const oneWayForward = travel === 'forward'
    const along = Math.max(
      isLane(tags.busway) || isLane(tags['busway:both']) || isLane(tags['busway:right']) || isLane(tags['busway:left']) ? 1 : 0,
      oneWayForward ? dirF : dirB,
      total,
    )
    const contra = Math.max(tags.busway === 'opposite_lane' ? 1 : 0, oneWayForward ? dirB : dirF)
    return oneWayForward ? { forward: along, backward: contra } : { forward: contra, backward: along }
  }
  let forward = 0
  let backward = 0
  if (isLane(tags.busway) || isLane(tags['busway:both'])) {
    forward = 1
    backward = 1
  }
  if (tags.busway === 'opposite_lane') backward = 1
  if (isLane(tags['busway:right'])) forward = 1
  if (isLane(tags['busway:left'])) backward = 1
  if (dirF || dirB) {
    forward = dirF || forward
    backward = dirB || backward
  } else if (total) {
    const half = Math.floor(total / 2)
    if (half) forward = backward = half
  }
  return { forward, backward }
}

function bikeInfra(tags: Record<string, string>): BikeInfra {
  const values = [tags.cycleway, tags['cycleway:both'], tags['cycleway:right'], tags['cycleway:left']]
  if (values.includes('track') || values.includes('separate')) return 'track'
  // A shared lane (sharrow) is only a painted marking, not a cycling facility.
  if (values.some((v) => v === 'lane' || v === 'share_busway')) return 'lane'
  return 'none'
}

const RESIDENTIAL = new Set(['house', 'residential', 'apartments', 'detached', 'semidetached_house', 'terrace', 'dormitory', 'bungalow', 'duplex', 'triplex'])
const COMMERCIAL = new Set(['commercial', 'retail', 'supermarket', 'office', 'hotel', 'kiosk', 'mall'])
const INDUSTRIAL = new Set(['industrial', 'warehouse', 'factory', 'manufacture', 'hangar', 'storage_tank'])
const IGNORED = new Set(['garage', 'garages', 'shed', 'roof', 'carport', 'construction', 'ruins', 'no'])

export function buildingKind(tag: string): BuildingKind | null {
  if (IGNORED.has(tag)) return null
  if (RESIDENTIAL.has(tag)) return 'residential'
  if (COMMERCIAL.has(tag)) return 'commercial'
  if (INDUSTRIAL.has(tag)) return 'industrial'
  return 'other'
}

function ringArea(ring: LngLat[], proj: LocalProjection): number {
  let area = 0
  for (let k = 1; k < ring.length; k++) {
    area += proj.x(ring[k - 1][0]) * proj.y(ring[k][1]) - proj.x(ring[k][0]) * proj.y(ring[k - 1][1])
  }
  return Math.abs(area) / 2
}

/**
 * Turns one Overpass answer into a sector network. Streets are cut at the sector edge,
 * and the last node inside becomes a gateway where outside traffic enters and leaves.
 */
interface Parsed {
  roadWays: { way: OverpassWay; coords: LngLat[] }[]
  buildings: Building[]
  activityPoints: ActivityPoint[]
  parkingLots: ParkingLot[]
  relations: OverpassRelation[]
  signalPoints: LngLat[]
  stopPoints: { at: LngLat; all: boolean; yield: boolean }[]
  busStops: BusStop[]
  bikeStations: BikeStation[]
  zones: LanduseZone[]
  crossingPoints: { at: LngLat; kind?: string; signalised: boolean }[]
  calmingPoints: { at: LngLat; kind: CalmingKind }[]
  levelCrossingPoints: LngLat[]
}

/** OSM `traffic_calming` values grouped by what they do to a car's speed. */
export function calmingKind(value: string | undefined): CalmingKind | undefined {
  if (!value || value === 'no') return undefined
  if (value === 'bump' || value === 'hump') return 'bump'
  if (value === 'table' || value === 'raised_crossing') return 'table'
  if (value === 'cushion') return 'cushion'
  if (value === 'chicane' || value === 'choker' || value === 'island') return 'chicane'
  return 'other'
}

const POLE_AMENITIES = new Map<string, PoleKind>([
  ['school', 'school'],
  ['hospital', 'hospital'],
  ['college', 'college'],
  ['university', 'university'],
])

function activityKind(amenity: string | undefined): ActivityKind {
  return (amenity && POLE_AMENITIES.get(amenity)) || 'other'
}

function parseElements(response: OverpassResponse, area: StudyArea, proj: LocalProjection): Parsed {
  const inside = (lon: number, lat: number) => inStudyArea(area, lon, lat)
  const out: Parsed = { roadWays: [], buildings: [], activityPoints: [], parkingLots: [], relations: [], signalPoints: [], stopPoints: [], calmingPoints: [], levelCrossingPoints: [], crossingPoints: [], busStops: [], bikeStations: [], zones: [] }
  // A way matching two queries (`building=parking` + `amenity=parking`) comes back twice.
  const seenWays = new Set<number>()
  for (const element of response.elements) {
    if (element.type === 'way') {
      if (seenWays.has(element.id)) continue
      seenWays.add(element.id)
    }
    if (element.type === 'node') {
      if (!inside(element.lon, element.lat)) continue
      if (element.tags?.traffic_calming) out.calmingPoints.push({ at: [element.lon, element.lat], kind: calmingKind(element.tags.traffic_calming) ?? 'other' })
      if (element.tags?.highway === 'traffic_signals') out.signalPoints.push([element.lon, element.lat])
      else if (element.tags?.highway === 'stop') out.stopPoints.push({ at: [element.lon, element.lat], all: element.tags.stop === 'all', yield: false })
      else if (element.tags?.highway === 'give_way') out.stopPoints.push({ at: [element.lon, element.lat], all: false, yield: true })
      else if (element.tags?.highway === 'crossing') {
        const kind = element.tags.crossing
        out.crossingPoints.push({ at: [element.lon, element.lat], kind, signalised: kind === 'traffic_signals' || element.tags['crossing:signals'] === 'yes' })
      } else if (element.tags?.railway === 'level_crossing') out.levelCrossingPoints.push([element.lon, element.lat])
      else if (element.tags?.highway === 'bus_stop') out.busStops.push({ at: [element.lon, element.lat], name: element.tags.name ?? '' })
      else if (element.tags?.amenity === 'bicycle_rental') {
        const capacity = Number(element.tags.capacity)
        out.bikeStations.push({ at: [element.lon, element.lat], name: element.tags.name ?? '', ...(Number.isFinite(capacity) && capacity > 0 ? { capacity } : {}) })
      } else if (element.tags?.amenity === 'parking') out.parkingLots.push(parkingLot(element.id, [element.lon, element.lat], element.tags, null))
      else if (!element.tags?.traffic_calming) out.activityPoints.push({ at: [element.lon, element.lat], kind: activityKind(element.tags?.amenity) })
    } else if (element.type === 'relation') out.relations.push(element)
    else if (element.type === 'way' && element.geometry) {
      const tags = element.tags ?? {}
      const coords = element.geometry.map((g) => [g.lon, g.lat] as LngLat)
      if (tags.amenity === 'parking' && coords.length >= 4) {
        const center: LngLat = [coords.reduce((a, c) => a + c[0], 0) / coords.length, coords.reduce((a, c) => a + c[1], 0) / coords.length]
        if (inside(center[0], center[1])) out.parkingLots.push(parkingLot(element.id, center, tags, ringArea(coords, proj)))
      }
      if (tags.building) {
        const kind = buildingKind(tags.building)
        if (!kind || coords.length < 4) continue
        const center: LngLat = [coords.reduce((a, c) => a + c[0], 0) / coords.length, coords.reduce((a, c) => a + c[1], 0) / coords.length]
        if (!inside(center[0], center[1])) continue
        const levels = Number(tags['building:levels'])
        const floors = Number.isFinite(levels) && levels > 0 ? levels : kind === 'residential' ? 2 : 1
        out.buildings.push({ id: element.id, kind, center, floorM2: ringArea(coords, proj) * floors, ring: coords })
      } else if (tags.landuse) {
        if (coords.length >= 4) out.zones.push({ landuse: tags.landuse, ring: coords })
      } else if (tags.highway && element.nodes.length === coords.length) out.roadWays.push({ way: element, coords })
    }
  }
  for (const b of out.buildings) {
    if (b.kind !== 'other') continue
    const zone = out.zones.find((z) => inRing(b.center, z.ring))
    if (zone) b.landuse = zone.landuse
  }
  return out
}

function inRing(p: LngLat, ring: LngLat[]): boolean {
  let hit = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

/** OSM bus stops that the GTFS import does not already hold (a feed stop within 30 m replaces the OSM one). */
export function osmBusStops(network: Network): BusStop[] {
  const stops = network.busStops ?? []
  const feed = network.transitLines.flatMap((l) => l.gtfs?.stops ?? [])
  if (!network.gtfs || !feed.length) return stops
  const proj = new LocalProjection((network.bbox[0] + network.bbox[2]) / 2, (network.bbox[1] + network.bbox[3]) / 2)
  return stops.filter((b) => feed.every((f) => Math.hypot(proj.x(b.at[0]) - proj.x(f[0]), proj.y(b.at[1]) - proj.y(f[1])) >= 30))
}

/** Floor area in m² of one parking space with its share of the aisle, used when OSM has no `capacity`. */
export const PARKING_M2_PER_SPACE = 25
/** Levels assumed for a multi-storey car park without `parking:levels`. */
export const DEFAULT_PARKING_LEVELS = 2

const PARKING_KINDS: Record<string, ParkingKind> = { surface: 'surface', 'multi-storey': 'multi-storey', underground: 'underground' }

/** A car park from its tags. `areaM2` is the polygon area, null for a mapped point. A point without `capacity` has no basis for an estimate: 0, flagged as estimated. */
function parkingLot(id: number, center: LngLat, tags: Record<string, string>, areaM2: number | null): ParkingLot {
  const kind = PARKING_KINDS[tags.parking ?? ''] ?? 'other'
  const mapped = Number(tags.capacity)
  const hasCapacity = Number.isFinite(mapped) && mapped > 0
  const levels = Number(tags['parking:levels'])
  const floors = kind === 'multi-storey' ? (Number.isFinite(levels) && levels > 0 ? levels : DEFAULT_PARKING_LEVELS) : 1
  const capacity = hasCapacity ? Math.round(mapped) : areaM2 === null ? 0 : Math.round((areaM2 * floors) / PARKING_M2_PER_SPACE)
  return { id, center, kind, capacity, capacityEstimated: !hasCapacity, access: tags.access ?? '' }
}

/** Lane widths kept from OpenStreetMap, metres: the range the HCM lane width factor covers. */
export const MIN_LANE_WIDTH_M = 2.4
export const MAX_LANE_WIDTH_M = 4.8

/** A width in metres (`3.5`, `3.5 m`), or NaN for anything else. */
function metres(value: string | undefined): number {
  const match = /^\s*(\d+(?:\.\d+)?)\s*m?\s*$/.exec(value ?? '')
  return match ? Number(match[1]) : NaN
}

/**
 * Mean lane width of a street, metres: the mean of `width:lanes`, otherwise `width` over its total lane count.
 * Undefined when OSM gives neither, or when the width falls outside 2.4 to 4.8 m.
 */
export function laneWidthM(tags: Record<string, string>, totalLanes: number): number | undefined {
  const perLane = (tags['width:lanes'] ?? '').split('|').map(metres).filter((w) => w > 0)
  const total = metres(tags.width)
  const width = perLane.length > 0 ? perLane.reduce((a, b) => a + b, 0) / perLane.length : totalLanes > 0 && total > 0 ? total / totalLanes : NaN
  return width >= MIN_LANE_WIDTH_M && width <= MAX_LANE_WIDTH_M ? width : undefined
}

/** Street classes where parking is allowed by default: local streets. Parking is banned by default on autoroutes, routes and artères. */
const PARKING_BY_DEFAULT = new Set<RoadClass>(['tertiary', 'unclassified', 'residential', 'living_street'])

/** What a street class gets when OSM has no parking tag, on each side. */
export function defaultParkingSide(roadClass: RoadClass, ramp: boolean): ParkingSide {
  return !ramp && PARKING_BY_DEFAULT.has(roadClass) ? 'parallel' : 'none'
}

function parseParkingSide(value: string | undefined): ParkingSide | null {
  if (!value) return null
  if (value === 'parallel' || value === 'diagonal' || value === 'perpendicular') return value
  if (value === 'marked' || value === 'yes' || value === 'on_street') return 'parallel'
  return 'none'
}

/** `parking:lane:left|right|both` (and `parking:lane`) by side; a side OSM does not describe gets the class default. */
export function streetParking(tags: Record<string, string>, roadClass: RoadClass, ramp: boolean): StreetParking {
  const both = parseParkingSide(tags['parking:lane:both'] ?? tags['parking:lane'])
  const left = parseParkingSide(tags['parking:lane:left']) ?? both
  const right = parseParkingSide(tags['parking:lane:right']) ?? both
  const fallback = defaultParkingSide(roadClass, ramp)
  return { left: left ?? fallback, right: right ?? fallback, source: left === null && right === null ? 'default' : 'osm' }
}

function transitLinesOf(relations: OverpassRelation[], segments: Segment[]): TransitLine[] {
  const roadWayIds = new Set(segments.map((sg) => sg.wayId))
  return relations
    .filter((r) => r.tags?.type !== 'restriction' && r.tags?.route)
    .map((r) => ({
      id: r.id,
      ref: r.tags?.ref ?? '',
      name: r.tags?.name ?? r.tags?.ref ?? 'Ligne',
      wayIds: r.members.filter((m) => m.type === 'way').map((m) => m.ref),
    }))
    .filter((l) => l.wayIds.some((id) => roadWayIds.has(id)))
}

/** Adds the second download (buildings, shops, bus routes) to a sector built from its streets. */
export function addContext(network: Network, response: OverpassResponse): Network {
  const [w, s, e, n] = network.bbox
  const parsed = parseElements(response, studyCells(network), new LocalProjection((w + e) / 2, (s + n) / 2))
  return {
    ...network,
    buildings: parsed.buildings,
    activityPoints: parsed.activityPoints,
    busStops: parsed.busStops,
    bikeStations: parsed.bikeStations,
    landuseZones: parsed.zones,
    parkingLots: parsed.parkingLots,
    transitLines: transitLinesOf(parsed.relations, network.segments),
    contextLoaded: true,
    importedAt: new Date().toISOString(),
  }
}

/**
 * Turns an Overpass answer into a sector network. Streets are clipped at the sector edge,
 * and the point where a street crosses the edge becomes a gateway where outside traffic enters and leaves.
 */
export function buildNetwork(response: OverpassResponse, bbox: Bbox, citySignals: LngLat[] = []): Network {
  return buildIn(response, [bbox], bbox, citySignals)
}

/** Most cells a group of sectors holds. */
export const MAX_GROUP_CELLS = 4

/**
 * The answers of several cells as one, each element once: a street crossing the limit between two cells comes back from
 * both. Elements are sorted by type then id, so the order of the answers changes nothing. Two copies of one element that
 * differ keep the longer (a node read with its tags rather than its bare position), then the first in text order.
 */
export function mergeResponses(responses: readonly OverpassResponse[]): OverpassResponse {
  type Element = OverpassResponse['elements'][number]
  const kept = new Map<string, Element>()
  for (const response of responses) {
    if (response.remark !== undefined) throw new Error('Une réponse OpenStreetMap est incomplète : le serveur s’est arrêté en cours de route.')
    for (const element of response.elements) {
      const key = `${element.type}:${element.id}`
      const current = kept.get(key)
      if (!current) {
        kept.set(key, element)
        continue
      }
      const a = JSON.stringify(current)
      const b = JSON.stringify(element)
      if (b.length > a.length || (b.length === a.length && b < a)) kept.set(key, element)
    }
  }
  const rank: Record<Element['type'], number> = { node: 0, way: 1, relation: 2 }
  return { elements: [...kept.values()].sort((a, b) => rank[a.type] - rank[b.type] || a.id - b.id) }
}

/**
 * The network of a group of 1 to 4 cells from the street answer of each cell. A street crossing the limit between two cells
 * of the group stays in one piece: it is cut, with a gateway, only where it leaves the union of the cells. `bbox` is the
 * rectangle around the cells; `cells` lists them, south then west first, from two cells on. One cell gives `buildNetwork`.
 */
export function buildGroupNetwork(streets: readonly OverpassResponse[], cells: readonly Bbox[], citySignals: LngLat[] = []): Network {
  if (cells.length < 1 || cells.length > MAX_GROUP_CELLS) throw new Error(`Un groupe compte de 1 à ${MAX_GROUP_CELLS} cases.`)
  if (streets.length !== cells.length) throw new Error('Il faut une réponse OpenStreetMap par case du groupe.')
  if (cells.length === 1) return buildNetwork(streets[0], cells[0], citySignals)
  const sorted = [...cells].sort((a, b) => a[1] - b[1] || a[0] - b[0]).map((c): Bbox => [c[0], c[1], c[2], c[3]])
  const bbox = boxAround(sorted)
  return { ...buildIn(mergeResponses(streets), sorted, bbox, citySignals), cells: sorted }
}

/** The network of the streets inside `area`, the union of its cells, with `bbox` around them. */
function buildIn(response: OverpassResponse, area: StudyArea, bbox: Bbox, citySignals: LngLat[]): Network {
  const [w, s, e, n] = bbox
  const proj = new LocalProjection((w + e) / 2, (s + n) / 2)
  const inside = (lon: number, lat: number) => inStudyArea(area, lon, lat)
  const { roadWays, buildings, activityPoints, parkingLots, relations, signalPoints, stopPoints, calmingPoints, levelCrossingPoints, crossingPoints, busStops, bikeStations, zones } = parseElements(response, area, proj)

  // Nodes shared by several ways, or ending a way, are intersections.
  const usage = new Map<number, number>()
  for (const { way } of roadWays) {
    way.nodes.forEach((id, i) => usage.set(id, (usage.get(id) ?? 0) + (i === 0 || i === way.nodes.length - 1 ? 2 : 1)))
  }

  const nodes: RoadNode[] = []
  const nodeIndex = new Map<number, number>()
  const graphNode = (osmId: number, at: LngLat): number => {
    let index = nodeIndex.get(osmId)
    if (index === undefined) {
      index = nodes.length
      nodes.push({ lon: at[0], lat: at[1], gateway: false })
      nodeIndex.set(osmId, index)
    }
    return index
  }

  // Points where a way crosses the sector edge, keyed by position: never by an OSM id, so turn restrictions ignore them.
  const edgeIndex = new Map<string, number>()
  const edgeNode = (at: LngLat): number => {
    const key = `${at[0]},${at[1]}`
    let index = edgeIndex.get(key)
    if (index === undefined) {
      index = nodes.length
      nodes.push({ lon: at[0], lat: at[1], gateway: false })
      edgeIndex.set(key, index)
    }
    return index
  }

  const segments: Segment[] = []
  for (const { way, coords } of roadWays) {
    const tags = way.tags ?? {}
    const highway = parseHighway(tags.highway, tags)
    if (!highway) continue
    if (tags.access === 'no' || tags.access === 'private') continue
    const spec = ROAD_CLASSES[highway.roadClass]
    const travel = spec.cars ? carTravel(tags, highway.roadClass === 'motorway' && !highway.ramp) : 'both'
    const speedKmh = parseMaxspeed(tags.maxspeed) ?? (highway.ramp ? Math.min(spec.speedKmh, 60) : spec.speedKmh)
    const fallbackLanes = highway.ramp ? 1 : spec.lanesPerDirection
    const bike: BikeInfra = highway.roadClass === 'cycleway' ? 'path' : bikeInfra(tags)
    const truckAccess = parseTruckAccess(tags)
    const bus = spec.cars ? busLanes(tags, travel) : { forward: 0, backward: 0 }
    const lanesForward = spec.cars ? lanes(tags, travel, fallbackLanes, true, bus.forward) : 0
    const lanesBackward = spec.cars ? lanes(tags, travel, fallbackLanes, false, bus.backward) : 0
    const contraflow = tags['oneway:bicycle'] === 'no' || tags['cycleway'] === 'opposite_lane' || tags['cycleway'] === 'opposite'
    const mappedLanes = Number(tags.lanes)
    const laneWidth = spec.cars ? laneWidthM(tags, Number.isFinite(mappedLanes) && mappedLanes > 0 ? mappedLanes : lanesForward + lanesBackward + bus.forward + bus.backward) : undefined

    // Pieces of the way inside the sector, clipped at the edge. A point where the way crosses the edge is a graph
    // node of its own and, on a street open to cars, a gateway where outside traffic enters and leaves.
    let pts: LngLat[] = []
    let ids: (number | undefined)[] = []
    const gates: number[] = []
    const nodeAt = (k: number) => (ids[k] === undefined ? edgeNode(pts[k]) : graphNode(ids[k]!, pts[k]))
    const pushSegment = (piece: LngLat[], a: number, b: number, onEdge: boolean) => {
      const length = polylineLengthM(piece)
      if (a === b || length === 0 || (length < 0.5 && !onEdge)) return
      segments.push({
        id: segments.length,
        from: a,
        to: b,
        coords: piece,
        wayId: way.id,
        name: tags.name ?? tags.ref ?? '',
        roadClass: highway.roadClass,
        ramp: highway.ramp,
        lanesForward,
        lanesBackward,
        ...(bus.forward || bus.backward ? { busLanesForward: bus.forward, busLanesBackward: bus.backward } : {}),
        turnLanesForward: turnLanesFromTags(tags, travel, lanesForward, true, bus.forward),
        turnLanesBackward: turnLanesFromTags(tags, travel, lanesBackward, false, bus.backward),
        speedKmh,
        bike,
        bikeContraflow: contraflow,
        trucks: truckAccess,
        ...(calmingKind(tags.traffic_calming) ? { calming: calmingKind(tags.traffic_calming) } : {}),
        parking: streetParking(tags, highway.roadClass, highway.ramp),
        ...(laneWidth !== undefined ? { laneWidthM: laneWidth } : {}),
      })
    }
    const flush = () => {
      if (pts.length >= 2) {
        let start = 0
        for (let k = 1; k < pts.length; k++) {
          const isSplit = k === pts.length - 1 || (ids[k] !== undefined && (usage.get(ids[k]!) ?? 0) > 1)
          if (!isSplit) continue
          const a = nodeAt(start)
          const b = nodeAt(k)
          const onEdge = ids[start] === undefined || ids[k] === undefined
          if (a === b && k - start >= 2) {
            // A loop tied to the network by one node: cut it at a middle node so it keeps its two halves.
            const mid = (start + k) >> 1
            const m = nodeAt(mid)
            pushSegment(pts.slice(start, mid + 1), a, m, onEdge)
            pushSegment(pts.slice(mid, k + 1), m, b, onEdge)
          } else pushSegment(pts.slice(start, k + 1), a, b, onEdge)
          start = k
        }
      }
      if (spec.cars) for (const k of gates) if (k < pts.length && (pts.length >= 2 || ids[k] !== undefined)) nodes[nodeAt(k)].gateway = true
      pts = []
      ids = []
      gates.length = 0
    }
    const add = (at: LngLat, id: number | undefined, gateway = false) => {
      const last = pts[pts.length - 1]
      if (id === undefined && last && last[0] === at[0] && last[1] === at[1]) {
        if (gateway) gates.push(pts.length - 1)
        return
      }
      if (gateway) gates.push(pts.length)
      pts.push(at)
      ids.push(id)
    }
    if (coords.length > 0 && inside(coords[0][0], coords[0][1])) add(coords[0], way.nodes[0])
    for (let i = 0; i + 1 < coords.length; i++) {
      const p = coords[i]
      const q = coords[i + 1]
      const pIn = inside(p[0], p[1])
      const qIn = inside(q[0], q[1])
      // In a single box, two points inside keep the piece between them whole; a union of cells may not be convex.
      if (pIn && qIn && area.length === 1) {
        add(q, way.nodes[i + 1])
        continue
      }
      // Each part of p-q inside the area: the first one continues the street when p is inside, the last one when q is.
      const parts = clipToArea(p, q, area)
      parts.forEach(([t0, t1], k) => {
        const fromP = k === 0 && pIn
        const toQ = k === parts.length - 1 && qIn
        if (!fromP) {
          const enter = lerp(p, q, t0)
          if (toQ && enter[0] === q[0] && enter[1] === q[1]) gates.push(pts.length)
          else if (toQ || t1 > t0) add(enter, undefined, true)
          else return
        }
        if (toQ) add(q, way.nodes[i + 1])
        else {
          add(lerp(p, q, t1), undefined, true)
          flush()
        }
      })
    }
    flush()
  }

  attachSlowing(segments, calmingPoints, levelCrossingPoints, proj)

  return {
    nodes,
    signals: signalsAtIntersections(nodes, segments, signalPoints, citySignals, proj),
    stops: withRoundaboutEntries(stopsAtApproaches(nodes, segments, stopPoints, proj), segments, new Set(roadWays.filter((r) => r.way.tags?.junction === 'roundabout').map((r) => r.way.id))),
    turnBans: turnBans(relations.filter((r) => r.tags?.type === 'restriction'), nodeIndex, segments),
    segments,
    buildings,
    activityPoints,
    crossings: crossingsAtIntersections(nodes, segments, crossingPoints, proj),
    busStops,
    bikeStations,
    landuseZones: zones,
    parkingLots,
    transitLines: transitLinesOf(relations, segments),
    contextLoaded: buildings.length > 0 || activityPoints.length > 0 || parkingLots.length > 0,
    bbox,
    importedAt: new Date().toISOString(),
  }
}

const lerp = (p: LngLat, q: LngLat, t: number): LngLat => (t === 0 ? p : t === 1 ? q : [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])

/** Metres from a device or crossing to the street it belongs to: further than this, it belongs to another street. */
const SLOWING_SNAP_M = 15

/** Pins each mapped device or level crossing to the nearest street open to cars. A device keeps the slowest kind found; crossings are counted. */
function attachSlowing(segments: Segment[], calming: { at: LngLat; kind: CalmingKind }[], crossings: LngLat[], proj: LocalProjection) {
  const distance = (p: LngLat, coords: LngLat[]) => {
    let best = Infinity
    for (let i = 0; i + 1 < coords.length; i++) {
      const [ax, ay, bx, by] = [proj.x(coords[i][0]), proj.y(coords[i][1]), proj.x(coords[i + 1][0]), proj.y(coords[i + 1][1])]
      const [px, py] = [proj.x(p[0]), proj.y(p[1])]
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2))
      best = Math.min(best, Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay))))
    }
    return best
  }
  const nearest = (p: LngLat) => {
    let found: Segment | undefined
    let bestD = SLOWING_SNAP_M
    for (const sg of segments) {
      if (!ROAD_CLASSES[sg.roadClass].cars) continue
      const d = distance(p, sg.coords)
      if (d < bestD) {
        bestD = d
        found = sg
      }
    }
    return found
  }
  for (const { at, kind } of calming) {
    const sg = nearest(at)
    if (sg && !sg.calming) sg.calming = kind
  }
  for (const at of crossings) {
    const sg = nearest(at)
    if (sg) sg.levelCrossings = (sg.levelCrossings ?? 0) + 1
  }
}

/**
 * OSM puts signals on the intersection node or just before it on each approach: snap them to intersections.
 * The city's points come second: one that lands on an intersection OSM already equips creates nothing.
 */
function signalsAtIntersections(nodes: RoadNode[], segments: Segment[], osmPoints: LngLat[], cityPoints: LngLat[], proj: LocalProjection): SignalPlan[] {
  const degree = new Int32Array(nodes.length)
  for (const sg of segments) {
    if (!ROAD_CLASSES[sg.roadClass].cars) continue
    degree[sg.from]++
    degree[sg.to]++
  }
  const intersections = nodes.map((_, i) => i).filter((i) => degree[i] >= 3)
  const found = new Map<number, SignalSource>()
  const snap = (points: LngLat[], source: SignalSource) => {
    for (const p of points) {
      let best = -1
      let bestD = 30
      for (const i of intersections) {
        const d = Math.hypot(proj.x(nodes[i].lon) - proj.x(p[0]), proj.y(nodes[i].lat) - proj.y(p[1]))
        if (d < bestD) {
          bestD = d
          best = i
        }
      }
      if (best === -1 || found.has(best)) continue
      // Dual carriageways give two intersections a few metres apart: an OSM signal at either one covers the junction.
      if (source !== 'osm' && [...found].some(([i, src]) => src === 'osm' && Math.hypot(proj.x(nodes[i].lon) - proj.x(p[0]), proj.y(nodes[i].lat) - proj.y(p[1])) < 30)) continue
      found.set(best, source)
    }
  }
  snap(osmPoints, 'osm')
  snap(cityPoints, 'montreal')
  return [...found].map(([node, source]) => ({ node, cycleS: DEFAULT_CYCLE_S, mainGreenShare: DEFAULT_MAIN_GREEN, source }))
}

/**
 * OSM puts a stop sign on the approaching street, a few metres before the intersection.
 * The approach is the car segment at the nearest intersection whose shape passes closest to the sign;
 * a sign on a street that brings no car to the intersection is dropped.
 */
function stopsAtApproaches(nodes: RoadNode[], segments: Segment[], points: { at: LngLat; all: boolean; yield: boolean }[], proj: LocalProjection): StopControl[] {
  const incident = new Map<number, Segment[]>()
  for (const sg of segments) {
    if (!ROAD_CLASSES[sg.roadClass].cars) continue
    for (const n of [sg.from, sg.to]) incident.set(n, [...(incident.get(n) ?? []), sg])
  }
  const dist = (a: LngLat, b: LngLat) => Math.hypot(proj.x(a[0]) - proj.x(b[0]), proj.y(a[1]) - proj.y(b[1]))
  const byNode = new Map<number, Set<number>>()
  const stopIds = new Map<number, Set<number>>()
  for (const { at, all, yield: yields } of points) {
    let node = -1
    let best = 35
    for (const [n, segs] of incident) {
      if (segs.length < 3) continue
      const d = dist(at, [nodes[n].lon, nodes[n].lat])
      if (d < best) {
        best = d
        node = n
      }
    }
    if (node === -1) continue
    const segs = incident.get(node)!
    // Only the streets that bring cars to the intersection are approaches: a sign read on a one-way street leaving it controls nothing.
    const arrives = (sg: Segment) => (sg.to === node ? sg.lanesForward : sg.lanesBackward) > 0
    const reached: number[] = []
    if (all) reached.push(...segs.filter(arrives).map((sg) => sg.id))
    else {
      let approach = segs[0]
      let closest = Infinity
      for (const sg of segs) {
        const d = Math.min(...sg.coords.map((c) => dist(at, c)))
        if (d < closest) {
          closest = d
          approach = sg
        }
      }
      if (arrives(approach)) reached.push(approach.id)
    }
    if (reached.length === 0) continue
    const set = byNode.get(node) ?? new Set<number>()
    const stopped = stopIds.get(node) ?? new Set<number>()
    for (const id of reached) {
      set.add(id)
      if (!yields) stopped.add(id)
    }
    byNode.set(node, set)
    stopIds.set(node, stopped)
  }
  // Each approach keeps its own sign; a stop and a yield read on the same approach leave the stop.
  return [...byNode].map(([node, ids]) => {
    const stopped = stopIds.get(node)!
    const yielding = [...ids].filter((id) => !stopped.has(id))
    if (stopped.size === 0) return { node, segIds: [...ids], yield: true }
    return yielding.length === 0 ? { node, segIds: [...ids] } : { node, segIds: [...ids], yieldSegIds: yielding }
  })
}

/** Metres from a point to the segment a-b. */
function distToSegment(p: LngLat, a: LngLat, b: LngLat, proj: LocalProjection): number {
  const [px, py, ax, ay, bx, by] = [proj.x(p[0]), proj.y(p[1]), proj.x(a[0]), proj.y(a[1]), proj.x(b[0]), proj.y(b[1])]
  const len2 = (bx - ax) ** 2 + (by - ay) ** 2
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2))
  return Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)))
}

/** Each crossing inside the sector is tied to the nearest car-street intersection within 35 m and to the nearest car segment within 35 m. */
function crossingsAtIntersections(nodes: RoadNode[], segments: Segment[], points: { at: LngLat; kind?: string; signalised: boolean }[], proj: LocalProjection): Crossing[] {
  const carSegs = segments.filter((sg) => ROAD_CLASSES[sg.roadClass].cars)
  const degree = new Map<number, number>()
  for (const sg of carSegs) for (const n of [sg.from, sg.to]) degree.set(n, (degree.get(n) ?? 0) + 1)
  const dist = (a: LngLat, b: LngLat) => Math.hypot(proj.x(a[0]) - proj.x(b[0]), proj.y(a[1]) - proj.y(b[1]))
  return points.map(({ at, kind, signalised }) => {
    let node = -1
    let nodeD = 35
    for (const [n, d] of degree) {
      if (d < 3) continue
      const dd = dist(at, [nodes[n].lon, nodes[n].lat])
      if (dd < nodeD) {
        nodeD = dd
        node = n
      }
    }
    let segId = -1
    let segD = 35
    for (const sg of carSegs) {
      let dd = Infinity
      for (let k = 1; k < sg.coords.length; k++) dd = Math.min(dd, distToSegment(at, sg.coords[k - 1], sg.coords[k], proj))
      if (dd < segD) {
        segD = dd
        segId = sg.id
      }
    }
    return { at, ...(kind ? { kind } : {}), signalised, node, segId }
  })
}

/**
 * Every entry of a roundabout yields to the ring (junction=roundabout): a yield on each non-ring street
 * that brings cars onto it, the ring links arriving at the same node being its conflicting flow. A stop or yield sign already read there stays.
 */
function withRoundaboutEntries(controls: StopControl[], segments: Segment[], ringWays: Set<number>): StopControl[] {
  if (ringWays.size === 0) return controls
  const entries = new Map<number, Set<number>>()
  const onRing = new Set<number>()
  for (const sg of segments) {
    if (!ROAD_CLASSES[sg.roadClass].cars) continue
    if (ringWays.has(sg.wayId)) {
      onRing.add(sg.from)
      onRing.add(sg.to)
    }
  }
  for (const sg of segments) {
    if (!ROAD_CLASSES[sg.roadClass].cars || ringWays.has(sg.wayId)) continue
    // Only the streets that bring cars onto the ring yield to it: a one-way exit leaves it.
    if (onRing.has(sg.to) && sg.lanesForward > 0) entries.set(sg.to, (entries.get(sg.to) ?? new Set<number>()).add(sg.id))
    if (onRing.has(sg.from) && sg.lanesBackward > 0) entries.set(sg.from, (entries.get(sg.from) ?? new Set<number>()).add(sg.id))
  }
  const out = [...controls]
  for (const [node, ids] of entries) {
    const existing = out.find((c) => c.node === node)
    if (existing) continue
    out.push({ node, segIds: [...ids], yield: true })
  }
  return out
}

/** OSM restriction relations (from way, via node, to way), as banned segment-to-segment turns. `only_*` bans every other exit. */
function turnBans(relations: OverpassRelation[], nodeIndex: Map<number, number>, segments: Segment[]): TurnBan[] {
  const bans: TurnBan[] = []
  for (const r of relations) {
    const kind = r.tags?.restriction ?? r.tags?.['restriction:motorcar']
    if (!kind) continue
    const from = r.members.find((m) => m.role === 'from' && m.type === 'way')
    const via = r.members.find((m) => m.role === 'via' && m.type === 'node')
    const to = r.members.find((m) => m.role === 'to' && m.type === 'way')
    if (!from || !via || !to) continue
    const node = nodeIndex.get(via.ref)
    if (node === undefined) continue
    const atNode = segments.filter((sg) => (sg.from === node || sg.to === node) && ROAD_CLASSES[sg.roadClass].cars)
    const fromSeg = atNode.find((sg) => sg.wayId === from.ref)
    const toSeg = atNode.find((sg) => sg.wayId === to.ref)
    if (!fromSeg || !toSeg) continue
    if (kind.startsWith('no_')) bans.push({ node, fromSeg: fromSeg.id, toSeg: toSeg.id })
    else if (kind.startsWith('only_')) {
      for (const sg of atNode) if (sg.id !== toSeg.id && sg.id !== fromSeg.id) bans.push({ node, fromSeg: fromSeg.id, toSeg: sg.id })
    }
  }
  return bans
}
