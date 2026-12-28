import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { controlDelay, moveExtras, routeTimes, stopCapacity, stopDelay, STOP_CRITICAL_GAP_S, STOP_FOLLOW_UP_S } from './assign'
import { DEFAULT_DEMAND } from './demand'
import { ALL_WAY_STOP_FLOW, applyEdits, buildGraph, SATURATION_PER_LANE, type Graph } from './graph'
import { HCM_SOURCE, laneWidthFactor, parkingFactor, saturationFlow, vehicleCapacity } from './hcm'
import { buildNetwork, laneWidthM, type OverpassResponse } from './osm'
import { simulate } from './simulate'
import type { Edit, HcmParams, Network } from './types'
import { parseProject, PROJECT_FILE_VERSION, withDefaultParams } from '../state/projectFile'

const OFF = DEFAULT_DEMAND.hcm
const ON: HcmParams = { ...OFF, adjust: 1 }

const LAT = 45.5
const LON = -73.6
const D = 0.001
const pt = (dx: number, dy: number) => ({ lon: LON + dx * D, lat: LAT + dy * D })
const bbox: [number, number, number, number] = [LON - 3 * D, LAT - 3 * D, LON + 3 * D, LAT + 3 * D]

/** A crossroads: a primary street drawn west to east, and a residential street drawn south to north, both entering the sector from outside. */
function crossroads(mainTags: Record<string, string> = {}, extra: OverpassResponse['elements'] = []): Network {
  const response = {
    elements: [
      ...extra,
      { type: 'way', id: 1, nodes: [10, 11, 12, 13, 16], geometry: [pt(-4, 0), pt(-2, 0), pt(0, 0), pt(2, 0), pt(4, 0)], tags: { highway: 'primary', name: 'Principale', ...mainTags } },
      { type: 'way', id: 2, nodes: [17, 14, 12, 15, 18], geometry: [pt(0, -4), pt(0, -2), pt(0, 0), pt(0, 2), pt(0, 4)], tags: { highway: 'residential', name: 'Secondaire' } },
    ],
  } as OverpassResponse
  return buildNetwork(response, bbox)
}

const centre = (net: Network) => net.nodes.findIndex((n) => Math.abs(n.lon - LON) < 1e-9 && Math.abs(n.lat - LAT) < 1e-9)
const named = (net: Network, name: string) => net.segments.filter((s) => s.name === name)
const signal = (net: Network): Edit => ({ kind: 'signal', node: centre(net), cycleS: 90, mainGreenShare: 0.4 })
const stops = (net: Network): Edit => ({ kind: 'stops', node: centre(net), segIds: named(net, 'Secondaire').map((s) => s.id) })
const graph = (net: Network, edits: Edit[], hcm?: HcmParams) => buildGraph(applyEdits(net, edits), 'car', undefined, undefined, hcm)
/** Capacity of the link arriving at the centre on segment `segId`. */
const arrivingCapacity = (g: Graph, net: Network, segId: number) => g.capacity[[...Array(g.nLinks).keys()].find((l) => g.to[l] === centre(net) && g.slot[l] >> 1 === segId)!]
const withoutWidth = (net: Network): Network => ({ ...net, segments: net.segments.map(({ laneWidthM: _w, ...sg }) => sg) })
const withoutParking = (net: Network): Network => ({ ...net, segments: net.segments.map(({ parking: _p, ...sg }) => sg) })

describe('HCM defaults', () => {
  it('keeps every adjustment off and the constants it replaces', () => {
    expect(OFF.adjust).toBe(0)
    expect(OFF.baseSaturation).toBe(SATURATION_PER_LANE)
    expect(OFF.allWayStopFlow).toBe(ALL_WAY_STOP_FLOW)
    expect(HCM_SOURCE.edition).toContain('HCM 2000')
    expect(HCM_SOURCE.saturation).toContain('tableau 16-7')
    expect(HCM_SOURCE.stopGaps).toContain('tableau 17-5')
  })

  it('ignores lane width and parking with the default values', () => {
    const net = crossroads({ lanes: '4', width: '12', 'parking:lane:right': 'parallel' })
    const bare = withoutParking(withoutWidth(net))
    for (const edit of [signal(net), stops(net)]) {
      const withData = graph(net, [edit], OFF)
      expect(withData.capacity).toEqual(graph(bare, [edit]).capacity)
      expect(withData.stopGapS).toHaveLength(0)
    }
  })
})

