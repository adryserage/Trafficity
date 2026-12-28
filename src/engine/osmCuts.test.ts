import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { buildNetwork, type OverpassResponse } from './osm'
import type { Network } from './types'

type Element = OverpassResponse['elements'][number]
type Box = [number, number, number, number]

/** Holds every node of `place`. */
const wide: Box = [-73.62, 45.48, -73.58, 45.52]
/** Cuts through them: some streets leave the sector. */
const narrow: Box = [-73.61, 45.49, -73.598, 45.51]

/** Nodes 1 to 9 on a 3 by 3 grid, about 80 and 110 m apart, each at its own position. */
const place = (id: number) => ({ lon: -73.6 + ((id - 1) % 3) * 0.001, lat: 45.5 + Math.floor((id - 1) / 3) * 0.001 })
const way = (id: number, nodes: number[], tags: Record<string, string>): Element => ({ type: 'way', id, nodes, geometry: nodes.map(place), tags })

const nodeId = fc.integer({ min: 1, max: 9 })
const streetTags = fc.constantFrom<Record<string, string>>(
  { highway: 'residential' },
  { highway: 'primary' },
  { highway: 'residential', oneway: 'yes' },
  { highway: 'cycleway' },
  { highway: 'tertiary', junction: 'roundabout' },
)
/** A street the network keeps: at least two distinct nodes, which it may pass more than once. */
const streetNodes = fc.array(nodeId, { minLength: 2, maxLength: 6 }).filter((nodes) => new Set(nodes).size > 1)
const streetList = fc
  .array(fc.record({ nodes: streetNodes, tags: streetTags }), { minLength: 1, maxLength: 5 })
  .map((list) => list.map(({ nodes, tags }, i) => ({ id: i + 1, nodes, tags })))
const waysOf = (list: { id: number; nodes: number[]; tags: Record<string, string> }[]) => list.map((s) => way(s.id, s.nodes, s.tags))

const segmentsOf = (net: Network, wayId: number) => net.segments.filter((s) => s.wayId === wayId)
const isAt = (c: [number, number], id: number) => c[0] === place(id).lon && c[1] === place(id).lat

/** The way is cut at every passage through `id`: each step to another node is a piece end there, and no piece runs through it. */
function expectCutAt(net: Network, wayId: number, nodes: number[], id: number) {
  const pieces = segmentsOf(net, wayId)
  for (const { coords } of pieces) expect(coords.slice(1, -1).filter((c) => isAt(c, id))).toEqual([])
  const ends = pieces.flatMap((s) => [s.coords[0], s.coords[s.coords.length - 1]]).filter((c) => isAt(c, id))
  const steps = nodes.slice(1).filter((n, i) => (n === id) !== (nodes[i] === id))
  expect(ends).toHaveLength(steps.length)
}

/** A device, level crossing, signal, stop or pedestrian crossing beside a node. */
const point = fc.record({
  near: nodeId,
  east: fc.double({ min: -0.0007, max: 0.0007, noNaN: true }),
  tags: fc.constantFrom<Record<string, string>>({ traffic_calming: 'bump' }, { railway: 'level_crossing' }, { highway: 'traffic_signals' }, { highway: 'stop' }, { highway: 'crossing' }),
})
const ban = fc.record({ from: fc.nat(4), to: fc.nat(4), via: nodeId, restriction: fc.constantFrom('no_left_turn', 'only_straight_on') })
/** Streets with the points, turn restrictions and bus routes around them, in a sector that holds them all or cuts through them. */
const surroundings = {
  streets: streetList,
  points: fc.array(point, { maxLength: 6 }),
  bans: fc.array(ban, { maxLength: 3 }),
  box: fc.constantFrom(wide, narrow),
}
type Surroundings = { [K in keyof typeof surroundings]: (typeof surroundings)[K] extends fc.Arbitrary<infer T> ? T : never }

const others = ({ points, bans }: Surroundings): Element[] => [
  ...points.map(({ near, east, tags }, i): Element => ({ type: 'node', id: 100 + i, lat: place(near).lat, lon: place(near).lon + east, tags })),
  ...bans.map(({ from, to, via, restriction }, i): Element => ({
    type: 'relation',
    id: 200 + i,
    members: [
      { type: 'way', ref: from + 1, role: 'from' },
      { type: 'node', ref: via, role: 'via' },
      { type: 'way', ref: to + 1, role: 'to' },
    ],
    tags: { type: 'restriction', restriction },
  })),
  // Two bus routes: one along the first street and way 50, one along way 50 alone.
  ...[[1, 50], [50]].map((refs, i): Element => ({ type: 'relation', id: 300 + i, members: refs.map((ref) => ({ type: 'way', ref, role: '' })), tags: { type: 'route', route: 'bus' } })),
]
const read = (ways: Element[], w: Surroundings) => ({ ...buildNetwork({ elements: [...ways, ...others(w)] }, w.box), importedAt: '' })

