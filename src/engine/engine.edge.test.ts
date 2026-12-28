import * as fc from 'fast-check'
import { afterAll, describe, expect, it } from 'vitest'
import { buildDemand, DEFAULT_DEMAND, type Zone } from './demand'
import { applyEdits, buildGraph, connectivity } from './graph'
import { buildNetwork, type OverpassResponse } from './osm'
import { ROAD_CLASSES } from './roadClasses'
import { edgeVolumes, gatewayAccess, simulate } from './simulate'
import type { Edit } from './types'
import { SIZE, STEP, LAT0, LON0, gridResponse, bbox, network, params, input, base, daily, expectSharedUnchanged } from './engine.fixtures'

afterAll(expectSharedUnchanged)

/**
 * The grid plus an autoroute of two one-way carriageways running north-south between two columns, with no node in common with the
 * grid: it crosses the sector without an interchange. `x` places it between column 0 and the last one, `past` is how far it runs
 * beyond the sector edge, in blocks, and `points` how many nodes each carriageway has inside the sector.
 */
function gridWithMotorway(x: number, past = 1, points = SIZE): OverpassResponse {
  const response = gridResponse()
  const lon = LON0 + x * STEP
  const lats = [LAT0 - (0.5 + past) * STEP, ...Array.from({ length: points }, (_, k) => LAT0 - 0.4 * STEP + ((k + 0.5) * (SIZE - 0.2) * STEP) / points), LAT0 + (SIZE - 0.5 + past) * STEP]
  const carriageway = (id: number, offset: number, north: boolean) => {
    const ordered = north ? lats : [...lats].reverse()
    response.elements.push({
      type: 'way',
      id,
      nodes: ordered.map((_, k) => id * 100 + k),
      geometry: ordered.map((lat) => ({ lat, lon: lon + offset })),
      tags: { highway: 'motorway', name: 'Autoroute 640', lanes: '2' },
    })
  }
  carriageway(8001, 0, true)
  carriageway(8002, 0.0002, false)
  return { elements: response.elements }
}

const motorwayCars = (net: typeof network, car: Float32Array[]) =>
  daily(
    car,
    net.segments.filter((sg) => sg.roadClass === 'motorway').map((sg) => sg.id),
  )

describe('autoroute crossing the sector without an interchange', () => {
  const net = buildNetwork(gridWithMotorway(2.5), bbox)
  const sim = simulate(input([], { network: net }))

  it('carries through traffic at 15 h, and adds no unserved trip', () => {
    const at15 = net.segments.filter((sg) => sg.roadClass === 'motorway').reduce((sum, sg) => sum + sim.result.car[15][sg.id * 2] + sim.result.car[15][sg.id * 2 + 1], 0)
    expect(at15).toBeGreaterThan(0)
    expect(sim.result.hours[15].unservedTrips).toBeLessThanOrEqual(base.result.hours[15].unservedTrips + 1e-6)
  })

  it('sends the autoroute traffic only to the autoroute exits, and none of it to the zones inside', () => {
    const { zones, through, external } = sim.demand
    const n = zones.length
    const motorwayNodes = new Set(net.segments.filter((sg) => sg.roadClass === 'motorway').flatMap((sg) => [sg.from, sg.to]))
    zones.forEach((z, i) => {
      if (z.kind !== 'gateway' || !motorwayNodes.has(z.node)) return
      expect(z.toInside).toBe(false)
      for (let j = 0; j < n; j++) {
        if (through[i * n + j] > 0) expect(motorwayNodes.has(zones[j].node)).toBe(true)
        expect(external[i * n + j]).toBe(0)
      }
    })
  })
})