describe('trucks', () => {
  it('lowers the capacity in vehicles at 10 % of trucks, without counting them twice', () => {
    const pce = DEFAULT_DEMAND.truckPce
    expect(vehicleCapacity(1800, 0, pce)).toBe(1800)
    expect(vehicleCapacity(1800, 0.1, pce)).toBeLessThan(vehicleCapacity(1800, 0, pce))
    expect(vehicleCapacity(1800, 0.1, 2)).toBeCloseTo(1800 / 1.1, 9)
    // The engine capacity is in passenger cars: it does not move with the truck share or the truck equivalent.
    const net = crossroads()
    const params = { ...DEFAULT_DEMAND, truckPce: 3, truckShare: { ...DEFAULT_DEMAND.truckShare, primary: 0.2 } }
    const a = buildGraph(applyEdits(net, [signal(net)]), 'car', undefined, DEFAULT_DEMAND, ON)
    const b = buildGraph(applyEdits(net, [signal(net)]), 'car', undefined, params, ON)
    expect(b.capacity).toEqual(a.capacity)
  })
})

describe('lane width', () => {
  it('reads the width of a lane from OpenStreetMap, between 2.4 and 4.8 m', () => {
    expect(laneWidthM({ 'width:lanes': '3.0|3.2' }, 2)).toBeCloseTo(3.1, 9)
    expect(laneWidthM({ 'width:lanes': '3.0|3.2', width: '12' }, 2)).toBeCloseTo(3.1, 9)
    expect(laneWidthM({ width: '7' }, 2)).toBe(3.5)
    expect(laneWidthM({ width: '7 m' }, 2)).toBe(3.5)
    expect(laneWidthM({ width: '12' }, 2)).toBeUndefined()
    expect(laneWidthM({ width: '4' }, 2)).toBeUndefined()
    expect(laneWidthM({ width: '20 ft' }, 2)).toBeUndefined()
    expect(laneWidthM({}, 2)).toBeUndefined()
    const net = crossroads({ lanes: '4', width: '12' })
    expect(named(net, 'Principale').map((s) => s.laneWidthM)).toEqual([3, 3])
    expect(named(net, 'Secondaire').every((s) => s.laneWidthM === undefined)).toBe(true)
  })

  it('cuts the saturation flow of a lane narrower than the reference', () => {
    expect(laneWidthFactor(3, ON)).toBeLessThan(1)
    expect(laneWidthFactor(3, OFF)).toBe(1)
    expect(laneWidthFactor(undefined, ON)).toBe(1)
    expect(saturationFlow(2, 3, false, ON)).toBeLessThan(saturationFlow(2, 3.6, false, ON))
    expect(saturationFlow(2, 3.6, false, ON)).toBe(2 * OFF.baseSaturation)
    expect(saturationFlow(2, 3, false, OFF)).toBe(2 * OFF.baseSaturation)
  })

  it('lowers the capacity of a narrow signalized approach only when the adjustments are on', () => {
    const narrow = crossroads({ lanes: '4', width: '12' })
    const known = withoutWidth(narrow)
    const west = named(narrow, 'Principale')[0].id
    const capacity = (net: Network, hcm: HcmParams) => arrivingCapacity(graph(net, [signal(net)], hcm), net, west)
    expect(capacity(narrow, ON)).toBeLessThan(capacity(known, ON))
    expect(capacity(narrow, OFF)).toBe(capacity(known, OFF))
  })
})

