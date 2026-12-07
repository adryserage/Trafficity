import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { LocalProjection, polylineLengthM } from './geo'
import { buildNetwork, clipToBox, type OverpassResponse } from './osm'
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

  it('propriété découpe : imports a street cut by the cell at its clipped length, with every gateway on the edge', () => {
    const point = fc.record({ x: fc.double({ min: -4, max: 14, noNaN: true }), y: fc.double({ min: -4, max: 14, noNaN: true }) })
    fc.assert(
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
