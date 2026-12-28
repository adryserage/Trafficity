import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { isApproach } from './approach'
import { LocalProjection } from './geo'
import { buildNetwork, mergeResponses, type OverpassResponse } from './osm'
import type { Bbox } from './overpassQueries'
import type { LngLat, Network } from './types'

type Element = OverpassResponse['elements'][number]

const bbox: Bbox = [-73.61, 45.49, -73.59, 45.51]
const proj = new LocalProjection(-73.6, 45.5)
const J: LngLat = [-73.6, 45.5]
const move = ([lon, lat]: LngLat, dx: number, dy: number): LngLat => [lon + dx, lat + dy]
const metres = (a: LngLat, b: LngLat) => Math.hypot(proj.x(a[0]) - proj.x(b[0]), proj.y(a[1]) - proj.y(b[1]))
const TIE_M = 0.001

let nextNode = 1000
/** A residential street through `path`; `nodes` gives the OSM ids of the vertices it shares with other streets. */
function way(id: number, path: LngLat[], nodes: (number | undefined)[], tags: Record<string, string> = {}): Element {
  return { type: 'way', id, nodes: path.map((_, i) => nodes[i] ?? nextNode++), geometry: path.map(([lon, lat]) => ({ lon, lat })), tags: { highway: 'residential', ...tags } }
}
const sign = (id: number, [lon, lat]: LngLat, highway: string): Element => ({ type: 'node', id, lon, lat, tags: { highway } })

/** What an import controls, by coordinates, way ids and shapes: indexes and list order follow the input order. */
function controls(net: Network) {
  const at = (n: number) => `${net.nodes[n].lon},${net.nodes[n].lat}`
  const ways = (n: number) => net.segments.filter((s) => s.from === n || s.to === n).map((s) => s.wayId).sort((a, b) => a - b)
  return {
    signals: net.signals.map((s) => `${at(s.node)} ${ways(s.node)} ${s.source}`).sort(),
    stops: net.stops
      .flatMap((c) => c.segIds.map((id) => `${at(c.node)} ${ways(c.node)} way ${net.segments[id].wayId} ${JSON.stringify(net.segments[id].coords)} ${c.yield || c.yieldSegIds?.includes(id) ? 'yield' : 'stop'}`))
      .sort(),
  }
}
const stopWays = (net: Network) => net.stops.flatMap((c) => c.segIds.map((id) => net.segments[id].wayId))

// Positions on a lattice of 0.0001 degree: signs fall between two junctions, or on one, often.
const STEP = 0.0001
const lattice = fc.tuple(fc.integer({ min: -3, max: 3 }), fc.integer({ min: -3, max: 3 })).map(([x, y]) => move(J, x * STEP, y * STEP))
const ARMS = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const
const arm = fc.record({ oneway: fc.constantFrom('no', 'yes', '-1'), through: fc.boolean() })
const junction = fc.record({ at: lattice, arms: fc.array(arm, { minLength: 3, maxLength: 4 }) })
const scene = fc
  .record({
    junctions: fc.array(junction, { minLength: 1, maxLength: 3 }),
    ids: fc.uniqueArray(fc.integer({ min: 1, max: 500 }), { minLength: 12, maxLength: 12 }),
    signs: fc.array(fc.record({ at: lattice, highway: fc.constantFrom('stop', 'give_way', 'traffic_signals') }), { minLength: 1, maxLength: 5 }),
    city: fc.array(lattice, { maxLength: 4 }),
  })
  .map(({ junctions, ids, signs, city }) => {
    const ways: Element[] = []
    let next = 0
    junctions.forEach(({ at, arms }, j) => {
      const end = (k: number) => move(at, ARMS[k][0] * 0.001, ARMS[k][1] * 0.001)
      for (let k = 0; k < arms.length; k++) {
        const { oneway, through } = arms[k]
        // A through street gives two pieces of one way meeting at the junction.
        if (through && k + 1 < arms.length) {
          ways.push(way(ids[next++], [end(k), at, end(k + 1)], [undefined, j + 1], { oneway }))
          k++
        } else ways.push(way(ids[next++], [at, end(k)], [j + 1], { oneway }))
      }
    })
    return { ways, signs: signs.map((s, i) => sign(i + 1, s.at, s.highway)), city }
  })