describe('lane width from a project file', () => {
  const net = crossroads()
  const params = { ...DEFAULT_DEMAND, hcm: ON }
  /** The simulated day of the signalized crossroads, once saved with `width` on its main street and opened again. */
  const day = (width: unknown) => {
    const segments = net.segments.map((sg) => (sg.name === 'Principale' && width !== undefined ? { ...sg, laneWidthM: width } : sg))
    const sector = { id: '1:2', name: 'Principale et Secondaire', tile: { x: 1, y: 2 }, edits: [signal(net)], sites: [], network: { ...net, segments } }
    const project = parseProject(JSON.stringify({ format: 'trafficity', version: PROJECT_FILE_VERSION, project: { sectors: [sector], activeId: '1:2', params, calibrate: false } }))
    const read = project.sectors[0]
    return simulate({ scenarioKey: 'width', network: read.network, edits: read.edits, params: project.params, sites: [], factors: null, calibrate: false }).result
  }

  it('simulates an unreadable width like no width at all', () => {
    const bare = day(undefined)
    expect(bare.hours[8].carDelayHours).toBeGreaterThan(0)
    for (const width of [-5.4, 'x']) {
      const result = day(width)
      expect({ ...result, elapsedMs: 0 }).toEqual({ ...bare, elapsedMs: 0 })
      // Both are indexed by hour then by slot; a slot cars cannot travel holds NaN by design.
      const numbers = [...result.carTime, ...result.carControlDelay]
        .flatMap((values) => [...values].filter((_, slot) => result.carEndNode[slot] >= 0))
        .concat(result.hours.map((h) => h.carDelayHours))
      expect(numbers.length).toBeGreaterThan(result.hours.length)
      expect(numbers.filter((v) => !Number.isFinite(v))).toEqual([])
    }
  })

  it('property: a wider lane never lowers the capacity of a link', async () => {
    const width = fc.double({ min: 2.4, max: 4.8, noNaN: true })
    const reference = fc.double({ min: 2.4, max: 4.8, noNaN: true })
    const capacities = (laneWidth: number, hcm: HcmParams) => graph({ ...net, segments: net.segments.map((sg) => ({ ...sg, laneWidthM: laneWidth })) }, [signal(net)], hcm).capacity
    await fc.assert(
      fc.property(width, width, reference, fc.constantFrom(0, 1), (a, b, referenceLaneWidthM, adjust) => {
        const hcm = { ...OFF, adjust, referenceLaneWidthM }
        const wide = capacities(Math.max(a, b), hcm)
        expect([...capacities(Math.min(a, b), hcm)].filter((v, link) => v > wide[link])).toEqual([])
      }),
      { examples: [[2.4, 4.8, 3.6, 1]], numRuns: 200 },
    )
  })
})

describe('on-street parking', () => {
  it('cuts the saturation flow of a lane group with parking along its curb', () => {
    expect(parkingFactor(1, true, ON)).toBeCloseTo(1 - 0.1 - (18 * OFF.parkingManeuversPerHour) / 3600, 9)
    expect(parkingFactor(1, true, { ...ON, parkingManeuversPerHour: 1000 })).toBeCloseTo(0.05, 9)
    expect(parkingFactor(1, false, ON)).toBe(1)
    expect(parkingFactor(1, true, OFF)).toBe(1)
    expect(saturationFlow(2, undefined, true, ON)).toBeLessThan(saturationFlow(2, undefined, false, ON))
  })

  it('takes the right-hand curb of each direction, and either side of a one-way street', () => {
    // Parking on the right of the drawing: along the curb of the eastbound approach (west segment), not of the westbound one.
    const net = crossroads({ 'parking:lane:right': 'parallel' })
    const [west, east] = named(net, 'Principale')
    const on = graph(net, [signal(net)], ON)
    expect(arrivingCapacity(on, net, west.id)).toBeLessThan(arrivingCapacity(on, net, east.id))
    const off = graph(net, [signal(net)], OFF)
    expect(arrivingCapacity(off, net, west.id)).toBe(arrivingCapacity(off, net, east.id))

    const oneWay = crossroads({ oneway: 'yes', 'parking:lane:left': 'parallel' })
    const plain = crossroads({ oneway: 'yes' })
    const eastbound = named(oneWay, 'Principale')[0].id
    expect(arrivingCapacity(graph(oneWay, [signal(oneWay)], ON), oneWay, eastbound)).toBeLessThan(arrivingCapacity(graph(plain, [signal(plain)], ON), plain, eastbound))
  })
})

