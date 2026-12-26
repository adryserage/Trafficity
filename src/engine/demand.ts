import { frontageFinder, type ZoneAccess, type ZoneFrontage } from './access'
import { haversineM, LocalProjection, polylineMidpoint } from './geo'
import type { ScenarioNetwork } from './graph'
import type { OdOverride } from './od'
import { ROAD_CLASSES } from './roadClasses'
import { inStudyArea, studyCells } from './studyArea'
import type { Building, BuildingKind, CalmingKind, DemandParams, LngLat, PoleKind, RoadClass } from './types'

/** Typical weekday share of daily trips per hour, from 0 h to 23 h. */
export const WEEKDAY_PROFILE = [
  0.8, 0.5, 0.4, 0.4, 0.7, 1.8, 4.5, 7.2, 6.8, 5.2, 4.8, 5.2, 5.6, 5.5, 5.9, 7.0, 7.8, 7.6, 5.8, 4.3, 3.4, 2.8, 2.0, 1.3,
]

/** Share of trips leaving home areas: mornings go out, evenings come back. */
export const WEEKDAY_OUTBOUND = [
  0.3, 0.3, 0.3, 0.4, 0.6, 0.8, 0.85, 0.85, 0.8, 0.65, 0.55, 0.5, 0.5, 0.5, 0.45, 0.35, 0.25, 0.25, 0.3, 0.4, 0.45, 0.4, 0.35, 0.3,
]

/** Buses per hour on each line and direction. */
export const WEEKDAY_BUSES = [0, 0, 0, 0, 1, 3, 6, 8, 8, 6, 5, 5, 5, 5, 5, 6, 8, 8, 6, 5, 4, 3, 2, 1]

/**
 * Hourly rhythm of the trips to and from a school (bell at 8 h, out at 15 h and a lunch hour), a college or university
 * (classes spread from 8 h to 17 h) and a hospital (day shift, shift changes at 7 h, 15 h and 23 h). Only the shape matters.
 */
export const DEFAULT_POLE_PROFILES: Record<PoleKind, number[]> = {
  school: [0.05, 0.05, 0.05, 0.05, 0.05, 0.1, 0.6, 3, 4, 0.8, 0.5, 0.8, 1.5, 0.8, 1.5, 3.5, 3, 1, 0.4, 0.2, 0.2, 0.1, 0.05, 0.05],
  college: [0.05, 0.05, 0.05, 0.05, 0.05, 0.1, 0.5, 2, 3.5, 2.5, 2, 2, 2.5, 2.5, 2.5, 3, 3.5, 2.5, 1.2, 0.8, 0.6, 0.4, 0.1, 0.05],
  university: [0.1, 0.05, 0.05, 0.05, 0.05, 0.1, 0.4, 1.5, 3, 3, 2.5, 2.5, 2.5, 2.5, 3, 3, 3, 2.5, 1.5, 1, 0.8, 0.5, 0.2, 0.1],
  hospital: [0.4, 0.3, 0.3, 0.3, 0.4, 0.8, 1.6, 2.2, 1.8, 1.6, 1.5, 1.5, 1.4, 1.5, 1.6, 2.2, 1.6, 1.3, 1, 0.8, 0.7, 0.6, 0.6, 0.8],
}

/** Passenger-car equivalents of one heavy truck, like a bus. */
export const TRUCK_PCE = 2

/**
 * Share of vehicles that are heavy trucks, by street class: about 10 % on the autoroutes and routes nationales of Quebec,
 * a few percent on arterials, almost none on residential streets.
 */
export const DEFAULT_TRUCK_SHARE: Record<RoadClass, number> = {
  motorway: 0.12,
  trunk: 0.1,
  primary: 0.06,
  secondary: 0.04,
  tertiary: 0.03,
  unclassified: 0.03,
  residential: 0.01,
  living_street: 0,
  cycleway: 0,
}

/** Trucks run in the working day and stay off the road at night: the truck share is multiplied by this at each hour. */
export const WEEKDAY_TRUCK_FACTOR = [
  0.5, 0.4, 0.4, 0.4, 0.6, 0.9, 1.1, 1.3, 1.4, 1.4, 1.4, 1.3, 1.2, 1.3, 1.4, 1.3, 1.1, 0.9, 0.7, 0.6, 0.5, 0.5, 0.5, 0.5,
]

