import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { activityAtHour, DEFAULT_DEMAND, hourShare } from './demand'
import { clipOdMatrix, type OdMatrix } from './od'
import { buildNetwork, type OverpassResponse } from './osm'
import { simulate, tripWeights } from './simulate'
import type { DemandParams, LngLat } from './types'

const SIZE = 5
const STEP = 0.0015
const LAT0 = 45.5
const LON0 = -73.6
const point = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })

/** Une grille de rues de 5 x 5 avec un immeuble résidentiel, un commerce, un cégep et une école, chacun dans sa zone. */
function response(): OverpassResponse {
  const elements: OverpassResponse['elements'] = []
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const way = (wid: number, cells: [number, number][]) =>
    elements.push({ type: 'way', id: wid, nodes: cells.map(([r, c]) => id(r, c)), geometry: cells.map(([r, c]) => point(r, c)), tags: { highway: 'residential' } })
  for (let r = 0; r < SIZE; r++) way(1000 + r, Array.from({ length: SIZE + 2 }, (_, k) => [r, k - 1]))
  for (let c = 0; c < SIZE; c++) way(2000 + c, Array.from({ length: SIZE + 2 }, (_, k) => [k - 1, c]))
  const building = (bid: number, r: number, c: number, tag: string) => {
    const a = point(r + 0.2, c + 0.2)
    const b = point(r + 0.8, c + 0.8)
    const ring = [a, { lat: a.lat, lon: b.lon }, b, { lat: b.lat, lon: a.lon }, a]
    elements.push({ type: 'way', id: bid, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building: tag, 'building:levels': '10' } })
  }
  building(5000, 0, 0, 'apartments')
  building(5001, 0, 3, 'retail')
  elements.push({ type: 'node', id: 6000, ...point(3.5, 3.5), tags: { amenity: 'college' } })
  elements.push({ type: 'node', id: 6001, ...point(3.5, 0.5), tags: { amenity: 'school' } })
  return { elements }
}

const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + (SIZE - 0.5) * STEP, LAT0 + (SIZE - 0.5) * STEP]
const network = buildNetwork(response(), bbox)
const base: DemandParams = { ...DEFAULT_DEMAND, zoneSizeM: 300 }
const run = (params: DemandParams, od?: OdMatrix) => simulate({ scenarioKey: 'h', network, edits: [], params, sites: [], factors: null, calibrate: false, od })

/** Le contour du pâté de maisons dont `(r, c)` est le coin sud-ouest. */
const block = (r: number, c: number): LngLat[] => [[r, c], [r, c + 1], [r + 1, c + 1], [r + 1, c], [r, c]].map(([y, x]) => [point(y, x).lon, point(y, x).lat])
/** Une matrice ordinaire, du pâté résidentiel au commerce, à 8 h et à 18 h. */
const od = clipOdMatrix(
  {
    source: 'x',
    year: 2023,
    importedAt: 'x',
    zones: [{ id: 'H', ring: block(0, 0) }, { id: 'R', ring: block(0, 3) }],
    rows: [8, 18].map((hour) => ({ origin: 'H', destination: 'R', hour, purpose: 'travail', mode: 'carDriver' as const, trips: 100 })),
  },
  [bbox],
)

const HOURS = Array.from({ length: 24 }, (_, h) => h)
const at = (values: Record<number, number>) => HOURS.map((h) => values[h] ?? 0)
/** 24 valeurs : toutes tirées, ou toutes à 0 sauf quelques heures, ce qui donne les très grands facteurs. */
const series = (value: fc.Arbitrary<number>) =>
  fc.oneof(
    fc.array(value, { minLength: 24, maxLength: 24 }),
    fc.array(fc.tuple(fc.constantFrom(8, 16, 18, 21), value), { minLength: 1, maxLength: 4 }).map((set) => at(Object.fromEntries(set))),
  )
const weight = fc.oneof(fc.constantFrom(0, 1, 1e-307, 1e-320, Number.MIN_VALUE, Number.MAX_VALUE), fc.double({ min: 0, max: Number.MAX_VALUE, noNaN: true }))
const share = fc.oneof(fc.constantFrom(0, 0.5, 1), fc.double({ min: 0, max: 1, noNaN: true }))
const attraction = fc.oneof(fc.constantFrom(0, 3, 1e6), fc.double({ min: 0, max: 1e6, noNaN: true }))
/** Les valeurs que le chargeur accepte pour ces quatre hypothèses. */
const accepted: fc.Arbitrary<DemandParams> = fc
  .record({
    attraction: fc.record({ residential: attraction, commercial: attraction, school: attraction, college: attraction }),
    poleProfiles: fc.record({ school: series(weight), college: series(weight) }),
    hourlyProfile: series(weight),
    outboundShare: series(share),
  })
  .map((p) => ({ ...base, ...p, attraction: { ...base.attraction, ...p.attraction }, poleProfiles: { ...base.poleProfiles, ...p.poleProfiles } }))