describe('gaps at a stop sign', () => {
  const gaps = OFF.stopGaps

  it('gives a left turn a longer gap than a crossing, and a crossing a longer gap than a right turn', () => {
    expect(gaps.left.criticalGapS).toBeGreaterThan(gaps.through.criticalGapS)
    expect(gaps.through.criticalGapS).toBeGreaterThan(gaps.right.criticalGapS)
    // Below about 590 cars per hour on the main street, the shorter follow-up time of the left turn outweighs its longer gap.
    const capacity = (m: keyof typeof gaps) => stopCapacity(1000, gaps[m].criticalGapS, gaps[m].followUpS)
    expect(capacity('left')).toBeLessThan(capacity('through'))
    expect(capacity('through')).toBeLessThan(capacity('right'))
    expect(stopCapacity(0, 6.5, 4)).toBe(900)
    expect(stopCapacity(500)).toBe(stopCapacity(500, STOP_CRITICAL_GAP_S, STOP_FOLLOW_UP_S))
  })

  it('delays each movement from the minor street by its own gap when the adjustments are on', () => {
    const net = crossroads()
    const minor = (g: Graph) => [...Array(g.nLinks).keys()].filter((l) => g.stop[l] === 1)
    // 500 cars per hour on every main-street link, 100 on each minor approach.
    const pcu = (g: Graph) => {
      const flows = new Float64Array(g.nLinks).fill(500)
      for (const l of minor(g)) flows[l] = 100
      return flows
    }

    const on = graph(net, [stops(net)], ON)
    const extras = moveExtras(on, pcu(on), new Float64Array(on.nLinks))
    const times = new Float64Array(on.nLinks).fill(100)
    const routing = routeTimes(on, times, pcu(on))
    expect(minor(on)).toHaveLength(2)
    for (const l of minor(on)) {
      const byKind = (kind: number) => extras[[...Array(on.moveStart[l + 1] - on.moveStart[l]).keys()].map((k) => on.moveStart[l] + k).find((m) => on.moveKind[m] === kind)!]
      expect(byKind(1)).toBeGreaterThan(byKind(0))
      expect(byKind(0)).toBeGreaterThan(byKind(2))
      expect(byKind(0)).toBeCloseTo(controlDelay(on, l, pcu(on)), 4)
      expect(routing[l]).toBeCloseTo(100 - controlDelay(on, l, pcu(on)), 9)
    }

    const off = graph(net, [stops(net)])
    const offExtras = moveExtras(off, pcu(off), new Float64Array(off.nLinks))
    const offRouting = routeTimes(off, times, pcu(off))
    for (const l of minor(off)) {
      let conflict = 0
      for (let k = off.majorStart[l]; k < off.majorStart[l + 1]; k++) conflict += 500
      expect(controlDelay(off, l, pcu(off))).toBe(stopDelay(stopCapacity(conflict), 100))
      expect(offRouting[l]).toBe(100)
      for (let m = off.moveStart[l]; m < off.moveStart[l + 1]; m++) expect(offExtras[m]).toBe(0)
    }
  })

  it('reports the delay of each stop movement in a simulated day', () => {
    // A side street off each arm, with homes at its end, so trips cross the stop from the minor street in every direction.
    const way = (id: number, nodes: number[], at: [number, number][], tags: Record<string, string>) => ({ type: 'way' as const, id, nodes, geometry: at.map(([x, y]) => pt(x, y)), tags })
    const block = (id: number, x: number, y: number) =>
      way(id, [0, 1, 2, 3, 0].map((n) => n + 10 * id), [[x - 0.3, y - 0.3], [x + 0.3, y - 0.3], [x + 0.3, y + 0.3], [x - 0.3, y + 0.3], [x - 0.3, y - 0.3]], { building: 'apartments', 'building:levels': '4' })
    const net = buildNetwork(
      {
        elements: [
          way(1, [10, 11, 22, 12, 23, 13, 16], [[-4, 0], [-2, 0], [-1, 0], [0, 0], [1, 0], [2, 0], [4, 0]], { highway: 'tertiary', name: 'Principale' }),
          way(2, [17, 14, 20, 12, 21, 15, 18], [[0, -4], [0, -2], [0, -1], [0, 0], [0, 1], [0, 2], [0, 4]], { highway: 'residential', name: 'Secondaire' }),
          way(3, [20, 30], [[0, -1], [1, -1]], { highway: 'residential' }),
          way(4, [21, 31], [[0, 1], [-1, 1]], { highway: 'residential' }),
          way(5, [22, 32], [[-1, 0], [-1, -1]], { highway: 'residential' }),
          way(6, [23, 33], [[1, 0], [1, 1]], { highway: 'residential' }),
          block(100, 1.4, -1.4),
          block(101, -1.4, 1.4),
          block(102, -1.4, -1.4),
          block(103, 1.4, 1.4),
        ],
      } as OverpassResponse,
      bbox,
    )
    const params = { ...DEFAULT_DEMAND, zoneSizeM: 300, hcm: ON }
    const { result } = simulate({ scenarioKey: 'hcm', network: net, edits: [stops(net)], params, sites: [], factors: null, calibrate: false })
    const minor = new Set(named(net, 'Secondaire').flatMap((s) => [s.id * 2, s.id * 2 + 1]))
    const atStop = result.turns.filter((t) => minor.has(t.inSlot) && t.vph[8] > 0)
    const delay = (kind: number) => Math.max(...atStop.filter((t) => t.kind === kind).map((t) => t.delayS[8]))
    expect(atStop.some((t) => t.kind === 1)).toBe(true)
    expect(atStop.some((t) => t.kind === 2)).toBe(true)
    expect(delay(1)).toBeGreaterThan(delay(2))
  })
})