describe('a way of less than two distinct nodes', () => {
  /** `[]`, `[n]`, `[n, n]` or `[n, n, n]`, placed anywhere among the ways of the answer. */
  const short = fc.record({ node: nodeId, times: fc.integer({ min: 0, max: 3 }), tags: streetTags, before: fc.nat(5) })
  const world = fc.record({ ...surroundings, shorts: fc.array(short, { minLength: 1, maxLength: 4 }) })
  type World = typeof world extends fc.Arbitrary<infer T> ? T : never

  it('changes nothing in the imported network', async () => {
    await fc.assert(
      fc.property(world, (w) => {
        const streets = waysOf(w.streets)
        const mixed = [...streets]
        w.shorts.forEach(({ node, times, tags, before }, i) => mixed.splice(before, 0, way(50 + i, Array<number>(times).fill(node), tags)))
        expect(read(mixed, w)).toEqual(read(streets, w))
      }),
      {
        numRuns: 300,
        // A street 1-2-3 with a bump on its first half, and a way of the single node 2, then of node 2 twice.
        examples: [1, 2].map((times): [World] => [
          { streets: [{ id: 1, nodes: [1, 2, 3], tags: { highway: 'residential' } }], points: [{ near: 1, east: 0.0005, tags: { traffic_calming: 'bump' } }], bans: [], shorts: [{ node: 2, times, tags: { highway: 'residential' }, before: 1 }], box: wide },
        ]),
      },
    )
  })
})

describe('a way the network refuses', () => {
  const refusedTags = fc.constantFrom<Record<string, string>>(
    { highway: 'footway' },
    { highway: 'path' },
    { highway: 'steps' },
    { highway: 'service' },
    { highway: 'service', access: 'private' },
    { highway: 'residential', access: 'no' },
    { highway: 'residential', access: 'private', junction: 'roundabout' },
    { highway: 'cycleway', access: 'private' },
  )
  /** A refused way over the nodes of the grid, placed anywhere among the ways of the answer. */
  const refused = fc.record({ nodes: streetNodes, tags: refusedTags, before: fc.nat(5) })
  const world = fc.record({ ...surroundings, refused: fc.array(refused, { minLength: 1, maxLength: 4 }) })
  type World = typeof world extends fc.Arbitrary<infer T> ? T : never

  it('changes nothing in the imported network', async () => {
    await fc.assert(
      fc.property(world, (w) => {
        const streets = waysOf(w.streets)
        const mixed = [...streets]
        w.refused.forEach(({ nodes, tags, before }, i) => mixed.splice(before, 0, way(50 + i, nodes, tags)))
        expect(read(mixed, w)).toEqual(read(streets, w))
      }),
      {
        numRuns: 300,
        // A street 1-2-3 with a bump on its first half, and a footway or a private service road from node 2.
        examples: ([{ highway: 'footway' }, { highway: 'service', access: 'private' }] as Record<string, string>[]).map((tags): [World] => [
          { streets: [{ id: 1, nodes: [1, 2, 3], tags: { highway: 'residential' } }], points: [{ near: 1, east: 0.0005, tags: { traffic_calming: 'bump' } }], bans: [], refused: [{ nodes: [2, 4], tags, before: 1 }], box: wide },
        ]),
      },
    )
  })
})

