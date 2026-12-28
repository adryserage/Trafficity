import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { frontageFinder, type Frontage } from './access'
import { buildZones, DEFAULT_DEMAND } from './demand'
import { LocalProjection } from './geo'
import type { ScenarioNetwork } from './graph'
import { buildNetwork, type OverpassResponse } from './osm'
import { ROAD_CLASSES } from './roadClasses'
import { simulate } from './simulate'
import type { LngLat, Network, RoadClass } from './types'

const LAT0 = 45.5
const LON0 = -73.6
/** Streets are drawn on a coarse lattice of about 55 m, so that places often lie as near one piece as another. */
const STEP = 0.0005
const bbox: [number, number, number, number] = [LON0 - 0.01, LAT0 - 0.01, LON0 + 0.01, LAT0 + 0.01]

const lattice = fc.tuple(fc.integer({ min: -8, max: 8 }), fc.integer({ min: -8, max: 8 })).map(([i, j]): LngLat => [LON0 + i * STEP, LAT0 + j * STEP])

const streetsThrough = (vertex: fc.Arbitrary<LngLat>) =>
  fc
    .array(
      fc.record({
        coords: fc.array(vertex, { minLength: 2, maxLength: 5 }),
        status: fc.constantFrom('open', 'open', 'open', 'closed'),
        roadClass: fc.constantFrom<RoadClass>('residential', 'residential', 'primary', 'cycleway'),
        // Mostly both ends in one group; sometimes two groups, or none.
        ends: fc.constantFrom([0, 1], [1, 0], [0, 0], [1, 1], [2, 3], [3, 2], [0, 2], [4, 5]),
        order: fc.integer(),
      }),
      // Enough pieces for the search to go ring by ring before it reads them all.
      { maxLength: 40, size: 'max' },
    )
    // Segment ids do not follow the order of the list: the tie rule must not lean on it.
    .map((list) => list.map(({ ends: [from, to], ...s }, id) => ({ ...s, from, to, id })).sort((a, b) => a.order - b.order))

const streets = streetsThrough(lattice)

/** Nodes 0 and 1 are in group 1, nodes 2 and 3 in group 2, the others in none. */
const group = [1, 1, 2, 2, 0, 0]

const near = fc.tuple(fc.integer({ min: -40, max: 40 }), fc.integer({ min: -40, max: 40 })).map(([i, j]): LngLat => [LON0 + (i * STEP) / 2, LAT0 + (j * STEP) / 2])
const earth = fc.tuple(fc.double({ min: -180, max: 180, noNaN: true }), fc.double({ min: -90, max: 90, noNaN: true }))
const anything = fc.tuple(fc.oneof(fc.double(), fc.constantFrom(1e308, -1e308, Infinity, -Infinity, NaN, 1e200, 0)), fc.oneof(fc.double(), fc.constant(LAT0)))
const place: fc.Arbitrary<LngLat> = fc.oneof(near, earth, anything)

/** The same lattice 40 times as wide: pieces of kilometres, which still tie with one another and with the short ones. */
const wide = lattice.map(([lon, lat]): LngLat => [LON0 + (lon - LON0) * 40, LAT0 + (lat - LAT0) * 40])
const absurd = fc.constantFrom<LngLat>([0, 0], [360, 360], [1e308, LAT0], [LON0, -1e308], [Infinity, LAT0], [-Infinity, Infinity], [NaN, LAT0], [1e200, LAT0], [1e14, LAT0])
const farStreets = streetsThrough(fc.oneof({ weight: 6, arbitrary: lattice }, { weight: 2, arbitrary: wide }, { weight: 1, arbitrary: earth }, { weight: 1, arbitrary: absurd }))

type Street = typeof streets extends fc.Arbitrary<(infer T)[]> ? T : never

const finderFor = (list: Street[]) => frontageFinder({ bbox, segments: list } as unknown as ScenarioNetwork, group)

const usable = (s: Street, wanted: number) => s.status === 'open' && ROAD_CLASSES[s.roadClass].cars && group[s.from] === wanted && group[s.to] === wanted