/** Without a measured value, calming streets follow the 30 km/h of the Code de la sécurité routière for school and slow zones. */
export const DEFAULT_CALMING_SPEED_KMH: Record<CalmingKind, number> = { bump: 25, table: 30, cushion: 30, chicane: 30, other: 30 }
export const DEFAULT_LEVEL_CROSSING_DELAY_S = 30

/** French name of each building kind, shared by the « Hypothèses du modèle » panel and the report. */
export const BUILDING_KIND_LABELS: Record<BuildingKind, string> = {
  residential: 'Logement',
  commercial: 'Commerce',
  industrial: 'Industrie',
  other: 'Autre',
}

export const DEFAULT_DEMAND: DemandParams = {
  tripsPer100m2Home: 3,
  attraction: { residential: 0.3, commercial: 4, industrial: 1.2, other: 1.5, point: 3, school: 3, college: 3, university: 3, hospital: 3 },
  poleProfiles: DEFAULT_POLE_PROFILES,
  maxBuildingFloorM2: 10_000_000,
  otherHomeShare: 0.4,
  landuseKinds: { residential: 'residential', commercial: 'commercial', retail: 'commercial', industrial: 'industrial' },
  edgeTrafficFactor: 1,
  rampEdgeFactor: 0.3,
  throughShare: 0.7,
  odWholeZoneShare: 0.95,
  outlierRatio: 3,
  distanceDecayPerKm: 0.095,
  zoneSizeM: 250,
  hourlyProfile: WEEKDAY_PROFILE,
  outboundShare: WEEKDAY_OUTBOUND,
  modeConstants: { car: 0, bike: -1, transit: -0.8 },
  timeWeightPerMin: 0.08,
  bikeSpeedKmh: 16,
  busesPerHour: WEEKDAY_BUSES,
  walkAccessM: 400,
  truckShare: DEFAULT_TRUCK_SHARE,
  truckHourly: WEEKDAY_TRUCK_FACTOR,
  truckPce: TRUCK_PCE,
  calmingSpeedKmh: DEFAULT_CALMING_SPEED_KMH,
  levelCrossingDelayS: DEFAULT_LEVEL_CROSSING_DELAY_S,
  // MTMD guide 2023, 2019 dollars (see VOT_SOURCE): 5 % business at 30.27 and 95 % other at 15.95 give 16.67 for the driver.
  valueOfTime: { driverPerHour: 16.67, passengerPerHour: 15.95, carCostPerKm: 0 },
  // HCM 2000 (see HCM_SOURCE). Off by default: one gap of 6.5 s and 3.5 s at a stop, no width or parking factor.
  hcm: {
    adjust: 0,
    baseSaturation: 1800,
    allWayStopFlow: 2200,
    referenceLaneWidthM: 3.6,
    parkingManeuversPerHour: 20, // HCM_SOURCE.parking
    stopGaps: {
      right: { criticalGapS: 6.2, followUpS: 3.3 },
      through: { criticalGapS: 6.5, followUpS: 4 },
      left: { criticalGapS: 7.1, followUpS: 3.5 },
    },
  },
  // A starting point chosen for Trafficity, without a published source.
  countConfidence: {
    halfLifeYears: 5,
    undatedFactor: 0.5,
    source: { montreal: 1, mtmd: 1, communaute: 0.9, csv: 0.7 },
    method: { camera: 1, tube: 0.95, manuel: 0.95, inconnue: 0.9 },
    high: 0.7,
    medium: 0.4,
  },
}

/** Persons per car on an average trip. */
export const CAR_OCCUPANCY = 1.2

export type ZoneKind = 'internal' | 'gateway'

/** Hourly factors of a zone, one per hour, for trips going to it and trips leaving it. */
export interface ZoneHourly {
  to: number[]
  from: number[]
}

