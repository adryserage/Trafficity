import * as fc from 'fast-check'
import { afterAll, describe, expect, it } from 'vitest'
import { buildingKindIn, buildZones } from './demand'
import { applyEdits, buildGraph, connectivity } from './graph'
import { buildNetwork, type OverpassResponse } from './osm'
import { gatewayAccess, simulate } from './simulate'
import { SIZE, STEP, LAT0, LON0, gridResponse, bbox, network, params, input, base, daily, expectSharedUnchanged } from './engine.fixtures'

afterAll(expectSharedUnchanged)

/**
 * The grid plus a two-way street with no node in common with it, running east-west at row `y` past both sector edges (a gateway at
 * each end), with a cul-de-sac branching north at column `x`, a third of a block long. One building stands at `along` (0 to 1) on that
 * cul-de-sac. With `y` at least 0.8 block from the rows of buildings and `x` halfway between two columns, the nearest street node of
 * that building is on the cul-de-sac and the grid buildings keep a grid node.
 */
function gridWithSeparateStreet(x: number, y: number, along: number, extra: { r: number; c: number; tag: string }[] = []): OverpassResponse {
  const response = gridResponse()
  const lat = LAT0 + y * STEP
  const lon = LON0 + x * STEP
  const lons = [LON0 - 1.5 * STEP, lon, LON0 + (SIZE + 0.5) * STEP]
  response.elements.push({ type: 'way', id: 8201, nodes: [820100, 820101, 820102], geometry: lons.map((lo) => ({ lat, lon: lo })), tags: { highway: 'residential', name: 'Rue séparée' } })
  const spur = [0, 0.15, 0.3].map((dy) => ({ lat: lat + dy * STEP, lon }))
  response.elements.push({ type: 'way', id: 8202, nodes: [820101, 820201, 820202], geometry: spur, tags: { highway: 'residential', name: 'Impasse séparée' } })
  const square = (id: number, lat: number, lon0: number, half: number, tag: string) => {
    const ring = [
      [lat - half, lon0 - half],
      [lat - half, lon0 + half],
      [lat + half, lon0 + half],
      [lat + half, lon0 - half],
      [lat - half, lon0 - half],
    ].map(([la, lo]) => ({ lat: la, lon: lo }))
    response.elements.push({ type: 'way', id, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building: tag, 'building:levels': '2' } })
  }
  square(8299, lat + 0.3 * STEP * along, lon + 0.0001, 0.00005, 'industrial')
  extra.forEach((b, k) => square(8300 + k, LAT0 + b.r * STEP, LON0 + b.c * STEP, 0.0001, b.tag))
  return response
}

const separateCars = (net: typeof network, car: Float32Array[], name: string) =>
  daily(
    car,
    net.segments.filter((sg) => sg.name === name).map((sg) => sg.id),
  )

describe('building on a street cut from the core but linked to gateways', () => {
  const net = buildNetwork(gridWithSeparateStreet(2.5, 2.5, 0.8), bbox)
  const sim = simulate(input([], { network: net }))

  it('composante : the building loads its trips onto a node of that street, not onto the core', () => {
    const separate = new Set(net.segments.filter((sg) => sg.wayId === 8201 || sg.wayId === 8202).flatMap((sg) => [sg.from, sg.to]))
    const zone = sim.demand.zones.find((z) => z.kind === 'internal' && separate.has(z.node))
    expect(zone?.entries?.length).toBeGreaterThan(0)
    expect(zone?.leaves?.length).toBeGreaterThan(0)
    expect(separateCars(net, sim.result.car, 'Impasse séparée')).toBeGreaterThan(0)
  })
})

describe('building by the far end of a cul-de-sac cut from the core', () => {
  it('cul-de-sac hors du cœur : the last segment carries the cars of the building beside it', () => {
    // The industrial building near the start of the cul-de-sac draws the zone's node there; a shop stands by the far end.
    const response = gridWithSeparateStreet(2.5, 2.3, 0.6)
    const lat = LAT0 + 2.3 * STEP
    const lon = LON0 + 2.5 * STEP
    const end = [0.3, 0.45, 0.6].map((dy) => ({ lat: lat + dy * STEP, lon }))
    response.elements.push(
      { type: 'way', id: 8203, nodes: [820202, 820203], geometry: end.slice(0, 2), tags: { highway: 'residential', name: 'Bout séparé' } },
      { type: 'way', id: 8204, nodes: [820203, 820204], geometry: end.slice(1), tags: { highway: 'residential', name: 'Bout séparé' } },
    )
    const [la, lo, half] = [lat + 0.55 * STEP, lon + 0.0001, 0.00003]
    const ring = [[la - half, lo - half], [la - half, lo + half], [la + half, lo + half], [la + half, lo - half], [la - half, lo - half]]
    response.elements.push({ type: 'way', id: 8298, nodes: [1, 2, 3, 4, 1], geometry: ring.map(([lat, lon]) => ({ lat, lon })), tags: { building: 'retail', 'building:levels': '1' } })
    const net = buildNetwork(response, bbox)
    const last = net.segments.filter((sg) => sg.wayId === 8204).map((sg) => sg.id)
    expect(last).toHaveLength(1)
    expect(daily(simulate(input([], { network: net })).result.car, last)).toBeGreaterThan(0)
  })
})