const shuffled = <T>(items: T[]) => fc.shuffledSubarray(items, { minLength: items.length, maxLength: items.length })
const sceneAndShuffle = scene.chain(({ ways, signs, city }) =>
  fc.record({ ways: fc.constant(ways), signs: fc.constant(signs), city: fc.constant(city), elements: shuffled([...ways, ...signs]), cityShuffled: shuffled(city) }),
)

describe('stops, yields and signals do not depend on the order of the answer', () => {
  it('gives the same controls when ways, nodes and city points are shuffled', async () => {
    await fc.assert(
      fc.property(sceneAndShuffle, ({ ways, signs, city, elements, cityShuffled }) => {
        const received = controls(buildNetwork({ elements: [...ways, ...signs] }, bbox, city))
        expect(controls(buildNetwork({ elements }, bbox, cityShuffled))).toEqual(received)
      }),
      { numRuns: 400 },
    )
  })

  it('gives the same controls for one cell read through mergeResponses', async () => {
    await fc.assert(
      fc.property(scene, ({ ways, signs, city }) => {
        const response = { elements: [...ways, ...signs] }
        expect(controls(buildNetwork(mergeResponses([response]), bbox, city))).toEqual(controls(buildNetwork(response, bbox, city)))
      }),
    )
  })

  it('gives a stop only to an approach that brings cars, signs on the junction and one-way streets included', async () => {
    await fc.assert(
      fc.property(scene, ({ ways, signs }) => {
        // The first vertex of a street ending at a junction, or the middle one of a through street, is the junction itself.
        const onJunctions = ways.flatMap((w, i) => (w.type === 'way' ? [w.geometry![w.geometry!.length === 3 ? 1 : 0]] : []).map((g) => sign(100 + i, [g.lon, g.lat], 'stop')))
        const net = buildNetwork({ elements: [...ways, ...signs, ...onJunctions] }, bbox)
        for (const c of net.stops) for (const id of c.segIds) expect(isApproach(net.segments[id], c.node)).toBe(true)
      }),
    )
  })

  it('keeps one plan per intersection, and the OSM signals whatever the city adds', async () => {
    await fc.assert(
      fc.property(scene, ({ ways, signs, city }) => {
        const both = buildNetwork({ elements: [...ways, ...signs] }, bbox, city)
        const osmOnly = buildNetwork({ elements: [...ways, ...signs] }, bbox)
        expect(new Set(both.signals.map((s) => s.node)).size).toBe(both.signals.length)
        expect(controls(both).signals.filter((s) => s.endsWith(' osm'))).toEqual(controls(osmOnly).signals)
      }),
    )
  })

  it('keeps a control under its reach, never more than 1 mm beyond the nearest intersection or segment', async () => {
    // Offsets of 0.00001 degree around the junctions cover both reaches (30 m and 35 m).
    const fine = fc.tuple(fc.integer({ min: -80, max: 80 }), fc.integer({ min: -80, max: 80 })).map(([x, y]) => move(J, x * 0.00001, y * 0.00001))
    await fc.assert(
      fc.property(scene, fine, fc.constantFrom('stop', 'give_way', 'traffic_signals'), ({ ways }, p, highway) => {
        const net = buildNetwork({ elements: [...ways, sign(1, p, highway)] }, bbox)
        const at = (n: number): LngLat => [net.nodes[n].lon, net.nodes[n].lat]
        const incident = (n: number) => net.segments.filter((s) => s.from === n || s.to === n)
        const nearest = Math.min(...net.nodes.map((_, n) => (incident(n).length >= 3 ? metres(p, at(n)) : Infinity)))
        const reach = highway === 'traffic_signals' ? 30 : 35
        const chosen = highway === 'traffic_signals' ? net.signals.map((s) => s.node) : net.stops.map((s) => s.node)
        for (const n of chosen) {
          expect(metres(p, at(n))).toBeLessThan(reach)
          expect(metres(p, at(n))).toBeLessThanOrEqual(nearest + TIE_M)
        }
        if (highway === 'traffic_signals') expect(chosen).toHaveLength(nearest < reach ? 1 : 0)
        const toSign = (id: number) => Math.min(...net.segments[id].coords.map((c) => metres(p, c)))
        for (const c of net.stops) {
          const closest = Math.min(...incident(c.node).map((s) => toSign(s.id)))
          for (const id of c.segIds) expect(toSign(id)).toBeLessThanOrEqual(closest + TIE_M)
        }
      }),
      { numRuns: 300 },
    )
  })
})

