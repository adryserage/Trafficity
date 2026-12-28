import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { LocalProjection, polylineLengthM } from './geo'
import { buildNetwork, clipToBox, type OverpassResponse } from './osm'
import { ROAD_CLASSES } from './roadClasses'
import type { LngLat, Network } from './types'

const LAT0 = 45.7
const LON0 = -73.6
const STEP = 0.001
const bbox: [number, number, number, number] = [LON0, LAT0, LON0 + 10 * STEP, LAT0 + 10 * STEP]
const [W, S, E, N] = bbox
const proj = new LocalProjection((W + E) / 2, (S + N) / 2)

const at = (x: number, y: number) => ({ lon: LON0 + x * STEP, lat: LAT0 + y * STEP })
const street = (id: number, nodes: number[], geometry: { lat: number; lon: number }[], tags: Record<string, string> = { highway: 'residential' }) => ({ type: 'way' as const, id, nodes, geometry, tags })

const lengthOf = (net: Network, wayId: number) => net.segments.filter((s) => s.wayId === wayId).reduce((sum, s) => sum + polylineLengthM(s.coords), 0)
/** Metres from a point to the nearest side of the box. */
const toEdgeM = (lon: number, lat: number) => Math.min(Math.abs(proj.x(lon) - proj.x(W)), Math.abs(proj.x(E) - proj.x(lon)), Math.abs(proj.y(lat) - proj.y(S)), Math.abs(proj.y(N) - proj.y(lat)))
/** Length of the polyline inside the box. */
const clippedLengthM = (coords: LngLat[]) => {
  let sum = 0
  for (let i = 0; i + 1 < coords.length; i++) {
    const t = clipToBox(coords[i], coords[i + 1], bbox)
    if (t) sum += polylineLengthM([coords[i], coords[i + 1]]) * (t[1] - t[0])
  }
  return sum
}

