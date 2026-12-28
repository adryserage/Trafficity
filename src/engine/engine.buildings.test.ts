import * as fc from 'fast-check'
import { afterAll, describe, expect, it } from 'vitest'
import { frontageFinder } from './access'
import { buildingKindIn } from './demand'
import { buildNetwork, type OverpassResponse } from './osm'
import { ROAD_CLASSES } from './roadClasses'
import { gatewayAccess, simulate } from './simulate'
import type { Edit } from './types'
import { STEP, LAT0, LON0, gridResponse, bbox, network, params, input, daily, expectSharedUnchanged } from './engine.fixtures'

afterAll(expectSharedUnchanged)

describe('chargement des immeubles sur leur rue', () => {
  type Element = OverpassResponse['elements'][number]
  const at = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const gridId = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const way = (id: number, nodes: { id: number; r: number; c: number }[], tags: Record<string, string>): Element =>
    ({ type: 'way', id, nodes: nodes.map((p) => p.id), geometry: nodes.map((p) => at(p.r, p.c)), tags })
  const building = (id: number, r: number, c: number, tag = 'retail', half = 0.05): Element => {
    const ring = [at(r - half, c - half), at(r - half, c + half), at(r + half, c + half), at(r + half, c - half), at(r - half, c - half)]
    return { type: 'way', id, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building: tag, 'building:levels': '2' } }
  }
  const networkOf = (elements: Element[]) => {
    const response = gridResponse()
    response.elements.push(...elements)
    return buildNetwork(response, bbox)
  }
  const run = (elements: Element[], edits: Edit[] = []) => {
    const net = networkOf(elements)
    return { net, sim: simulate(input(edits, { network: net })) }
  }
  /** The street each building fronts, as the engine finds it in the routable core of the scenario. */
  const frontages = (sim: ReturnType<typeof simulate>) => {
    const access = gatewayAccess(sim.net, sim.car)
    const routable = access.reached.map((f, i) => f & access.reaching[i])
    const find = frontageFinder(sim.net, routable)
    return sim.net.buildings.filter((b) => b.floorM2 > 0).map((b) => ({ b, front: find(b.center) }))
  }
  const segOfWay = (net: typeof network, wayId: number) => net.segments.filter((s) => s.wayId === wayId).map((s) => s.id)

  // A loop inside the block south-east of node (2, 2): a short straight side and a long side with no node of its own.
  const loop = (): Element[] => [
    way(9101, [{ id: gridId(2, 2), r: 2, c: 2 }, { id: 9902, r: 2.5, c: 2.3 }], { highway: 'residential', name: 'Boucle courte' }),
    way(9102, [{ id: gridId(2, 2), r: 2, c: 2 }, { id: 9903, r: 2.1, c: 2.8 }, { id: 9904, r: 2.6, c: 2.85 }, { id: 9902, r: 2.5, c: 2.3 }], { highway: 'residential', name: 'Boucle longue' }),
    building(9201, 2.35, 2.72),
  ]

  it('charge des voitures sur le côté de boucle que borde un immeuble', () => {
    const { net, sim } = run(loop())
    const long = segOfWay(net, 9102)
    expect(long).toHaveLength(1)
    expect(frontages(sim).find(({ b }) => b.id === 9201)?.front?.seg).toBe(long[0])
    expect(daily(sim.result.car, long)).toBeGreaterThan(0)
  })

  // A cul-de-sac of three segments from node (2, 4), with a building by its last one.
  const culDeSac = (): Element[] => [
    way(9111, [{ id: gridId(2, 4), r: 2, c: 4 }, { id: 9912, r: 2.25, c: 4.2 }], { highway: 'residential', name: 'Impasse' }),
    way(9112, [{ id: 9912, r: 2.25, c: 4.2 }, { id: 9913, r: 2.5, c: 4.4 }], { highway: 'residential', name: 'Impasse' }),
    way(9113, [{ id: 9913, r: 2.5, c: 4.4 }, { id: 9914, r: 2.75, c: 4.6 }], { highway: 'residential', name: 'Impasse' }),
    building(9211, 2.72, 4.5),
  ]

  it('charge des voitures sur le dernier tronçon d’un cul-de-sac', () => {
    const { net, sim } = run(culDeSac())
    const last = segOfWay(net, 9113)
    expect(frontages(sim).find(({ b }) => b.id === 9211)?.front?.seg).toBe(last[0])
    expect(daily(sim.result.car, last)).toBeGreaterThan(0)
  })

  /** Generated sectors: the test grid with cul-de-sacs, loops, a cycle path and buildings in the blocks, some streets closed. */
  const sector = fc
    .record({
      spurs: fc.array(fc.record({ r: fc.integer({ min: 0, max: 5 }), c: fc.integer({ min: 0, max: 5 }), parts: fc.integer({ min: 1, max: 3 }), loop: fc.boolean() }), { maxLength: 4 }),
      places: fc.array(fc.record({ r: fc.double({ min: 0.05, max: 5.95, noNaN: true }), c: fc.double({ min: 0.05, max: 5.95, noNaN: true }), tag: fc.constantFrom('retail', 'apartments', 'office') }), { maxLength: 6 }),
      cycle: fc.boolean(),
      closed: fc.array(fc.nat(), { maxLength: 2 }),
    })
    .map(({ spurs, places, cycle, closed }) => {
      const elements: Element[] = []
      let next = 20000
      const blocks = new Set<string>()
      for (const s of spurs) {
        // One street per block, so that two generated streets never cross without a node.
        if (blocks.has(`${s.r}:${s.c}`)) continue
        blocks.add(`${s.r}:${s.c}`)
        const points = [{ id: gridId(s.r, s.c), r: s.r, c: s.c }]
        for (let k = 1; k <= s.parts; k++) points.push({ id: next++, r: s.r + (0.7 * k) / s.parts, c: s.c + 0.15 + (0.25 * k) / s.parts })
        for (let k = 1; k < points.length; k++) elements.push(way(next++, [points[k - 1], points[k]], { highway: 'residential' }))
        const end = points[points.length - 1]
        if (s.loop) elements.push(way(next++, [end, { id: next++, r: s.r + 0.85, c: s.c + 0.85 }, { id: next++, r: s.r + 0.2, c: s.c + 0.8 }, points[0]], { highway: 'residential' }))
        elements.push(building(next++, end.r - 0.05, end.c + 0.08))
      }
      if (cycle) elements.push(way(next++, [{ id: next++, r: 2.2, c: 0.2 }, { id: next++, r: 2.8, c: 0.8 }], { highway: 'cycleway' }), building(next++, 2.55, 0.45))
      for (const p of places) elements.push(building(next++, p.r, p.c, p.tag, 0.03))
      return { elements, closed }
    })
  const closures = (net: typeof network, closed: number[]): Edit[] => closed.map((k) => ({ kind: 'close', segId: k % net.segments.length }))
  const runs = { numRuns: 8 }

  it('rue la plus proche : tout tronçon ouvert bordé d’un immeuble porte des voitures', async () => {
    await fc.assert(
      fc.property(sector, ({ elements, closed }) => {
        const { sim } = run(elements, closures(networkOf(elements), closed))
        for (const { b, front } of frontages(sim)) {
          if (!front) continue
          expect(daily(sim.result.car, [front.seg]), `immeuble ${b.id}, tronçon ${front.seg}`).toBeGreaterThan(0)
        }
      }),
      runs,
    )
  })

  it('conservation de la demande : les zones gardent les logements et l’activité de tous les lieux', async () => {
    await fc.assert(
      fc.property(sector, ({ elements }) => {
        const { net, sim } = run(elements)
        const internal = sim.demand.zones.filter((z) => z.kind === 'internal')
        expect(internal.length).toBeGreaterThan(0)
        let homes = 0
        let activity = 0
        for (const b of net.buildings) {
          const hundreds = b.floorM2 / 100
          const kind = buildingKindIn(b, params)
          homes += kind === 'residential' ? hundreds : kind === 'other' ? hundreds * params.otherHomeShare : 0
          activity += hundreds * params.attraction[kind]
        }
        for (const p of net.activityPoints) activity += p.kind === 'other' ? params.attraction.point : params.attraction[p.kind]
        expect(internal.reduce((s, z) => s + z.homes, 0)).toBeCloseTo(homes, 6)
        expect(internal.reduce((s, z) => s + z.activity, 0)).toBeCloseTo(activity, 6)
        // Each zone's access routes carry at most all of its vehicles on a link.
        for (const z of internal) for (const share of [...(z.access?.outShares ?? []), ...(z.access?.inShares ?? [])]) expect(share).toBeLessThanOrEqual(1 + 1e-9)
      }),
      runs,
    )
  })

  it('slots alignés : mêmes tronçons et mêmes slots entre scénarios et entre modes', async () => {
    await fc.assert(
      fc.property(sector, ({ elements, closed }) => {
        const reference = run(elements)
        const scenario = run(elements, closures(reference.net, closed))
        expect(scenario.net.segments.map((s) => [s.id, s.from, s.to])).toEqual(reference.net.segments.map((s) => [s.id, s.from, s.to]))
        const nSlots = reference.net.segments.length * 2
        for (const { sim } of [reference, scenario]) {
          expect(sim.result.nSlots).toBe(nSlots)
          for (const key of ['car', 'carThrough', 'bike', 'bus', 'truck'] as const) for (const hour of sim.result[key]) expect(hour.length).toBe(nSlots)
          for (const z of sim.demand.zones) for (const l of [...(z.access?.outLinks ?? []), ...(z.access?.inLinks ?? [])]) expect(sim.car.slot[l]).toBeLessThan(nSlots)
        }
      }),
      runs,
    )
  })

  it('chargement sur tronçon ouvert : aucune zone ni aucun volume sur un tronçon fermé, hors du cœur ou interdit aux voitures', async () => {
    await fc.assert(
      fc.property(sector, ({ elements, closed }) => {
        const { sim } = run(elements, closures(networkOf(elements), closed))
        const access = gatewayAccess(sim.net, sim.car)
        const routable = (node: number) => access.reached[node] === 1 && access.reaching[node] === 1
        const usable = (segId: number) => {
          const sg = sim.net.segments[segId]
          return sg.status === 'open' && ROAD_CLASSES[sg.roadClass].cars
        }
        // A zone outside the core loads onto a part linked to gateways, and its places front streets of that part alone.
        const isolated = access.isolated
        for (const z of sim.demand.zones) {
          if (z.kind !== 'internal') continue
          const inside = z.entries ? (node: number) => isolated.has(node) : routable
          expect(inside(z.node)).toBe(true)
          for (const f of z.frontage ?? []) {
            expect(usable(f.seg)).toBe(true)
            expect(inside(sim.net.segments[f.seg].from) && inside(sim.net.segments[f.seg].to)).toBe(true)
          }
          for (const l of [...(z.access?.outLinks ?? []), ...(z.access?.inLinks ?? [])]) expect(usable(sim.car.slot[l] >> 1)).toBe(true)
        }
        for (const sg of sim.net.segments) if (!usable(sg.id)) expect(daily(sim.result.car, [sg.id])).toBe(0)
      }),
      runs,
    )
  })
})
