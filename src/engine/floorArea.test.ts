import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { buildDemand, buildZones, DEFAULT_DEMAND } from './demand'
import { applyEdits } from './graph'
import { buildNetwork, type OverpassResponse } from './osm'
import { PARAM_LIMITS } from './paramLimits'
import { simulate } from './simulate'

const LAT0 = 45.5
const LON0 = -73.6
const STEP = 0.0015
const point = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 2.5 * STEP, LAT0 + 2.5 * STEP]
const KINDS = ['apartments', 'retail', 'apartments', 'yes']

/** A 3 x 3 street grid running past the sector edge, with one building per block, each with its `building:levels`. */
function netOf(levels: string[]) {
  const elements: OverpassResponse['elements'] = []
  const way = (id: number, cells: [number, number][]) =>
    elements.push({ type: 'way', id, nodes: cells.map(([r, c]) => (r + 1) * 100 + c + 1), geometry: cells.map(([r, c]) => point(r, c)), tags: { highway: 'residential' } })
  const line = [-1, 0, 1, 2, 3]
  for (let i = 0; i < 3; i++) {
    way(1000 + i, line.map((c) => [i, c]))
    way(2000 + i, line.map((r) => [r, i]))
  }
  levels.forEach((value, i) => {
    const [r, c] = [Math.floor(i / 2), i % 2]
    const ring = [[0.2, 0.2], [0.2, 0.8], [0.8, 0.8], [0.8, 0.2], [0.2, 0.2]].map(([dr, dc]) => point(r + dr, c + dc))
    elements.push({ type: 'way', id: 5000 + i, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building: KINDS[i], 'building:levels': value } })
  })
  return buildNetwork({ elements }, bbox)
}

const zonesIn = (network: ReturnType<typeof applyEdits>, params = DEFAULT_DEMAND) => {
  const all = new Uint8Array(network.nodes.length).fill(1)
  return buildZones(network, all, { entry: new Uint8Array(network.nodes.length), exit: new Uint8Array(network.nodes.length) }, params, { entering: new Map(), leaving: new Map() })
}
const zonesOf = (levels: string[], params = DEFAULT_DEMAND) => zonesIn(applyEdits(netOf(levels), []), params)
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const unusable = (values: Iterable<number>) => [...values].filter((v) => !(v >= 0 && v < Infinity))

// Mostly huge values: the largest ones whose floor area stays finite, and their sums, are where it broke.
const levelsTag = fc.oneof(
  fc.integer({ min: 1, max: 200 }).map(String),
  fc.double({ min: 0, max: Number.MAX_VALUE, noNaN: true }).map(String),
  fc.integer({ min: 1, max: 308 }).map((e) => `1e${e}`),
  fc.constantFrom('1e40', '1e304', '2e304', '5e303', '1e308', 'x'),
)
const fourLevels = fc.tuple(levelsTag, levelsTag, levelsTag, levelsTag)
const EXAMPLES: [[string, string, string, string]][] = [
  [['1e40', '1', '3', '3']],
  [['1e304', '1', '3', '3']],
  [['2e304', '1', '2e304', '3']],
  [['5e303', '5e303', '5e303', '5e303']],
]