export interface Zone {
  kind: ZoneKind
  node: number
  center: LngLat
  homes: number
  activity: number
  /** Pull of `activity` at each hour, averaging 1 over the day, when a school, college, university or hospital sits in the zone. */
  hourly: ZoneHourly | null
  /** Gateways only: cars per day entering the sector here. 0 where cars cannot drive in. */
  throughDaily: number
  /** Gateways only: cars per day leaving the sector here. 0 where cars cannot drive out. */
  exitDaily: number
  /** Gateways only: nodes of the gateways a car entering here can drive to. Absent: every open gateway. */
  exits?: number[]
  /** Gateways only: false when cars entering here cannot reach the zones inside the sector, so all their traffic crosses it. Absent: true. */
  toInside?: boolean
  /** Gateways only: false when cars cannot leave here from the zones inside the sector. Absent: true. */
  fromInside?: boolean
  /** Internal zones outside the routable core only: nodes of the gateways cars reach the zone from. Such a zone trades trips with its gateways alone. */
  entries?: number[]
  /** Internal zones outside the routable core only: nodes of the gateways cars leave the zone by. */
  leaves?: number[]
  servedByTransit: boolean
  /** Share of vehicles that are trucks on the streets this zone loads onto. */
  truckShare: number
  /** Gateways only: cars can drive from the routable core to this edge node. */
  open: boolean
  /** Indexes in `Network.transitLines` of the lines within walking distance. */
  lines: number[]
  /** Internal zones only: the streets the zone's places front, one entry per segment. */
  frontage?: ZoneFrontage[]
  /** Internal zones only: the routes between `node` and those streets (`addZoneAccess`). */
  access?: ZoneAccess
}

export interface Demand {
  zones: Zone[]
  /** Person trips per day between internal zones, split by direction of the day. Row-major, zones x zones. */
  outbound: Float64Array
  inbound: Float64Array
  /** Cars per day between a sector edge and a place inside it. Row-major, zones x zones. */
  external: Float64Array
  /** Cars per day crossing the sector from one edge to another. Row-major, zones x zones. */
  through: Float64Array
  /** Hourly trips from an imported Origin-Destination matrix; the pairs it covers take them instead of the gravity trips. */
  od?: OdOverride
}

/** The kind a building counts as: an untyped one inside a `landuse` zone takes the kind the table gives that zone. */
export function buildingKindIn(b: Building, params: DemandParams): BuildingKind {
  if (b.kind !== 'other' || !b.landuse) return b.kind
  return params.landuseKinds && Object.hasOwn(params.landuseKinds, b.landuse) ? params.landuseKinds[b.landuse] : 'other'
}

/** Cars per day at each gateway node, entering the sector and leaving it. */
export interface GatewayDaily {
  entering: Map<number, number>
  leaving: Map<number, number>
}

/**
 * Ids of the segments each line's buses drive on, in the order of `Network.transitLines`: the open segments with a car lane
 * on the ways of the line. Ways come in the order of their first appearance in `wayIds`, the segments of a way by id.
 */
export function busSegments(net: ScenarioNetwork): number[][] {
  const byWay = new Map<number, number[]>()
  for (const sg of net.segments) {
    if (sg.status !== 'open' || !(sg.lanesForward > 0 || sg.lanesBackward > 0)) continue
    byWay.set(sg.wayId, [...(byWay.get(sg.wayId) ?? []), sg.id])
  }
  return net.transitLines.map((line) => [...new Set(line.wayIds)].flatMap((way) => byWay.get(way) ?? []))
}

/**
 * Grid cells over the sector, each weighted by its buildings, plus one zone per gateway. `gateways.entry` marks the edge nodes cars can drive from to the routable core, `gateways.exit` those they can drive to.
 * A building whose nearest street node lies in a part of the network cut from the core but linked to gateways (`gateways.isolated`) loads onto that part: its cell gets one more zone there.
 */
