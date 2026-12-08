import type { BikeInfra, RoadClass, TruckAccess } from './types.ts'

export interface RoadClassSpec {
  label: string
  /** Default speed when OSM has no maxspeed: Code de la sécurité routière du Québec, 50 km/h in built-up areas, 20 km/h on a rue partagée. */
  speedKmh: number
  /** Default lanes per direction when OSM has no lanes tag. */
  lanesPerDirection: number
  /** Practical hourly capacity per lane, including the effect of intersections. */
  capacityPerLane: number
  cars: boolean
  /** Most lanes per direction the right-of-way of this class can take. */
  maxLanes: number
  /** Whether a cycle lane or track can be added (no cycling on autoroutes, Code de la sécurité routière). */
  bikeAllowed: boolean
  /** Cars per day per lane crossing the sector edge on this class, before calibration. */
  edgeDailyPerLane: number
  /** Extra perceived effort for a cyclist riding in mixed traffic on this class (1 = none). */
  bikeStress: number
  /** Draw order on the map. */
  rank: number
}

export const ROAD_CLASSES: Record<RoadClass, RoadClassSpec> = {
  motorway: { label: 'Autoroute', speedKmh: 100, lanesPerDirection: 2, capacityPerLane: 1900, cars: true, maxLanes: 5, bikeAllowed: false, edgeDailyPerLane: 18000, bikeStress: Infinity, rank: 8 },
  trunk: { label: 'Route nationale', speedKmh: 80, lanesPerDirection: 2, capacityPerLane: 1500, cars: true, maxLanes: 4, bikeAllowed: true, edgeDailyPerLane: 10000, bikeStress: 3, rank: 7 },
  primary: { label: 'Artère principale', speedKmh: 50, lanesPerDirection: 2, capacityPerLane: 850, cars: true, maxLanes: 4, bikeAllowed: true, edgeDailyPerLane: 6000, bikeStress: 1.8, rank: 6 },
  secondary: { label: 'Artère secondaire', speedKmh: 50, lanesPerDirection: 1, capacityPerLane: 800, cars: true, maxLanes: 3, bikeAllowed: true, edgeDailyPerLane: 4500, bikeStress: 1.5, rank: 5 },
  tertiary: { label: 'Collectrice', speedKmh: 50, lanesPerDirection: 1, capacityPerLane: 650, cars: true, maxLanes: 2, bikeAllowed: true, edgeDailyPerLane: 2500, bikeStress: 1.3, rank: 4 },
  unclassified: { label: 'Rue non classée', speedKmh: 50, lanesPerDirection: 1, capacityPerLane: 500, cars: true, maxLanes: 1, bikeAllowed: true, edgeDailyPerLane: 1000, bikeStress: 1.15, rank: 3 },
  residential: { label: 'Rue résidentielle', speedKmh: 50, lanesPerDirection: 1, capacityPerLane: 450, cars: true, maxLanes: 1, bikeAllowed: true, edgeDailyPerLane: 600, bikeStress: 1.05, rank: 2 },
  living_street: { label: 'Rue partagée', speedKmh: 20, lanesPerDirection: 1, capacityPerLane: 200, cars: true, maxLanes: 1, bikeAllowed: true, edgeDailyPerLane: 150, bikeStress: 1, rank: 1 },
  cycleway: { label: 'Piste cyclable', speedKmh: 20, lanesPerDirection: 0, capacityPerLane: 0, cars: false, maxLanes: 0, bikeAllowed: true, edgeDailyPerLane: 0, bikeStress: 0.85, rank: 0 },
}

/** Speed of a street with no usable posted speed: that of its class, a ramp at 60 km/h at most. */
export function defaultSpeedKmh(roadClass: RoadClass, ramp: boolean): number {
  const { speedKmh } = ROAD_CLASSES[roadClass]
  return ramp ? Math.min(speedKmh, 60) : speedKmh
}

export const BIKE_INFRA: Record<BikeInfra, { label: string; stress: number | null }> = {
  none: { label: 'Aucun aménagement', stress: null },
  lane: { label: 'Bande cyclable', stress: 1 },
  track: { label: 'Piste séparée', stress: 0.9 },
  path: { label: 'Piste hors rue', stress: 0.85 },
}

/** How much longer a ride feels than its length, given the class and the cycling facility. */
export function bikeStress(roadClass: RoadClass, bike: BikeInfra): number {
  return BIKE_INFRA[bike].stress ?? ROAD_CLASSES[roadClass].bikeStress
}

/** Maps an OSM highway value to our class, with `_link` ramps folded into their parent. */
export function parseHighway(value: string | undefined, tags: Record<string, string>): { roadClass: RoadClass; ramp: boolean } | null {
  if (!value) return null
  if (value === 'cycleway') return { roadClass: 'cycleway', ramp: false }
  if ((value === 'path' || value === 'footway') && (tags.bicycle === 'designated' || tags.bicycle === 'yes')) {
    return { roadClass: 'cycleway', ramp: false }
  }
  const ramp = value.endsWith('_link')
  const base = ramp ? value.slice(0, -5) : value
  return Object.hasOwn(ROAD_CLASSES, base) && base !== 'cycleway' ? { roadClass: base as RoadClass, ramp } : null
}

/** Capacity of a ramp (`_link`) compared with a regular road of the same class. */
export const RAMP_CAPACITY_FACTOR = 0.8

export function capacityVph(roadClass: RoadClass, lanes: number, ramp: boolean): number {
  const perLane = ROAD_CLASSES[roadClass].capacityPerLane * (ramp ? RAMP_CAPACITY_FACTOR : 1)
  return perLane * lanes
}

/** Lightest vehicle a `maxweight` limit still lets through, tonnes: a limit below this shuts out heavy trucks. */
export const TRUCK_MIN_WEIGHT_T = 10

const WEIGHT_TO_TONNES: Record<string, number> = { t: 1, kg: 0.001, lbs: 0.00045359237, st: 0.90718474 }

/** OSM weight value to tonnes: no unit means tonnes, an unknown unit or an unreadable value gives NaN. */
function weightTonnes(raw: string): number {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*([a-z]*)\s*$/i.exec(raw)
  if (!match) return Number.NaN
  const factor = WEIGHT_TO_TONNES[match[2].toLowerCase() || 't']
  return factor === undefined ? Number.NaN : Number.parseFloat(match[1].replace(',', '.')) * factor
}

/** Heavy-truck access from OSM tags: `hgv=no` or a weight limit below `TRUCK_MIN_WEIGHT_T` bans trucks, `hgv=designated` or `truck_route=yes` marks a truck route. */
export function parseTruckAccess(tags: Record<string, string>): TruckAccess {
  if (tags.hgv === 'no' || tags.hgv === 'delivery_only') return 'banned'
  for (const key of ['maxweight:hgv', 'maxweight']) {
    const limit = weightTonnes(tags[key] ?? '')
    if (Number.isFinite(limit) && limit > 0 && limit < TRUCK_MIN_WEIGHT_T) return 'banned'
  }
  if (tags.hgv === 'designated' || tags.truck_route === 'yes') return 'route'
  return 'allowed'
}