describe('surface de plancher énorme', () => {
  it('propriété : les débits de la simulation sont finis et positifs ou nuls', async () => {
    await fc.assert(
      fc.property(fourLevels, (levels) => {
        const { result } = simulate({ scenarioKey: 'floor', network: netOf(levels), edits: [], params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false })
        expect(result.car.some((hour) => hour.some((v) => v > 0))).toBe(true)
        for (const series of [result.car, result.carThrough, result.truck, result.bike, result.bus]) expect(series.flatMap((hour) => unusable(hour))).toEqual([])
      }),
      { examples: EXAMPLES, numRuns: 60 },
    )
  }, 30_000)

  it('propriété : les surfaces comptées par la demande, et leurs sommes, sont finies, jusqu’au plus haut maximum permis', async () => {
    await fc.assert(
      fc.property(fourLevels, fc.constantFrom(PARAM_LIMITS.maxBuildingFloorM2.min, DEFAULT_DEMAND.maxBuildingFloorM2, PARAM_LIMITS.maxBuildingFloorM2.max), (levels, maxBuildingFloorM2) => {
        const params = { ...DEFAULT_DEMAND, maxBuildingFloorM2 }
        const zones = zonesOf(levels, params)
        const homes = zones.map((z) => z.homes)
        const activity = zones.map((z) => z.activity)
        const { outbound, inbound } = buildDemand(zones, params)
        expect(unusable([...homes, ...activity, sum(homes), sum(activity), ...outbound, ...inbound])).toEqual([])
        // A building never counts for more than the maximum.
        expect(sum(homes)).toBeLessThanOrEqual((KINDS.length * maxBuildingFloorM2) / 100)
      }),
      { examples: EXAMPLES.map(([levels]): [typeof levels, number] => [levels, PARAM_LIMITS.maxBuildingFloorM2.max]), numRuns: 300 },
    )
  })

  it('propriété : chaque immeuble compte au plus le maximum, en logements comme en activités', async () => {
    const { min, max } = PARAM_LIMITS.maxBuildingFloorM2
    const maximum = fc.oneof(fc.constantFrom(min, DEFAULT_DEMAND.maxBuildingFloorM2, max), fc.double({ min, max, noNaN: true }))
    const share = fc.double({ min: 0, max: 1, noNaN: true })
    const anyFloor = fc.double({ min: 0, max: Number.MAX_VALUE, noNaN: true })
    const network = applyEdits(netOf(['1', '1', '1', '1']), [])
    await fc.assert(
      fc.property(maximum, share, share, anyFloor, anyFloor, fc.nat(KINDS.length - 1), (maxBuildingFloorM2, below, excess, a, b, shift) => {
        const params = { ...DEFAULT_DEMAND, maxBuildingFloorM2 }
        // One building under the maximum and one above it, each on any of the four kinds, and two of any size.
        const drawn = [maxBuildingFloorM2 * below, maxBuildingFloorM2 + 1 + max * excess, a, b]
        const floors = drawn.map((_, i) => drawn[(i + shift) % drawn.length])
        const withFloors = (values: number[]) => zonesIn({ ...network, buildings: network.buildings.map((building, i) => ({ ...building, floorM2: values[i] })) }, params)
        expect(withFloors(floors)).toEqual(withFloors(floors.map((floor) => Math.min(floor, maxBuildingFloorM2))))
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : sous le maximum, les zones et la demande sont celles d’un calcul sans maximum', async () => {
    const ordinary = fc.integer({ min: 1, max: 200 }).map(String)
    await fc.assert(
      fc.property(fc.tuple(ordinary, ordinary, ordinary, ordinary), (levels) => {
        expect(Math.max(...netOf(levels).buildings.map((b) => b.floorM2))).toBeLessThan(DEFAULT_DEMAND.maxBuildingFloorM2)
        const unbounded = { ...DEFAULT_DEMAND, maxBuildingFloorM2: Infinity }
        const zones = zonesOf(levels)
        const before = zonesOf(levels, unbounded)
        expect(zones).toEqual(before)
        expect(buildDemand(zones, DEFAULT_DEMAND)).toEqual(buildDemand(before, unbounded))
      }),
      { numRuns: 100 },
    )
  })

  it('propriété : plus d’étages à un immeuble ne diminue jamais le total des logements ni des activités', async () => {
    // A positive finite number of levels whose floor area stays finite: past that, the tag counts as unreadable.
    const floors = fc.oneof(fc.double({ min: 1, max: 1000, noNaN: true }), fc.double({ min: 1, max: 1e300, noNaN: true }))
    await fc.assert(
      fc.property(fourLevels, fc.nat(KINDS.length - 1), floors, floors, (levels, i, a, b) => {
        const totals = (value: number) => {
          const zones = zonesOf(levels.map((level, k) => (k === i ? String(value) : level)))
          return [sum(zones.map((z) => z.homes)), sum(zones.map((z) => z.activity))]
        }
        const [fewer, more] = [totals(Math.min(a, b)), totals(Math.max(a, b))]
        expect(more[0]).toBeGreaterThanOrEqual(fewer[0])
        expect(more[1]).toBeGreaterThanOrEqual(fewer[1])
      }),
      { numRuns: 300 },
    )
  })
})