describe('where the streets are cut', () => {
  it('cuts both streets at a node they share, even where one ends', async () => {
    await fc.assert(
      fc.property(streetList, (list) => {
        const net = buildNetwork({ elements: waysOf(list) }, wide)
        for (const a of list) {
          for (const id of new Set(a.nodes)) {
            if (list.some((b) => b !== a && b.nodes.includes(id))) expectCutAt(net, a.id, a.nodes, id)
          }
        }
      }),
      { numRuns: 300 },
    )
  })

  it('cuts a street at both passages through a node it crosses twice', async () => {
    // Node 5 twice inside the way, with other nodes around and between the two passages.
    const other = fc.constantFrom(1, 2, 3, 4, 6, 7, 8, 9)
    const part = fc.array(other, { minLength: 1, maxLength: 3 })
    await fc.assert(
      fc.property(part, part, part, streetTags, (head, middle, tail, tags) => {
        const nodes = [...head, 5, ...middle, 5, ...tail]
        expectCutAt(buildNetwork({ elements: [way(1, nodes, tags)] }, wide), 1, nodes, 5)
      }),
      { numRuns: 300 },
    )
  })

  it('cuts a street where a way kept as a bike path touches it', async () => {
    const path = fc.constantFrom<Record<string, string>>(
      { highway: 'cycleway' },
      { highway: 'footway', bicycle: 'yes' },
      { highway: 'footway', bicycle: 'designated' },
      { highway: 'path', bicycle: 'yes' },
      { highway: 'path', bicycle: 'designated' },
    )
    await fc.assert(
      fc.property(streetList, streetNodes, path, (list, nodes, tags) => {
        const net = buildNetwork({ elements: [...waysOf(list), way(50, nodes, tags)] }, wide)
        for (const street of list) {
          for (const id of new Set(street.nodes)) if (nodes.includes(id)) expectCutAt(net, street.id, street.nodes, id)
        }
      }),
      { numRuns: 300 },
    )
  })

  /** The points a way runs through, whatever its cuts: each step between two points of its pieces, once per piece. */
  const stepsOf = (net: Network, wayId: number) =>
    segmentsOf(net, wayId)
      .flatMap((s) => s.coords.slice(1).map((c, i) => JSON.stringify([s.coords[i], c])))
      .sort()

  it('keeps the geometry of each street, with or without the cuts another way adds', async () => {
    /** `way`, with node 2 about 0.2 m from node 1 when `close`: a cut there leaves a very short piece. */
    const squeezed = (element: Element, close: boolean): Element =>
      element.type === 'way' && close ? { ...element, geometry: element.nodes.map((id) => (id === 2 ? { lon: place(1).lon + 0.000003, lat: place(1).lat } : place(id))) } : element
    await fc.assert(
      fc.property(streetList, streetNodes, fc.constantFrom(wide, narrow), fc.boolean(), (list, nodes, box, close) => {
        const streets = waysOf(list).map((w) => squeezed(w, close))
        const whole = buildNetwork({ elements: streets }, box)
        const cut = buildNetwork({ elements: [...streets, squeezed(way(50, nodes, { highway: 'residential' }), close)] }, box)
        for (const { id } of list) expect(stepsOf(cut, id)).toEqual(stepsOf(whole, id))
      }),
      { numRuns: 300 },
    )
  })

  it('does not depend on the order of the ways', async () => {
    const shuffled = streetList.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length })))
    await fc.assert(
      fc.property(shuffled, fc.constantFrom(wide, narrow), ([list, other], box) => {
        const pieces = (l: typeof list) =>
          buildNetwork({ elements: waysOf(l) }, box)
            .segments.map((s) => JSON.stringify([s.wayId, s.coords]))
            .sort()
        expect(pieces(other)).toEqual(pieces(list))
      }),
      { numRuns: 300 },
    )
  })
})

describe('short pieces', () => {
  /** Nodes 1 to 6: the same position, a few centimetres or decimetres apart, or about 80 m away. */
  const offsets = fc.array(fc.constantFrom(0, 1e-7, 2e-6, 5e-6, 0.001), { minLength: 6, maxLength: 6 })
  const closeStreets = fc.array(fc.array(fc.integer({ min: 1, max: 6 }), { minLength: 2, maxLength: 6 }).filter((nodes) => new Set(nodes).size > 1), { minLength: 1, maxLength: 4 })

  /** Number of connected groups the links make of the nodes they name. */
  const groups = (links: [number, number][]) => {
    const parent = new Map<number, number>()
    const root = (i: number): number => {
      const up = parent.get(i) ?? parent.set(i, i).get(i)!
      return up === i ? i : root(up)
    }
    for (const [a, b] of links) parent.set(root(a), root(b))
    return new Set([...parent.keys()].map(root)).size
  }

  it('propriété connexité : the pieces link what the ways link, however close their nodes', async () => {
    await fc.assert(
      fc.property(offsets, closeStreets, (east, list) => {
        const at = (id: number) => ({ lon: -73.6 + east[id - 1], lat: 45.5 })
        const elements = list.map((nodes, i): Element => ({ type: 'way', id: i + 1, nodes, geometry: nodes.map(at), tags: { highway: 'residential' } }))
        const net = buildNetwork({ elements }, wide)
        const steps = list.flatMap((nodes) => nodes.slice(1).map((n, i): [number, number] => [nodes[i], n]))
        expect(groups(net.segments.map((s) => [s.from, s.to]))).toBe(groups(steps))
        // Each way keeps its pieces end to end, from its first node to its last.
        list.forEach((nodes, i) => {
          const pieces = segmentsOf(net, i + 1)
          pieces.slice(1).forEach((s, k) => expect(s.from).toBe(pieces[k].to))
          const ends = [pieces[0].coords[0], pieces[pieces.length - 1].coords.at(-1)]
          expect(ends).toEqual([nodes[0], nodes[nodes.length - 1]].map((id) => [at(id).lon, at(id).lat]))
        })
      }),
      { numRuns: 1000 },
    )
  })
})