const entry = (college: Record<number, number>, hourly: Record<number, number>): DemandParams => ({
  ...base,
  // Le commerce et l’école tirent presque rien : comme dans l’issue, les départs du résidentiel vont au cégep.
  attraction: { ...base.attraction, residential: 0, commercial: 1e-3, school: 1e-3, college: 3 },
  poleProfiles: { ...base.poleProfiles, college: at(college) },
  hourlyProfile: at(hourly),
  outboundShare: at({ 18: 0.5, 21: 0.5 }),
})
/** A : facteur très grand, part minuscule. B : part de 0 exact. C : paire de la matrice à une part minuscule. */
const A = entry({ 18: 1, 21: 1e-307 }, { 16: 1, 18: 1e-307, 21: 1 })
const B = entry({ 18: 1, 21: 1e-307 }, { 16: 1, 21: 1 })
const C: DemandParams = { ...base, hourlyProfile: at({ 8: 1, 18: 1e-320 }) }

/** Facteurs de recalage : 0, ou une valeur dans ses bornes. */
const factors = fc.record({ local: series(fc.constantFrom(0, 0.1, 1, 10)), through: series(fc.constantFrom(0, 0.1, 1, 10)) })
const neutral = { local: Array<number>(24).fill(1), through: Array<number>(24).fill(1) }
const largest = { local: Array<number>(24).fill(10), through: Array<number>(24).fill(10) }

const finiteAndPositive = (v: unknown, path: string) => {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) expect.fail(`${path} = ${v}`)
  } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) finiteAndPositive(x, `${path}.${k}`)
}

describe('facteurs horaires de zone très grands', () => {
  it('le réseau d’essai met chaque lieu dans sa zone, et la matrice couvre le résidentiel et le commerce, pas le cégep', () => {
    const sim = run(A, od)
    const { zones } = sim.demand
    expect(zones.filter((z) => z.kind === 'internal')).toHaveLength(4)
    expect(Math.max(...zones.map((z) => activityAtHour(z, 18)))).toBeGreaterThan(1e306)
    expect(hourShare(B, 18)).toBe(0)
    expect(sim.demand.od!.covered.reduce((a, b) => a + b, 0)).toBe(2)
  })

  it('propriété : les poids de l’animation sont finis, positifs ou nuls et jamais décroissants à chaque heure', async () => {
    await fc.assert(
      fc.property(accepted, fc.boolean(), factors, (params, covered, recalibration) => {
        const { demand } = run(params, covered ? od : undefined)
        for (const hour of HOURS) {
          let previous = 0
          for (const total of tripWeights(demand, params, hour, recalibration)) {
            if (!Number.isFinite(total) || total < previous) expect.fail(`${hour} h : ${total} après ${previous}`)
            previous = total
          }
        }
      }),
      { examples: [[A, false, neutral], [A, true, largest], [C, true, largest]], numRuns: 60 },
    )
  })

  it('propriété : les trajets et les volumes de la simulation sont finis et positifs ou nuls à chaque heure', async () => {
    await fc.assert(
      fc.property(accepted, fc.boolean(), (params, covered) => {
        const { car, carThrough, bike, bus, truck, hours, turns } = run(params, covered ? od : undefined).result
        finiteAndPositive({ car, carThrough, bike, bus, truck, hours, turns }, 'result')
      }),
      { examples: [[A, false], [A, true]], numRuns: 60 },
    )
  })

  it('à une heure de part 0, une paire gravitaire ne donne aucun déplacement, à côté d’une paire couverte de la même origine', () => {
    const sim = run(B, od)
    const { zones, outbound } = sim.demand
    const over = sim.demand.od!
    const n = zones.length
    // La paire du résidentiel vers le commerce porte les déplacements de la matrice.
    const covered = over.person[18].findIndex((v) => v > 0)
    const origin = Math.floor(covered / n)
    expect(zones.some((z, j) => !over.covered[origin * n + j] && outbound[origin * n + j] > 0 && activityAtHour(z, 18) > 1e306)).toBe(true)
    const hour = sim.result.hours[18]
    finiteAndPositive(hour, 'hours[18]')
    const used = over.person[18].reduce((a, b) => a + b, 0)
    expect(used).toBeGreaterThan(0)
    expect(hour.residentTrips.car + hour.residentTrips.bike + hour.residentTrips.transit + hour.unservedTrips).toBeCloseTo(used)
    const weights = tripWeights(sim.demand, B, 18, sim.result.calibrationFactors)
    weights.forEach((total, k) => expect(total - (k > 0 ? weights[k - 1] : 0)).toBeCloseTo(over.covered[k] ? over.person[18][k] / 2 + over.external[18][k] : 0))
  })
})