export function buildZones(net: ScenarioNetwork, routable: Uint8Array,
  gateways: { entry: Uint8Array; exit: Uint8Array; reached?: Uint8Array; reaching?: Uint8Array; exits?: Map<number, number[]>; isolated?: Map<number, { entries: number[]; leaves: number[] }> },
  params: DemandParams, gatewayDaily: GatewayDaily): Zone[] {
  const [w, s, e, n] = net.bbox
  const proj = new LocalProjection((w + e) / 2, (s + n) / 2)
  const size = params.zoneSizeM
  const candidates: number[] = []
  net.nodes.forEach((node, i) => {
    if (routable[i] && !node.gateway) candidates.push(i)
  })
  // Outside the core, a place loads only onto a street it can be reached from: an autoroute or its ramps take none.
  const local = new Uint8Array(net.nodes.length)
  for (const sg of net.segments) {
    if (sg.status !== 'open' || !ROAD_CLASSES[sg.roadClass].cars || sg.roadClass === 'motorway') continue
    local[sg.from] = 1
    local[sg.to] = 1
  }
  const isolated = gateways.isolated ?? new Map<number, { entries: number[]; leaves: number[] }>()
  const outside = net.nodes.flatMap((node, i) => (isolated.has(i) && local[i] && !node.gateway ? [i] : []))
  // Parts of the network outside the core, by the open car streets joining their nodes.
  const parent = new Map(outside.map((i) => [i, i]))
  const root = (i: number): number => {
    while (parent.get(i) !== i) i = parent.get(i)!
    return i
  }
  for (const sg of net.segments) if (sg.status === 'open' && parent.has(sg.from) && parent.has(sg.to)) parent.set(root(sg.from), root(sg.to))
  const xy = (node: number) => [proj.x(net.nodes[node].lon), proj.y(net.nodes[node].lat)]
  const coreXy = outside.length ? candidates.map(xy) : []
  const outsideXy = outside.map(xy)
  /** The part outside the core a place loads onto when its nearest node lies there, else -1 for the core. */
  const partOf = (p: LngLat) => {
    if (!outside.length) return -1
    const x = proj.x(p[0])
    const y = proj.y(p[1])
    const gap = (point: number[]) => (point[0] - x) ** 2 + (point[1] - y) ** 2
    let best = -1
    let bestD = Infinity
    for (let k = 0; k < outsideXy.length; k++) {
      const d = gap(outsideXy[k])
      if (d < bestD) {
        bestD = d
        best = k
      }
    }
    // The core wins a tie: the first of its nodes at least as near settles it, without reading the others.
    return best < 0 || coreXy.some((point) => gap(point) <= bestD) ? -1 : root(outside[best])
  }

  // A place fronts a street of the part its zone loads onto: group 1 is the core, each part outside it has its own.
  const group = new Int32Array(net.nodes.length)
  routable.forEach((r, i) => {
    if (r) group[i] = 1
  })
  for (const i of outside) group[i] = root(i) + 2
  const frontageOf = frontageFinder(net, group)

  const cells = new Map<string, { part: number; homes: number; activity: number; poles: Partial<Record<PoleKind, number>>; sx: number; sy: number; weight: number; box: [number, number, number, number]; frontage: Map<number, ZoneFrontage> }>()
  // A square never joins places of two cells of a group: its centre stays in that cell, which is convex, even where the
  // union of the cells has an inner corner. A place outside every cell counts in the nearest one. A single sector is cell 0.
  const area = studyCells(net)
  const cellOf = ([lon, lat]: LngLat) => {
    const inside = area.findIndex((cell) => inStudyArea([cell], lon, lat))
    if (inside >= 0 || area.length === 1) return Math.max(inside, 0)
    const gap = ([w, s, e, n]: readonly number[]) => Math.hypot(Math.max(w - lon, 0, lon - e), Math.max(s - lat, 0, lat - n))
    return area.reduce((best, cell, i) => (gap(cell) < gap(area[best]) ? i : best), 0)
  }
  const add = (p: LngLat, homes: number, activity: number, pole: PoleKind | null = null) => {
    const part = partOf(p)
    const key = `${cellOf(p)}:${Math.floor(proj.x(p[0]) / size)}:${Math.floor(proj.y(p[1]) / size)}${part < 0 ? '' : `@${part}`}`
    const cell = cells.get(key) ?? { part, homes: 0, activity: 0, poles: {}, sx: 0, sy: 0, weight: 0, box: [Infinity, Infinity, -Infinity, -Infinity], frontage: new Map<number, ZoneFrontage>() }
    cell.homes += homes
    cell.activity += activity
    if (pole) cell.poles[pole] = (cell.poles[pole] ?? 0) + activity
    const weight = homes + activity
    cell.sx += p[0] * weight
    cell.sy += p[1] * weight
    cell.weight += weight
    if (weight > 0) cell.box = [Math.min(cell.box[0], p[0]), Math.min(cell.box[1], p[1]), Math.max(cell.box[2], p[0]), Math.max(cell.box[3], p[1])]
    const front = weight > 0 ? frontageOf(p, part < 0 ? 1 : part + 2) : null
    if (front) {
      // Places on the same street share one entry, at their weighted position along it.
      const entry = cell.frontage.get(front.seg) ?? { seg: front.seg, at: 0, weight: 0 }
      entry.at = (entry.at * entry.weight + front.at * weight) / (entry.weight + weight)
      entry.weight += weight
      cell.frontage.set(front.seg, entry)
    }
    cells.set(key, cell)
  }
  for (const b of net.buildings) {
    const hundreds = Math.min(b.floorM2, params.maxBuildingFloorM2) / 100
    const kind = buildingKindIn(b, params)
    const homes = kind === 'residential' ? hundreds : kind === 'other' ? hundreds * params.otherHomeShare : 0
    add(b.center, homes, hundreds * params.attraction[kind])
  }
  for (const p of net.activityPoints) {
    const pole = p.kind === 'other' ? null : p.kind
    add(p.at, 0, pole ? params.attraction[pole] : params.attraction.point, pole)
  }

  // A line serves only from where its buses drive.
  const transitPoints = busSegments(net).map((ids) => ids.map((id) => polylineMidpoint(net.segments[id].coords)))

  // A zone loads onto its node: its truck share is the highest of the open streets that meet there.
  const nodeTruckShare = new Float64Array(net.nodes.length)
  for (const sg of net.segments) {
    if (sg.status !== 'open' || !ROAD_CLASSES[sg.roadClass].cars) continue
    const share = params.truckShare[sg.roadClass]
    nodeTruckShare[sg.from] = Math.max(nodeTruckShare[sg.from], share)
    nodeTruckShare[sg.to] = Math.max(nodeTruckShare[sg.to], share)
  }

  const zones: Zone[] = []
  for (const cell of cells.values()) {
    const pool = cell.part < 0 ? candidates : outside.filter((i) => root(i) === cell.part)
    if (cell.weight <= 0 || pool.length === 0) continue
    // The weighted mean lies between its places; rounding could push it a hair past them, out of a cell whose edge they sit on.
    const [bw, bs, be, bn] = cell.box
    const center: LngLat = [Math.min(Math.max(cell.sx / cell.weight, bw), be), Math.min(Math.max(cell.sy / cell.weight, bs), bn)]
    let best = pool[0]
    let bestD = Infinity
    for (const c of pool) {
      const d = haversineM(center, [net.nodes[c].lon, net.nodes[c].lat])
      if (d < bestD) {
        bestD = d
        best = c
      }
    }
    const lines = transitPoints.flatMap((points, i) => (points.some((p) => haversineM(p, center) <= params.walkAccessM) ? [i] : []))
    zones.push({
      kind: 'internal',
      node: best,
      center,
      homes: cell.homes,
      activity: cell.activity,
      hourly: hourlyActivity(cell.activity, cell.poles, params),
      throughDaily: 0,
      exitDaily: 0,
      servedByTransit: lines.length > 0,
      lines,
      truckShare: nodeTruckShare[best],
      open: true,
      ...(cell.part < 0 ? {} : isolated.get(best)),
      frontage: [...cell.frontage.values()],
    })
  }
  const nodes = new Set([...gatewayDaily.entering.keys(), ...gatewayDaily.leaving.keys()])
  for (const node of nodes) {
    const entering = gatewayDaily.entering.get(node) ?? 0
    const leaving = gatewayDaily.leaving.get(node) ?? 0
    if (!gateways.entry[node] && !gateways.exit[node]) continue
    const p = net.nodes[node]
    zones.push({
      kind: 'gateway',
      node,
      center: [p.lon, p.lat],
      homes: 0,
      activity: 0,
      hourly: null,
      throughDaily: entering * params.edgeTrafficFactor,
      exitDaily: leaving * params.edgeTrafficFactor,
      servedByTransit: false,
      lines: [],
      truckShare: nodeTruckShare[node],
      open: gateways.exit[node] === 1,
      exits: gateways.exits?.get(node),
      toInside: gateways.reaching ? gateways.reaching[node] === 1 : undefined,
      fromInside: gateways.reached ? gateways.reached[node] === 1 : undefined,
    })
  }
  return zones
}