/** Reads every piece of every usable street, by segment id then along the street: the first of the nearest wins. */
function exhaustive(list: Street[], p: LngLat, wanted: number): Frontage | null {
  const proj = new LocalProjection((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2)
  const [x, y] = [proj.x(p[0]), proj.y(p[1])]
  let found: Frontage | null = null
  let bestD2 = Infinity
  for (const s of list.filter((s) => usable(s, wanted)).sort((a, b) => a.id - b.id)) {
    const xy = s.coords.map(([lon, lat]) => [proj.x(lon), proj.y(lat)])
    const lengths = xy.slice(1).map(([x1, y1], k) => Math.hypot(x1 - xy[k][0], y1 - xy[k][1]))
    const total = lengths.reduce((sum, l) => sum + l, 0)
    let walked = 0
    lengths.forEach((length, k) => {
      const [x0, y0] = xy[k]
      const dx = xy[k + 1][0] - x0
      const dy = xy[k + 1][1] - y0
      const len2 = dx * dx + dy * dy
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2)) : 0
      const d2 = (x0 + t * dx - x) ** 2 + (y0 + t * dy - y) ** 2
      if (d2 < bestD2) {
        bestD2 = d2
        found = { seg: s.id, at: total > 0 && total < Infinity ? (walked + t * length) / total : 0.5 }
      }
      walked += length
    })
  }
  return found
}

describe('frontageFinder', () => {
  it('keeps the first piece along a street when two of its pieces are exactly as near', async () => {
    // Around [0, 0] the projection is exactly symmetric: the west and east sides of the U are as near as each other.
    await fc.assert(
      fc.property(fc.double({ min: 0.0002, max: 0.004, noNaN: true }), (d) => {
        const u: LngLat[] = [[-d, -0.006], [-d, 0.006], [d, 0.006], [d, -0.006]]
        const filler: LngLat[] = Array.from({ length: 200 }, (_, k) => [0.02 + k * 1e-5, 0.02])
        const segments = [u, filler].map((coords, id) => ({ id, coords, status: 'open', roadClass: 'residential', from: 0, to: 1 }))
        const find = frontageFinder({ bbox: [-0.01, -0.01, 0.01, 0.01], segments } as unknown as ScenarioNetwork, group)
        const front = find([0, 0])!
        expect(front.seg).toBe(0)
        expect(front.at).toBeLessThan(0.5)
      }),
    )
  })

  it('finds the same street and position as reading every piece, near or far, in the group asked for', async () => {
    await fc.assert(
      fc.property(fc.oneof(streets, farStreets), fc.array(fc.oneof(place, wide, absurd), { minLength: 1, maxLength: 10 }), fc.constantFrom(1, 2, 3), (list, places, wanted) => {
        const find = finderFor(list)
        for (const p of places) {
          const front = find(p, wanted)
          expect(front).toEqual(exhaustive(list, p, wanted))
          if (!front) continue
          expect(usable(list.find((s) => s.id === front.seg)!, wanted)).toBe(true)
          expect(front.at).toBeGreaterThanOrEqual(0)
          expect(front.at).toBeLessThanOrEqual(1)
        }
      }),
      { numRuns: 1000 },
    )
  })

  it('files at most 64 cells per piece, however far the vertices are', async () => {
    await fc.assert(
      fc.property(farStreets, (list) => {
        const pieces = list.reduce((sum, s) => sum + s.coords.length - 1, 0)
        // The construction looks a cell up once for each piece it files there. Throwing past the bound ends a loop that
        // would otherwise run for ever, which the timeout of the test cannot interrupt.
        const get = Map.prototype.get
        let lookups = 0
        Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
          if (++lookups > 64 * pieces) throw new Error(`more than ${64 * pieces} cells for ${pieces} pieces`)
          return get.call(this, key)
        }
        try {
          finderFor(list)
        } finally {
          Map.prototype.get = get
        }
      }),
    )
  })

  it('gives a position between 0 and 1 on a street with a vertex too far to measure', async () => {
    const huge = fc.constantFrom<LngLat>([1e308, LAT0], [LON0, 1e308], [Infinity, LAT0], [-Infinity, LAT0], [NaN, LAT0])
    await fc.assert(
      fc.property(fc.array(lattice, { minLength: 2, maxLength: 4 }), huge, fc.nat(4), near, (coords, far, index, p) => {
        const list = [{ id: 0, coords: coords.toSpliced(index % (coords.length + 1), 0, far), status: 'open', roadClass: 'residential', from: 0, to: 1, order: 0 } satisfies Street]
        const front = finderFor(list)(p)
        expect(front).toEqual(exhaustive(list, p, 1))
        if (!front) return
        expect(front.at).toBeGreaterThanOrEqual(0)
        expect(front.at).toBeLessThanOrEqual(1)
      }),
    )
  })

  it('finds a street for any place on Earth when the group has one, and none when it has no piece', async () => {
    await fc.assert(
      fc.property(streets, earth, fc.constantFrom(1, 2, 3), (list, p, wanted) => {
        expect(finderFor(list)(p, wanted) !== null).toBe(list.some((s) => usable(s, wanted)))
      }),
    )
  })
})