// Junction positions anywhere near the middle of the cell: equal distances are rarely equal in floating point.
const position = fc.tuple(fc.double({ min: -0.005, max: 0.005, noNaN: true }), fc.double({ min: -0.005, max: 0.005, noNaN: true })).map(([x, y]) => move(J, x, y))
const wayIds = (n: number) => fc.uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { minLength: n, maxLength: n })
const HIGHWAYS = ['traffic_signals', 'stop', 'give_way'] as const

/** A three-branch junction at `at`, its first street going south and its last one toward `side`. */
function tee(at: LngLat, node: number, ids: number[], side: 1 | -1): Element[] {
  return [
    way(ids[0], [move(at, 0, -0.001), at], [undefined, node]),
    way(ids[1], [at, move(at, 0, 0.001)], [node]),
    way(ids[2], [at, move(at, side * 0.001, 0)], [node]),
  ]
}
const controlled = (net: Network) => [...net.signals.map((s) => net.nodes[s.node]), ...net.stops.map((s) => net.nodes[s.node])]

describe('equal distances', () => {
  it('goes to the western of two intersections as near, in both orders', async () => {
    await fc.assert(
      fc.property(position, wayIds(6), fc.constantFrom(0.0001, 0.000125, 0.0002), fc.constantFrom(...HIGHWAYS), (mid, ids, dx, highway) => {
        const west = move(mid, -dx, 0)
        const ways = [...tee(west, 1, ids.slice(0, 3), -1), ...tee(move(mid, dx, 0), 2, ids.slice(3), 1)]
        for (const elements of [[...ways, sign(1, mid, highway)], [...ways].reverse().concat(sign(1, mid, highway))]) {
          expect(controlled(buildNetwork({ elements }, bbox)).map((n) => [n.lon, n.lat])).toEqual([west])
        }
      }),
    )
  })

  it('goes to the southern of two intersections as near on one meridian', async () => {
    await fc.assert(
      fc.property(position, wayIds(6), fc.constantFrom(...HIGHWAYS), (mid, ids, highway) => {
        const south = move(mid, 0, -0.0001)
        const north = move(mid, 0, 0.0001)
        const star = (at: LngLat, node: number, own: number[]) => [[1, 0], [-1, 0], [1, 1]].map(([x, y], k) => way(own[k], [move(at, x * 0.001, y * 0.001), at], [undefined, node]))
        const ways = [...star(north, 1, ids.slice(0, 3)), ...star(south, 2, ids.slice(3))]
        for (const order of [ways, [...ways].reverse()]) {
          expect(controlled(buildNetwork({ elements: [...order, sign(1, mid, highway)] }, bbox)).map((n) => [n.lon, n.lat])).toEqual([south])
        }
      }),
    )
  })

  it('separates two intersections at the same coordinates by their way ids', async () => {
    await fc.assert(
      fc.property(position, wayIds(6), fc.constantFrom(...HIGHWAYS), (at, ids, highway) => {
        const ways = [...tee(at, 1, ids.slice(0, 3), -1), ...tee(at, 2, ids.slice(3), 1)]
        const first = Math.min(...ids)
        const expected = (ids.indexOf(first) < 3 ? ids.slice(0, 3) : ids.slice(3)).sort((a, b) => a - b)
        for (const order of [ways, [...ways].reverse()]) {
          const net = buildNetwork({ elements: [...order, sign(1, at, highway)] }, bbox)
          const nodes = [...net.signals, ...net.stops].map((c) => c.node)
          expect(nodes).toHaveLength(1)
          expect(net.segments.filter((s) => s.from === nodes[0] || s.to === nodes[0]).map((s) => s.wayId).sort((a, b) => a - b)).toEqual(expected)
        }
      }),
    )
  })

  it('gives a sign between two approaches as near to the smallest way id', async () => {
    await fc.assert(
      fc.property(position, wayIds(3), (at, ids) => {
        const p = move(at, 0, 0.0001)
        // Two streets bend 0.00002 degree west and east of the sign before reaching the junction.
        const ways = [
          way(ids[0], [move(at, -0.001, 0.0001), move(p, -0.00002, 0), at], [undefined, undefined, 1]),
          way(ids[1], [move(at, 0.001, 0.0001), move(p, 0.00002, 0), at], [undefined, undefined, 1]),
          way(ids[2], [at, move(at, 0, -0.001)], [1]),
        ]
        for (const order of [ways, [...ways].reverse()]) {
          expect(stopWays(buildNetwork({ elements: [...order, sign(1, p, 'stop')] }, bbox))).toEqual([Math.min(ids[0], ids[1])])
        }
      }),
    )
  })

  it('gives a sign on the junction to the first piece of the smallest way id', async () => {
    await fc.assert(
      fc.property(position, fc.integer({ min: 1, max: 1000 }), fc.integer({ min: 1, max: 1000 }), (at, id, above) => {
        const start = move(at, -0.001, 0)
        const through = way(id, [start, at, move(at, 0.001, 0)], [undefined, 1])
        const side = way(id + above, [move(at, 0, -0.001), at], [undefined, 1])
        for (const order of [[through, side], [side, through]]) {
          const net = buildNetwork({ elements: [...order, sign(1, at, 'stop')] }, bbox)
          expect(net.stops.flatMap((c) => c.segIds.map((s) => net.segments[s].coords))).toEqual([[start, at]])
        }
      }),
    )
  })
})