/**
 * Hour by hour, how much a zone's daily activity pulls trips. A profile only moves trips around the day: each direction is rescaled so that
 * the factor, weighted like `assign.ts` weights the hours, averages 1 (the daily total stays the one of the place weight).
 * `to` applies to trips going to the zone, `from` to trips leaving it. Null when no school, college, university or hospital sits in it.
 */
function hourlyActivity(activity: number, poles: Partial<Record<PoleKind, number>>, params: DemandParams): ZoneHourly | null {
  const kinds = (Object.keys(poles) as PoleKind[]).filter((k) => (poles[k] ?? 0) > 0)
  if (!kinds.length || activity <= 0) return null
  const poleTotal = kinds.reduce((sum, k) => sum + (poles[k] ?? 0), 0)
  // Only the shape of a profile matters: scaled by its largest weight, its sum stays finite. A flat one when every weight is 0.
  const shapes = kinds.map((k) => {
    const profile = params.poleProfiles[k]
    const largest = Math.max(...profile)
    const scaled = largest > 0 ? profile.map((w) => w / largest) : profile.map(() => 1)
    return { weight: poles[k] ?? 0, scaled, total: scaled.reduce((a, b) => a + b, 0) }
  })
  const raw = Array.from({ length: 24 }, (_, h) => {
    // The two sums add the same weights in another order: rounding must not make the rest negative.
    let weighted = Math.max(activity - poleTotal, 0)
    for (const { weight, scaled, total } of shapes) weighted += (weight * scaled[h] * scaled.length) / total
    return weighted / activity
  })
  const normalised = (direction: (h: number) => number) => {
    const weights = raw.map((_, h) => hourShare(params, h) * direction(h))
    const mass = weights.reduce((a, b) => a + b, 0)
    const pulled = weights.reduce((sum, w, h) => sum + w * raw[h], 0)
    const rescaled = raw.map((f) => (f * mass) / pulled)
    // No finite factor when nobody travels at the hours the place pulls, or next to nobody: the raw pull stays.
    return rescaled.every(Number.isFinite) ? rescaled : raw
  }
  return { to: normalised((h) => params.outboundShare[h]), from: normalised((h) => 1 - params.outboundShare[h]) }
}

