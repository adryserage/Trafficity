import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parseProject, serializeProject } from '../state/projectFile'
import type { Project } from '../state/store'
import { stopCapacity } from './assign'
import { buildDemand, buildZones, DEFAULT_DEMAND } from './demand'
import { applyEdits, buildGraph, type ScenarioNetwork } from './graph'
import { vehicleCapacity } from './hcm'
import { buildNetwork, type OverpassResponse } from './osm'
import { inLimits, PARAM_LIMITS, type Limits } from './paramLimits'
import { edgeVolumes, simulate } from './simulate'
import type { DemandParams } from './types'

const within = ({ min, max }: Limits) => fc.oneof(fc.constantFrom(min, max), fc.double({ min, max, noNaN: true }))

describe('parameter limits', () => {
  // Two core nodes and two gateways, every building kind and every kind of place.
  const at = (i: number): [number, number] => [-73.6 + i * 0.005, 45.5 + (i % 2) * 0.003]
  const net = {
    bbox: [-73.61, 45.49, -73.57, 45.51],
    nodes: [0, 1, 2, 3].map((i) => ({ lon: at(i)[0], lat: at(i)[1], gateway: i > 1 })),
    segments: [0, 1, 2].map((i) => ({ id: i, wayId: i, from: i, to: i + 1, coords: [at(i), at(i + 1)], roadClass: 'residential', status: 'open', lanesForward: 1, lanesBackward: 1 })),
    buildings: (['residential', 'commercial', 'industrial', 'other'] as const).map((kind, i) => ({ id: i, kind, center: at(i % 2), floorM2: 1000, ring: [] })),
    activityPoints: (['other', 'school', 'college', 'university', 'hospital'] as const).map((kind, i) => ({ at: at(i % 2), kind })),
    transitLines: [],
  } as unknown as ScenarioNetwork
  // The same streets as motorway ramps: the only roads `rampEdgeFactor` scales.
  const ramps = { ...net, segments: net.segments.map((sg) => ({ ...sg, roadClass: 'motorway' as const, ramp: true })) }
  const edge = Uint8Array.of(0, 0, 1, 1)
  const drawn = ({ min, max }: Limits) => {
    const top = Math.min(max, Number.MAX_VALUE)
    return fc.oneof(fc.constantFrom(min, top), fc.double({ min, max: top, noNaN: true }), fc.double({ min, max: Math.min(top, 100), noNaN: true }))
  }
  /** Every daily flow and hourly factor of the zones and of the demand. */
  const flows = (network: ScenarioNetwork, params: DemandParams, daily: { entering: Map<number, number>; leaving: Map<number, number> }) => {
    const zones = buildZones(network, Uint8Array.of(1, 1, 1, 1), { entry: edge, exit: edge }, params, daily)
    const { outbound, inbound, external, through } = buildDemand(zones, params)
    const gates = zones.flatMap((z) => [z.throughDaily, z.exitDaily])
    const hourly = zones.flatMap((z) => (z.hourly ? [...z.hourly.to, ...z.hourly.from] : []))
    return [...outbound, ...inbound, ...external, ...through, ...gates, ...hourly]
  }
  /** `flows` fed by the edge volumes of the network, with those volumes. */
  const rampFlows = (params: DemandParams) => {
    const volumes = new Map([...edgeVolumes(ramps, params)].map(([node, v]) => [node, v.daily]))
    return [...volumes.values(), ...flows(ramps, params, { entering: volumes, leaving: volumes })]
  }
  const unusable = (values: number[]) => values.filter((v) => !(v >= 0 && v < Infinity))

  it('holds every default value', () => {
    for (const [path, limits] of Object.entries(PARAM_LIMITS)) {
      const value = path.split('.').reduce<unknown>((o, key) => (o as Record<string, unknown>)[key], DEFAULT_DEMAND)
      // A table or a series of hours: every number in it.
      const numbers = (v: unknown): unknown[] => (typeof v === 'object' && v !== null ? Object.values(v).flatMap(numbers) : [v])
      for (const number of numbers(value)) expect(inLimits(number, limits), path).toBe(true)
    }
  })

  it('propriété : avec un créneau et un temps de suite dans les bornes, la capacité à un arrêt est finie et positive', async () => {
    const flow = fc.oneof(fc.constantFrom(0, 1, Number.MAX_VALUE, Infinity), fc.double({ min: 0, max: 1e5, noNaN: true }), fc.double({ min: 0, noNaN: true }))
    const gap = within(PARAM_LIMITS['hcm.stopGaps.through.criticalGapS'])
    const followUp = within(PARAM_LIMITS['hcm.stopGaps.through.followUpS'])
    await fc.assert(
      fc.property(flow, gap, followUp, (conflicting, criticalGapS, followUpS) => {
        const capacity = stopCapacity(conflicting, criticalGapS, followUpS)
        expect(Number.isFinite(capacity) && capacity > 0).toBe(true)
      }),
      { numRuns: 2000 },
    )
  })

  it('propriété : avec des hypothèses de demande dans les bornes, les débits et les facteurs horaires sont finis et positifs ou nuls', async () => {
    const hours = (limits: Limits) => fc.array(drawn(limits), { minLength: 24, maxLength: 24 })
    const table = <K extends string>(defaults: Record<K, unknown>, value: fc.Arbitrary<unknown>) =>
      fc.record(Object.fromEntries(Object.keys(defaults).map((key) => [key, value])))
    const demand = fc.record({
      tripsPer100m2Home: drawn(PARAM_LIMITS.tripsPer100m2Home),
      edgeTrafficFactor: drawn(PARAM_LIMITS.edgeTrafficFactor),
      throughShare: drawn(PARAM_LIMITS.throughShare),
      otherHomeShare: drawn(PARAM_LIMITS.otherHomeShare),
      maxBuildingFloorM2: drawn(PARAM_LIMITS.maxBuildingFloorM2),
      distanceDecayPerKm: drawn(PARAM_LIMITS.distanceDecayPerKm),
      zoneSizeM: drawn(PARAM_LIMITS.zoneSizeM),
      attraction: table(DEFAULT_DEMAND.attraction, drawn(PARAM_LIMITS.attraction)),
      poleProfiles: table(DEFAULT_DEMAND.poleProfiles, hours(PARAM_LIMITS.poleProfiles)),
      truckShare: table(DEFAULT_DEMAND.truckShare, drawn(PARAM_LIMITS.truckShare)),
      hourlyProfile: hours(PARAM_LIMITS.hourlyProfile),
      outboundShare: hours(PARAM_LIMITS.outboundShare),
    })
    // The three overflows of the issue. A weight above its maximum is brought back to it, as the panel does.
    const zeros = Array.from({ length: 24 }, () => 0)
    const hoursAt = (values: Record<number, number>) => zeros.map((v, h) => values[h] ?? v)
    const noAttraction = Object.fromEntries(Object.keys(DEFAULT_DEMAND.attraction).map((key) => [key, 0]))
    const examples: [Record<string, unknown>][] = [
      [{ attraction: { ...DEFAULT_DEMAND.attraction, school: Math.min(Number.MAX_VALUE, PARAM_LIMITS.attraction.max) } }],
      [{ poleProfiles: { ...DEFAULT_DEMAND.poleProfiles, school: DEFAULT_DEMAND.poleProfiles.school.map((v, h) => (h === 8 ? 1e307 : v)) } }],
      [
        {
          attraction: { ...noAttraction, college: 3 },
          poleProfiles: { ...DEFAULT_DEMAND.poleProfiles, college: hoursAt({ 18: 1, 21: 1e-320 }) },
          hourlyProfile: hoursAt({ 16: 1, 21: 1 }),
          outboundShare: hoursAt({ 21: 0.5 }),
        },
      ],
    ]
    const daily = { entering: new Map([[2, 100], [3, 50]]), leaving: new Map([[2, 80], [3, 60]]) }
    await fc.assert(
      fc.property(demand, (patch) => {
        expect(unusable(flows(net, { ...DEFAULT_DEMAND, ...patch } as DemandParams, daily))).toEqual([])
      }),
      { examples, numRuns: 2000 },
    )
  })

  it('propriété : avec un facteur de bretelle et un trafic de bord dans les bornes, les volumes de bord et les débits sont finis et positifs ou nuls', async () => {
    await fc.assert(
      fc.property(drawn(PARAM_LIMITS.rampEdgeFactor), drawn(PARAM_LIMITS.edgeTrafficFactor), drawn(PARAM_LIMITS.tripsPer100m2Home), (rampEdgeFactor, edgeTrafficFactor, tripsPer100m2Home) => {
        const values = rampFlows({ ...DEFAULT_DEMAND, rampEdgeFactor, edgeTrafficFactor, tripsPer100m2Home })
        expect(values.length).toBeGreaterThan(0)
        expect(unusable(values)).toEqual([])
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : pour tout nombre fini, le fichier est refusé avec le nom du champ ou les débits sont finis et positifs ou nuls', async () => {
    const network = { nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [], bbox: [0, 0, 1, 1], importedAt: '2026-01-01', contextLoaded: true }
    const sector = { id: '1:2', name: 'Rue A', tile: { x: 1, y: 2 }, edits: [], sites: [], network }
    const project = { sectors: [sector], groups: [], activeId: '1:2', params: DEFAULT_DEMAND, calibrate: false } as unknown as Project
    const keys = ['tripsPer100m2Home', 'edgeTrafficFactor', 'rampEdgeFactor'] as const
    const typed = fc.oneof(fc.constantFrom(-1, 0, 1e6, 1e300, Number.MAX_VALUE), fc.double({ noNaN: true, noDefaultInfinity: true }))
    await fc.assert(
      fc.property(fc.constantFrom(...keys), typed, (key, value) => {
        let params: DemandParams
        try {
          params = parseProject(serializeProject({ ...project, params: { ...DEFAULT_DEMAND, [key]: value } })).params
        } catch (error) {
          expect((error as Error).message).toContain(`(${key} :`)
          return
        }
        expect(unusable([...flows(net, params, { entering: new Map([[2, 100]]), leaving: new Map([[3, 60]]) }), ...rampFlows(params)])).toEqual([])
      }),
      { examples: keys.flatMap((key): [typeof key, number][] => [[key, -1], [key, Number.MAX_VALUE]]), numRuns: 500 },
    )
  })
})

describe('limits of the mode choice and truck assumptions', () => {
  // Four blocks of two streets crossing three, a bus line on each of the two, homes in the west and shops in the east.
  const point = (x: number, y: number) => ({ lat: 45.5 + y * 0.003, lon: -73.6 + x * 0.004 })
  const way = (id: number, cells: [number, number][], highway: string) => ({
    type: 'way' as const, id, nodes: cells.map(([x, y]) => 100 + x * 10 + y), geometry: cells.map(([x, y]) => point(x, y)), tags: { highway },
  })
  const block = (id: number, x: number, y: number, building: string) => {
    const ring = [point(x, y), point(x + 0.3, y), point(x + 0.3, y + 0.3), point(x, y + 0.3), point(x, y)]
    return { type: 'way' as const, id, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building, 'building:levels': '4' } }
  }
  const line = (id: number, wayId: number, ref: string) => ({ type: 'relation' as const, id, members: [{ type: 'way', ref: wayId, role: '' }], tags: { route: 'bus', ref } })
  const response: OverpassResponse = {
    elements: [
      way(1, [0, 1, 2, 3, 4].map((x) => [x, 1]), 'primary'),
      way(2, [0, 1, 2, 3, 4].map((x) => [x, 3]), 'residential'),
      ...[1, 2, 3].map((x) => way(10 + x, [0, 1, 2, 3, 4].map((y) => [x, y]), 'residential')),
      block(50, 1.2, 1.2, 'apartments'),
      block(51, 1.2, 3.2, 'apartments'),
      block(52, 2.6, 1.2, 'retail'),
      block(53, 2.6, 3.2, 'industrial'),
      line(70, 1, '24'),
      line(71, 2, '30'),
    ],
  }
  const network = buildNetwork(response, [point(0.5, 0.5).lon, point(0.5, 0.5).lat, point(3.5, 3.5).lon, point(3.5, 3.5).lat])
  const params = { ...DEFAULT_DEMAND, zoneSizeM: 200 }
  const net = applyEdits(network, [])

  /** Each number of the loads and of the hourly totals that is not finite, or below 0. */
  const unusable = (p: DemandParams) => {
    const { result } = simulate({ scenarioKey: 'bornes', network, edits: [], params: p, sites: [], factors: null, calibrate: false })
    const numbers = (v: unknown): number[] => (typeof v === 'number' ? [v] : typeof v === 'object' && v !== null ? Object.values(v).flatMap(numbers) : [])
    const values = numbers([result.car, result.bike, result.bus, result.truck, result.carTime, result.carControlDelay, result.hours])
    return values.filter((v) => !(v >= 0 && v < Infinity))
  }

  it('propriété : pour tout nombre fini, le fichier est refusé avec le nom du champ, ou les charges et les parts sont finies, positives ou nulles, sans personne laissée de côté', async () => {
    const empty = { nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [], bbox: [0, 0, 1, 1], importedAt: '2026-01-01', contextLoaded: true }
    const sector = { id: '1:2', name: 'Rue A', tile: { x: 1, y: 2 }, edits: [], sites: [], network: empty }
    const project = { sectors: [sector], groups: [], activeId: '1:2', params, calibrate: false } as unknown as Project
    const paths = ['bikeSpeedKmh', 'timeWeightPerMin', 'truckPce', 'walkAccessM', 'modeConstants.car', 'modeConstants.bike', 'modeConstants.transit'] as const
    const withValue = (path: (typeof paths)[number], value: number): DemandParams => {
      const [key, sub] = path.split('.')
      return { ...params, [key]: sub ? { ...params.modeConstants, [sub]: value } : value }
    }
    const typed = fc.oneof(fc.constantFrom(-1000, -1, 0, 1, 100, 1000, 1e300, Number.MAX_VALUE), fc.double({ noNaN: true, noDefaultInfinity: true }), fc.double({ min: -1000, max: 1000, noNaN: true }))
    const examples: [(typeof paths)[number], number][] = [
      ['bikeSpeedKmh', -1],
      ['timeWeightPerMin', -1000],
      ['timeWeightPerMin', 1000],
      ['modeConstants.bike', 1000],
      ['modeConstants.car', -1000],
      ['truckPce', 100],
      ['walkAccessM', Number.MAX_VALUE],
    ]
    expect(unusable(params)).toEqual([])
    await fc.assert(
      fc.property(fc.constantFrom(...paths), typed, (path, value) => {
        let read: DemandParams
        try {
          read = parseProject(serializeProject({ ...project, params: withValue(path, value) })).params
        } catch (error) {
          expect((error as Error).message).toContain(`(${path} :`)
          return
        }
        expect(unusable(read)).toEqual([])
        const { result } = simulate({ scenarioKey: 'bornes', network, edits: [], params: read, sites: [], factors: null, calibrate: false })
        for (const hour of result.hours) expect(hour.unservedTrips).toBe(0)
      }),
      { examples, numRuns: 60 },
    )
  }, 30_000)

  it('propriété : à toute vitesse à vélo acceptée, le coût de chaque lien vélo est fini et positif', async () => {
    await fc.assert(
      fc.property(within(PARAM_LIMITS.bikeSpeedKmh), (speed) => {
        const { freeTime } = buildGraph(net, 'bike', speed)
        expect(freeTime.length).toBeGreaterThan(0)
        expect(freeTime.every((time) => time > 0 && time < Infinity)).toBe(true)
      }),
    )
  })

  it('propriété : augmenter la marche jusqu’à l’arrêt ne retire aucune ligne d’autobus à une zone', async () => {
    const routable = new Uint8Array(net.nodes.length).fill(1)
    const none = new Uint8Array(net.nodes.length)
    const lines = (walkAccessM: number) =>
      buildZones(net, routable, { entry: none, exit: none }, { ...params, walkAccessM }, { entering: new Map(), leaving: new Map() }).map((zone) => zone.lines)
    const walk = fc.oneof(fc.double({ min: 0, max: 1500, noNaN: true }), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }))
    expect(lines(Number.MAX_VALUE).flat()).toContain(1)
    await fc.assert(
      fc.property(walk, walk, (a, b) => {
        const wider = lines(Math.max(a, b))
        lines(Math.min(a, b)).forEach((near, zone) => expect(wider[zone]).toEqual(expect.arrayContaining(near)))
      }),
    )
  })

  it('propriété : à tout équivalent voiture accepté et toute part de camions, la capacité en véhicules est finie et positive', async () => {
    const share = fc.oneof(fc.constantFrom(0, 1), fc.double({ min: 0, max: 1, noNaN: true }))
    const flow = fc.double({ min: 1, max: 1e6, noNaN: true })
    await fc.assert(
      fc.property(flow, share, within(PARAM_LIMITS.truckPce), (pcu, truckShare, truckPce) => {
        const capacity = vehicleCapacity(pcu, truckShare, truckPce)
        expect(capacity > 0 && capacity < Infinity).toBe(true)
      }),
      { numRuns: 1000 },
    )
  })
})