/** Two residential streets from one gateway to the other, through a middle node moved to `middle` after the import. */
function bent(middle: LngLat): Network {
  const points: LngLat[] = [[-73.6, 45.5], [-73.598, 45.5], [-73.596, 45.5]]
  const elements: OverpassResponse['elements'] = [0, 1].map((k) => ({
    type: 'way',
    id: k + 1,
    nodes: [k + 1, k + 2],
    geometry: points.slice(k, k + 2).map(([lon, lat]) => ({ lat, lon })),
    tags: { highway: 'residential' },
  }))
  const net = buildNetwork({ elements }, [-73.601, 45.499, -73.595, 45.501])
  const isMiddle = (lon: number) => Math.abs(lon - points[1][0]) < 1e-9
  return {
    ...net,
    nodes: net.nodes.map((n) => (isMiddle(n.lon) ? { ...n, lon: middle[0], lat: middle[1] } : { ...n, gateway: true })),
    segments: net.segments.map((s) => ({ ...s, coords: s.coords.map((c) => (isMiddle(c[0]) ? middle : c)) })),
  }
}

describe('a street node far from the sector', () => {
  it('ends the calculation wherever an accepted file may put it', async () => {
    const accepted = fc.tuple(fc.double({ min: -360, max: 360, noNaN: true }), fc.double({ min: -360, max: 360, noNaN: true }))
    const corner = fc.constantFrom<LngLat>([0, 0], [360, 360], [-360, -360], [-73.598, 360], [360, 45.5])
    await fc.assert(
      fc.property(fc.oneof(corner, accepted), (middle) => {
        const network = bent(middle)
        expect(network.segments).toHaveLength(2)
        const sim = simulate({ scenarioKey: 'test', network, edits: [], params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false })
        expect(sim.net.segments).toHaveLength(2)
      }),
      { examples: [[[0, 0]], [[360, 360]]] },
    )
  })
})

/** A 3 x 3 street grid, with no place yet. */
function grid(): Network {
  const elements: OverpassResponse['elements'] = []
  const point = (r: number, c: number) => ({ lat: LAT0 + r * 0.0015, lon: LON0 + c * 0.0015 })
  for (let line = 0; line < 3; line++) {
    for (const [wid, cells] of [
      [1000 + line, [0, 1, 2].map((c) => [line, c])],
      [2000 + line, [0, 1, 2].map((r) => [r, line])],
    ] as const) {
      elements.push({ type: 'way', id: wid, nodes: cells.map(([r, c]) => 1 + r * 3 + c), geometry: cells.map(([r, c]) => point(r, c)), tags: { highway: 'residential' } })
    }
  }
  return buildNetwork({ elements }, [LON0 - 0.001, LAT0 - 0.001, LON0 + 0.004, LAT0 + 0.004])
}

describe('a place at [0, 0], far from every street', () => {
  const places: Record<string, (net: Network) => Network> = {
    building: (net) => ({ ...net, buildings: [{ id: 1, kind: 'residential', center: [0, 0], floorM2: 500, ring: [] }] }),
    'activity point': (net) => ({ ...net, activityPoints: [{ at: [0, 0], kind: 'other' }] }),
  }
  for (const [name, add] of Object.entries(places)) {
    it(`ends the calculation with a ${name} there`, () => {
      const network = add(grid())
      const params = { ...DEFAULT_DEMAND, zoneSizeM: 300 }
      const sim = simulate({ scenarioKey: 'test', network, edits: [], params, sites: [], factors: null, calibrate: false })
      const n = sim.net.nodes.length
      const gateways = { entry: new Uint8Array(n), exit: new Uint8Array(n) }
      const zones = buildZones(sim.net, new Uint8Array(n).fill(1), gateways, params, { entering: new Map(), leaving: new Map() })
      expect(zones.some((z) => z.frontage?.length)).toBe(true)
    })
  }
})