describe('separate street properties', () => {
  // Rows of the separate street between the rows of buildings, and columns halfway between two grid columns.
  const rowOf = fc.oneof(fc.double({ min: 2.3, max: 2.6, noNaN: true }), fc.double({ min: 3.4, max: 3.7, noNaN: true }))
  const columnOf = fc.integer({ min: 0, max: SIZE - 2 }).map((c) => c + 0.5)
  it('propriété composante : a building along a cul-de-sac of a separate street puts cars on it over the day', async () => {
    await fc.assert(
      fc.property(columnOf, rowOf, fc.double({ min: 0.6, max: 1, noNaN: true }), (x, y, along) => {
        const net = buildNetwork(gridWithSeparateStreet(x, y, along), bbox)
        expect(separateCars(net, simulate(input([], { network: net })).result.car, 'Impasse séparée')).toBeGreaterThan(0)
      }),
      { numRuns: 10 },
    )
  })

  it('propriété zones desservies : every zone can be driven to and from, and every trip between zones has a car path', async () => {
    const closable = network.segments.map((sg) => sg.id)
    await fc.assert(
      fc.property(columnOf, rowOf, fc.subarray(closable, { maxLength: 12 }), (x, y, closed) => {
        const net = buildNetwork(gridWithSeparateStreet(x, y, 0.9), bbox)
        const sim = simulate(input(closed.map((segId) => ({ kind: 'close', segId })), { network: net }))
        const { zones, outbound, inbound, external } = sim.demand
        const n = zones.length
        expect(zones.some((z) => z.kind === 'internal')).toBe(true)
        const reach = zones.map((z) => connectivity(sim.car, z.node))
        const gateway = (node: number) => !!net.nodes[node].gateway
        zones.forEach((z, i) => {
          if (z.kind !== 'internal') return
          expect(reach[i].reached.some((f, node) => f === 1 && node !== z.node && (gateway(node) || zones.some((y) => y.kind === 'internal' && y.node === node)))).toBe(true)
          expect(reach[i].reaching.some((f, node) => f === 1 && node !== z.node && (gateway(node) || zones.some((y) => y.kind === 'internal' && y.node === node)))).toBe(true)
          for (const gate of z.entries ?? []) expect(reach[i].reaching[gate]).toBe(1)
          for (const gate of z.leaves ?? []) expect(reach[i].reached[gate]).toBe(1)
        })
        for (let i = 0; i < n; i++)
          for (let j = 0; j < n; j++) {
            if (i === j || outbound[i * n + j] + inbound[i * n + j] + external[i * n + j] <= 0) continue
            expect(reach[i].reached[zones[j].node]).toBe(1)
          }
        expect(sim.result.hours.reduce((sum, h) => sum + h.unservedTrips, 0)).toBeLessThanOrEqual(base.result.hours.reduce((sum, h) => sum + h.unservedTrips, 0) + 1e-6)
      }),
      { numRuns: 10 },
    )
  })

  it('propriété surface conservée : the zones share out all the floor area of the buildings, wherever they stand', async () => {
    const tags = ['apartments', 'retail', 'industrial', 'house', 'yes', 'office'] as const
    await fc.assert(
      fc.property(
        columnOf,
        rowOf,
        fc.array(fc.record({ r: fc.double({ min: 0, max: SIZE - 1, noNaN: true }), c: fc.double({ min: 0, max: SIZE - 1, noNaN: true }), tag: fc.constantFrom(...tags) }), { maxLength: 15 }),
        (x, y, extra) => {
          const net = applyEdits(buildNetwork(gridWithSeparateStreet(x, y, 0.9, extra), bbox), [])
          const car = buildGraph(net, 'car', undefined, params, params.hcm)
          const access = gatewayAccess(net, car)
          const routable = access.reached.map((f, i) => f & access.reaching[i])
          const zones = buildZones(net, routable, access, params, { entering: new Map(), leaving: new Map() })
          let homes = 0
          let activity = 0
          for (const b of net.buildings) {
            const kind = buildingKindIn(b, params)
            homes += kind === 'residential' ? b.floorM2 / 100 : kind === 'other' ? (b.floorM2 / 100) * params.otherHomeShare : 0
            activity += (b.floorM2 / 100) * params.attraction[kind]
          }
          for (const p of net.activityPoints) activity += p.kind === 'other' ? params.attraction.point : params.attraction[p.kind]
          const internal = zones.filter((z) => z.kind === 'internal')
          expect(internal.reduce((sum, z) => sum + z.homes, 0)).toBeCloseTo(homes, 6)
          expect(internal.reduce((sum, z) => sum + z.activity, 0)).toBeCloseTo(activity, 6)
        },
      ),
      { numRuns: 20 },
    )
  })
})