describe('streets at the sector edge', () => {
  it('keeps a raquette tied to the network by one node as two halves of the whole loop', () => {
    const loop = [at(5, 5), at(6, 6), at(7, 6), at(8, 5), at(7, 4), at(6, 4), at(5, 5)]
    const net = buildNetwork(
      { elements: [street(1, [1, 2], [at(2, 5), at(5, 5)]), street(2, [2, 10, 11, 12, 13, 14, 2], loop)] },
      bbox,
    )
    const pieces = net.segments.filter((s) => s.wayId === 2)
    expect(pieces.length).toBeGreaterThanOrEqual(2)
    expect(Math.abs(lengthOf(net, 2) - polylineLengthM(loop.map((p) => [p.lon, p.lat])))).toBeLessThan(0.5)
  })

  it('ends a street leaving the cell on the edge, with its gateway there (bord)', () => {
    const net = buildNetwork({ elements: [street(1, [1, 2, 3], [at(3, 5), at(8, 5), at(12, 5)])] }, bbox)
    const gateways = net.nodes.filter((n) => n.gateway)
    expect(gateways).toHaveLength(1)
    expect(toEdgeM(gateways[0].lon, gateways[0].lat)).toBeLessThan(0.5)
    expect(Math.abs(gateways[0].lon - E)).toBeLessThan(1e-12)
    const inner = net.nodes.find((n) => Math.abs(n.lon - at(8, 5).lon) < 1e-12)
    expect(inner?.gateway ?? false).toBe(false)
    expect(Math.abs(lengthOf(net, 1) - polylineLengthM([[at(3, 5).lon, at(3, 5).lat], [E, at(3, 5).lat]]))).toBeLessThan(0.5)
  })

  it('keeps a street that traverse the cell with no node inside, edge to edge with a gateway at each end', () => {
    const net = buildNetwork({ elements: [street(1, [1, 2], [at(-2, 3), at(12, 7)])] }, bbox)
    expect(net.segments).toHaveLength(1)
    const seg = net.segments[0]
    expect(net.nodes[seg.from].gateway && net.nodes[seg.to].gateway).toBe(true)
    for (const c of [seg.coords[0], seg.coords[seg.coords.length - 1]]) expect(toEdgeM(c[0], c[1])).toBeLessThan(0.5)
  })

  it('keeps a street that traverse the cell with one node inside, edge to edge through it', () => {
    const net = buildNetwork({ elements: [street(1, [1, 2, 3], [at(-2, 3), at(5, 5), at(12, 7)])] }, bbox)
    expect(net.nodes.filter((n) => n.gateway)).toHaveLength(2)
    expect(Math.abs(lengthOf(net, 1) - clippedLengthM([at(-2, 3), at(5, 5), at(12, 7)].map((p) => [p.lon, p.lat])))).toBeLessThan(0.5)
  })

  it('keeps two short pieces that touch the edge at an OSM node lying on it', () => {
    const geometry = [0.0028271236125476666, 0, -3.5527136788005013e-12, 0, 0.0008347391009522199, 0].map((y) => at(0, y))
    const net = buildNetwork({ elements: [street(1, [1, 2, 3, 4, 5, 6], geometry)] }, bbox)
    expect(net.segments).toHaveLength(2)
    expect(lengthOf(net, 1)).toBeCloseTo(clippedLengthM(geometry.map((g) => [g.lon, g.lat])), 6)
  })

  it('propriété bouts au bord : imports short pieces touching the edge at an OSM node at their clipped length', async () => {
    // Each bout goes from the south edge up by 0.1 to 0.45 m and back, with a trip outside between two bouts.
    const points = fc
      .array(fc.double({ min: 0.001, max: 0.004, noNaN: true }), { minLength: 2, maxLength: 5 })
      .map((hs) => hs.flatMap((h, i) => [...(i ? [-0.001] : []), 0, h, 0]).map((y) => ({ x: 0, y })))
    await fc.assert(
      fc.property(points, (drawn) => {
        const geometry = drawn.map((p) => at(p.x, p.y))
        const net = buildNetwork({ elements: [street(1, drawn.map((_, i) => i + 1), geometry)] }, bbox)
        expect(Math.abs(lengthOf(net, 1) - clippedLengthM(geometry.map((g) => [g.lon, g.lat])))).toBeLessThan(0.5)
        for (const g of net.nodes.filter((n) => n.gateway)) expect(toEdgeM(g.lon, g.lat)).toBeLessThan(0.5)
      }),
      { numRuns: 300 },
    )
  })

  it('propriété segments : every segment has a length and two ends, however short', async () => {
    // Points a few decimetres on either side of the west edge, or far from it. The same position is the same OSM node,
    // so streets share nodes, loop and cross the edge.
    const point = fc.record({ x: fc.constantFrom(-1, -0.002, 0, 0.002, 0.004, 1), y: fc.constantFrom(5, 5.002, 5.004, 6) })
    const way = fc.array(point, { minLength: 2, maxLength: 8 })
    await fc.assert(
      fc.property(fc.array(way, { minLength: 1, maxLength: 3 }), (ways) => {
        const ids = new Map<string, number>()
        const idOf = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
        const elements = ways.map((points, i) => street(i + 1, points.map((p) => idOf(`${p.x},${p.y}`)), points.map((p) => at(p.x, p.y))))
        for (const s of buildNetwork({ elements }, bbox).segments) {
          expect(polylineLengthM(s.coords)).toBeGreaterThan(0)
          expect(s.from).not.toBe(s.to)
        }
      }),
      { numRuns: 1000 },
    )
  })

  // A street from one ulp outside the south edge to a node on it: its only piece has no length and is dropped.
  const dropped = street(1, [1, 2], [at(0, -3.5527136788005013e-12), at(0, 0)])

  it('marks a gateway only where a piece of the street is kept (gateway sans segment)', () => {
    // The first way goes on from the edge to another node at the same position: that link is kept, with no length.
    const slivers = [at(-7.105427357601003e-12, 0), at(0, 0), at(0, 0)]
    for (const [way, links] of [[street(1, [1, 2, 3], slivers), 1], [dropped, 0]] as const) {
      const net = buildNetwork({ elements: [way] }, bbox)
      expect(net.segments).toHaveLength(links)
      expect(net.nodes.filter((n) => n.gateway)).toHaveLength(links)
    }
  })

  it('keeps the gateway of a node shared with a kept car street, read before or after (gateway partagée)', () => {
    const kept = street(2, [2, 3], [at(0, 0), at(1, 1)])
    for (const elements of [[dropped, kept], [kept, dropped]]) {
      const net = buildNetwork({ elements }, bbox)
      expect(net.segments).toHaveLength(1)
      expect(net.nodes.map((n) => n.gateway).filter(Boolean)).toHaveLength(1)
      expect(net.nodes[net.segments[0].from].gateway).toBe(true)
    }
  })

  it('marks no gateway where only a cycleway is left (gateway piste cyclable)', () => {
    const path = street(2, [2, 3], [at(0, 0), at(1, 1)], { highway: 'cycleway' })
    for (const elements of [[dropped, path], [path, dropped]]) {
      const net = buildNetwork({ elements }, bbox)
      expect(net.segments).toHaveLength(1)
      expect(net.nodes.filter((n) => n.gateway)).toHaveLength(0)
    }
  })

  it('propriété gateway : every gateway ends a car street and lies on the edge', async () => {
    // Points a few picodegrees on either side of the south-west corner, or far from it. The same position and copy is
    // the same OSM node, so streets share nodes; two copies are two nodes at one position.
    const coord = fc.constantFrom(-1, -7.105427357601003e-12, -3.5527136788005013e-12, 0, 3.5527136788005013e-12, 0.002, 1)
    const point = fc.record({ x: coord, y: coord, copy: fc.constantFrom(0, 1) })
    const way = fc.record({ highway: fc.constantFrom('residential', 'cycleway'), points: fc.array(point, { minLength: 2, maxLength: 5 }) })
    await fc.assert(
      fc.property(fc.array(way, { minLength: 1, maxLength: 4 }), (ways) => {
        const ids = new Map<string, number>()
        const idOf = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
        const elements = ways.map(({ highway, points }, i) => street(i + 1, points.map((p) => idOf(`${p.x},${p.y},${p.copy}`)), points.map((p) => at(p.x, p.y)), { highway }))
        const net = buildNetwork({ elements }, bbox)
        net.nodes.forEach((node, i) => {
          if (!node.gateway) return
          expect(net.segments.some((s) => (s.from === i || s.to === i) && ROAD_CLASSES[s.roadClass].cars)).toBe(true)
          expect(toEdgeM(node.lon, node.lat)).toBeLessThan(0.5)
        })
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété références : segments, signals, stops and turn bans name the node they are at, crossings a car street', async () => {
    // A few positions less than 30 m apart at the south-west corner, so intersections form and signs snap to them.
    const coord = fc.constantFrom(-1, -3.5527136788005013e-12, 0, 0.002, 0.1, 0.2)
    const point = fc.record({ x: coord, y: coord, copy: fc.constantFrom(0, 1) })
    const ways = fc.array(fc.array(point, { minLength: 2, maxLength: 5 }), { minLength: 1, maxLength: 5 })
    const sign = fc.record({ x: coord, y: coord, highway: fc.constantFrom('traffic_signals', 'stop', 'give_way', 'crossing') })
    const ban = fc.record({ from: fc.integer({ min: 1, max: 5 }), via: fc.nat({ max: 24 }), to: fc.integer({ min: 1, max: 5 }), restriction: fc.constantFrom('no_left_turn', 'only_straight_on') })
    const seen = { signals: 0, stops: 0, turnBans: 0, crossings: 0 }
    await fc.assert(
      fc.property(ways, fc.array(sign, { maxLength: 5 }), fc.array(ban, { maxLength: 6 }), (drawn, signs, bans) => {
        const ids = new Map<string, number>()
        const idOf = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
        const positions = new Map<number, LngLat>()
        const streets = drawn.map((points, i) => {
          const nodes = points.map((p) => idOf(`${p.x},${p.y},${p.copy}`))
          points.forEach((p, k) => positions.set(nodes[k], [at(p.x, p.y).lon, at(p.x, p.y).lat]))
          return street(i + 1, nodes, points.map((p) => at(p.x, p.y)))
        })
        const signNodes = signs.map((s, i) => ({ type: 'node' as const, id: 1000 + i, ...at(s.x, s.y), tags: { highway: s.highway } }))
        const vias = bans.map((b) => (b.via % positions.size) + 1)
        const restrictions = bans.map((b, i) => ({
          type: 'relation' as const,
          id: 2000 + i,
          members: [{ type: 'way' as const, ref: b.from, role: 'from' }, { type: 'node' as const, ref: vias[i], role: 'via' }, { type: 'way' as const, ref: b.to, role: 'to' }],
          tags: { type: 'restriction', restriction: b.restriction },
        }))
        const net = buildNetwork({ elements: [...streets, ...signNodes, ...restrictions] }, bbox)

        const where = (node: number): LngLat => [net.nodes[node].lon, net.nodes[node].lat]
        const touches = (segId: number, node: number) => net.segments[segId].from === node || net.segments[segId].to === node
        const carSegments = (node: number) => net.segments.filter((s) => (s.from === node || s.to === node) && ROAD_CLASSES[s.roadClass].cars).length
        net.segments.forEach((s, i) => {
          expect(s.id).toBe(i)
          expect(where(s.from)).toEqual(s.coords[0])
          expect(where(s.to)).toEqual(s.coords[s.coords.length - 1])
        })
        for (const sp of net.signals) expect(carSegments(sp.node)).toBeGreaterThanOrEqual(3)
        for (const st of net.stops ?? []) {
          expect(carSegments(st.node)).toBeGreaterThanOrEqual(3)
          for (const id of [...st.segIds, ...(st.yieldSegIds ?? [])]) expect(touches(id, st.node)).toBe(true)
        }
        for (const b of net.turnBans ?? []) {
          expect(touches(b.fromSeg, b.node) && touches(b.toSeg, b.node)).toBe(true)
          // The node of a ban is where one of the restrictions puts its `via`.
          expect(vias.map((via) => positions.get(via))).toContainEqual(where(b.node))
        }
        for (const c of net.crossings ?? []) {
          if (c.segId !== -1) expect(ROAD_CLASSES[net.segments[c.segId].roadClass].cars).toBe(true)
        }
        seen.signals += net.signals.length
        seen.stops += net.stops?.length ?? 0
        seen.turnBans += net.turnBans?.length ?? 0
        seen.crossings += (net.crossings ?? []).filter((c) => c.segId !== -1).length
      }),
      { numRuns: 1000 },
    )
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(0)
  })

  it('propriété découpe : imports a street cut by the cell at its clipped length, with every gateway on the edge', async () => {
    const point = fc.record({ x: fc.double({ min: -4, max: 14, noNaN: true }), y: fc.double({ min: -4, max: 14, noNaN: true }) })
    await fc.assert(
      fc.property(fc.array(point, { minLength: 2, maxLength: 8 }), (points) => {
        const geometry = points.map((p) => at(p.x, p.y))
        const coords = geometry.map((g) => [g.lon, g.lat] as LngLat)
        const expected = clippedLengthM(coords)
        const response: OverpassResponse = { elements: [street(1, points.map((_, i) => i + 1), geometry)] }
        const net = buildNetwork(response, bbox)
        expect(Math.abs(lengthOf(net, 1) - expected)).toBeLessThan(0.5)
        for (const g of net.nodes.filter((n) => n.gateway)) expect(toEdgeM(g.lon, g.lat)).toBeLessThan(0.5)
      }),
      { numRuns: 300 },
    )
  })
})