/** Multiplies the daily pull of a zone at this hour, for trips going to it (`to`) or leaving it (`from`). */
export function activityAtHour(zone: Zone, hour: number, direction: 'to' | 'from' = 'to'): number {
  return zone.hourly ? zone.hourly[direction][hour] : 1
}

/**
 * Half the persons the gravity model sends from zone `i` to zone `j` at an hour holding `share` of the day's trips, `out` of them leaving home.
 * The share and the direction multiply the zone factor first: that product stays small however large the factor, so nothing overflows.
 */
export function halfGravityPersons(zones: Zone[], { outbound, inbound }: Pick<Demand, 'outbound' | 'inbound'>, i: number, j: number, hour: number, share: number, out: number): number {
  const k = i * zones.length + j
  return outbound[k] * (share * out * activityAtHour(zones[j], hour)) + inbound[k] * (share * (1 - out) * activityAtHour(zones[i], hour, 'from'))
}

function gravity(zones: Zone[], origin: (z: Zone) => number, destination: (z: Zone) => number, decay: number, total: number): Float64Array {
  const n = zones.length
  const m = new Float64Array(n * n)
  for (let i = 0; i < n; i++) {
    const produced = origin(zones[i])
    if (produced <= 0) continue
    // Distances count from the nearest destination: the shares stay the same, and a strong decay cannot bring every term to 0.
    const km = new Float64Array(n).fill(Infinity)
    let nearest = Infinity
    for (let j = 0; j < n; j++) {
      if (i === j || destination(zones[j]) <= 0) continue
      km[j] = haversineM(zones[i].center, zones[j].center) / 1000
      nearest = Math.min(nearest, km[j])
    }
    let denom = 0
    const row = new Float64Array(n)
    for (let j = 0; j < n; j++) {
      if (km[j] === Infinity) continue
      row[j] = destination(zones[j]) * Math.exp(-decay * (km[j] - nearest))
      denom += row[j]
    }
    if (denom > 0) for (let j = 0; j < n; j++) m[i * n + j] = (produced * total * row[j]) / denom
  }
  return m
}