describe('counterexamples of the issue', () => {
  const both = (ways: Element[], node: Element) => [ways, [...ways].reverse()].map((order) => buildNetwork({ elements: [...order, node] }, bbox))

  it.each(HIGHWAYS.flatMap((highway) => [0.0001, 0.000125, 0.0002].map((dx) => [highway, dx] as const)))('1: %s between two junctions %s degree away goes west', (highway, dx) => {
    const ways = [...tee(move(J, -dx, 0), 1, [101, 102, 103], -1), ...tee(move(J, dx, 0), 2, [201, 202, 203], 1)]
    for (const net of both(ways, sign(1, J, highway))) {
      expect(controlled(net).map((n) => n.lon)).toEqual([J[0] - dx])
      if (highway !== 'traffic_signals') expect(stopWays(net)).toEqual([101])
    }
  })

  const arms = (first: Record<string, string>) => [
    way(1, [J, move(J, 0.001, 0)], [1], first),
    way(2, [J, move(J, 0, 0.001)], [1]),
    way(3, [J, move(J, -0.001, 0)], [1]),
  ]

  it('2: a stop on the junction goes to the smallest way id', () => {
    for (const net of both(arms({}), sign(1, J, 'stop'))) expect(stopWays(net)).toEqual([1])
  })

  it('3: a one-way street leaving the junction does not take the stop away', () => {
    for (const net of both(arms({ oneway: 'yes' }), sign(1, J, 'stop'))) expect(stopWays(net)).toEqual([2])
  })
})