describe('closed edge street next to an autoroute without an interchange', () => {
  const motorwayNodes = (net: typeof network) => new Set(net.segments.filter((sg) => sg.roadClass === 'motorway').flatMap((sg) => [sg.from, sg.to]))
  /** Gateways of the local streets, nearest to an autoroute gateway first: fast-check draws small indices more often. */
  const localGates = (net: typeof network) => {
    const motorway = motorwayNodes(net)
    const motorwayGates = [...motorway].filter((i) => net.nodes[i].gateway)
    const toMotorway = (i: number) => Math.min(...motorwayGates.map((m) => Math.hypot(net.nodes[i].lon - net.nodes[m].lon, net.nodes[i].lat - net.nodes[m].lat)))
    return net.nodes.flatMap((node, i) => (node.gateway && !motorway.has(i) ? [i] : [])).sort((a, b) => toMotorway(a) - toMotorway(b))
  }
  /** Closes every street that meets the gateway: no car enters or leaves there any more. */
  const closeGates = (net: typeof network, gates: number[]): Edit[] => net.segments.filter((sg) => gates.includes(sg.from) || gates.includes(sg.to)).map((sg) => ({ kind: 'close', segId: sg.id }))
  const run = (net: typeof network, edits: Edit[]) => {
    const sim = simulate(input(edits, { network: net }))
    const motorway = motorwayNodes(net)
    const gates = sim.demand.zones.filter((z) => z.kind === 'gateway')
    return {
      sim,
      motorwayDaily: motorwayCars(net, sim.result.car),
      motorwayGates: gates.filter((z) => motorway.has(z.node)).map((z) => [z.node, z.throughDaily, z.exitDaily]),
      entering: gates.reduce((sum, z) => sum + z.throughDaily, 0),
      leaving: gates.reduce((sum, z) => sum + z.exitDaily, 0),
    }
  }
  const expectSameMotorway = (a: ReturnType<typeof run>, b: ReturnType<typeof run>) => {
    expect(b.motorwayGates.length).toBe(a.motorwayGates.length)
    a.motorwayGates.forEach(([node, entering, leaving], i) => {
      expect(b.motorwayGates[i][0]).toBe(node)
      expect(b.motorwayGates[i][1]).toBeCloseTo(entering, 6)
      expect(b.motorwayGates[i][2]).toBeCloseTo(leaving, 6)
    })
    expect(b.motorwayDaily).toBeCloseTo(a.motorwayDaily, 3)
  }

  it('keeps the autoroute volume when the closed street is nearer to an autoroute gateway than to any other street', () => {
    const net = buildNetwork(gridWithMotorway(2.5), bbox)
    const motorway = [...motorwayNodes(net)].filter((i) => net.nodes[i].gateway)
    const dist = (a: number, b: number) => Math.hypot(net.nodes[a].lon - net.nodes[b].lon, net.nodes[a].lat - net.nodes[b].lat)
    const gates = localGates(net)
    const gate = gates.find((g) => {
      const toMotorway = Math.min(...motorway.map((m) => dist(g, m)))
      return gates.every((o) => o === g || dist(g, o) > toMotorway)
    })!
    expect(gate).toBeDefined()
    expectSameMotorway(run(net, []), run(net, closeGates(net, [gate])))
  })

  it('keeps the autoroute volume when the closed street is a road with no link to the core either', () => {
    // A street crossing the sector next to the autoroute, with no node in common with the grid or the autoroute.
    const response = gridWithMotorway(2.5)
    const lon = LON0 + 2.75 * STEP
    const lats = [LAT0 - 1.5 * STEP, LAT0 + 3 * STEP, LAT0 + (SIZE + 0.5) * STEP]
    response.elements.push({ type: 'way', id: 8200, nodes: [8201, 8202, 8203], geometry: lats.map((lat) => ({ lat, lon })), tags: { highway: 'residential', name: 'Montée isolée' } })
    const net = buildNetwork(response, bbox)
    const gate = net.segments.filter((sg) => sg.wayId === 8200).flatMap((sg) => [sg.from, sg.to]).find((i) => net.nodes[i].gateway)!
    expect(gate).toBeDefined()
    expectSameMotorway(run(net, []), run(net, closeGates(net, [gate])))
  })

  it('propriété rue de bord fermée : the autoroute gateways keep their entering and leaving volumes', async () => {
    await fc.assert(
      fc.property(fc.double({ min: 0.2, max: SIZE - 1.2, noNaN: true }), fc.nat(), (x, pick) => {
        const net = buildNetwork(gridWithMotorway(x), bbox)
        const gates = localGates(net)
        expectSameMotorway(run(net, []), run(net, closeGates(net, [gates[pick % gates.length]])))
      }),
      { numRuns: 10 },
    )
  })

  it('propriété conservation du volume de bord : closing edge streets keeps the total entering and leaving volumes', async () => {
    await fc.assert(
      fc.property(fc.double({ min: 0.2, max: SIZE - 1.2, noNaN: true }), fc.array(fc.nat(), { minLength: 1, maxLength: 4 }), (x, picks) => {
        const net = buildNetwork(gridWithMotorway(x), bbox)
        const gates = localGates(net)
        const reference = run(net, [])
        const closed = run(net, closeGates(net, picks.map((p) => gates[p % gates.length])))
        expect(closed.entering).toBeCloseTo(reference.entering, 6)
        expect(closed.leaving).toBeCloseTo(reference.leaving, 6)
      }),
      { numRuns: 8 },
    )
  })

  it('propriété scénario vide : with no edit, every gateway keeps the volume of the imported network', async () => {
    await fc.assert(
      fc.property(fc.double({ min: 0.2, max: SIZE - 1.2, noNaN: true }), fc.integer({ min: 1, max: 3 }), fc.integer({ min: 2, max: 9 }), (x, past, points) => {
        const net = buildNetwork(gridWithMotorway(x, past, points), bbox)
        const { sim } = run(net, [])
        const imported = applyEdits(net, [])
        const volumes = edgeVolumes(imported, params)
        const access = gatewayAccess(imported, buildGraph(imported, 'car'))
        const gates = sim.demand.zones.filter((z) => z.kind === 'gateway')
        expect(gates.length).toBeGreaterThan(0)
        for (const z of gates) {
          const volume = volumes.get(z.node)?.daily ?? 0
          expect(z.throughDaily).toBeCloseTo(access.entry[z.node] ? volume * params.edgeTrafficFactor : 0, 6)
          expect(z.exitDaily).toBeCloseTo(access.exit[z.node] ? volume * params.edgeTrafficFactor : 0, 6)
        }
      }),
      { numRuns: 12 },
    )
  })
})