export function buildDemand(zones: Zone[], params: DemandParams): Demand {
  // A zone outside the core trades no trip with the zones inside: a car would leave the sector and come back.
  const internal = (z: Zone) => z.kind === 'internal' && !z.entries
  const homeTotal = zones.reduce((sum, z) => sum + (internal(z) ? z.homes : 0), 0)
  const activityTotal = zones.reduce((sum, z) => sum + (internal(z) ? z.activity : 0), 0)
  const dailyPersonTrips = homeTotal * params.tripsPer100m2Home
  const homeShare = (z: Zone) => (internal(z) && homeTotal > 0 ? z.homes / homeTotal : 0)
  const activityShare = (z: Zone) => (internal(z) && activityTotal > 0 ? z.activity / activityTotal : 0)
  // Each direction carries half the day's trips: out in the morning, back later.
  const outbound = gravity(zones, homeShare, (z) => (internal(z) ? z.activity : 0), params.distanceDecayPerKm, dailyPersonTrips / 2)
  const inbound = gravity(zones, activityShare, (z) => (internal(z) ? z.homes : 0), params.distanceDecayPerKm, dailyPersonTrips / 2)

  const n = zones.length
  const external = new Float64Array(n * n)
  const through = new Float64Array(n * n)
  const gateways = zones.map((z, i) => ({ z, i })).filter(({ z }) => z.kind === 'gateway')
  for (const { z: g, i } of gateways) {
    // Traffic entering where no street leads inside the sector only crosses it, and only towards the exits a car can drive to.
    const reaches = (z: Zone) => z.kind === 'internal' && (z.entries ? z.entries.includes(g.node) : g.toInside !== false)
    const reachedBy = (z: Zone) => z.kind === 'internal' && g.open && (z.leaves ? z.leaves.includes(g.node) : g.fromInside !== false)
    const enterTotal = zones.reduce((sum, z) => sum + (reaches(z) ? z.activity : 0), 0)
    const leaveTotal = zones.reduce((sum, z) => sum + (reachedBy(z) ? z.activity : 0), 0)
    const inside = g.toInside !== false || enterTotal > 0
    const share = inside ? params.throughShare : 1
    const reachable = g.exits ? new Set(g.exits) : null
    const isExit = (h: Zone, j: number) => j !== i && h.open && (!reachable || reachable.has(h.node))
    let farTotal = 0
    for (const { z: h, i: j } of gateways) if (isExit(h, j)) farTotal += h.exitDaily * haversineM(g.center, h.center)
    for (const { z: h, i: j } of gateways) {
      if (!isExit(h, j) || farTotal <= 0) continue
      // Through trips favour far exits: traffic crosses the sector rather than turning back.
      through[i * n + j] = (g.throughDaily * share * h.exitDaily * haversineM(g.center, h.center)) / farTotal
    }
    zones.forEach((z, j) => {
      if (reaches(z) && enterTotal > 0) external[i * n + j] += (g.throughDaily * (1 - params.throughShare) * z.activity) / (2 * enterTotal)
      if (reachedBy(z) && leaveTotal > 0) external[j * n + i] += (g.exitDaily * (1 - params.throughShare) * z.activity) / (2 * leaveTotal)
    })
  }
  return { zones, outbound, inbound, external, through }
}

/** Part of the day's trips at this hour: 0 when every weight is 0. Weights are scaled by the largest so that their sum stays finite. */
export function hourShare(params: DemandParams, hour: number): number {
  const largest = Math.max(...params.hourlyProfile)
  if (largest <= 0) return 0
  return params.hourlyProfile[hour] / largest / params.hourlyProfile.reduce((sum, w) => sum + w / largest, 0)
}