describe('projects saved before the HCM values', () => {
  const network = {
    nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [],
    bbox: [0, 0, 1, 1], importedAt: '2026-01-01', contextLoaded: true,
  }
  const sector = { id: '1:2', name: 'Rue A et Rue B', tile: { x: 1, y: 2 }, edits: [], sites: [], network }
  const file = (params: unknown) => JSON.stringify({ format: 'trafficity', version: PROJECT_FILE_VERSION, project: { sectors: [sector], activeId: '1:2', params, calibrate: false } })
  const { hcm: _hcm, ...before } = DEFAULT_DEMAND

  it('opens a .trafficity file without them, with the default values', () => {
    expect(parseProject(file(before)).params.hcm).toEqual(DEFAULT_DEMAND.hcm)
  })

  it('opens a project saved in the browser without them, with the default values', () => {
    expect(withDefaultParams(before).hcm).toEqual(DEFAULT_DEMAND.hcm)
  })

  it('fills the values a project lacks and keeps the ones it has', () => {
    const partial = { ...before, hcm: { adjust: 1, stopGaps: { left: { criticalGapS: 8 } } } }
    const { hcm } = parseProject(file(partial)).params
    expect(hcm.adjust).toBe(1)
    expect(hcm.stopGaps.left).toEqual({ criticalGapS: 8, followUpS: DEFAULT_DEMAND.hcm.stopGaps.left.followUpS })
    expect(hcm.stopGaps.through).toEqual(DEFAULT_DEMAND.hcm.stopGaps.through)
    expect(hcm.baseSaturation).toBe(DEFAULT_DEMAND.hcm.baseSaturation)
  })
})