describe('edge volume of a ramp and of a gateway with turn lanes', () => {
  const withRoad = (tags: Record<string, string>) => {
    const response = gridResponse()
    const lat = LAT0 + 2.5 * STEP
    const lons = [LON0 - 1.5 * STEP, LON0, LON0 + STEP]
    response.elements.push({ type: 'way', id: 8100, nodes: [8101, 8102, 8103], geometry: lons.map((lon) => ({ lat, lon })), tags })
    const net = applyEdits(buildNetwork(response, bbox), [])
    const gateway = net.segments.find((sg) => sg.wayId === 8100 && net.nodes[sg.from].gateway)!.from
    return (rampEdgeFactor: number) => edgeVolumes(net, { ...params, rampEdgeFactor }).get(gateway)!.daily
  }

  it('gives a bretelle one lane of its class times the ramp coefficient, 0.3 by default', () => {
    const ramp = withRoad({ highway: 'motorway_link', oneway: 'yes', lanes: '2' })
    expect(DEFAULT_DEMAND.rampEdgeFactor).toBe(0.3)
    expect(ramp(DEFAULT_DEMAND.rampEdgeFactor)).toBeCloseTo(ROAD_CLASSES.motorway.edgeDailyPerLane * 0.3, 6)
    expect(ramp(0.5)).toBeCloseTo(ROAD_CLASSES.motorway.edgeDailyPerLane * 0.5, 6)
  })

  it('counts at most the class lanes at a gateway of a bretelle-free road with turn lanes', () => {
    const trunk = withRoad({ highway: 'trunk', oneway: 'yes', lanes: '4', name: 'Boulevard Louis-Joseph-Papineau' })
    expect(trunk(DEFAULT_DEMAND.rampEdgeFactor)).toBe(ROAD_CLASSES.trunk.lanesPerDirection * ROAD_CLASSES.trunk.edgeDailyPerLane)
  })
})

describe('edge demand properties', () => {
  it('propriété autoroute : an autoroute crossing the grid without a common node carries cars over the day', async () => {
    await fc.assert(
      fc.property(fc.double({ min: 0.2, max: SIZE - 1.2, noNaN: true }), fc.integer({ min: 1, max: 3 }), fc.integer({ min: 2, max: 9 }), (x, past, points) => {
        const net = buildNetwork(gridWithMotorway(x, past, points), bbox)
        expect(motorwayCars(net, simulate(input([], { network: net })).result.car)).toBeGreaterThan(0)
      }),
      { numRuns: 12 },
    )
  })

  it('propriété transit atteignable : every through trip goes to a gateway a car can drive to from where it enters', async () => {
    const closable = network.segments.map((sg) => sg.id)
    await fc.assert(
      fc.property(fc.double({ min: 0.2, max: SIZE - 1.2, noNaN: true }), fc.subarray(closable, { maxLength: 12 }), (x, closed) => {
        const net = buildNetwork(gridWithMotorway(x), bbox)
        const sim = simulate(input(closed.map((segId) => ({ kind: 'close', segId })), { network: net }))
        const { zones, through } = sim.demand
        const n = zones.length
        zones.forEach((z, i) => {
          if (z.kind !== 'gateway') return
          const { reached } = connectivity(sim.car, z.node)
          for (let j = 0; j < n; j++) if (through[i * n + j] > 0) expect(reached[zones[j].node]).toBe(1)
        })
      }),
      { numRuns: 12 },
    )
  })

  const classes = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street'] as const
  const roadsOf = fc.array(fc.record({ cls: fc.constantFrom(...classes), ramp: fc.boolean(), lanes: fc.integer({ min: 1, max: 5 }) }), { minLength: 1, maxLength: 4 })
  /** A grid whose first rows become the given roads, each one crossing the whole sector. */
  const roadNetwork = (roads: { cls: (typeof classes)[number]; ramp: boolean; lanes: number }[]) => {
    const response = gridResponse()
    roads.forEach((road, r) => {
      const way = response.elements.find((e) => e.type === 'way' && e.id === 1000 + r)!
      // An autoroute is one-way unless tagged otherwise: its lanes all run one way. Other roads split them in two.
      const oneWay = road.cls === 'motorway' && !road.ramp
      way.tags = { highway: road.ramp ? `${road.cls}_link` : road.cls, lanes: String(oneWay ? road.lanes : road.lanes * 2), name: `Route ${r}` }
    })
    return buildNetwork(response, bbox)
  }

  it('propriété volumes de bord : finite, never negative, growing with the DJMA, the edge factor and the ramp coefficient', async () => {
    await fc.assert(
      fc.property(
        roadsOf,
        fc.integer({ min: 100, max: 120000 }),
        fc.integer({ min: 1, max: 50000 }),
        fc.double({ min: 0, max: 3, noNaN: true }),
        fc.double({ min: 0, max: 0.5, noNaN: true }),
        (roads, djma, more, factor, moreFactor) => {
          const built = roadNetwork(roads)
          const lat = LAT0
          const sections = (daily: number) => [{ id: 'mtmd:1', name: 'Route 0', daily, year: 2025, lines: [[[LON0 - 3 * STEP, lat] as [number, number], [LON0 + (SIZE + 3) * STEP, lat] as [number, number]]] }]
          const at = (daily: number, factor: number) => edgeVolumes(applyEdits({ ...built, edgeSections: sections(daily) }, []), { ...params, rampEdgeFactor: factor })
          const low = at(djma, factor)
          const high = at(djma + more, factor + moreFactor)
          expect(new Set(high.keys())).toEqual(new Set(low.keys()))
          for (const [node, v] of low) {
            expect(Number.isFinite(v.daily) && v.daily >= 0).toBe(true)
            expect(high.get(node)!.daily).toBeGreaterThanOrEqual(v.daily)
            if (v.section) expect(high.get(node)!.daily).toBeGreaterThan(v.daily)
          }
          const zones = (edgeTrafficFactor: number) => simulate(input([], { network: built, params: { ...params, edgeTrafficFactor } })).demand.zones
          const [a, b] = [zones(factor), zones(factor + moreFactor + 0.01)]
          expect(b.map((z) => z.node)).toEqual(a.map((z) => z.node))
          a.forEach((z, i) => {
            expect(b[i].throughDaily).toBeGreaterThanOrEqual(z.throughDaily)
            expect(b[i].exitDaily).toBeGreaterThanOrEqual(z.exitDaily)
          })
        },
      ),
      { numRuns: 15 },
    )
  }, 60000)

  it('propriété volumes de bord : the ramp coefficient scales only the class volume of a bretelle', async () => {
    await fc.assert(
      fc.property(roadsOf, fc.integer({ min: 100, max: 120000 }), fc.double({ min: 0, max: 1e6, noNaN: true }), (roads, djma, factor) => {
        const lines = [[[LON0 - 3 * STEP, LAT0] as [number, number], [LON0 + (SIZE + 3) * STEP, LAT0] as [number, number]]]
        const net = applyEdits({ ...roadNetwork(roads), edgeSections: [{ id: 'mtmd:1', name: 'Route 0', daily: djma, year: 2025, lines }] }, [])
        const at = (rampEdgeFactor: number) => edgeVolumes(net, { ...params, rampEdgeFactor })
        // With the ramps at 0, what is left at a gateway comes from its other roads and does not move with the coefficient.
        const [none, one, scaled] = [at(0), at(1), at(factor)]
        for (const [node, v] of scaled) {
          const ramps = net.segments.filter((sg) => sg.ramp && (sg.from === node || sg.to === node))
          if (v.section || !ramps.length) expect(v).toEqual(one.get(node))
          else if (none.get(node)!.daily === 0) expect(v.daily).toBeCloseTo(one.get(node)!.daily * factor, 4)
          else expect(v.daily).toBeGreaterThanOrEqual(none.get(node)!.daily)
        }
      }),
      { numRuns: 60 },
    )
  })

  it('propriété bords fermés : with an edge factor of 0, no flow enters, leaves or crosses by a gateway', async () => {
    await fc.assert(
      fc.property(roadsOf, fc.double({ min: 0, max: 1e6, noNaN: true }), (roads, rampEdgeFactor) => {
        const { zones, external, through } = simulate(input([], { network: roadNetwork(roads), params: { ...params, edgeTrafficFactor: 0, rampEdgeFactor } })).demand
        const flows = [...zones.flatMap((z) => (z.kind === 'gateway' ? [z.throughDaily, z.exitDaily] : [])), ...external, ...through]
        expect(flows.filter((v) => v !== 0)).toEqual([])
      }),
      { numRuns: 15 },
    )
  }, 60000)

  it('propriété volumes de bord : without DJMA, a ramp coefficient of 1 and lanes within the class default, the volumes are the ones before', async () => {
    await fc.assert(
      fc.property(roadsOf, (roads) => {
        const net = applyEdits(roadNetwork(roads.map((r) => ({ ...r, lanes: Math.min(r.lanes, r.ramp ? 1 : ROAD_CLASSES[r.cls].lanesPerDirection) }))), [])
        const before = new Map<number, number>()
        for (const sg of net.segments) {
          const spec = ROAD_CLASSES[sg.roadClass]
          if (!spec.cars) continue
          const value = Math.max(sg.lanesForward, sg.lanesBackward) * spec.edgeDailyPerLane
          for (const node of [sg.from, sg.to]) if (net.nodes[node].gateway) before.set(node, Math.max(before.get(node) ?? 0, value))
        }
        const after = edgeVolumes(net, { ...params, rampEdgeFactor: 1 })
        expect(new Map([...after].map(([node, v]) => [node, v.daily]))).toEqual(before)
      }),
      { numRuns: 60 },
    )
  })

  it('propriété conservation du transit : a gateway hands out exactly its through share when it reaches an exit', async () => {
    const gateway = fc.record({
      lon: fc.integer({ min: -20, max: 20 }).map((k) => -73.6 + k * 0.001),
      throughDaily: fc.double({ min: 0, max: 50000, noNaN: true }),
      exitDaily: fc.oneof(fc.constant(0), fc.double({ min: 1, max: 50000, noNaN: true })),
      open: fc.boolean(),
      toInside: fc.boolean(),
      reach: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
    })
    await fc.assert(
      fc.property(fc.array(gateway, { minLength: 2, maxLength: 8 }), fc.integer({ min: 0, max: 3 }), (gates, internalCount) => {
        const zones: Zone[] = [
          ...gates.map((g, i) => ({
            kind: 'gateway' as const,
            node: i,
            center: [g.lon, 45.5] as [number, number],
            homes: 0,
            activity: 0,
            hourly: null,
            throughDaily: g.throughDaily,
            exitDaily: g.open ? g.exitDaily : 0,
            servedByTransit: false,
            truckShare: 0,
            open: g.open,
            lines: [],
            exits: gates.flatMap((_, j) => (g.reach[j] ? [j] : [])),
            toInside: g.toInside,
          })),
          ...Array.from({ length: internalCount }, (_, k) => ({ kind: 'internal' as const, node: 100 + k, center: [-73.6 + k * 0.001, 45.51] as [number, number], homes: 10, activity: 10, hourly: null, throughDaily: 0, exitDaily: 0, servedByTransit: false, truckShare: 0, open: true, lines: [] })),
        ]
        const { through } = buildDemand(zones, DEFAULT_DEMAND)
        const n = zones.length
        gates.forEach((g, i) => {
          const reachable = gates.some((h, j) => j !== i && g.reach[j] && h.open && h.exitDaily > 0 && h.lon !== g.lon)
          const handed = Array.from({ length: n }, (_, j) => through[i * n + j]).reduce((a, b) => a + b, 0)
          const expected = reachable ? g.throughDaily * (g.toInside ? DEFAULT_DEMAND.throughShare : 1) : 0
          expect(handed).toBeCloseTo(expected, 3)
        })
      }),
      { numRuns: 300 },
    )
  })
})
