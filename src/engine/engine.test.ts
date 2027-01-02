import * as fc from 'fast-check'
import { afterAll, describe, expect, it } from 'vitest'
import { assignDay, assignDaySteps, controlDelay, leftGapCapacity, modeShares, movementCode, movementDelay, stopCapacity, stopDelay, STOP_MAX_DELAY_S, STOP_MIN_CAPACITY, TRUCK_ROUTE_FACTOR, truckLinkCosts } from './assign'
import { calibrationFactors, compassOf, fitSites, fitTurns, geh, keepRingSites, matchSites, parseMontrealCounts } from './counts'
import { activityAtHour, buildDemand, busSegments, CAR_OCCUPANCY, DEFAULT_DEMAND, hourShare, type Zone } from './demand'
import { approachService, intersectionService, levelOfService, type ControlType } from './service'
import { applyEdits, buildGraph, CREATED_REF, type Graph, nextRef, pathTo, Router } from './graph'
import { MONTREAL_SIGNALS_URL, parseMontrealSignals, touchesMontreal } from './montrealSignals'
import { clipOdMatrix } from './od'
import { buildGroupNetwork, buildNetwork, contextQuery, parseMaxspeed, type OverpassResponse } from './osm'
import type { Bbox } from './overpassQueries'
import { capacityVph, parseTruckAccess, ROAD_CLASSES } from './roadClasses'
import { MONTREAL_AGGLOMERATION, onIslandOfMontreal, rightOnRedDefault } from './rules'
import { AssignPool, PoolError, poolHandler, type PoolWorker } from './assignPool'
import { busLines, sampleTrips, simulate, simulateWith, tripWeights, type SimulationInput } from './simulate'
import { MODES, type Compass, type CountSite, type Edit, type HcmParams, type Mode, type Network, type RoadClass, type SiteFit } from './types'
import { SIZE, STEP, LAT0, LON0, gridResponse, bbox, network, params, input, base, daily, expectSharedUnchanged } from './engine.fixtures'

afterAll(expectSharedUnchanged)

const probeSite = (id: string): CountSite => ({ id, source: 'csv', name: id, lon: LON0, lat: LAT0, target: 'node', hourly: {}, daily: null, year: null })
const segmentOf = (name: string) => network.segments.filter((s) => s.name === name)

describe('typed places', () => {
  const amenity = (id: number, r: number, c: number, tags: Record<string, string>) => ({ type: 'node' as const, id, lat: LAT0 + r * STEP + STEP / 3, lon: LON0 + c * STEP + STEP / 3, tags })
  const response = gridResponse()
  response.elements.push(
    amenity(501, 1, 1, { amenity: 'school' }),
    amenity(502, 5, 5, { amenity: 'hospital' }),
    amenity(503, 5, 1, { amenity: 'college' }),
    amenity(504, 1, 5, { amenity: 'university' }),
    amenity(505, 3, 5, { amenity: 'cafe' }),
    { type: 'node', id: 506, lat: LAT0 + 2 * STEP, lon: LON0 + 2 * STEP },
  )
  const typed = buildNetwork(response, bbox)
  const kindsAt = (id: number) => {
    const node = response.elements.find((e) => e.id === id) as { lat: number; lon: number }
    return typed.activityPoints.find((p) => p.at[0] === node.lon && p.at[1] === node.lat)?.kind
  }
  const sim = simulate(input([], { network: typed, params: { ...params, zoneSizeM: 100 } }))
  const hourly = sim.demand.zones.filter((z) => z.hourly)

  it('asks Overpass for the tags of amenity nodes only', () => {
    const query = contextQuery(bbox)
    expect(query).toContain('node["amenity"];\nout body;')
    expect(query).toContain('node["office"];\n);\nout skel;')
  })

  it('keeps the kind of each place and types shops, offices and other amenities as other', () => {
    expect([501, 502, 503, 504, 505, 506].map(kindsAt)).toEqual(['school', 'hospital', 'college', 'university', 'other', 'other'])
  })

  it('pulls more trips at the school bells than at midday, and a hospital spreads them out', () => {
    expect(hourly.length).toBeGreaterThan(0)
    const school = response.elements.find((e) => e.id === 501) as { lat: number; lon: number }
    const near = (z: Zone) => Math.hypot(z.center[0] - school.lon, z.center[1] - school.lat)
    const zone = hourly.reduce((best, z) => (near(z) < near(best) ? z : best))
    expect(zone.hourly!.to[8]).toBeGreaterThan(zone.hourly!.to[12])
    expect(zone.hourly!.to[15]).toBeGreaterThan(zone.hourly!.to[12])
  })

  it('moves trips around the day without changing their daily total', () => {
    const total = (weight: (h: number) => number, factor?: (h: number) => number) =>
      Array.from({ length: 24 }, (_, h) => hourShare(params, h) * weight(h) * (factor?.(h) ?? 1)).reduce((a, b) => a + b, 0)
    for (const z of hourly) {
      const out = (h: number) => params.outboundShare[h]
      const back = (h: number) => 1 - params.outboundShare[h]
      expect(Math.abs(total(out, (h) => z.hourly!.to[h]) / total(out) - 1)).toBeLessThan(0.01)
      expect(Math.abs(total(back, (h) => z.hourly!.from[h]) / total(back) - 1)).toBeLessThan(0.01)
    }
  })

  it('draws more animated trips to a school zone at the morning bell than at midday', () => {
    const profile = (bell: number) => ({ ...params.poleProfiles, school: Array.from({ length: 24 }, (_, h) => (h === 8 ? bell : 1)) })
    const run = (bell: number) => {
      const p = { ...params, zoneSizeM: 100, poleProfiles: profile(bell) }
      return { p, sim: simulate(input([], { network: typed, params: p })) }
    }
    const spiked = run(40)
    const flat = run(1)
    const schoolAt = response.elements.find((e) => e.id === 501) as { lat: number; lon: number }
    const near = (z: Zone) => Math.hypot(z.center[0] - schoolAt.lon, z.center[1] - schoolAt.lat)
    const zone = spiked.sim.demand.zones.filter((z) => z.hourly).reduce((best, z) => (near(z) < near(best) ? z : best))
    // Share of the animation's draw weight that ends in the school zone: sampleTrips draws its trips from these weights.
    const share = ({ p, sim }: ReturnType<typeof run>, hour: number) => {
      const weights = tripWeights(sim.demand, p, hour, sim.result.calibrationFactors)
      const n = sim.demand.zones.length
      const school = sim.demand.zones.findIndex((z) => z.node === zone.node && z.center[0] === zone.center[0] && z.center[1] === zone.center[1])
      let toSchool = 0
      for (let k = school; k < weights.length; k += n) toSchool += weights[k] - (k > 0 ? weights[k - 1] : 0)
      return toSchool / weights[weights.length - 1]
    }
    expect(share(spiked, 8)).toBeGreaterThan(share(flat, 8))
    expect(share(spiked, 12)).toBeLessThanOrEqual(share(flat, 12))
  })

  it('leaves zones without a school, college, university or hospital at a flat rhythm', () => {
    expect(base.demand.zones.every((z) => z.hourly === null)).toBe(true)
  })

  it('takes the weights from the assumptions', () => {
    const flat = simulate(input([], { network: typed, params: { ...params, zoneSizeM: 100, poleProfiles: { school: Array(24).fill(1), college: Array(24).fill(1), university: Array(24).fill(1), hospital: Array(24).fill(1) } } }))
    expect(flat.demand.zones.filter((z) => z.hourly).every((z) => [...z.hourly!.to, ...z.hourly!.from].every((v) => Math.abs(v - 1) < 1e-9))).toBe(true)
  })
})

describe('profil horaire tout à 0', () => {
  const zero = { ...params, hourlyProfile: Array<number>(24).fill(0) }
  const site: CountSite = { ...probeSite('p'), lat: LAT0 + 3 * STEP, lon: LON0 + 3 * STEP, hourly: { car: Array<number>(24).fill(500) } }
  const sim = simulate(input([], { params: zero, sites: [site], calibrate: true }))
  /** Chemins des nombres NaN, tableaux typés compris. */
  const nans = (value: unknown, path = 'result'): string[] => {
    if (typeof value === 'number') return Number.isNaN(value) ? [path] : []
    if (typeof value !== 'object' || value === null) return []
    const entries = value instanceof Map ? [...value] : Object.entries(value)
    return entries.flatMap(([key, v]) => nans(v, `${path}.${String(key)}`))
  }

  it('ne produit aucun NaN, même avec un recalage sur un comptage', () => {
    expect(sim.result.fits[0].matched).toBe(true)
    expect(nans(sim.result)).toEqual([])
    expect(nans(sim.demand)).toEqual([])
  })

  it('rend des poids nuls et aucun véhicule privé animé, à chaque heure', () => {
    expect(sim.demand.od).toBeFalsy()
    for (let hour = 0; hour < 24; hour++) {
      expect(tripWeights(sim.demand, zero, hour, sim.result.calibrationFactors).every((w) => w === 0), `poids à ${hour} h`).toBe(true)
      expect(sampleTrips(sim, zero, hour, 400).trips.filter((t) => t.mode !== 'bus'), `trajets à ${hour} h`).toEqual([])
    }
  })
})

describe('animation : autobus et modes de l’affectation', () => {
  /** La grille avec une deuxième ligne d'autobus, sur une colonne. */
  const response = gridResponse()
  response.elements.push({ type: 'relation', id: 78, members: [{ type: 'way', ref: 2002, role: '' }], tags: { route: 'bus', ref: '80' } })
  const twoLines = buildNetwork(response, bbox)
  type Sim = ReturnType<typeof simulate>
  type P = typeof params
  const run = (p: P, net = twoLines, extra: Partial<SimulationInput> = {}) => simulate(input([], { network: net, params: p, ...extra }))
  const at = <T,>(values: T[], hour: number, value: T) => values.map((v, h) => (h === hour ? value : v))
  const hourWeight = (p: P, hour: number, weight: number): P => ({ ...p, hourlyProfile: at(p.hourlyProfile, hour, weight) })
  const buses = (sim: Sim, p: P, hour: number) => sampleTrips(sim, p, hour, 400).trips.filter((t) => t.mode === 'bus')
  /** Les segments d'une ligne animée, sans le temps de parcours, qui suit la congestion. */
  const lines = (sim: Sim, p: P, hour: number) => [...new Set(buses(sim, p, hour).map((t) => [...new Set(t.slots.map((s) => s >> 1))].sort((a, b) => a - b).join()))].sort()
  /** Modes animés sans déplacement ni passage dans l'affectation de la même heure. */
  const strays = (sim: Sim, p: P, hour: number) => {
    const modes = sim.result.hours[hour].modes
    const given = { car: modes.car.trips > 0, bike: modes.bike.trips > 0, truck: modes.truck.trips > 0, bus: sim.result.bus[hour].some((v) => v > 0) }
    return [...new Set(sampleTrips(sim, p, hour, 400).trips.map((t) => t.mode))].filter((m) => !given[m])
  }

  it('montre à une heure de poids 0 les autobus de l’affectation, et aucun véhicule privé', () => {
    const p = hourWeight(params, 8, 0)
    const sim = run(p)
    expect(sim.result.bus[8].some((v) => v > 0)).toBe(true)
    expect(lines(sim, p, 8)).toHaveLength(2)
    expect(sampleTrips(sim, p, 8, 400).trips.every((t) => t.mode === 'bus')).toBe(true)
  })

  it('garde les autobus quand aucune paire n’a de poids à une heure de part positive', () => {
    const sim = run(params)
    const none = new Float64Array(sim.demand.outbound.length)
    const empty = { ...sim, demand: { ...sim.demand, outbound: none, inbound: none, external: none, through: none } }
    expect(hourShare(params, 8)).toBeGreaterThan(0)
    expect(tripWeights(empty.demand, params, 8, sim.result.calibrationFactors).every((w) => w === 0)).toBe(true)
    expect(sampleTrips(empty, params, 8, 400).trips).toEqual(buses(sim, params, 8))
    expect(buses(sim, params, 8).length).toBeGreaterThan(0)
  })

  it('n’anime aucun vélo sans déplacement à vélo, même sous 1 déplacement au total', () => {
    const p = { ...hourWeight(params, 8, 1e-4), modeConstants: { ...params.modeConstants, bike: -1000 } }
    const sim = run(p, network)
    const { car, bike } = sim.result.hours[8].modes
    expect(bike.trips).toBe(0)
    expect(car.trips).toBeGreaterThan(0)
    expect(car.trips).toBeLessThan(1)
    const trips = sampleTrips(sim, p, 8, 400).trips
    expect(trips.filter((t) => t.mode === 'bike')).toEqual([])
    expect(trips.some((t) => t.mode === 'car')).toBe(true)
  })

  it('n’anime pas une ligne que l’affectation ne compte pas : rue fermée aux voitures', () => {
    // La ligne ne garde que le milieu de la rangée 3, fermé aux voitures : ses bouts restent joignables par les colonnes.
    const gateway = (node: number) => twoLines.nodes[node].gateway
    const closed = {
      ...twoLines,
      segments: twoLines.segments.map((sg) => (sg.wayId === 1003 && !gateway(sg.from) && !gateway(sg.to) ? { ...sg, wayId: 9999, lanesForward: 0, lanesBackward: 0 } : sg)),
      transitLines: [{ ...twoLines.transitLines[0], wayIds: [9999] }],
    }
    const sim = run(params, closed)
    expect(sim.result.bus[8].every((v) => v === 0)).toBe(true)
    expect(buses(sim, params, 8)).toEqual([])
  })

  const hours = fc.integer({ min: 0, max: 23 })
  /** Le même facteur de recalage à toutes les heures. */
  const recalibrated = (local: number, through: number) => ({ local: Array<number>(24).fill(local), through: Array<number>(24).fill(through) })

  it('n’anime rien de privé quand le recalage retire tous les déplacements', () => {
    const sim = run(params, network, { factors: recalibrated(0, 0) })
    expect(strays(sim, params, 8)).toEqual([])
    expect(sampleTrips(sim, params, 8, 400).trips.every((t) => t.mode === 'bus')).toBe(true)
  })

  it('propriété : un mode n’est animé que si l’affectation lui donne des déplacements ou des passages', async () => {
    await fc.assert(
      fc.property(
        hours,
        fc.oneof(fc.constantFrom(0, 1e-4), fc.double({ min: 0, max: 10, noNaN: true })),
        fc.constantFrom(-1000, -1, 5),
        fc.constantFrom(-1000, 0, 5),
        fc.constantFrom(0, 6),
        fc.constantFrom(0, 1),
        fc.constantFrom(0, 1),
        (hour, weight, bike, car, perHour, local, through) => {
          const p = { ...hourWeight(params, hour, weight), busesPerHour: at(params.busesPerHour, hour, perHour), modeConstants: { ...params.modeConstants, bike, car } }
          expect(strays(run(p, twoLines, { factors: recalibrated(local, through) }), p, hour)).toEqual([])
        },
      ),
      { numRuns: 25, examples: [[8, 1e-4, -1000, 0, 6, 1, 1], [8, 1, -1, 0, 6, 0, 0]] },
    )
  })

  it('propriété : une heure de poids 0 garde les passages d’autobus et les lignes animées', async () => {
    const normal = run(params)
    await fc.assert(
      fc.property(hours, (hour) => {
        const p = hourWeight(params, hour, 0)
        const zeroed = run(p)
        expect(zeroed.result.bus[hour]).toEqual(normal.result.bus[hour])
        expect(lines(zeroed, p, hour)).toEqual(lines(normal, params, hour))
      }),
      { numRuns: 12, examples: [[8]] },
    )
  })

  /** La grille avec trois pistes : deux vers des coins du secteur, depuis le carrefour central et depuis l'ouest, et une reliée à aucune rue. */
  const withPaths = () => {
    const response = gridResponse()
    const path = (id: number, nodes: number[], cells: [number, number][]) =>
      response.elements.push({ type: 'way', id, nodes, geometry: cells.map(([r, c]) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })), tags: { highway: 'cycleway' } })
    path(3000, [404, 9001], [[3, 3], [6.4, 6.4]])
    path(3001, [401, 9002], [[3, 0], [-0.4, -0.4]])
    path(3002, [9003, 9004], [[5.5, 0.5], [5.5, 5.5]])
    return buildNetwork(response, bbox)
  }
  const pathNet = withPaths()
  const streetWays = Array.from({ length: SIZE }, (_, k) => [1000 + k, 2000 + k]).flat()
  const pathWays = [3000, 3001, 3002]
  const onWays = (wayIds: number[]) => ({ ...pathNet, transitLines: [{ ...pathNet.transitLines[0], wayIds }] })
  const streets = fc.shuffledSubarray(streetWays, { minLength: 1, maxLength: 4 })
  const paths = fc.shuffledSubarray(pathWays, { minLength: 1 })

  it('propriété : des pistes ajoutées à une ligne ne changent pas ses autobus animés', async () => {
    await fc.assert(
      fc.property(streets, paths, fc.nat(4), (ways, added, at) => {
        const without = buses(run(params, onWays(ways)), params, 8)
        const withAdded = onWays([...ways.slice(0, at), ...added, ...ways.slice(at)])
        expect(buses(run(params, withAdded), params, 8)).toEqual(without)
      }),
      { numRuns: 15, examples: [[[1003], [3000], 1]] },
    )
    expect(pathNet.segments.filter((sg) => pathWays.includes(sg.wayId) && sg.roadClass === 'cycleway').length).toBeGreaterThanOrEqual(pathWays.length)
    expect(buses(run(params, onWays([1003, 3000])), params, 8).length).toBeGreaterThan(0)
    // About thirty whole simulations: 36 s on a loaded machine.
  }, 60_000)

  it('propriété : un autobus animé ne roule que sur un sens avec une voie d’auto d’un tronçon ouvert', async () => {
    const edit = fc.record({ seg: fc.nat(pathNet.segments.length - 1), kind: fc.constantFrom('close' as const, 'delete' as const, 'forward' as const, 'backward' as const) })
    await fc.assert(
      fc.property(streets, paths, fc.array(edit, { maxLength: 12 }), (ways, added, drawn) => {
        const edits = drawn.map(({ seg, kind }): Edit =>
          kind === 'close' || kind === 'delete' ? { kind, segId: seg } : { kind: 'direction', segId: seg, direction: kind },
        )
        const sim = simulate(input(edits, { network: onWays([...ways, ...added]) }))
        for (const slot of buses(sim, params, 8).flatMap((t) => t.slots)) {
          const sg = sim.net.segments[slot >> 1]
          expect(sg.status).toBe('open')
          expect(slot % 2 ? sg.lanesBackward : sg.lanesForward).toBeGreaterThan(0)
        }
      }),
      { numRuns: 15, examples: [[[1003], [3000], []]] },
    )
  })

  /** Les pistes du scénario sous les trois formes : importées, secondes moitiés d'une coupe et ajoutée. */
  const cycleways = pathNet.segments.filter((sg) => sg.roadClass === 'cycleway')
  const created: Edit[] = cycleways.map((sg, k): Edit => {
    const [a, b] = [sg.coords[0], sg.coords[sg.coords.length - 1]]
    return { kind: 'node', ref: CREATED_REF + 2 * k, lon: (a[0] + b[0]) / 2, lat: (a[1] + b[1]) / 2, onSeg: sg.id }
  })
  const addedRef = CREATED_REF + 2 * cycleways.length
  created.push({ kind: 'add', segId: addedRef, from: cycleways[0].from, to: cycleways[cycleways.length - 1].to, via: [], roadClass: 'cycleway', lanes: 2, speedKmh: 20 })
  const cyclewayRefs = [...cycleways.map((sg) => sg.id), ...cycleways.map((_, k) => CREATED_REF + 2 * k + 1), addedRef]
  const onPath = fc.record({
    kind: fc.constant('direction' as const),
    segId: fc.constantFrom(...cyclewayRefs),
    direction: fc.constantFrom('both' as const, 'forward' as const, 'backward' as const),
  })

  it('propriété : « sens » sur une piste ne change ni le réseau, ni les autobus, ni le graphe des vélos', async () => {
    const closing = fc.record({ kind: fc.constantFrom('close' as const, 'delete' as const), segId: fc.nat(pathNet.segments.length - 1) })
    await fc.assert(
      fc.property(streets, paths, fc.array(closing, { maxLength: 4 }), fc.array(onPath, { minLength: 1, maxLength: 8 }), (ways, added, closed, directions) => {
        const network = onWays([...ways, ...added])
        const before = simulate(input([...created, ...closed], { network }))
        const after = simulate(input([...created, ...closed, ...directions], { network }))
        expect(after.net).toEqual(before.net)
        expect(busSegments(after.net)).toEqual(busSegments(before.net))
        expect(busLines(after.net)).toEqual(busLines(before.net))
        expect(buses(after, params, 8)).toEqual(buses(before, params, 8))
        const bikeSlots = new Set(buildGraph(after.net, 'bike').slot)
        expect(bikeSlots).toEqual(new Set(buildGraph(before.net, 'bike').slot))
        for (const sg of after.net.segments.filter((s) => s.roadClass === 'cycleway' && s.status === 'open')) {
          expect([bikeSlots.has(sg.id * 2), bikeSlots.has(sg.id * 2 + 1)]).toEqual([true, true])
        }
      }),
      { numRuns: 6, examples: [[[1003], [3000], [], [{ kind: 'direction', segId: cycleways[0].id, direction: 'both' }]]] },
    )
  })

  it('propriété : un tronçon fermé aux autos par sa classe n’a aucune voie d’auto ni de virage, quelles que soient les modifications', async () => {
    const tags = fc.record(
      {
        lanes: fc.constantFrom('1', '2', '4'),
        oneway: fc.constantFrom('yes', 'no', '-1'),
        'turn:lanes': fc.constantFrom('left|through', 'right'),
        'lanes:forward': fc.constantFrom('1', '3'),
        busway: fc.constantFrom('lane', 'opposite_lane'),
      },
      { requiredKeys: [] },
    )
    const refs = fc.constantFrom(...cyclewayRefs, ...streetWays.keys())
    const change: fc.Arbitrary<Edit> = fc.oneof(
      onPath,
      fc.record({ kind: fc.constant('direction' as const), segId: refs, direction: fc.constantFrom('both' as const, 'forward' as const, 'backward' as const) }),
      fc.record({ kind: fc.constant('lanes' as const), segId: refs, lanes: fc.integer({ min: 1, max: 4 }) }),
      fc.record({ kind: fc.constant('turnLanes' as const), segId: refs, forward: fc.boolean(), left: fc.nat(2), through: fc.nat(2), right: fc.nat(2) }),
      fc.record({ kind: fc.constant('bike' as const), segId: refs, bike: fc.constantFrom('none' as const, 'lane' as const, 'track' as const) }),
      fc.record({ kind: fc.constantFrom('close' as const, 'delete' as const), segId: refs }),
    )
    await fc.assert(
      fc.property(tags, fc.constantFrom('importée', 'coupée', 'ajoutée'), fc.array(change, { maxLength: 16 }), (drawn, form, changes) => {
        const response = gridResponse()
        response.elements.push({ type: 'way', id: 3000, nodes: [404, 9001], geometry: [{ lat: LAT0 + 3 * STEP, lon: LON0 + 3 * STEP }, { lat: LAT0 + 6.4 * STEP, lon: LON0 + 6.4 * STEP }], tags: { ...drawn, highway: 'cycleway' } })
        const imported = buildNetwork(response, bbox)
        const path = imported.segments.find((sg) => sg.wayId === 3000)!
        const made: Edit[] = [
          { kind: 'node', ref: CREATED_REF, lon: LON0 + 4.7 * STEP, lat: LAT0 + 4.7 * STEP, onSeg: path.id },
          { kind: 'add', segId: CREATED_REF + 2, from: path.from, to: path.to, via: [], roadClass: 'cycleway', lanes: 2, speedKmh: 20 },
        ]
        const own = { importée: path.id, coupée: CREATED_REF + 1, ajoutée: CREATED_REF + 2 }[form]
        const net = applyEdits(imported, [...made, { kind: 'direction', segId: own, direction: 'both' }, ...changes])
        for (const sg of net.segments.filter((s) => !ROAD_CLASSES[s.roadClass].cars)) {
          expect([sg.lanesForward, sg.lanesBackward, sg.turnLanesForward, sg.turnLanesBackward]).toEqual([0, 0, undefined, undefined])
        }
      }),
      { numRuns: 100 },
    )
  })

  it('montre un autobus sur les rues d’une ligne dont la piste reçoit « sens : double »', () => {
    const way = (id: number, nodes: number[], points: [number, number][], highway: string) =>
      ({ type: 'way' as const, id, nodes, geometry: points.map(([lon, lat]) => ({ lon, lat })), tags: { highway } })
    const net = buildNetwork(
      {
        elements: [
          way(1, [1, 2], [[-73.6, 45.5], [-73.598, 45.5]], 'residential'),
          way(2, [2, 3], [[-73.598, 45.5], [-73.596, 45.5]], 'residential'),
          way(3, [3, 4], [[-73.596, 45.5], [-73.596, 45.51]], 'cycleway'),
          { type: 'relation', id: 4, members: [1, 2, 3].map((ref) => ({ type: 'way' as const, ref, role: '' })), tags: { route: 'bus', ref: '1' } },
        ],
      },
      [-73.601, 45.499, -73.595, 45.511],
    )
    const path = net.segments.find((sg) => sg.wayId === 3)!
    const sim = simulate(input([{ kind: 'direction', segId: path.id, direction: 'both' }], { network: net, params: DEFAULT_DEMAND }))
    expect(busSegments(sim.net).flat()).not.toContain(path.id)
    expect(buses(sim, DEFAULT_DEMAND, 8).length).toBeGreaterThan(0)
  })

  /** Deux rangées de trois points, trop loin l'une de l'autre pour se toucher autrement que par une voie tirée entre elles. */
  const dots: [number, number][] = [45.5, 45.51].flatMap((lat) => [-73.6, -73.598, -73.596].map((lon): [number, number] => [lon, lat]))
  type Way = { from: number; to: number; highway: 'residential' | 'cycleway'; oneway: boolean; onLine: boolean }
  const way = (from: number, to: number, more: Partial<Way> = {}): Way => ({ from, to, highway: 'residential', oneway: false, onLine: true, ...more })
  const drawnWay = fc
    .record({
      from: fc.nat(dots.length - 1),
      step: fc.integer({ min: 1, max: dots.length - 1 }),
      highway: fc.constantFrom('residential' as const, 'residential' as const, 'residential' as const, 'cycleway' as const),
      oneway: fc.boolean(),
      onLine: fc.constantFrom(true, true, false),
    })
    .map(({ from, step, ...rest }) => way(from, (from + step) % dots.length, rest))
  const drawnNet = (ways: Way[]) =>
    buildNetwork(
      {
        elements: [
          ...ways.map((w, i) => ({
            type: 'way' as const,
            id: 100 + i,
            nodes: [w.from + 1, w.to + 1],
            geometry: [w.from, w.to].map((d) => ({ lon: dots[d][0], lat: dots[d][1] })),
            tags: { highway: w.highway, ...(w.oneway ? { oneway: 'yes' } : {}) },
          })),
          { type: 'relation' as const, id: 1, members: ways.flatMap((w, i) => (w.onLine ? [{ type: 'way' as const, ref: 100 + i, role: '' }] : [])), tags: { route: 'bus' } },
        ],
      },
      [-73.601, 45.499, -73.595, 45.511],
    )

  it('propriété : une ligne que l’affectation compte a de 1 à 12 trajets d’un seul tenant sur des sens d’auto, une autre n’en a aucun', async () => {
    await fc.assert(
      fc.property(fc.array(drawnWay, { minLength: 1, maxLength: 7 }), fc.constantFrom(0, 1, 6, 1000), fc.option(fc.nat(127)), fc.boolean(), (ways, perHour, second, osm) => {
        // Sans ligne ou sans rue pour les autos, il n'y a rien à simuler.
        fc.pre(ways.some((w) => w.onLine) && ways.some((w) => w.highway === 'residential'))
        const p = { ...params, busesPerHour: at(params.busesPerHour, 8, perHour) }
        const drawn = drawnNet(ways)
        // `second` : les deux lignes deviennent deux relations d'un horaire ou, avec `osm`, d'une ligne sans horaire, la deuxième sur les voies que ses bits retiennent.
        const gtfs = { routeId: 'R', passagesByHour: Array<number>(24).fill(perHour), minPerKm: null, stops: [] }
        const shared = osm ? { network: 'STM', ref: '24' } : { gtfs }
        const net =
          second === null
            ? drawn
            : { ...drawn, transitLines: drawn.transitLines.flatMap((l) => [{ ...l, ...shared }, { ...l, id: l.id + 1, wayIds: l.wayIds.filter((_, i) => second & (1 << i)), ...shared }]) }
        const sim = run(p, net)
        const trips = buses(sim, p, 8)
        const counted = sim.result.bus[8].some((v) => v > 0)
        expect(trips.length > 0).toBe(counted)
        expect(trips.length).toBeLessThanOrEqual(12)
        for (const { slots, seconds } of trips) {
          expect(slots.length).toBeGreaterThan(0)
          expect(seconds).toHaveLength(slots.length)
          expect(seconds.every((s) => s > 0)).toBe(true)
          const ends = slots.map((slot) => {
            const sg = sim.net.segments[slot >> 1]
            expect(sg.status).toBe('open')
            expect(ROAD_CLASSES[sg.roadClass].cars).toBe(true)
            expect(slot % 2 ? sg.lanesBackward : sg.lanesForward).toBeGreaterThan(0)
            return slot % 2 ? [sg.to, sg.from] : [sg.from, sg.to]
          })
          for (let k = 1; k < ends.length; k++) expect(ends[k][0]).toBe(ends[k - 1][1])
        }
      }),
      {
        numRuns: 300,
        // Rues non reliées, sens uniques face à face, sens uniques qui partent du même nœud.
        examples: [
          [[way(0, 1), way(3, 4)], 6, null, false],
          [[way(0, 1, { oneway: true }), way(2, 1, { oneway: true })], 6, null, false],
          [[way(1, 0, { oneway: true }), way(1, 2, { oneway: true })], 6, null, false],
          [[way(0, 1), way(3, 4)], 1000, null, false],
          [[way(0, 1), way(3, 4)], 1000, 2, false],
          [[way(0, 1), way(3, 4)], 1000, 2, true],
        ],
      },
    )
  })

  /** Une ligne par voie de la grille, pour que l'affectation compte des autobus sur chacune de ces rues. */
  const wayIds = [1001, 1003, 1005, 2002, 2004]
  const served = run(params, { ...network, transitLines: wayIds.map((w) => ({ ...network.transitLines[0], id: w, wayIds: [w] })) })
  type Line = Network['transitLines'][number]
  const timetable = (routeId: string, perHour: number, shortName?: string) => ({ routeId, shortName, passagesByHour: Array<number>(24).fill(perHour), minPerKm: null, stops: [] })
  const line = (ways: number[], gtfs?: Line['gtfs'], id = 1): Line => ({ id, ref: '', name: '', wayIds: ways, gtfs })
  /** Les autobus montrés pour ces lignes, sur les mêmes temps de parcours d'un appel à l'autre. */
  const shown = (transitLines: Line[]) => buses({ ...served, net: { ...served.net, transitLines } }, params, 8)
  const drawnTrips = (trips: ReturnType<typeof shown>) => trips.map((t) => t.slots.join()).sort()
  const someWays = fc.shuffledSubarray(wayIds, { minLength: 1 })
  const frequency = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 200 }))

  it('propriété : une deuxième relation identique au même horaire ne change pas le nombre d’autobus montrés', async () => {
    await fc.assert(
      fc.property(someWays, frequency, (ways, perHour) => {
        const gtfs = timetable('R', perHour, '24')
        expect(shown([line(ways, gtfs), line([...ways].reverse(), gtfs, 2)])).toHaveLength(shown([line(ways, gtfs)]).length)
      }),
      { examples: [[[1003], 30], [[1001, 1005], 78]] },
    )
  })

  it('propriété : l’ordre des rues d’une ligne ne change pas ses trajets', async () => {
    const reordered = someWays.chain((ways) => fc.tuple(fc.constant(ways), fc.shuffledSubarray(ways, { minLength: ways.length })))
    await fc.assert(
      fc.property(reordered, frequency, ([ways, other], perHour) => {
        const gtfs = timetable('R', perHour, '24')
        expect(shown([line(other, gtfs)])).toEqual(shown([line(ways, gtfs)]))
      }),
      { examples: [[[[1001, 1005], [1005, 1001]], 78]] },
    )
  })

  it('propriété : des jumelles sur les mêmes rues montrent les autobus d’une ligne à leur moyenne, de 1 à 12, aucun si elle est nulle', async () => {
    await fc.assert(
      fc.property(someWays, frequency, frequency, (ways, a, b) => {
        const twins = shown([line(ways, timetable('A', a, '24')), line(ways, timetable('B', b, '24'), 2)])
        expect(drawnTrips(twins)).toEqual(drawnTrips(shown([line(ways, timetable('M', (a + b) / 2, '24'))])))
        if (a + b === 0) expect(twins).toHaveLength(0)
        else {
          expect(twins.length).toBeGreaterThanOrEqual(1)
          expect(twins.length).toBeLessThanOrEqual(12)
        }
      }),
      { examples: [[[1003], 40, 0], [[1003], 1, 1]] },
    )
  })

  it('propriété : 34E et 34O d’un même réseau montrent les autobus de jumelles, ceux de deux réseaux leur somme', async () => {
    const lettered = (ways: number[], ref: string, network: string, perHour: number, id: number): Line => ({ ...line(ways, timetable(ref, perHour, ref), id), ref, network })
    await fc.assert(
      fc.property(someWays, frequency, frequency, (ways, a, b) => {
        const paired = shown([lettered(ways, '34E', 'STM', a, 1), lettered(ways, '34O', 'STM', b, 2)])
        expect(drawnTrips(paired)).toEqual(drawnTrips(shown([line(ways, timetable('34E', a, '24')), line(ways, timetable('34O', b, '24'), 2)])))
        const apart = [lettered(ways, '34E', 'STM', a, 1), lettered(ways, '34O', 'RTL', b, 2)]
        expect(shown(apart)).toEqual([...shown([apart[0]]), ...shown([apart[1]])])
      }),
      { examples: [[[1003], 40, 60]] },
    )
  })

  it('propriété : deux horaires préchargés de sociétés différentes montrent leurs autobus à la somme, ceux d’une société à la moyenne', async () => {
    const preloaded = (ways: number[], agency: string, perHour: number, id: number): Line => ({ ...line(ways, timetable(`${agency}:44`, perHour, '44'), id), ref: '44' })
    await fc.assert(
      fc.property(someWays, frequency, frequency, (ways, a, b) => {
        const apart = [preloaded(ways, 'stm', a, 1), preloaded(ways, 'rtl', b, 2)]
        expect(shown(apart)).toEqual([...shown([apart[0]]), ...shown([apart[1]])])
        const twins = shown([preloaded(ways, 'stm', a, 1), { ...preloaded(ways, 'stm', b, 2), gtfs: timetable('stm:45', b, '44') }])
        expect(drawnTrips(twins)).toEqual(drawnTrips(shown([line(ways, timetable('M', (a + b) / 2, '44'))])))
      }),
      { examples: [[[1003], 40, 60]] },
    )
  })

  it('montre pour des jumelles sans rue commune les mêmes trajets que chacune seule', () => {
    const a = line([1001], timetable('A', 20, '24'))
    const b = line([1005], timetable('B', 8, '24'), 2)
    expect(drawnTrips(shown([a, b]))).toEqual([...drawnTrips(shown([a])), ...drawnTrips(shown([b]))].sort())
  })

  it('montre pour des jumelles qui partagent une partie de leurs rues entre une ligne à la moyenne et leur somme', () => {
    const a = line([1001, 1003], timetable('A', 100, '24'))
    const b = line([1003, 1005], timetable('B', 100, '24'), 2)
    const together = shown([a, b]).length
    expect(together).toBeGreaterThan(shown([a]).length)
    expect(together).toBeLessThan(shown([a]).length + shown([b]).length)
  })

  it('garde les trajets des lignes sans horaire et des lignes de numéros différents', () => {
    const pairs = [
      [line([1003]), line([1003], undefined, 2)],
      [line([1003], timetable('A', 20, '24')), line([1003], timetable('B', 8, '80'), 2)],
      [line([1003], timetable('A', 20)), line([1003], timetable('B', 8), 2)],
    ]
    for (const [a, b] of pairs) {
      expect(shown([a]).length).toBeGreaterThan(0)
      expect(shown([a, b])).toEqual([...shown([a]), ...shown([b])])
    }
  })

  it('parcourt les rues de deux relations d’un horaire sur des sens uniques opposés, sans doubler les autobus', () => {
    const one = { oneway: true }
    const off = { onLine: false }
    const drawn = drawnNet([way(0, 1, one), way(1, 2, one), way(5, 4, one), way(4, 3, one), way(2, 5, off), way(3, 0, off)])
    const gtfs = timetable('R', 120, '24')
    const trips = (relations: number[][]) => {
      const net = { ...drawn, transitLines: relations.map((ways, i) => line(ways, gtfs, i + 1)) }
      const sim = run(params, net)
      return { sim, trips: buses(sim, params, 8) }
    }
    const both = trips([[100, 101], [102, 103]])
    const ridden = new Set(both.trips.flatMap((t) => t.slots.map((slot) => both.sim.net.segments[slot >> 1].wayId)))
    expect([100, 101, 102, 103].filter((id) => !ridden.has(id))).toEqual([])
    expect(both.trips.length).toBeLessThan(2 * trips([[100, 101]]).trips.length)
  })

  it('propriété : l’ordre des lignes du réseau ne change pas les autobus montrés', async () => {
    // Un horaire a les mêmes passages et le même numéro sur toutes ses relations, comme à l'import.
    const horaires = [timetable('A', 40, '24'), timetable('B', 7, '24'), timetable('C', 0, '24'), timetable('D', 15, '80'), undefined]
    const anyLine = fc.record({ ways: someWays, gtfs: fc.constantFrom(...horaires) })
    const orders = fc.array(anyLine, { minLength: 2, maxLength: 5 }).chain((drawn) => {
      const lines = drawn.map((l, i) => line(l.ways, l.gtfs, i + 1))
      return fc.tuple(fc.constant(lines), fc.shuffledSubarray(lines, { minLength: lines.length }))
    })
    await fc.assert(
      fc.property(orders, ([lines, shuffled]) => {
        expect(shown(shuffled)).toHaveLength(shown(lines).length)
      }),
    )
  })
})

describe('animation : transit passerelle à passerelle et facteurs de recalage', () => {
  const n = base.demand.zones.length
  const transit = [...base.demand.through.keys()].filter((k) => base.demand.through[k] > 0)
  const recalibrated = (local: number, through: number) => ({ local: Array<number>(24).fill(local), through: Array<number>(24).fill(through) })
  const pairWeights = (p: typeof params, hour: number, local: number, through: number) => {
    const cumulative = tripWeights(base.demand, p, hour, recalibrated(local, through))
    return Array.from(cumulative, (v, k) => v - (k > 0 ? cumulative[k - 1] : 0))
  }
  /** Les parts de l'affectation d'une paire, écrites à part du moteur : transit d'un côté, résidents et externes de l'autre. */
  const assigned = (p: typeof params, hour: number, local: number, through: number, k: number, demand = base.demand) => {
    const share = hourShare(p, hour)
    const out = p.outboundShare[hour]
    const { zones, outbound, inbound, external, od } = demand
    const to = activityAtHour(zones[k % n], hour)
    const from = activityAtHour(zones[Math.floor(k / n)], hour, 'from')
    return {
      other: od?.covered[k]
        ? local * (od.person[hour][k] / 2 + od.external[hour][k])
        : local * share * (out * outbound[k] * to + (1 - out) * inbound[k] * from + external[k]),
      transit: through * share * demand.through[k],
    }
  }
  /** 0, ou un facteur dans les bornes du recalage. */
  const factor = fc.oneof(fc.constant(0), fc.double({ min: 0.1, max: 10, noNaN: true }))
  const hours = fc.integer({ min: 0, max: 23 })
  /** La grille avec un poids tiré pour l'heure : 0, ou une valeur ordinaire. */
  const profile = fc.oneof(fc.constant(0), fc.double({ min: 0.01, max: 100, noNaN: true }))
  const withWeight = (hour: number, weight: number) => ({ ...params, hourlyProfile: params.hourlyProfile.map((v, h) => (h === hour ? weight : v)) })

  it('donne aux paires de transit les véhicules que l’affectation leur donne', () => {
    expect(transit.length).toBeGreaterThan(0)
    const weights = pairWeights(params, 8, 1, 1)
    const drawn = transit.reduce((sum, k) => sum + weights[k], 0)
    // Sans résidents ni externes, toutes les voitures de l'affectation sont du transit.
    const only = simulate(input([], { factors: recalibrated(0, 1) })).result.hours[8]
    expect(only.unservedTrips).toBe(0)
    expect(drawn).toBeCloseTo(only.modes.car.trips / CAR_OCCUPANCY, 6)
    expect(Math.round(drawn)).toBe(1937)
  })

  it('propriété : chaque paire pèse ses résidents et externes au facteur local, plus son transit au facteur de transit', async () => {
    await fc.assert(
      fc.property(hours, profile, factor, factor, (hour, weight, local, through) => {
        const p = withWeight(hour, weight)
        const weights = pairWeights(p, hour, local, through)
        const slack = 1e-9 * (1 + weights.reduce((a, b) => a + b, 0))
        weights.forEach((w, k) => {
          const a = assigned(p, hour, local, through, k)
          if (Math.abs(w - a.other - a.transit) > slack) expect.fail(`paire ${k} : ${w} au lieu de ${a.other} + ${a.transit}`)
        })
      }),
      { examples: [[8, 100, 1, 1], [8, 100, 0, 1], [8, 100, 1, 0], [8, 100, 1, 2]] },
    )
  })

  it('propriété : une paire qui a des véhicules dans l’affectation a un poids positif, et à une heure de part 0 tous les poids sont nuls', async () => {
    await fc.assert(
      fc.property(hours, profile, factor, factor, (hour, weight, local, through) => {
        const p = withWeight(hour, weight)
        const weights = pairWeights(p, hour, local, through)
        if (hourShare(p, hour) === 0) expect(weights.every((w) => w === 0)).toBe(true)
        weights.forEach((w, k) => {
          const a = assigned(p, hour, local, through, k)
          if (a.other + a.transit > 0 && !(w > 0)) expect.fail(`paire ${k} : ${a.other} + ${a.transit} véhicules, poids ${w}`)
        })
      }),
      { examples: [[8, 100, 0, 1], [8, 0, 1, 1]] },
    )
  })

  /** Le contour d'une bande de pâtés de maisons, entre les rangées `south` et `north`. */
  const band = (south: number, north: number): [number, number][] =>
    ([[south, 0], [south, SIZE - 1], [north, SIZE - 1], [north, 0], [south, 0]] as const).map(([r, c]) => [LON0 + c * STEP, LAT0 + r * STEP])
  /** Une matrice des logements du nord vers les commerces du sud, à chaque heure : ses paires ne suivent pas la part de l'heure. */
  const od = clipOdMatrix(
    {
      source: 'x',
      year: 2023,
      importedAt: 'x',
      zones: [{ id: 'H', ring: band(4, 6) }, { id: 'R', ring: band(1, 2) }],
      rows: Array.from({ length: 24 }, (_, hour) => ({ origin: 'H', destination: 'R', hour, purpose: 'travail', mode: 'carDriver' as const, trips: 100 })),
    },
    [bbox],
  )
  const covered = simulate(input([], { od })).demand
  /** 0, un poids ordinaire, ou un poids minuscule. */
  const anyWeight = fc.oneof(profile, fc.integer({ min: -300, max: -3 }).map((e) => 10 ** e))
  const cumulativeOf = (demand: typeof covered, p: typeof params, hour: number, local: number, through: number) =>
    tripWeights(demand, p, hour, recalibrated(local, through))
  /** Chaque paire : ses véhicules dans l'affectation, et ce que le cumul lui ajoute. */
  const pairs = (demand: typeof covered, p: typeof params, hour: number, local: number, through: number) => {
    const cumulative = cumulativeOf(demand, p, hour, local, through)
    return Array.from(cumulative, (v, k) => {
      const a = assigned(p, hour, local, through, k, demand)
      return { k, vehicles: a.other + a.transit, weight: v - (k > 0 ? cumulative[k - 1] : 0), total: cumulative[cumulative.length - 1] }
    })
  }
  const drawCase = [fc.boolean(), hours, anyWeight, factor, factor] as const
  const tiny: [boolean, number, number, number, number][] = [[true, 8, 1e-20, 1, 1], [false, 8, 1e-20, 1, 1], [true, 8, 6, 1, 1]]

  it('précision : sous Number.EPSILON × total, le cumul peut effacer une paire qui a des véhicules', () => {
    const lost = pairs(covered, withWeight(8, 1e-20), 8, 1, 1).filter((x) => x.vehicles > 0 && x.weight === 0)
    expect(lost.length).toBeGreaterThan(0)
    for (const x of lost) expect(x.vehicles).toBeLessThan(Number.EPSILON * x.total)
  })

  it('propriété de précision : une paire d’au moins 4 × Number.EPSILON × total a un poids positif', async () => {
    await fc.assert(
      fc.property(...drawCase, (matrix, hour, weight, local, through) => {
        for (const x of pairs(matrix ? covered : base.demand, withWeight(hour, weight), hour, local, through)) {
          if (x.vehicles > 0 && x.vehicles >= 4 * Number.EPSILON * x.total && !(x.weight > 0)) expect.fail(`paire ${x.k} : ${x.vehicles} véhicules sur ${x.total}, poids ${x.weight}`)
        }
      }),
      { examples: tiny },
    )
  })

  it('propriété de précision : une paire sans véhicule a un poids exactement nul', async () => {
    await fc.assert(
      fc.property(...drawCase, (matrix, hour, weight, local, through) => {
        for (const x of pairs(matrix ? covered : base.demand, withWeight(hour, weight), hour, local, through)) {
          if (x.vehicles === 0 && x.weight !== 0) expect.fail(`paire ${x.k} : aucun véhicule, poids ${x.weight}`)
        }
      }),
      { examples: [...tiny, [true, 8, 1e-20, 0, 1], [true, 8, 0, 1, 1]] },
    )
  })

  it('propriété de précision : les cumuls sont finis et ne décroissent jamais', async () => {
    await fc.assert(
      fc.property(...drawCase, (matrix, hour, weight, local, through) => {
        let previous = 0
        for (const total of cumulativeOf(matrix ? covered : base.demand, withWeight(hour, weight), hour, local, through)) {
          if (!Number.isFinite(total) || total < previous) expect.fail(`${total} après ${previous}`)
          previous = total
        }
      }),
      { examples: tiny },
    )
  })

  it('propriété : sans déplacements locaux, le tirage n’anime que des trajets de passerelle à passerelle, à toute heure', async () => {
    const through = fc.double({ min: 0.1, max: 10, noNaN: true })
    await fc.assert(
      fc.property(fc.boolean(), hours, anyWeight, through, (matrix, hour, weight, factorThrough) => {
        const p = withWeight(hour, weight)
        const sim = simulate(input([], { params: p, od: matrix ? od : undefined, factors: recalibrated(0, factorThrough) }))
        const trips = sampleTrips(sim, p, hour, 400).trips.filter((t) => t.mode !== 'bus')
        expect(trips.length > 0).toBe(weight > 0)
        const end = (slot: number, last: boolean) => {
          const segment = sim.net.segments[slot >> 1]
          return sim.net.nodes[(slot & 1) === (last ? 0 : 1) ? segment.to : segment.from]
        }
        for (const t of trips) {
          expect(end(t.slots[0], false).gateway).toBeTruthy()
          expect(end(t.slots[t.slots.length - 1], true).gateway).toBeTruthy()
        }
      }),
      { numRuns: 25, examples: [[false, 8, params.hourlyProfile[8], 1], [true, 8, 1e-20, 1], [true, 8, 0, 1]] },
    )
  })
})

describe('OSM import', () => {
  it('cuts streets at the sector edge and marks gateways there', () => {
    // Each of the 2 * SIZE streets runs half a block past its last intersection to the edge, where it gets a gateway.
    expect(network.nodes).toHaveLength(SIZE * SIZE + 4 * SIZE)
    expect(network.segments).toHaveLength(2 * SIZE * (SIZE - 1) + 4 * SIZE)
    const gateways = network.nodes.filter((n) => n.gateway)
    expect(gateways).toHaveLength(4 * SIZE)
    const [w, s, e, n] = bbox
    expect(gateways.every((g) => Math.min(Math.abs(g.lon - w), Math.abs(g.lon - e), Math.abs(g.lat - s), Math.abs(g.lat - n)) < 1e-12)).toBe(true)
  })

  it('keeps buildings by kind with floor area, the bus line and the signal', () => {
    expect(network.buildings.filter((b) => b.kind === 'residential')).toHaveLength(12)
    expect(network.buildings.filter((b) => b.kind === 'commercial')).toHaveLength(6)
    expect(network.buildings[0].floorM2).toBeGreaterThan(3000)
    expect(network.transitLines).toHaveLength(1)
    expect(network.signals.map((s) => s.node)).toEqual([network.nodes.findIndex((n) => Math.abs(n.lat - (LAT0 + 3 * STEP)) < 1e-9 && Math.abs(n.lon - (LON0 + 3 * STEP)) < 1e-9)])
  })

  it('reads posted speeds in km/h, mph and Quebec zone codes', () => {
    expect(parseMaxspeed('70')).toBe(70)
    expect(parseMaxspeed('30 mph')).toBe(48)
    expect(parseMaxspeed('CA:QC:urban')).toBe(50)
    expect(parseMaxspeed('signals')).toBeNull()
  })
})

describe('signals from the city list', () => {
  const at = (r: number, c: number, dLat = 0): [number, number] => [LON0 + c * STEP, LAT0 + r * STEP + dLat]
  const city = (points: [number, number][]) => buildNetwork(gridResponse(), bbox, points)
  const nodeAt = (net: typeof network, r: number, c: number) => net.nodes.findIndex((n) => Math.abs(n.lat - (LAT0 + r * STEP)) < 1e-9 && Math.abs(n.lon - (LON0 + c * STEP)) < 1e-9)

  it('adds a signal OSM does not have, with its origin', () => {
    const net = city([at(2, 2)])
    expect(net.signals).toHaveLength(2)
    expect(net.signals.find((s) => s.node === nodeAt(net, 2, 2))?.source).toBe('montreal')
    expect(net.signals.find((s) => s.node === nodeAt(net, 3, 3))?.source).toBe('osm')
  })

  it('creates nothing when the intersection already has an OSM signal, even 10 m off', () => {
    const net = city([at(3, 3), at(3, 3, 0.00009)])
    expect(net.signals).toHaveLength(1)
    expect(net.signals[0].source).toBe('osm')
  })

  it('creates nothing next to a dual carriageway junction that OSM already equips', () => {
    // Intersection B sits 23 m east of the signalised centre A; the city point is nearer B (9 m) than A (14 m).
    const response = gridResponse()
    const row = response.elements.find((e): e is Extract<typeof e, { type: 'way' }> => e.type === 'way' && e.id === 1003)!
    const bLon = LON0 + 3 * STEP + 0.0003
    const bLat = LAT0 + 3 * STEP
    row.nodes.splice(5, 0, 9001)
    row.geometry?.splice(5, 0, { lat: bLat, lon: bLon })
    response.elements.push({ type: 'way', id: 3000, nodes: [9001, 9002], geometry: [{ lat: bLat, lon: bLon }, { lat: bLat + STEP / 2, lon: bLon }], tags: { highway: 'residential', name: 'Voie de service' } })
    const net = buildNetwork(response, bbox, [[LON0 + 3 * STEP + 0.00018, bLat]])
    expect(net.nodes.some((n) => Math.abs(n.lon - bLon) < 1e-9 && Math.abs(n.lat - bLat) < 1e-9)).toBe(true)
    expect(net.signals).toHaveLength(1)
    expect(net.signals[0].source).toBe('osm')
  })

  it('leaves out temporary signals of the city list', () => {
    const json = { result: { records: [{ Longitude: '-73.6', Latitude: '45.5', PERMANENT_OU_TEMPORAIRE: 'Temporaire' }, { Longitude: '-73.61', Latitude: '45.5', PERMANENT_OU_TEMPORAIRE: 'Permanent' }] } }
    expect(parseMontrealSignals(json, [-73.7, 45.4, -73.5, 45.6])).toEqual([[-73.61, 45.5]])
  })

  it('counts an intersection once when the list repeats it', () => {
    expect(city([at(2, 2), at(2, 2, 0.00005)]).signals).toHaveLength(2)
  })

  it('ignores a point farther than 30 m from any intersection', () => {
    expect(city([at(2, 2, STEP / 2)]).signals).toHaveLength(1)
  })

  it('keeps the same network without the list', () => {
    expect(buildNetwork(gridResponse(), bbox).signals).toEqual(network.signals)
  })

  it('reads the city records inside a box and rejects another format', () => {
    const json = { result: { records: [{ Longitude: '-73.6', Latitude: '45.5' }, { Longitude: '-70', Latitude: '45.5' }, { Longitude: '', Latitude: '' }] } }
    expect(parseMontrealSignals(json, [-73.7, 45.4, -73.5, 45.6])).toEqual([[-73.6, 45.5]])
    expect(() => parseMontrealSignals({ nope: 1 }, bbox)).toThrow()
    expect(MONTREAL_SIGNALS_URL).toContain('datastore_search')
  })

  it('asks the city only for sectors that touch Montréal', () => {
    expect(touchesMontreal(bbox)).toBe(true)
    expect(touchesMontreal([-71.3, 46.8, -71.29, 46.81])).toBe(false)
  })

  it('keeps the origin when a user edit changes the timing, and marks a new signal as manual', () => {
    const net = city([at(2, 2)])
    const a = nodeAt(net, 2, 2)
    const b = nodeAt(net, 4, 4)
    const edited = applyEdits(net, [
      { kind: 'signal', node: a, cycleS: 90, mainGreenShare: 0.6 },
      { kind: 'signal', node: b, cycleS: 90, mainGreenShare: 0.6 },
    ])
    expect(edited.signals.find((s) => s.node === a)?.source).toBe('montreal')
    expect(edited.signals.find((s) => s.node === b)?.source).toBe('manual')
  })
})

describe('day simulation', () => {
  it('serves every trip and splits them across the three modes', () => {
    const peak = base.result.hours[8]
    expect(peak.unservedTrips).toBe(0)
    for (const m of ['car', 'bike', 'transit'] as Mode[]) expect(peak.modes[m].trips).toBeGreaterThan(0)
    expect(base.result.hours[8].modes.car.vehKm).toBeGreaterThan(base.result.hours[3].modes.car.vehKm * 5)
  })

  it('runs buses only on the streets of their line', () => {
    const line = new Set(segmentOf('Rangée 3').map((s) => s.id))
    base.result.bus[8].forEach((v, slot) => expect(v > 0).toBe(line.has(slot >> 1)))
  })

  it('waits for each line at its own frequency, and keeps the default for a line without a timetable', () => {
    const timetable = (perHour: number) => ({ routeId: 'R24', passagesByHour: new Array(24).fill(perHour), minPerKm: null, stops: [] })
    const withLine = (perHour: number | null) =>
      simulate(input([], { network: { ...network, transitLines: network.transitLines.map((l) => ({ ...l, gtfs: perHour === null ? undefined : timetable(perHour) })) } }))
    const frequent = withLine(30).result
    const rare = withLine(3).result
    expect(frequent.hours[8].modes.transit.avgMinutes).toBeLessThan(rare.hours[8].modes.transit.avgMinutes)
    expect(frequent.hours[8].modes.transit.trips).toBeGreaterThan(rare.hours[8].modes.transit.trips)
    expect(daily(frequent.bus, segmentOf('Rangée 3').map((sg) => sg.id))).toBeGreaterThan(daily(rare.bus, segmentOf('Rangée 3').map((sg) => sg.id)))
    expect(withLine(null).result.hours[8].modes.transit.avgMinutes).toBe(base.result.hours[8].modes.transit.avgMinutes)
  })

  it('gives every OSM line of a number the timetable, counts it once per street and waits by its frequency below the default', () => {
    const [line] = network.transitLines
    const twin = { ...line, id: line.id + 1, name: `${line.name} (retour)` }
    const timetable = { routeId: 'R24', passagesByHour: new Array(24).fill(3), minPerKm: null, stops: [] }
    const both = { ...network, transitLines: [{ ...line, gtfs: timetable }, { ...twin, gtfs: timetable }] }
    const one = { ...network, transitLines: [{ ...line, gtfs: timetable }] }
    const rows = segmentOf('Rangée 3').map((sg) => sg.id)
    const twoRelations = simulate(input([], { network: both })).result
    const oneRelation = simulate(input([], { network: one })).result
    expect(daily(twoRelations.bus, rows)).toBe(daily(oneRelation.bus, rows))
    // 3 an hour waits longer than the default of 8 an hour, even with a second relation on the same streets.
    expect(twoRelations.hours[8].modes.transit.avgMinutes).toBeGreaterThan(base.result.hours[8].modes.transit.avgMinutes)
  })

  it('moves traffic off a closed street and onto the others', () => {
    const arterial = segmentOf('Rangée 3').map((s) => s.id)
    const closed = simulate(input(arterial.map((segId) => ({ kind: 'close', segId }))))
    expect(daily(closed.result.car, arterial)).toBe(0)
    expect(closed.result.hours[8].unservedTrips).toBe(0)
    const others = segmentOf('Rangée 2').map((s) => s.id)
    expect(daily(closed.result.car, others)).toBeGreaterThan(daily(base.result.car, others))
  })

  it('turns a street one-way', () => {
    const street = segmentOf('Rangée 5').map((s) => s.id)
    const oneWay = simulate(input(street.map((segId) => ({ kind: 'direction', segId, direction: 'forward' }))))
    for (const v of oneWay.result.car) for (const id of street) expect(v[id * 2 + 1]).toBe(0)
  })

  it('shifts trips toward bikes when cars face more delay', () => {
    const minutes = { car: 10, bike: 12, transit: Infinity }
    const slowCars = modeShares(params, { ...minutes, car: 25 })
    expect(slowCars.bike).toBeGreaterThan(modeShares(params, minutes).bike)
  })

  it('makes fewer trips when buildings are removed', () => {
    const homes = network.buildings.filter((b) => b.kind === 'residential').map((b) => ({ kind: 'removeBuilding' as const, buildingId: b.id }))
    const fewer = simulate(input(homes.slice(0, 6)))
    const trips = (h: (typeof base.result.hours)[number]) => h.modes.car.trips + h.modes.bike.trips + h.modes.transit.trips
    expect(trips(fewer.result.hours[8])).toBeLessThan(trips(base.result.hours[8]))
  })

  it('cuts capacity on the minor approach when the signal favours the main axis', () => {
    const node = network.signals[0].node
    const g = buildGraph(applyEdits(network, [{ kind: 'signal', node, cycleS: 120, mainGreenShare: 0.8 }]), 'car')
    const minor = [...Array(g.nLinks).keys()].filter((l) => g.to[l] === node && network.segments[g.slot[l] >> 1].roadClass === 'residential')
    expect(minor.length).toBeGreaterThan(0)
    for (const l of minor) expect(g.capacity[l]).toBeLessThan(450)
  })

  it('animates an hour the same way whatever the hours shown before it', () => {
    for (const hour of [3, 8, 17]) {
      sampleTrips(base, params, 12, 400)
      // A copy of the run has none of its bus loops kept.
      expect(sampleTrips(base, params, hour, 400)).toEqual(sampleTrips({ ...base }, params, hour, 400))
    }
  })

  it('animates trips along consecutive slots, with buses on their line and the signal phases', () => {
    const { trips, controls } = sampleTrips(base, params, 8, 400)
    expect(trips.length).toBeGreaterThan(20)
    expect(sampleTrips(base, params, 3, 400).trips.length).toBeLessThan(trips.length / 3)
    const buses = trips.filter((t) => t.mode === 'bus')
    expect(buses.length).toBeGreaterThan(0)
    const line = new Set(segmentOf('Rangée 3').map((s) => s.id))
    for (const bus of buses) expect(bus.slots.every((slot) => line.has(slot >> 1))).toBe(true)
    for (const trip of trips) expect(trip.seconds.every((s) => s > 0)).toBe(true)
    const signal = network.signals[0].node
    controls.cycle.forEach((cycle, slot) => {
      const sg = network.segments[slot >> 1]
      const end = slot & 1 ? sg.from : sg.to
      expect(cycle > 0).toBe(end === signal && (slot & 1 ? sg.lanesBackward : sg.lanesForward) > 0)
    })
  })

  it('keeps a ring count only when it sits on a street crossing the cell edge', () => {
    const [, , east] = bbox
    const site = (id: string, lon: number, lat: number, target: CountSite['target'] = 'segment'): CountSite => ({
      id, source: 'mtmd', name: id, lon, lat, target, hourly: {}, daily: 1000, year: 2025,
    })
    const inside = site('inside', LON0 + 3 * STEP, LAT0 + 3 * STEP)
    const onEdgeStreet = site('edge', east + 0.0002, LAT0 + 3 * STEP)
    const parallel = site('parallel', east + 0.0002, LAT0 + 3 * STEP + 0.0004)
    const beyondNode = site('node', east + 0.0002, LAT0 + 3 * STEP, 'node')
    const kept = keepRingSites(applyEdits(network, []), [inside, onEdgeStreet, parallel, beyondNode]).map((x) => x.id)
    expect(kept).toEqual(['inside', 'edge'])
    const net = applyEdits(network, [])
    for (const offset of [0.0002, 0.0005, 0.001, 0.002]) {
      const far = site(`far${offset}`, east + offset, LAT0 + 3 * STEP)
      const [match] = matchSites(net, [far])
      expect(match.slots.length).toBeGreaterThan(0)
      const segment = net.segments[match.slots[0] >> 1]
      expect(net.nodes[segment.to].gateway || net.nodes[segment.from].gateway).toBe(true)
    }
    const matches = matchSites(applyEdits(network, []), [inside])
    const volumes = { car: base.result.car, bike: base.result.bike, transit: base.result.bus, truck: base.result.truck, through: base.result.carThrough }
    const fitOf = (list: CountSite[]) => fitSites(list, matchSites(applyEdits(network, []), list), volumes)
    const alone = { ...inside, hourly: { car: Array(24).fill(300) } }
    const withParallel = keepRingSites(applyEdits(network, []), [alone, { ...parallel, hourly: { car: Array(24).fill(900) } }])
    expect(matches[0].slots.length).toBeGreaterThan(0)
    const edgeFit = fitOf([{ ...onEdgeStreet, hourly: { car: Array(24).fill(300) } }])[0]
    expect(edgeFit.matched).toBe(true)
    expect(calibrationFactors(withParallel, fitOf(withParallel))).toEqual(calibrationFactors([alone], fitOf([alone])))
  })

  it('reads a ring count on both carriageways of a divided road', () => {
    const at = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
    const lane = (wid: number, ids: number[], pts: { lat: number; lon: number }[], name: string) =>
      ({ type: 'way' as const, id: wid, nodes: ids, geometry: pts, tags: { highway: 'primary', oneway: 'yes', name } })
    const eastLat = 3.4
    const westLat = 3.52
    const response = {
      elements: [
        ...gridResponse().elements,
        lane(9200, [9210, 9211, 9212], [at(eastLat, 5.2), at(eastLat, 6.3), at(eastLat, 7.5)], 'Boulevard'),
        lane(9201, [9220, 9221, 9222], [at(westLat, 7.5), at(westLat, 6.3), at(westLat, 5.2)], 'Boulevard'),
      ],
    }
    const net = applyEdits(buildNetwork(response, bbox), [])
    const east = bbox[2]
    const middle = LAT0 + ((eastLat + westLat) / 2) * STEP
    const site = (id: string, lon: number): CountSite => ({ id, source: 'mtmd', name: id, lon, lat: middle, target: 'segment', hourly: {}, daily: 1000, year: 2025 })
    const [inside, ring] = matchSites(net, [site('in', east - 0.0009), site('ring', east + 0.0005)])
    expect(inside.slots.length).toBe(4)
    expect(ring.slots.length).toBe(4)
    const carriageways = new Set(ring.slots.map((slot) => net.segments[slot >> 1].id))
    expect(carriageways.size).toBe(2)

    // A new name for one carriageway in the scenario changes nothing.
    const renamed = applyEdits(net, [{ kind: 'rename', segId: ring.slots[0] >> 1, name: 'Autre nom' }])
    expect(matchSites(renamed, [site('ring', east + 0.0005)])[0].slots).toEqual(ring.slots)
  })

  it('reads a count on a one-way street on that street alone, whatever runs the other way beside it', () => {
    const at = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
    const street = (wid: number, r: number, [from, to]: [number, number], tags: Record<string, string>) =>
      ({ type: 'way' as const, id: wid, nodes: [wid + 10, wid + 20, wid + 30], geometry: [at(r, from), at(r, (from + to) / 2), at(r, to)], tags: { highway: 'residential', ...tags } })
    const counted = street(9200, 3.4, [5.2, 7.5], { oneway: 'yes', name: 'Rue A' })
    const site = (id: string, lon: number): CountSite => ({ id, source: 'csv', name: id, lon, lat: at(3.4, 0).lat, target: 'segment', hourly: {}, daily: 1000, year: 2025 })
    for (const tags of [{ oneway: 'yes', name: 'Rue B' }, { name: 'Rue B' }, { name: 'Rue A' }] as Record<string, string>[]) {
      const net = applyEdits(buildNetwork({ elements: [...gridResponse().elements, counted, street(9300, 3.5, [7.5, 5.2], tags)] }, bbox), [])
      for (const match of matchSites(net, [site('in', bbox[2] - 0.0009), site('ring', bbox[2] + 0.0005)])) {
        expect([...new Set(match.slots.map((slot) => net.segments[slot >> 1].wayId))]).toEqual([9200])
      }
    }
  })

  it('scales demand so modelled car counts match observed counts', () => {
    const centre = network.nodes[network.signals[0].node]
    const probe: CountSite = { id: 'p', source: 'csv', name: 'Centre', lon: centre.lon, lat: centre.lat, target: 'node', hourly: {}, daily: null, year: null }
    const fit = fitSites([probe], matchSites(applyEdits(network, []), [probe]), {
      car: base.result.car,
      bike: base.result.bike,
      transit: base.result.bus,
      truck: base.result.truck,
      through: base.result.carThrough,
    })[0]
    expect(fit.matched).toBe(true)
    const observed = fit.model!.car.map((v) => v * 2)
    const site = { ...probe, hourly: { car: observed } }
    expect(calibrationFactors([site], [fit]).local[8]).toBeCloseTo(2, 5)
    const after = simulate(input([], { sites: [site], calibrate: true })).result.fits[0].model!.car
    expect(after[8] / observed[8]).toBeGreaterThan(0.8)
    expect(after[8] / observed[8]).toBeLessThan(1.2)
  })

  it('calibrates through traffic and local demand with separate factors', () => {
    const hourly = (v: number) => ({ car: new Array(24).fill(v) })
    const fit = (id: string, through: number): SiteFit => ({
      siteId: id,
      matched: true,
      distanceM: 0,
      model: { car: new Array(24).fill(100), bike: new Array(24).fill(0), transit: new Array(24).fill(0), truck: new Array(24).fill(0) },
      geh: null,
      modelThrough: new Array(24).fill(through),
      approaches: [],
    })
    const sites = ['a', 'b'].map((id, k) => ({ ...probeSite(id), hourly: hourly(k === 0 ? 200 : 50) }))
    const factors = calibrationFactors(sites, [fit('a', 100), fit('b', 0)])
    expect(factors.through[8]).toBeCloseTo(2, 5)
    expect(factors.local[8]).toBeCloseTo(0.5, 5)
  })

  it('does not let one site overestimated seven times drag the factor of the others', () => {
    const modelOf = (id: string, car: number): SiteFit => ({
      siteId: id,
      matched: true,
      distanceM: 0,
      model: { car: new Array(24).fill(car), bike: new Array(24).fill(0), transit: new Array(24).fill(0), truck: new Array(24).fill(0) },
      geh: null,
      modelThrough: new Array(24).fill(0),
      approaches: [],
    })
    const sites = [{ ...probeSite('juste'), hourly: { car: new Array(24).fill(311) } }, { ...probeSite('surestime'), hourly: { car: new Array(24).fill(345) } }]
    const factors = calibrationFactors(sites, [modelOf('juste', 267), modelOf('surestime', 2627)])
    expect(factors.local[8]).toBeCloseTo(311 / 267, 5)
    expect(geh(267 * factors.local[8], 311)).toBeLessThan(5)
    // When every site is off by a lot, they all still count.
    const all = calibrationFactors(sites, [modelOf('juste', 2000), modelOf('surestime', 2627)])
    expect(all.local[8]).toBeCloseTo((311 + 345) / (2000 + 2627), 5)
    // The bound is a parameter: at 10, the site off by 7 counts again.
    const wide = calibrationFactors(sites, [modelOf('juste', 267), modelOf('surestime', 2627)], 10)
    expect(wide.local[8]).toBeCloseTo((311 + 345) / (267 + 2627), 5)
  })

  it('still counts a site with a zero on one side in the hour factor', () => {
    const modelOf = (id: string, car: number): SiteFit => ({
      siteId: id,
      matched: true,
      distanceM: 0,
      model: { car: new Array(24).fill(car), bike: new Array(24).fill(0), transit: new Array(24).fill(0), truck: new Array(24).fill(0) },
      geh: null,
      modelThrough: new Array(24).fill(0),
      approaches: [],
    })
    const sites = [{ ...probeSite('juste'), hourly: { car: new Array(24).fill(300) } }, { ...probeSite('vide'), hourly: { car: new Array(24).fill(100) } }]
    const factors = calibrationFactors(sites, [modelOf('juste', 250), modelOf('vide', 0)])
    expect(factors.local[8]).toBeCloseTo((300 + 100) / 250, 5)
  })

  it('keeps one shared factor when sites cannot tell the components apart', () => {
    const site = { ...probeSite('a'), hourly: { car: new Array(24).fill(200) } }
    const only: SiteFit = {
      siteId: 'a',
      matched: true,
      distanceM: 0,
      model: { car: new Array(24).fill(100), bike: new Array(24).fill(0), transit: new Array(24).fill(0), truck: new Array(24).fill(0) },
      geh: null,
      modelThrough: new Array(24).fill(40),
      approaches: [],
    }
    const factors = calibrationFactors([site], [only])
    expect(factors.through[8]).toBeCloseTo(2, 5)
    expect(factors.local[8]).toBeCloseTo(2, 5)
  })

  it('lets the through share of edge traffic be set', () => {
    const sum = (r: typeof base.result) => r.carThrough.reduce((t, v) => t + v.reduce((a, b) => a + b, 0), 0)
    const none = simulate(input([], {})).result
    const noThrough = simulate({ ...input(), params: { ...params, throughShare: 0 } }).result
    const allThrough = simulate({ ...input(), params: { ...params, throughShare: 1 } }).result
    expect(sum(noThrough)).toBe(0)
    expect(sum(allThrough)).toBeGreaterThan(sum(none))
    expect(sum(none)).toBeGreaterThan(0)
  })

  it('reads approach directions on the turned street grid of Montréal', () => {
    const rad = (deg: number) => (deg * Math.PI) / 180
    const MONTREAL = rad(57)
    // Directions measured on Avenue du Mont-Royal Est (57° from true east) and Rue Rivard (across it).
    const along = (deg: number): [[number, number], [number, number]] => [[0, 0], [Math.cos(rad(deg)) * 0.001, Math.sin(rad(deg)) * 0.001 * Math.cos(rad(45.5))]]
    const compass = (deg: number, rotation: number) => compassOf(...along(deg), rotation)
    expect(compass(57, MONTREAL)).toBe('E')
    expect(compass(-123, MONTREAL)).toBe('W')
    expect(compass(147, MONTREAL)).toBe('N')
    expect(compass(-33, MONTREAL)).toBe('S')
    // The same streets on a true-north grid keep their quarters of 90°.
    expect(compass(0, 0)).toBe('E')
    expect(compass(90, 0)).toBe('N')
    expect(compass(180, 0)).toBe('W')
    expect(compass(-90, 0)).toBe('S')
  })

  it('computes the GEH of each approach to an intersection', () => {
    const centre = network.nodes[network.signals[0].node]
    const probe = probeSite('p')
    const matches = matchSites(applyEdits(network, []), [{ ...probe, lon: centre.lon, lat: centre.lat }])
    const volumes = { car: base.result.car, bike: base.result.bike, transit: base.result.bus, truck: base.result.truck, through: base.result.carThrough }
    const first = fitSites([probe], matches, volumes)[0]
    const approaches = first.approaches
    expect(approaches.map((a) => a.direction).sort()).toEqual(['E', 'N', 'S', 'W'])
    for (let h = 0; h < 24; h++) expect(approaches.reduce((t, a) => t + a.model[h], 0)).toBeCloseTo(first.model!.car[h], 3)
    const counted = { N: 2, S: 1, E: 1, W: 1 } as const
    const site: CountSite = {
      ...probe,
      lon: centre.lon,
      lat: centre.lat,
      hourly: { car: new Array(24).fill(1) },
      approaches: Object.fromEntries(approaches.map((a) => [a.direction, a.model.map((v) => v * counted[a.direction])])),
    }
    const fit = fitSites([site], matches, volumes)[0]
    for (const a of fit.approaches) {
      const expected = geh(a.model[8], a.model[8] * counted[a.direction])
      expect(a.geh![8]).toBeCloseTo(expected, 6)
    }
    expect(fit.approaches.find((a) => a.direction === 'S')!.geh![8]).toBe(0)
  })
})

const nodeAt = (r: number, c: number) =>
  network.nodes.findIndex((n) => Math.abs(n.lat - (LAT0 + r * STEP)) < 1e-9 && Math.abs(n.lon - (LON0 + c * STEP)) < 1e-9)
const segmentBetween = (a: number, b: number) => network.segments.find((s) => (s.from === a && s.to === b) || (s.from === b && s.to === a))!

describe('intersection rules', () => {
  it('makes cars on a stopped approach wait, and wait longer when the main street is busy', () => {
    const node = nodeAt(3, 1)
    const minor = [segmentBetween(nodeAt(2, 1), node).id, segmentBetween(nodeAt(4, 1), node).id]
    const g = buildGraph(applyEdits(network, [{ kind: 'stops', node, segIds: minor }]), 'car')
    const stopped = [...Array(g.nLinks).keys()].filter((l) => g.to[l] === node && g.stop[l] === 1)
    expect(stopped).toHaveLength(2)
    const quiet = new Float64Array(g.nLinks).fill(50)
    const busy = new Float64Array(g.nLinks).fill(50)
    for (let k = g.majorStart[stopped[0]]; k < g.majorStart[stopped[0] + 1]; k++) busy[g.majors[k]] = 700
    expect(controlDelay(g, stopped[0], quiet)).toBeGreaterThan(5)
    expect(controlDelay(g, stopped[0], busy)).toBeGreaterThan(controlDelay(g, stopped[0], quiet))
  })

  it('keeps the stop delay finite and bounded under a very high conflicting flow', () => {
    expect(stopCapacity(5000)).toBeGreaterThanOrEqual(STOP_MIN_CAPACITY)
    const delays = [500, 1000, 2000, 3000, 5000].map((f) => stopDelay(stopCapacity(f), 100))
    expect(delays.every((d) => Number.isFinite(d) && d <= STOP_MAX_DELAY_S)).toBe(true)
    expect(delays[1]).toBeGreaterThan(delays[0])
    expect(delays[2]).toBeGreaterThan(delays[1])
  })

  it('treats a stop on every approach as an all-way stop', () => {
    const node = nodeAt(5, 3)
    const all = network.segments.filter((s) => s.from === node || s.to === node).map((s) => s.id)
    const g = buildGraph(applyEdits(network, [{ kind: 'stops', node, segIds: all }]), 'car')
    const arriving = [...Array(g.nLinks).keys()].filter((l) => g.to[l] === node)
    expect(arriving.every((l) => g.stop[l] === 2)).toBe(true)
  })

  it('never routes a car through a banned turn', () => {
    const via = nodeAt(2, 2)
    const fromSeg = segmentBetween(nodeAt(1, 2), via).id
    const toSeg = segmentBetween(via, nodeAt(2, 3)).id
    const uses = (edits: Edit[]) => {
      const g = buildGraph(applyEdits(network, edits), 'car')
      const tree = new Router(g).run(nodeAt(1, 2), g.freeTime)
      let count = 0
      for (let dest = 0; dest < network.nodes.length; dest++) {
        const path = pathTo(tree, g, dest) ?? []
        for (let k = 1; k < path.length; k++) if (g.slot[path[k - 1]] >> 1 === fromSeg && g.slot[path[k]] >> 1 === toSeg) count++
      }
      return count
    }
    expect(uses([])).toBeGreaterThan(0)
    expect(uses([{ kind: 'turn', node: via, fromSeg, toSeg, allowed: false }])).toBe(0)
  })
})

describe('drawing new streets', () => {
  it('cuts a street to start a new road from its middle, and the T junction carries traffic', () => {
    const street = segmentBetween(nodeAt(5, 2), nodeAt(5, 3))
    const mid = network.nodes[nodeAt(5, 2)]
    const end = network.nodes[nodeAt(5, 3)]
    const cut = { lon: (mid.lon + end.lon) / 2, lat: (mid.lat + end.lat) / 2 }
    const ref = nextRef([])
    const edits: Edit[] = [
      { kind: 'node', ref, lon: cut.lon, lat: cut.lat, onSeg: street.id },
      { kind: 'add', segId: ref + 2, from: ref, to: nodeAt(4, 2), via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 },
      { kind: 'rename', segId: ref + 2, name: 'Rue du Projet' },
      { kind: 'signal', node: ref, cycleS: 60, mainGreenShare: 0.5 },
    ]
    const net = applyEdits(network, edits)
    expect(net.segments).toHaveLength(network.segments.length + 2)
    const index = net.nodeRefs.indexOf(ref)
    expect(net.segments.filter((sg) => sg.from === index || sg.to === index)).toHaveLength(3)
    const added = net.segments.find((sg) => sg.ref === ref + 2)!
    expect(added.name).toBe('Rue du Projet')
    expect(net.signals.some((sp) => sp.node === index)).toBe(true)
    const g = buildGraph(net, 'car')
    const path = pathTo(new Router(g).run(nodeAt(4, 2), g.freeTime), g, index)!
    expect(path.map((l) => g.slot[l] >> 1)).toEqual([added.id])
    expect(simulate(input(edits)).result.hours[8].unservedTrips).toBe(0)
  })

  it('feeds the sector from a gateway cars can enter but the sector cannot send traffic back to', () => {
    const at = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
    const [outside, gate, corner] = [at(-1, 3.5), at(-0.3, 3.5), at(-0.1, 3.5)]
    const stub: OverpassResponse['elements'] = [
      // Two-way street from outside the sector to a corner whose only other street is one-way, away from it.
      { type: 'way', id: 9100, nodes: [9003, 9002, 9001], geometry: [outside, gate, corner], tags: { highway: 'residential', name: 'Rue du Coin' } },
      { type: 'way', id: 9101, nodes: [9001, 104], geometry: [corner, at(0, 3)], tags: { highway: 'residential', oneway: 'yes', name: 'Sens unique' } },
    ]
    const withStub = buildNetwork({ elements: [...gridResponse().elements, ...stub] }, bbox)
    const road = withStub.segments.find((sg) => sg.name === 'Rue du Coin')!
    expect(withStub.nodes[road.from].gateway || withStub.nodes[road.to].gateway).toBe(true)
    const { result } = simulate({ ...input(), network: withStub })
    const entering = withStub.nodes[road.from].gateway ? road.id * 2 : road.id * 2 + 1
    expect(result.car.reduce((t, hour) => t + hour[entering], 0)).toBeGreaterThan(0)
  })

  it('keeps later edits pointing at the right street when an earlier one is undone', () => {
    const ref = nextRef([])
    const first: Edit = { kind: 'add', segId: ref, from: nodeAt(4, 4), to: nodeAt(5, 5), via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 }
    const second: Edit = { kind: 'add', segId: ref + 2, from: nodeAt(1, 1), to: nodeAt(2, 2), via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 }
    const close: Edit = { kind: 'close', segId: ref + 2 }
    const all = applyEdits(network, [first, second, close])
    const undone = applyEdits(network, [second, close])
    for (const net of [all, undone]) {
      const road = net.segments.find((sg) => sg.ref === ref + 2)!
      expect(road.status).toBe('closed')
      expect([road.from, road.to]).toEqual([nodeAt(1, 1), nodeAt(2, 2)])
    }
    expect(undone.segments.some((sg) => sg.ref === ref)).toBe(false)
  })

  it('never hands out again a reference that a change left in the list still names', () => {
    const cut = nextRef([])
    // The cut that made the intersection, or the second half of the street, is undone alone: what was set on it stays in the list.
    const left: Edit[][] = [
      [{ kind: 'signal', node: cut, cycleS: 60, mainGreenShare: 0.5 }],
      [{ kind: 'speed', segId: cut + 1, speedKmh: 20 }],
      [{ kind: 'stops', node: nodeAt(1, 1), segIds: [cut + 1] }],
      [{ kind: 'turn', node: nodeAt(1, 1), fromSeg: 0, toSeg: cut + 1, allowed: false }],
      [{ kind: 'add', segId: cut + 2, from: nodeAt(1, 1), to: cut + 6, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 }],
    ]
    for (const edits of left) {
      const ref = nextRef(edits)
      const named = JSON.stringify(edits)
      expect(ref % 2).toBe(0)
      expect([named.includes(String(ref)), named.includes(String(ref + 1))]).toEqual([false, false])
    }
    const street = network.segments[0]
    const again: Edit = { kind: 'node', ref: nextRef(left[0]), lon: (street.coords[0][0] + street.coords[1][0]) / 2, lat: (street.coords[0][1] + street.coords[1][1]) / 2, onSeg: 0 }
    expect(applyEdits(network, [...left[0], again]).signals).toEqual(applyEdits(network, []).signals)
    // The signal comes after the new cut in the list once it is set again: it must not land on it either.
    expect(applyEdits(network, [again, ...left[0]]).signals).toEqual(applyEdits(network, []).signals)
  })
})

describe('counts', () => {
  it('computes GEH', () => {
    expect(geh(100, 100)).toBe(0)
    expect(geh(150, 100)).toBeCloseTo(Math.sqrt(20), 6)
  })

  it('splits Montréal movements by mode and leaves incomplete hours empty', () => {
    const header =
      'Id_Reference,Id_Intersection,Nom_Intersection,Date,Periode,Heure,Minute,Seconde,Code_Banque,Description_Code_Banque,NBLT,NBT,NBRT,SBLT,SBT,SBRT,EBLT,EBT,EBRT,WBLT,WBT,WBRT,Approche_Nord,Approche_Sud,Approche_Est,Approche_Ouest,Localisation_X,Localisation_Y,Longitude,Latitude'
    const row = (hour: number, minute: number, code: string, n: number) =>
      `1,42,"rue A / rue B","2026-02-24","07:00:00",${hour},${minute},0,${code},"x",${n},0,0,0,0,0,0,0,0,0,0,${n},0,0,0,0,0,0,-73.6,45.5`
    const lines = [header]
    for (const m of [0, 15, 30, 45]) lines.push(row(7, m, '0', 10), row(7, m, '11', 2), row(7, m, '12', 1), row(7, m, '10', 99))
    lines.push(row(8, 0, '0', 5))
    const [site] = parseMontrealCounts(lines.join('\n'), null)
    expect(site.hourly.car![7]).toBe(80)
    expect(site.hourly.bike![7]).toBe(16)
    expect(site.hourly.transit![7]).toBe(8)
    expect(site.hourly.car![8]).toBeNull()
    expect(site.approaches!.N![7]).toBe(40)
    expect(site.approaches!.W![7]).toBe(40)
    expect(site.approaches!.S![7]).toBe(0)
    expect(site.approaches!.N![8]).toBeNull()
  })
})

describe('trucks', () => {
  const dayTotal = (series: Float32Array[]) => series.reduce((sum, v) => sum + v.reduce((a, b) => a + b, 0), 0)

  it('has a truck mode with results indexed by slot like the other modes', () => {
    expect(MODES).toContain('truck')
    expect(base.result.truck).toHaveLength(24)
    expect(base.result.truck[8]).toHaveLength(base.result.nSlots)
    expect(base.result.hours[8].modes.truck.trips).toBeGreaterThan(0)
    expect(base.result.hours[8].modes.truck.vehKm).toBeGreaterThan(0)
    expect(base.result.hours[3].modes.truck.trips).toBeLessThan(base.result.hours[8].modes.truck.trips)
  })

  it('reads hgv, weight limits and truck routes from OSM tags', () => {
    expect(parseTruckAccess({ hgv: 'no' })).toBe('banned')
    expect(parseTruckAccess({ maxweight: '5' })).toBe('banned')
    expect(parseTruckAccess({ maxweight: '7.5 t' })).toBe('banned')
    expect(parseTruckAccess({ maxweight: '40' })).toBe('allowed')
    expect(parseTruckAccess({ hgv: 'designated' })).toBe('route')
    expect(parseTruckAccess({})).toBe('allowed')
  })

  it('converts maxweight units to tonnes', () => {
    expect(parseTruckAccess({ maxweight: '8000 kg' })).toBe('banned')
    expect(parseTruckAccess({ maxweight: '20000 lbs' })).toBe('banned')
    expect(parseTruckAccess({ maxweight: '40 t' })).toBe('allowed')
    expect(parseTruckAccess({ maxweight: '15000 kg' })).toBe('allowed')
    expect(parseTruckAccess({ maxweight: '5 st' })).toBe('banned')
    expect(parseTruckAccess({ 'maxweight:hgv': '8000 kg' })).toBe('banned')
    expect(parseTruckAccess({ maxweight: '8 furlongs' })).toBe('allowed')
  })

  it('never sends a truck down a street closed to trucks, and keeps serving the others', () => {
    const response = gridResponse()
    const tagged = new Map([
      [2003, { hgv: 'no' }],
      [1001, { maxweight: '5' }],
    ])
    for (const el of response.elements) if (el.type === 'way' && tagged.has(el.id)) Object.assign(el.tags!, tagged.get(el.id))
    const net = buildNetwork(response, bbox)
    const banned = net.segments.filter((s) => s.trucks === 'banned').map((s) => s.id)
    expect(banned.length).toBeGreaterThan(0)
    const run = simulate({ ...input(), network: net })
    expect(dayTotal(run.result.truck)).toBeGreaterThan(0)
    expect(daily(run.result.truck, banned)).toBe(0)
    const open = net.segments.filter((s) => s.trucks !== 'banned').map((s) => s.id)
    expect(daily(run.result.truck, open)).toBeGreaterThan(0)
  })

  it('refuses banned links and favours truck routes when routing', () => {
    const car = buildGraph(applyEdits(network, []), 'car')
    const costs = truckLinkCosts(car, car.freeTime)
    car.truck[0] = 1
    car.truck[1] = 2
    const adjusted = truckLinkCosts(car, car.freeTime)
    expect(adjusted[0]).toBe(Infinity)
    expect(adjusted[1]).toBeCloseTo(car.freeTime[1] * TRUCK_ROUTE_FACTOR)
    expect(adjusted[2]).toBeCloseTo(car.freeTime[2])
    expect(costs[0]).toBeCloseTo(car.freeTime[0])
  })

  it('loads links in car equivalents, so more trucks slow the cars down', () => {
    const heavy = {
      ...params,
      truckShare: Object.fromEntries(Object.entries(params.truckShare).map(([k, v]) => [k, v * 6])) as typeof params.truckShare,
    }
    const none = { ...params, truckShare: Object.fromEntries(Object.keys(params.truckShare).map((k) => [k, 0])) as typeof params.truckShare }
    const delay = (p: typeof params) => simulate({ ...input(), params: p }).result.hours.reduce((sum, h) => sum + h.carDelayHours, 0)
    const withTrucks = delay(params)
    expect(dayTotal(simulate({ ...input(), params: none }).result.truck)).toBe(0)
    expect(delay(heavy)).toBeGreaterThan(withTrucks)
    expect(withTrucks).toBeGreaterThanOrEqual(delay(none))
  })

  it('animates trucks only on streets open to them', () => {
    const sample = sampleTrips(base, params, 8, 400)
    const trucks = sample.trips.filter((t) => t.mode === 'truck')
    expect(trucks.length).toBeGreaterThan(0)
    for (const t of trucks) for (const slot of t.slots) expect(base.net.segments[slot >> 1].trucks).not.toBe('banned')
  })

  it('counts Montréal porteurs and articulés as trucks, apart from cars', () => {
    const header =
      'Id_Reference,Id_Intersection,Nom_Intersection,Date,Heure,Minute,Code_Banque,Longitude,Latitude,NBLT,NBT,NBRT,SBLT,SBT,SBRT,EBLT,EBT,EBRT,WBLT,WBT,WBRT'
    const row = (code: string, n: number, minute: number) => `1,10,Test,2026-05-12,7,${minute},${code},-73.6,45.5,${n},0,0,0,0,0,0,0,0,0,0,0`
    const lines = [header]
    for (const m of [0, 15, 30, 45]) lines.push(row('0', 10, m), row('15', 3, m), row('16', 2, m))
    const [site] = parseMontrealCounts(lines.join('\n'), null)
    expect(site.hourly.car![7]).toBe(40)
    expect(site.hourly.truck![7]).toBe(20)
  })
})

describe('levels of service', () => {
  it('returns the HCM letter at each delay bound, for signals and stop signs, and F when v/c exceeds 1', () => {
    const bounds: Record<ControlType, number[]> = { signal: [10, 20, 35, 55, 80], stop: [10, 15, 25, 35, 50] }
    for (const type of ['signal', 'stop'] as ControlType[]) {
      bounds[type].forEach((limit, k) => {
        expect(levelOfService(limit, type)).toBe('ABCDE'[k])
        expect(levelOfService(limit + 0.1, type)).toBe('BCDEF'[k])
      })
    }
    expect(levelOfService(5, 'signal', 1.01)).toBe('F')
    expect(levelOfService(5, 'stop', 1)).toBe('A')
  })

  it('gives A or B to a lightly loaded signal and F to the same signal overloaded', () => {
    const node = network.signals[0].node
    const g = buildGraph(applyEdits(network, [{ kind: 'signal', node, cycleS: 90, mainGreenShare: 0.5 }]), 'car')
    const link = [...Array(g.nLinks).keys()].find((l) => g.to[l] === node && g.cycle[l] > 0)!
    const at = (vc: number) => {
      const pcu = new Float64Array(g.nLinks)
      pcu[link] = vc * g.capacity[link]
      return levelOfService(controlDelay(g, link, pcu), 'signal', vc)
    }
    expect('AB').toContain(at(0.2))
    expect(at(1.3)).toBe('F')
  })

  it('weights the intersection level by approach volume and changes only in the scenario that changes the signal', () => {
    const node = network.signals[0].node
    const hour = 8
    const arriving = (run: typeof base.result) => [...Array(run.nSlots).keys()].filter((s) => run.carEndNode[s] === node && run.carControl[s] === 1)
    const slots = arriving(base.result)
    expect(slots.length).toBeGreaterThanOrEqual(3)
    const here = intersectionService(base.result, hour, node, DEFAULT_DEMAND.truckPce)
    expect(here.approaches).toHaveLength(slots.length)
    const volume = here.approaches.reduce((sum, a) => sum + a.volume, 0)
    const mean = here.approaches.reduce((sum, a) => sum + a.delayS * a.volume, 0) / volume
    expect(here.delayS).toBeCloseTo(mean, 5)
    expect(here.level).toBe(levelOfService(mean, 'signal', here.vc!))

    const slow = simulate(input([{ kind: 'signal', node, cycleS: 150, mainGreenShare: 0.2 }]))
    expect(slow.result.nSlots).toBe(base.result.nSlots)
    const before = approachService(base.result, hour, slots[0], DEFAULT_DEMAND.truckPce)!
    const after = approachService(slow.result, hour, slots[0], DEFAULT_DEMAND.truckPce)!
    expect(after.slot).toBe(before.slot)
    expect(after.delayS).not.toBeCloseTo(before.delayS, 1)
    expect(base.result.carControlDelay[hour][slots[0]]).toBeCloseTo(before.delayS, 5)
  })
})

describe('turning movements', () => {
  const node = network.signals[0].node
  /** The signalized graph, and the main-axis approach whose delays the tests compare. */
  const approach = (edits: Edit[], shifted = false, hcm?: HcmParams) => {
    const net = shifted
      ? { ...network, nodes: network.nodes.map((n) => ({ ...n, lon: n.lon + 1 })), segments: network.segments.map((sg) => ({ ...sg, coords: sg.coords.map(([x, y]) => [x + 1, y] as [number, number]) })) }
      : network
    const g = buildGraph(applyEdits(net, edits), 'car', undefined, undefined, hcm)
    const l = [...Array(g.nLinks).keys()].find((k) => g.to[k] === node && net.segments[g.slot[k] >> 1].roadClass === 'primary' && g.opposing[g.oppStart[k]] !== undefined)!
    return { g, l }
  }
  const loaded = (g: Graph, l: number) => {
    const pcu = new Float64Array(g.nLinks).fill(100)
    for (let k = g.oppStart[l]; k < g.oppStart[l + 1]; k++) pcu[g.opposing[k]] = 700
    return pcu
  }
  const signal = (leftPhaseShare = 0): Edit => ({ kind: 'signal', node, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare })

  it('delays a left turn more than the straight movement, and a protected phase cuts it', () => {
    const open = approach([signal()])
    const pcu = loaded(open.g, open.l)
    const straight = movementDelay(open.g, open.l, 0, pcu)
    const left = movementDelay(open.g, open.l, 1, pcu, 150)
    expect(left).toBeGreaterThan(straight)
    const protectedPhase = approach([signal(0.15)])
    expect(movementDelay(protectedPhase.g, protectedPhase.l, 1, loaded(protectedPhase.g, protectedPhase.l), 150)).toBeLessThan(left)
  })

  it('lets only the protected phase depend on the saturation flow: a permitted left turn follows the gaps of the opposing flow', () => {
    const left = (leftPhaseShare: number, baseSaturation: number, leftPcu = 150) => {
      const a = approach([signal(leftPhaseShare)], false, { ...DEFAULT_DEMAND.hcm, baseSaturation })
      return movementDelay(a.g, a.l, 1, loaded(a.g, a.l), leftPcu)
    }
    const byDefault = approach([signal()])
    expect(byDefault.g.baseSaturation).toBe(1800)
    expect(left(0, 1800)).toBe(movementDelay(byDefault.g, byDefault.l, 1, loaded(byDefault.g, byDefault.l), 150))
    // Without a protected phase the saturation flow does not enter: the gaps of the opposing flow (about 300 vehicles per hour here) stay below it.
    expect(left(0, 1500)).toBe(left(0, 1800))
    expect(left(0, 2100)).toBe(left(0, 1800))
    // With a protected phase a lower saturation flow discharges fewer vehicles, so the delay rises.
    expect(left(0.15, 1500)).toBeGreaterThan(left(0.15, 1800))
    expect(left(0.15, 1800)).toBeGreaterThan(left(0.15, 2100))
    expect(left(0.15, 1500, 600)).toBeGreaterThan(left(0.15, 1800, 600))
    // The same holds when the saturation flow falls below the gap capacity: the gaps cannot discharge faster than the lane does.
    expect(leftGapCapacity(700)).toBeLessThan(1500)
    expect(left(0, 100)).toBeGreaterThan(left(0, 1800))
  })

  it('counts the left-turn lanes of the approach, so a second lane cuts the left delay and one lane changes nothing', () => {
    const base = approach([signal()])
    const seg = base.g.slot[base.l] >> 1
    const forward = (base.g.slot[base.l] & 1) === 0
    const withLeft = (left: number) => {
      const a = approach([signal(), { kind: 'turnLanes', segId: seg, forward, left, through: 1, right: 0 }])
      return { ...a, delay: movementDelay(a.g, a.l, 1, loaded(a.g, a.l), 600) }
    }
    expect(base.g.leftLanes[base.l]).toBe(1)
    const one = withLeft(1)
    const two = withLeft(2)
    expect(one.g.leftLanes[one.l]).toBe(1)
    expect(two.g.leftLanes[two.l]).toBe(2)
    const back = approach([signal(), { kind: 'turnLanes', segId: seg, forward: !forward, left: 2, through: 1, right: 0 }])
    expect(back.g.leftLanes[back.l]).toBe(1)
    const other = [...Array(back.g.nLinks).keys()].find((k) => back.g.slot[k] === seg * 2 + (forward ? 1 : 0))
    expect(other === undefined ? 2 : back.g.leftLanes[other]).toBe(2)
    expect(one.delay).toBeCloseTo(movementDelay(base.g, base.l, 1, loaded(base.g, base.l), 600), 6)
    expect(two.delay).toBeLessThan(one.delay)
  })

  it('lets a right turn on red at signals outside the island of Montréal, refuses it on the island, and follows a rule per intersection', () => {
    const rights = (edits: Edit[], shifted: boolean) => {
      const { g, l } = approach(edits, shifted)
      const pcu = loaded(g, l)
      return { right: movementDelay(g, l, 2, pcu), straight: movementDelay(g, l, 0, pcu) }
    }
    const outside = rights([signal()], true)
    expect(outside.right).toBeLessThan(outside.straight)
    const island = rights([signal()], false)
    expect(island.right).toBe(island.straight)
    expect(rights([signal(), { kind: 'rightOnRed', node, allowed: true }], false).right).toBeLessThan(island.straight)
    const banned = rights([signal(), { kind: 'rightOnRed', node, allowed: false }], true)
    expect(banned.right).toBe(banned.straight)
  })

  it('classifies movements and names them as Montréal counts do', () => {
    const { g, l } = approach([signal()])
    const kinds = new Set(g.moveKind.subarray(g.moveStart[l], g.moveStart[l + 1]))
    expect([...kinds].sort()).toEqual([0, 1, 2])
    expect(movementCode(0, 1)).toBe('NBLT')
    expect(movementCode(92, 0)).toBe('EBT')
    expect(movementCode(268, 2)).toBe('WBRT')
  })

  it('reports modelled volumes and delays at the signal, and compares them with counts per movement', () => {
    const at = (r: number, c: number) => network.nodes.findIndex((n) => Math.abs(n.lat - (LAT0 + r * STEP)) < 1e-9 && Math.abs(n.lon - (LON0 + c * STEP)) < 1e-9)
    // Close the two blocks that would let south-east and north-east trips skip the signal.
    const between = (a: number, b: number) => network.segments.find((sg) => (sg.from === a && sg.to === b) || (sg.from === b && sg.to === a))!.id
    const net = applyEdits(network, [
      { kind: 'close', segId: between(at(2, 3), at(2, 4)) },
      { kind: 'close', segId: between(at(4, 3), at(4, 4)) },
    ])
    const zone = (node: number) => ({ kind: 'gateway' as const, node, center: [net.nodes[node].lon, net.nodes[node].lat] as [number, number], homes: 0, activity: 0, throughDaily: 0, exitDaily: 0, servedByTransit: false, truckShare: 0, open: true, lines: [], hourly: null })
    const [south, east, north, west] = [at(2, 3), at(3, 4), at(4, 3), at(3, 2)]
    const zones = [south, east, north, west].map(zone)
    const external = new Float64Array(16)
    const flow = (i: number, j: number, daily: number) => (external[i * 4 + j] = daily)
    flow(0, 1, 6000) // south to east: right turn
    flow(0, 2, 6000) // south to north: straight, and opposing the left turn below
    flow(2, 0, 6000)
    flow(2, 1, 6000) // north to east: left turn
    flow(3, 1, 6000)
    const demand = { zones, outbound: new Float64Array(16), inbound: new Float64Array(16), external, through: new Float64Array(16) }
    const day = assignDay(buildGraph(net, 'car'), buildGraph(net, 'bike'), demand, params, [], net.segments.length * 2, { through: new Array(24).fill(1), local: new Array(24).fill(1) }, () => {})
    const turns = day.turns.filter((t) => t.node === node && t.vph[8] > 1)
    expect(new Set(turns.map((t) => t.kind))).toEqual(new Set([0, 1, 2]))
    const delay = (kind: number) => Math.max(...turns.filter((t) => t.kind === kind).map((t) => t.delayS[8]))
    // Each movement carries its own delay. The permitted left turn is no longer slower than the straight movement by construction: it has its own capacity from the opposing gaps, and the approach delay counts every vehicle on the link.
    expect(delay(1)).toBeGreaterThan(0)
    expect(delay(1)).not.toBeCloseTo(delay(0), 1)

    const site: CountSite = {
      id: 'test', source: 'montreal', name: 'Test', lon: LON0, lat: LAT0, target: 'node', hourly: {}, daily: null, year: null,
      turns: Object.fromEntries(turns.map((t) => [t.code, new Array(24).fill(50)])),
    }
    const inSlots = [...new Set(turns.map((t) => t.inSlot))]
    const directions = inSlots.map((slot) => turns.find((t) => t.inSlot === slot)!.code[0] as Compass)
    const fits = fitTurns(site, { siteId: 'test', slots: inSlots, directions, distanceM: 0 }, day.turns)
    expect(fits.map((f) => f.code).sort()).toEqual(turns.map((t) => t.code).sort())
    expect(fits.reduce((sum, f) => sum + f.modeled[8], 0)).toBeCloseTo(turns.reduce((sum, t) => sum + t.vph[8], 0), 3)
    for (const f of fits) expect(f.geh[8]).not.toBeNull()
  })

  it('counts the through traffic in the movements at the signal', () => {
    const at = (r: number, c: number) => network.nodes.findIndex((n) => Math.abs(n.lat - (LAT0 + r * STEP)) < 1e-9 && Math.abs(n.lon - (LON0 + c * STEP)) < 1e-9)
    const zone = (n: number) => ({ kind: 'gateway' as const, node: n, center: [net.nodes[n].lon, network.nodes[n].lat] as [number, number], homes: 0, activity: 0, throughDaily: 0, exitDaily: 0, servedByTransit: false, truckShare: 0, open: true, lines: [], hourly: null })
    // Close the blocks that would let the trips skip the signal.
    const between = (a: number, b: number) => network.segments.find((sg) => (sg.from === a && sg.to === b) || (sg.from === b && sg.to === a))!.id
    const net = applyEdits(network, [
      { kind: 'close', segId: between(at(2, 3), at(2, 4)) },
      { kind: 'close', segId: between(at(4, 3), at(4, 4)) },
    ])
    const [south, north, west] = [at(2, 3), at(4, 3), at(3, 2)]
    const zones = [south, north, west].map(zone)
    const through = new Float64Array(9)
    through[0 * 3 + 1] = 12000 // south to north: straight
    through[2 * 3 + 1] = 12000 // west to north: a turn
    const demand = { zones, outbound: new Float64Array(9), inbound: new Float64Array(9), external: new Float64Array(9), through }
    const day = assignDay(buildGraph(net, 'car'), buildGraph(net, 'bike'), demand, params, [], net.segments.length * 2, { through: new Array(24).fill(1), local: new Array(24).fill(1) }, () => {})
    const turns = day.turns.filter((t) => t.node === node && t.vph[8] > 1)
    expect(turns.length).toBeGreaterThan(0)
    // Per approach, the movements add up to the volume the street carries into the signal.
    const byApproach = new Map<number, number>()
    for (const t of turns) byApproach.set(t.inSlot, (byApproach.get(t.inSlot) ?? 0) + t.vph[8])
    const carried = (slot: number) => day.carThrough[8][slot] ?? 0
    for (const [slot, sum] of byApproach) expect(sum).toBeCloseTo(carried(slot), 0)
  })

  it('never gives the router a negative arc, and keeps every vehicle on its way to the destination', () => {
    // Signals at every four-way intersection of the grid, outside the island, where right turns on red are allowed.
    const shifted = { ...network, nodes: network.nodes.map((n) => ({ ...n, lon: n.lon + 1 })), segments: network.segments.map((sg) => ({ ...sg, coords: sg.coords.map(([x, y]) => [x + 1, y] as [number, number]) })) }
    const reach = new Map<number, number>()
    for (const sg of shifted.segments) for (const nd of [sg.from, sg.to]) reach.set(nd, (reach.get(nd) ?? 0) + 1)
    const edits: Edit[] = [...reach].filter(([, c]) => c === 4).map(([nd]) => ({ kind: 'signal' as const, node: nd, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare: 0 }))
    expect(edits.length).toBeGreaterThan(10)
    const net = applyEdits(shifted, edits)
    const car = buildGraph(net, 'car')
    const corner = (r: number, c: number) => net.nodes.findIndex((n) => Math.abs(n.lat - (LAT0 + r * STEP)) < 1e-9 && Math.abs(n.lon - (LON0 + 1 + c * STEP)) < 1e-9)
    const origin = corner(0, 0)
    const destination = corner(SIZE - 1, SIZE - 1)
    const zone = (node: number) => ({ kind: 'gateway' as const, node, center: [net.nodes[node].lon, net.nodes[node].lat] as [number, number], homes: 0, activity: 0, throughDaily: 0, exitDaily: 0, servedByTransit: false, truckShare: 0, open: true, lines: [], hourly: null })
    const flowOf = (daily: number) => {
      const external = new Float64Array(4)
      external[1] = daily
      return { zones: [zone(origin), zone(destination)], outbound: new Float64Array(4), inbound: new Float64Array(4), external, through: new Float64Array(4) }
    }
    const factors = { through: new Array(24).fill(1), local: new Array(24).fill(1) }
    for (const daily of [3000, 5000, 7000]) {
      const day = assignDay(car, buildGraph(net, 'bike'), flowOf(daily * 20), params, [], net.segments.length * 2, factors, () => {})
      const hour = 8
      for (let l = 0; l < car.nLinks; l++) {
        for (let k = 0; k < car.outStart[car.to[l] + 1] - car.outStart[car.to[l]]; k++) {
          const next = car.outLinks[car.outStart[car.to[l]] + k]
          expect(day.routeTimes[hour][next] + day.moveExtras[hour][car.moveStart[l] + k]).toBeGreaterThanOrEqual(0)
        }
      }
      const tree = new Router(car).run(origin, day.routeTimes[hour], day.moveExtras[hour])
      const position = new Map<number, number>()
      for (let k = 0; k < tree.settled; k++) position.set(tree.order[k], k)
      for (let k = 0; k < tree.settled; k++) {
        const pred = tree.linkPred[tree.order[k]]
        if (pred !== -1) expect(position.get(pred)!).toBeLessThan(k)
      }
      const volume = (nodeLinks: number[]) => nodeLinks.reduce((sum, l) => sum + day.car[hour][car.slot[l]], 0)
      const out = [...Array(car.nLinks).keys()].filter((l) => car.from[l] === origin)
      const into = [...Array(car.nLinks).keys()].filter((l) => car.to[l] === destination)
      expect(volume(out)).toBeGreaterThan(0)
      expect(volume(into)).toBeCloseTo(volume(out), 1)
      expect(day.hours[hour].unservedTrips).toBe(0)
    }
  })
})

describe('gateway demand', () => {
  const gate = (node: number, lon: number, entering: number, leaving: number): Zone => ({
    kind: 'gateway',
    node,
    center: [lon, 45.5],
    homes: 0,
    activity: 0,
    hourly: null,
    throughDaily: entering,
    exitDaily: leaving,
    servedByTransit: false,
    truckShare: 0,
    open: leaving > 0,
    lines: [],
  })

  it('sends through traffic to the gateways cars can only leave by, and none into one they can only enter by', () => {
    const zones = [gate(0, -73.6, 1000, 0), gate(1, -73.59, 0, 1000), gate(2, -73.58, 1000, 1000)]
    const { through } = buildDemand(zones, DEFAULT_DEMAND)
    const at = (i: number, j: number) => through[i * 3 + j]
    expect(at(0, 1)).toBeGreaterThan(0)
    expect(at(0, 2)).toBeGreaterThan(0)
    expect(at(0, 0) + at(1, 0) + at(1, 1) + at(1, 2) + at(2, 0)).toBe(0)
    expect(at(0, 1) + at(0, 2)).toBeCloseTo(1000 * DEFAULT_DEMAND.throughShare, 6)
  })

  describe('with a changed edge street', () => {
    const edgeStreet = network.segments.find((sg) => sg.name === 'Colonne 3' && (network.nodes[sg.from].gateway || network.nodes[sg.to].gateway))!
    const gate = network.nodes[edgeStreet.from].gateway ? edgeStreet.from : edgeStreet.to
    // Close the row streets that meet the gateway, so the column street is its only way in or out.
    const isolate: Edit[] = network.segments.filter((sg) => sg.id !== edgeStreet.id && (sg.from === gate || sg.to === gate)).map((sg) => ({ kind: 'close', segId: sg.id }))
    const totals = (edits: Edit[]) => {
      const gates = simulate(input([...isolate, ...edits])).demand.zones.filter((z) => z.kind === 'gateway')
      return { entering: gates.reduce((sum, z) => sum + z.throughDaily, 0), leaving: gates.reduce((sum, z) => sum + z.exitDaily, 0) }
    }
    const reference = totals([])
    const [enterOnly, leaveOnly]: Edit[][] =
      network.nodes[edgeStreet.from].gateway
        ? [[{ kind: 'direction', segId: edgeStreet.id, direction: 'forward' }], [{ kind: 'direction', segId: edgeStreet.id, direction: 'backward' }]]
        : [[{ kind: 'direction', segId: edgeStreet.id, direction: 'backward' }], [{ kind: 'direction', segId: edgeStreet.id, direction: 'forward' }]]

    it('keeps the edge volume when the street becomes one-way inward', () => {
      const { entering, leaving } = totals(enterOnly)
      expect(entering).toBeCloseTo(reference.entering, 6)
      expect(leaving).toBeCloseTo(reference.leaving, 6)
    })

    it('keeps the edge volume when the street becomes one-way outward', () => {
      const { entering, leaving } = totals(leaveOnly)
      expect(entering).toBeCloseTo(reference.entering, 6)
      expect(leaving).toBeCloseTo(reference.leaving, 6)
    })
  })
})

describe('cost of the distance', () => {
  const withCost = (carCostPerKm: number) => simulate(input([], { params: { ...params, valueOfTime: { ...params.valueOfTime, carCostPerKm } } })).result
  const carMinutes = (r: typeof base.result) => r.hours.reduce((sum, h) => sum + h.modes.car.avgMinutes, 0)

  it('keeps the routes with no cost per kilometre', () => {
    expect({ ...withCost(0), elapsedMs: 0 }).toEqual({ ...base.result, elapsedMs: 0 })
  })

  it('reports real minutes when routes weigh the distance', () => {
    const priced = withCost(5)
    expect(priced.hours.every((h) => Number.isFinite(h.modes.car.avgMinutes))).toBe(true)
    expect(carMinutes(priced)).toBeLessThan(carMinutes(base.result) * 1.5)
  })
})

describe('assignment shared among workers', () => {
  /** A worker that answers on this thread, with its messages cloned as a real worker's would be. */
  const fakeWorker = (): PoolWorker => {
    const worker: PoolWorker = {
      onmessage: null,
      onerror: null,
      postMessage: (message) => handle(structuredClone(message)),
      terminate: () => {},
    }
    const handle = poolHandler((reply) => queueMicrotask(() => worker.onmessage?.({ data: structuredClone(reply) })))
    return worker
  }

  it('gives the volumes, times and trips of the run on one thread', async () => {
    const pool = new AssignPool(fakeWorker, 3)
    const shared = await simulateWith(pool, input())
    pool.dispose()
    for (const key of ['car', 'carThrough', 'bike', 'bus', 'truck'] as const) {
      shared.result[key].forEach((hour, h) => hour.forEach((v, s) => expect(v).toBeCloseTo(base.result[key][h][s], 3)))
    }
    shared.result.hours.forEach((hour, h) => {
      for (const mode of ['car', 'bike', 'transit', 'truck'] as const) {
        expect(hour.modes[mode].trips).toBeCloseTo(base.result.hours[h].modes[mode].trips, 6)
        expect(hour.modes[mode].avgMinutes).toBeCloseTo(base.result.hours[h].modes[mode].avgMinutes, 6)
      }
      expect(hour.carDelayHours).toBeCloseTo(base.result.hours[h].carDelayHours, 6)
    })
  })

  it('rejects with a pool error when a worker fails', async () => {
    const broken: PoolWorker = { onmessage: null, onerror: null, postMessage: () => queueMicrotask(() => broken.onerror?.(new Error('refusé'))), terminate: () => {} }
    const pool = new AssignPool(() => broken, 2)
    await expect(simulateWith(pool, input())).rejects.toBeInstanceOf(PoolError)
    pool.dispose()
  })
})

describe('groupe de cases', () => {
  // The grid cut in two cells between rows 2 and 3: the shops in the south cell, the homes in the north one.
  const SPLIT = LAT0 + 2.5 * STEP
  const south: Bbox = [bbox[0], bbox[1], bbox[2], SPLIT]
  const north: Bbox = [bbox[0], SPLIT, bbox[2], bbox[3]]
  const crossesSplit = (coords: [number, number][]) => Math.min(...coords.map((c) => c[1])) < SPLIT && Math.max(...coords.map((c) => c[1])) > SPLIT

  it('groupe : un trajet d’une case à l’autre passe par le tronçon frontière', () => {
    const group = buildGroupNetwork([gridResponse(), gridResponse()], [south, north])
    expect(buildNetwork(gridResponse(), north).nodes.some((n) => n.gateway && Math.abs(n.lat - SPLIT) < 1e-12)).toBe(true)
    expect(group.nodes.some((n) => n.gateway && Math.abs(n.lat - SPLIT) < 1e-12)).toBe(false)
    const frontier = group.segments.filter((s) => crossesSplit(s.coords)).map((s) => s.id)
    expect(frontier).toHaveLength(SIZE)
    // No car comes from the edge: every car on the frontier goes from a home of one cell to a shop of the other, or back.
    const run = simulate(input([], { network: group, params: { ...params, edgeTrafficFactor: 0 } }))
    expect(daily(run.result.car, frontier)).toBeGreaterThan(0)
    expect(daily(run.result.carThrough, frontier)).toBe(0)
  })

  it('propriété une case : un groupe d’une seule case donne les mêmes charges que le secteur seul', async () => {
    const cut = fc.double({ min: 0, max: 1.5, noNaN: true })
    await fc.assert(
      fc.property(cut, cut, (west, north) => {
        const cell: Bbox = [bbox[0] + west * STEP, bbox[1], bbox[2], bbox[3] - north * STEP]
        const one = simulate(input([], { network: buildGroupNetwork([gridResponse()], [cell]) }))
        const alone = simulate(input([], { network: buildNetwork(gridResponse(), cell) }))
        expect(one.result.car).toEqual(alone.result.car)
        expect(one.result.bike).toEqual(alone.result.bike)
        expect(one.result.truck).toEqual(alone.result.truck)
      }),
      { numRuns: 4 },
    )
  })
})

describe('right turn on red territory', () => {
  /** Intersections of the City's 2026-2028 count file that the former rough outline left out. */
  const COUNTED: [number, number][] = [
    [-73.648151, 45.588788], [-73.579978, 45.463358], [-73.572981, 45.475045], [-73.57275, 45.474163], [-73.553092, 45.496054], [-73.552953, 45.496346],
    [-73.552303, 45.486842], [-73.543965, 45.488777], [-73.543644, 45.48934], [-73.542055, 45.488234], [-73.53828, 45.46716],
  ]

  it('bans the turn by default at the counted intersections and on the islands and ends of the agglomeration', () => {
    const places: [number, number][] = [
      [-73.89, 45.49], [-73.547, 45.462], [-73.533, 45.518], [-73.527, 45.505], [-73.945, 45.405], [-73.495, 45.69], [-73.63, 45.605],
    ]
    for (const [lon, lat] of [...COUNTED, ...places]) {
      expect(onIslandOfMontreal(lon, lat), `${lon}, ${lat}`).toBe(true)
      expect(rightOnRedDefault(lon, lat), `${lon}, ${lat}`).toBe(false)
    }
  })

  it('leaves Laval, the south shore and the other neighbours out', () => {
    const neighbours: [number, number][] = [
      [-73.68, 45.567], [-73.65, 45.615], [-73.75, 45.555], [-73.515, 45.535], [-73.505, 45.5], [-73.49, 45.455],
      [-73.45, 45.59], [-73.68, 45.4], [-73.95, 45.385], [-73.485, 45.72], [-73.89, 45.535],
    ]
    for (const [lon, lat] of neighbours) expect(onIslandOfMontreal(lon, lat), `${lon}, ${lat}`).toBe(false)
  })

  it('keeps every point within 50 m of a counted intersection in the territory', async () => {
    const metresPerDegree = 111320
    await fc.assert(
      fc.property(fc.constantFrom(...COUNTED), fc.double({ min: 0, max: 50, noNaN: true }), fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }), ([lon, lat], metres, angle) => {
        const x = lon + (metres * Math.cos(angle)) / (metresPerDegree * Math.cos((lat * Math.PI) / 180))
        const y = lat + (metres * Math.sin(angle)) / metresPerDegree
        expect(onIslandOfMontreal(x, y)).toBe(true)
      }),
    )
  })

  it('outlines the territory with a simple ring: no two non-adjacent sides touch', () => {
    type P = [number, number]
    const side = (a: P, b: P, c: P) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
    const overlap = (a: P, b: P, c: P, d: P) => [0, 1].every((k) => Math.max(a[k], b[k]) >= Math.min(c[k], d[k]) && Math.max(c[k], d[k]) >= Math.min(a[k], b[k]))
    const n = MONTREAL_AGGLOMERATION.length
    // Every pair rather than a random draw: there are only a few thousand.
    for (let i = 0; i < n; i++)
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue
        const [a, b, c, d] = [i, i + 1, j, j + 1].map((k) => MONTREAL_AGGLOMERATION[k % n])
        const touch = overlap(a, b, c, d) && side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0
        expect(touch, `sides ${i} and ${j}`).toBe(false)
      }
  })

  it('allows the turn by default exactly outside the territory', async () => {
    await fc.assert(
      fc.property(fc.double({ min: -74.2, max: -73.3, noNaN: true }), fc.double({ min: 45.3, max: 45.8, noNaN: true }), (lon, lat) => {
        expect(rightOnRedDefault(lon, lat)).toBe(!onIslandOfMontreal(lon, lat))
      }),
    )
  })

  it('lets a rule on the intersection win over the default, inside the territory and outside it', async () => {
    const node = network.signals[0].node
    await fc.assert(
      fc.property(fc.boolean(), fc.boolean(), (outside, allowed) => {
        const net = outside ? { ...network, nodes: network.nodes.map((n) => ({ ...n, lon: n.lon + 1 })) } : network
        expect(onIslandOfMontreal(net.nodes[node].lon, net.nodes[node].lat)).toBe(!outside)
        const into = (edits: Edit[]) => {
          const g = buildGraph(applyEdits(net, edits), 'car')
          return new Set([...Array(g.nLinks).keys()].filter((k) => g.to[k] === node).map((k) => g.rightOnRed[k]))
        }
        expect([...into([])]).toEqual([outside ? 1 : 0])
        expect([...into([{ kind: 'rightOnRed', node, allowed }])]).toEqual([allowed ? 1 : 0])
      }),
    )
  })
})

describe('codes de mouvement : la grille de rues de Montréal', () => {
  const CODES = ['N', 'S', 'E', 'W'].flatMap((d) => ['LT', 'T', 'RT'].map((turn) => `${d}B${turn}`))
  const SUFFIX = ['T', 'LT', 'RT']
  type Streets = { centre: [number, number]; headings: number[]; allWayStop?: boolean }

  /** One two-way street per heading around a signal or an all-way stop: a car on it travels towards that heading when it arrives. */
  function junction({ centre, headings, allWayStop }: Streets, shiftLon = 0) {
    const leaf = (heading: number): [number, number] => {
      const rad = (heading * Math.PI) / 180
      return [centre[0] - (0.001 * Math.sin(rad)) / Math.cos((centre[1] * Math.PI) / 180), centre[1] - 0.001 * Math.cos(rad)]
    }
    const at = ([lon, lat]: [number, number]) => ({ lon: lon + shiftLon, lat })
    const elements = headings.map((heading, i) => ({ type: 'way' as const, id: i + 1, nodes: [100 + i, 1], geometry: [at(leaf(heading)), at(centre)], tags: { highway: 'residential', name: `Rue ${i}` } }))
    const built = buildNetwork({ elements }, [centre[0] + shiftLon - 0.004, centre[1] - 0.004, centre[0] + shiftLon + 0.004, centre[1] + 0.004])
    const node = built.nodes.findIndex((n) => n.lon === centre[0] + shiftLon && n.lat === centre[1])
    const net = applyEdits(built, [
      allWayStop ? { kind: 'stops', node, segIds: built.segments.map((sg) => sg.id) } : { kind: 'signal', node, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare: 0 },
      { kind: 'rightOnRed', node, allowed: false },
    ])
    const ends = net.nodes.map((_, i) => i).filter((i) => i !== node)
    const zones = ends.map((end) => ({ kind: 'gateway' as const, node: end, center: [net.nodes[end].lon, net.nodes[end].lat] as [number, number], homes: 0, activity: 0, throughDaily: 0, exitDaily: 0, servedByTransit: false, truckShare: 0, open: true, lines: [], hourly: null }))
    const n = zones.length
    const external = Float64Array.from({ length: n * n }, (_, k) => (k % (n + 1) === 0 ? 0 : 600))
    const demand = { zones, outbound: new Float64Array(n * n), inbound: new Float64Array(n * n), external, through: new Float64Array(n * n) }
    const g = buildGraph(net, 'car')
    // One loaded hour: the names do not depend on the hour, and 24 of them would slow the properties down.
    const peak = Array.from({ length: 24 }, (_, h) => (h === 8 ? 1 : 0))
    const turns = assignDay(g, buildGraph(net, 'bike'), demand, params, [], net.segments.length * 2, { through: peak, local: peak }, () => {}).turns
    const headIn = (slot: number) => g.headIn[g.slot.indexOf(slot)]
    return { net, node, turns, headIn }
  }

  const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180)
  // Drawn in thousandths of a degree: `fc.double` would crowd the headings near 0.
  const bearingArb = fc.integer({ min: 0, max: 359_999 }).map((m) => m / 1000)
  // At least 40° apart, so that two streets never run along each other.
  const headings = fc.array(bearingArb, { minLength: 3, maxLength: 4 }).filter((list) =>
    list.every((a, i) => list.every((b, j) => i === j || apart(a, b) >= 40)),
  )
  const point = (west: number, east: number, south: number, north: number) =>
    fc.tuple(fc.double({ min: west, max: east, noNaN: true }), fc.double({ min: south, max: north, noNaN: true }))
  // The arms are about 111 m long: the centre decides, as the movements are named at the node.
  const inside = point(-73.99, -73.48, 45.4, 45.7).filter(([lon, lat]) => onIslandOfMontreal(lon, lat))
  const outside = point(-79, -64, 45, 52).filter(([lon, lat]) => !onIslandOfMontreal(lon, lat))
  const anywhere = fc.oneof(inside, outside)

  it('nomme NBT, EBT, SBT et WBT les voitures tout droit aux caps 303°, 33°, 123° et 213° dans l’agglomération', () => {
    const grid = [303, 33, 123, 213]
    const { turns, headIn } = junction({ centre: [-73.58, 45.53], headings: grid })
    const straight = turns.filter((t) => t.kind === 0).map((t) => [Math.round(headIn(t.inSlot)), t.code])
    expect(Object.fromEntries(straight)).toEqual({ 303: 'NBT', 33: 'EBT', 123: 'SBT', 213: 'WBT' })
  })

  it('propriété : dans l’agglomération, la direction du code est celle que matchSites donne à l’approche', async () => {
    await fc.assert(
      fc.property(fc.record({ centre: inside, headings, allWayStop: fc.boolean() }), (streets) => {
        const { net, node, turns, headIn } = junction(streets)
        const site: CountSite = { id: 'montreal:1', source: 'montreal', name: 'C1', lon: net.nodes[node].lon, lat: net.nodes[node].lat, target: 'node', hourly: {}, daily: null, year: null }
        const [match] = matchSites(net, [site])
        expect(turns.length).toBeGreaterThan(0)
        for (const t of turns) {
          // Within 0.001° of a diagonal of the grid, the Float32 heading may round to the other side.
          if (Math.abs(((headIn(t.inSlot) + 57) % 90) - 45) < 0.001) continue
          expect(t.code.slice(0, 2), `cap ${headIn(t.inSlot)}`).toBe(`${match.directions![match.slots.indexOf(t.inSlot)]}B`)
        }
      }),
    )
  })

  it('propriété : hors de l’agglomération, le code reste géographique', async () => {
    await fc.assert(
      fc.property(fc.record({ centre: outside, headings }), (streets) => {
        const { turns, headIn } = junction(streets)
        expect(turns.length).toBeGreaterThan(0)
        for (const t of turns) expect(t.code).toBe(['NB', 'EB', 'SB', 'WB'][Math.round(headIn(t.inSlot) / 90) % 4] + SUFFIX[t.kind])
      }),
    )
  })

  it('propriété : le code est l’un des 12 codes de comptage et son suffixe suit le virage, partout', async () => {
    await fc.assert(
      fc.property(fc.record({ centre: anywhere, headings }), (streets) => {
        for (const t of junction(streets).turns) {
          expect(CODES).toContain(t.code)
          expect(t.code.slice(2)).toBe(SUFFIX[t.kind])
        }
      }),
    )
    await fc.assert(
      fc.property(bearingArb, fc.constantFrom(0, 57), fc.constantFrom(0 as const, 1 as const, 2 as const), (heading, rotation, kind) => {
        const code = movementCode(heading + rotation, kind)
        expect(CODES).toContain(code)
        expect(code.slice(2)).toBe(SUFFIX[kind])
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : la grille ne change que le code, pas les voitures, les délais, les virages ni les approches', async () => {
    // Whole degrees off the 35° limit of a straight movement, which a move in longitude could otherwise cross by rounding.
    const whole = fc.array(fc.integer({ min: 0, max: 359 }), { minLength: 3, maxLength: 4 }).filter((list) =>
      list.every((a, i) => list.every((b, j) => i === j || (apart(a, b) >= 40 && Math.abs(apart(a, b + 180) - 35) > 0.5))),
    )
    await fc.assert(
      fc.property(whole, (list) => {
        const streets: Streets = { centre: [-73.58, 45.53], headings: list }
        const [island, east] = [junction(streets), junction(streets, 1)]
        expect(onIslandOfMontreal(east.net.nodes[east.node].lon, east.net.nodes[east.node].lat)).toBe(false)
        const shape = ({ turns }: typeof island) => turns.map((t) => [t.node, t.inSlot, t.outSlot, t.kind])
        expect(island.turns.length).toBeGreaterThan(0)
        expect(shape(east)).toEqual(shape(island))
        island.turns.forEach((t, i) => {
          for (let h = 0; h < 24; h++) {
            expect(east.turns[i].vph[h]).toBeCloseTo(t.vph[h], 2)
            expect(east.turns[i].delayS[h]).toBeCloseTo(t.delayS[h], 2)
          }
        })
      }),
    )
  })
})

describe('voies du graphe auto', () => {
  const classes = (Object.keys(ROAD_CLASSES) as RoadClass[]).filter((c) => ROAD_CLASSES[c].cars)
  const street = fc.record({ roadClass: fc.constantFrom(...classes), ramp: fc.boolean() })
  /** The car graph of the grid, every street given the same class and lane count. */
  const graphOf = (extra: object, net: Network = network) => buildGraph(applyEdits({ ...net, segments: net.segments.map((sg) => ({ ...sg, ...extra })) }, []), 'car')
  const parking = { left: 'parallel', right: 'parallel', source: 'osm' }
  /** The grid with an all-way stop on one corner and a yield on another, on top of its signal. */
  const controlled: Network = {
    ...network,
    stops: [10, 20].map((node, i) => ({ node, segIds: network.segments.filter((sg) => sg.from === node || sg.to === node).map((sg) => sg.id), yield: i === 1 })),
  }
  const count = fc.oneof(fc.double({ min: 0, max: 2000, noNaN: true }), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }), fc.constantFrom(Number.MIN_VALUE, 1e-50, 1e-3, 1000, 1e36, Number.MAX_VALUE))

  it('voies et capacités finies à l’import d’un tag lanes=1e308, le réseau gardant la valeur', () => {
    const response = gridResponse()
    for (const element of response.elements) if (element.type === 'way' && element.tags?.highway) element.tags.lanes = '1e308'
    const imported = buildNetwork(response, bbox)
    expect(imported.segments[0].lanesForward).toBe(5e307)
    const graph = buildGraph(applyEdits(imported, []), 'car')
    expect(graph.nLinks).toBeGreaterThan(0)
    expect([...graph.capacity, ...graph.lanes, ...graph.leftLanes].filter((v) => !Number.isFinite(v))).toEqual([])
  })

  it('une rue à 1e-50 voie ne donne ni temps, ni retard, ni heures de retard non finis', () => {
    const tiny: Network = { ...network, segments: network.segments.map((sg, i) => (i ? sg : { ...sg, lanesForward: 1e-50, lanesBackward: 1e-50 })) }
    const { car, result } = simulate(input([], { network: tiny }))
    const values = [
      ...result.carTime.flatMap((times) => [...car.slot].map((slot) => times[slot])),
      ...result.carControlDelay.flatMap((delays) => [...car.slot].map((slot) => delays[slot])),
      ...result.hours.map((h) => h.carDelayHours),
    ]
    expect(values.filter((v) => !Number.isFinite(v))).toEqual([])
  })

  it('propriété : un sens a un lien auto exactement quand le réseau lui donne plus de 0 voie, et le réseau garde sa valeur', async () => {
    const some = fc.oneof(fc.constant(0), count)
    await fc.assert(
      fc.property(street, some, some, (kind, forward, backward) => {
        const net: Network = { ...network, segments: network.segments.map((sg) => ({ ...sg, ...kind, lanesForward: forward, lanesBackward: backward })) }
        const scenario = applyEdits(net, [])
        const graph = buildGraph(scenario, 'car')
        expect(new Set(graph.slot)).toEqual(new Set(net.segments.flatMap((sg) => [...(forward > 0 ? [sg.id * 2] : []), ...(backward > 0 ? [sg.id * 2 + 1] : [])])))
        expect(scenario.segments.filter((sg) => sg.lanesForward !== forward || sg.lanesBackward !== backward)).toEqual([])
      }),
      { examples: [[{ roadClass: 'residential', ramp: false }, 1e-50, 0]] },
    )
  })

  it('propriété : jusqu’à 1000 voies par sens, voies et capacité d’un lien sans feu ni arrêt telles quelles', async () => {
    const bare: Network = { ...network, signals: [], stops: [] }
    await fc.assert(
      fc.property(street, fc.oneof(fc.double({ min: 1e-3, max: 1000, noNaN: true }), fc.constantFrom(0, 1e-3, 1000)), ({ roadClass, ramp }, n) => {
        const graph = graphOf({ roadClass, ramp, lanesForward: n, lanesBackward: n }, bare)
        expect(graph.nLinks).toBe(n > 0 ? bare.segments.length * 2 : 0)
        expect(new Set(graph.lanes)).toEqual(new Set(n > 0 ? [Math.fround(n)] : []))
        expect(new Set(graph.capacity)).toEqual(new Set(n > 0 ? [Math.fround(capacityVph(roadClass, n, ramp))] : []))
      }),
    )
  })

  it('propriété : avec feu, arrêts et stationnement, la capacité ne baisse jamais quand le nombre de voies monte', async () => {
    await fc.assert(
      fc.property(street, count, count, fc.boolean(), (kind, a, b, parked) => {
        const [low, high] = [Math.min(a, b), Math.max(a, b)].map((n) => graphOf({ ...kind, lanesForward: n, lanesBackward: n, parking: parked ? parking : undefined }, controlled))
        expect([...high.capacity, ...high.lanes, ...high.leftLanes].filter((v) => !Number.isFinite(v))).toEqual([])
        // A direction with no lane has no link.
        if (low.nLinks === 0) return
        expect([...low.capacity].filter((v, i) => v > high.capacity[i])).toEqual([])
      }),
    )
  })
})

describe('autobus sans horaire : relations d’une même ligne', () => {
  type Line = Network['transitLines'][number]
  type Tags = Pick<Line, 'ref' | 'network' | 'operator'>
  const line = (id: number, wayIds: number[], tags: Tags): Line => ({ id, name: '', wayIds, ...tags })
  const run = (transitLines: Line[], p = params) => simulate(input([], { network: { ...network, transitLines }, params: p }))
  const every = (perHour: number) => ({ ...params, busesPerHour: Array<number>(24).fill(perHour) })
  const slotsOf = (way: number) => network.segments.filter((sg) => sg.wayId === way).flatMap((sg) => [sg.id * 2, sg.id * 2 + 1])
  const buses = (sim: ReturnType<typeof simulate>, p = params) => sampleTrips(sim, p, 8, 400).trips.filter((t) => t.mode === 'bus')
  const stm = (ref: string): Tags => ({ network: 'STM', ref })
  const writings: [string, string][] = [['1', '1'], ['107-N', '107-S'], ['100 E', '100 O']]

  it.each(writings)('donne à chaque sens de la rue une fois la fréquence par défaut : %s et %s', (there, back) => {
    const sim = run([line(1, [1003], stm(there)), line(2, [1003], stm(back))])
    for (const slot of slotsOf(1003)) expect(sim.result.bus[8][slot]).toBeCloseTo(params.busesPerHour[8], 3)
  })

  const osmLines = (...tags: Tags[]) => busLines(applyEdits({ ...network, transitLines: tags.map((t, i) => line(i + 1, [1003], t)) }, [])).map((l) => l.osmLine)

  it.each<[string, Tags, Tags]>([
    ['même numéro', stm('1'), stm('1')],
    ['sens après un trait d’union', stm('107-N'), stm('107-S')],
    ['sens après une espace, face au numéro seul', stm('100 S'), stm('100')],
    ['lettres collées opposées', stm('12E'), stm('12O')],
    ['lettres collées nord et sud', stm('12N'), stm('12S')],
    ['exploitant à défaut de réseau', { operator: 'STM', ref: '1' }, { operator: 'STM', ref: '1' }],
    ['réseau de l’une, exploitant de l’autre', stm('1'), { operator: 'STM', ref: '1' }],
    ['même réseau, exploitants différents', { network: 'STM', operator: 'A', ref: '1' }, { network: 'STM', operator: 'B', ref: '1' }],
  ])('réunit deux relations : %s', (_, a, b) => {
    const [first, second] = osmLines(a, b)
    expect(first).toBeDefined()
    expect(second).toBe(first)
  })

  it.each<[string, Tags, Tags]>([
    ['même numéro de deux réseaux', { network: 'RTC', ref: '1' }, { network: 'CTRP', ref: '1' }],
    ['numéro vide', stm(''), stm('')],
    ['ni réseau ni exploitant', { ref: '1' }, { ref: '1' }],
    ['réseau et exploitant vides', { network: '', operator: '', ref: '1' }, { network: '', operator: '', ref: '1' }],
    ['34E face à 34', stm('34E'), stm('34')],
    ['11A face à 11', stm('11A'), stm('11')],
    ['34E face à un 34O d’un autre réseau', stm('34E'), { network: 'RTL', ref: '34O' }],
    ['lettres collées non opposées', stm('12E'), stm('12N')],
  ])('garde séparées deux relations : %s', (_, a, b) => {
    const [first, second] = osmLines(a, b)
    expect(first === undefined || first !== second).toBe(true)
  })

  it('garde la fréquence par défaut sur une rue où une seule des deux passe', () => {
    const sim = run([line(1, [1003, 1001], stm('1')), line(2, [1003, 1005], stm('1'))])
    for (const way of [1001, 1003, 1005]) for (const slot of slotsOf(way)) expect(sim.result.bus[8][slot]).toBeCloseTo(params.busesPerHour[8], 3)
  })

  const someWays = fc.shuffledSubarray([1001, 1003, 1005, 2002, 2004], { minLength: 1, maxLength: 3 })
  const perHour = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 200 }), fc.double({ min: 0, max: 60, noNaN: true }))

  it('propriété : ajouter la relation du retour sur les mêmes rues ne change pas les autobus par tronçon', async () => {
    await fc.assert(
      fc.property(perHour, someWays, fc.constantFrom(...writings), (frequency, ways, [there, back]) => {
        const p = every(frequency)
        const one = run([line(1, ways, stm(there))], p)
        const both = run([line(1, ways, stm(there)), line(2, [...ways].reverse(), stm(back))], p)
        expect(both.result.bus).toEqual(one.result.bus)
      }),
      { numRuns: 15, examples: [[8, [1003], ['107-N', '107-S']]] },
    )
  })

  /** Des relations avec la ligne que chacune doit donner : `null` quand elle compte pour elle seule. */
  const tagged: [Tags, string | null][] = [
    [stm('1'), 'STM 1'],
    [stm('1-N'), 'STM 1'],
    [{ operator: 'STM', ref: '1 S' }, 'STM 1'],
    [stm('2'), 'STM 2'],
    [{ network: 'RTC', ref: '1' }, 'RTC 1'],
    [stm(''), null],
    [{ ref: '1' }, null],
  ]
  const drawn = fc.array(fc.record({ tags: fc.constantFrom(...tagged), ways: someWays }), { minLength: 1, maxLength: 6 })
  const linesOf = (list: { tags: [Tags, string | null]; ways: number[] }[]) => list.map((l, i) => line(i + 1, l.ways, l.tags[0]))

  it('propriété : un sens de rue reçoit la fréquence par défaut fois le nombre de lignes distinctes qui y passent', async () => {
    await fc.assert(
      fc.property(drawn, perHour, (list, frequency) => {
        const sim = run(linesOf(list), every(frequency))
        for (const way of [1001, 1003, 1005, 2002, 2004]) {
          const distinct = new Set(list.flatMap((l, i) => (l.ways.includes(way) ? [l.tags[1] ?? i] : []))).size
          for (const slot of slotsOf(way)) expect(sim.result.bus[8][slot]).toBeCloseTo(frequency * distinct, 2)
        }
      }),
      { numRuns: 20 },
    )
  })

  it('propriété : l’ordre des relations ne change ni les autobus par tronçon ni le nombre d’autobus montrés', async () => {
    const shuffled = drawn.map(linesOf).chain((lines) => fc.tuple(fc.constant(lines), fc.shuffledSubarray(lines, { minLength: lines.length })))
    await fc.assert(
      fc.property(shuffled, ([lines, other]) => {
        const first = run(lines)
        const second = run(other)
        second.result.bus.forEach((hour, h) => hour.forEach((v, slot) => expect(v).toBeCloseTo(first.result.bus[h][slot], 3)))
        expect(buses(second)).toHaveLength(buses(first).length)
      }),
      { numRuns: 15 },
    )
  })

  it('propriété : sans deux relations d’une même ligne, les autobus et les trajets montrés sont ceux de relations sans réseau', async () => {
    const distinct = fc.uniqueArray(fc.record({ tags: fc.constantFrom(...tagged), ways: someWays }), { minLength: 1, maxLength: 4, selector: (l) => l.tags[1] ?? l })
    await fc.assert(
      fc.property(distinct, (list) => {
        const lines = linesOf(list)
        const sim = run(lines)
        const before = run(lines.map(({ id, name, wayIds, ref }) => ({ id, name, wayIds, ref })))
        expect(sim.result.bus).toEqual(before.result.bus)
        expect(buses(sim)).toEqual(buses(before))
      }),
      { numRuns: 15 },
    )
  })

  it('propriété : la meilleure ligne d’une origine et son attente restent les mêmes', async () => {
    // L'affectation s'arrête à sa première étape, l'heure 0 : la même fréquence à toutes les heures y met des autobus.
    const p = every(6)
    const transitAt0 = (transitLines: Line[]) => {
      const { car, bike, demand, net } = run(transitLines, p)
      const factors = { through: Array<number>(24).fill(1), local: Array<number>(24).fill(1) }
      const steps = assignDaySteps(car, bike, demand, p, busLines(net), net.segments.length * 2, factors, () => {})
      const step = steps.next()
      if (step.done) throw new Error('aucune étape')
      return [...step.value.hour.transit]
    }
    await fc.assert(
      fc.property(drawn, (list) => {
        const lines = linesOf(list)
        expect(transitAt0(lines)).toEqual(transitAt0(lines.map(({ id, name, wayIds, ref }) => ({ id, name, wayIds, ref }))))
      }),
      { numRuns: 15, examples: [[[{ tags: tagged[0], ways: [1003] }, { tags: tagged[1], ways: [1003] }]]] },
    )
    expect(transitAt0([line(1, [1003], stm('1'))]).some(Number.isFinite)).toBe(true)
  })

  it('montre pour les deux relations d’une ligne sur les mêmes rues les autobus d’une seule', () => {
    const p = every(120)
    const one = buses(run([line(1, [1003], stm('107-N'))], p), p)
    const both = buses(run([line(1, [1003], stm('107-N')), line(2, [1003], stm('107-S'))], p), p)
    expect(one.length).toBeGreaterThan(0)
    expect(both).toHaveLength(one.length)
  })

  it('parcourt les rues propres à chaque relation sans doubler les autobus', () => {
    const p = every(120)
    const one = buses(run([line(1, [1001], stm('1'))], p), p)
    const sim = run([line(1, [1001], stm('1')), line(2, [1005], stm('1'))], p)
    const both = buses(sim, p)
    const ridden = new Set(both.flatMap((t) => t.slots.map((slot) => sim.net.segments[slot >> 1].wayId)))
    expect([...ridden].sort()).toEqual([1001, 1005])
    expect(both.length).toBeLessThan(2 * one.length)
  })

  it('garde le réseau et l’exploitant de la relation à l’import, et aucun champ quand la balise manque', () => {
    const response = gridResponse()
    const relation = (id: number, tags: Record<string, string>) => ({ type: 'relation' as const, id, members: [{ type: 'way' as const, ref: 1003, role: '' }], tags: { route: 'bus', ref: '1', ...tags } })
    response.elements.push(relation(78, { network: 'STM', operator: 'Société' }), relation(79, {}))
    const [, tagged, bare] = buildNetwork(response, bbox).transitLines
    expect(tagged).toMatchObject({ network: 'STM', operator: 'Société' })
    expect(Object.keys(bare)).toEqual(['id', 'ref', 'name', 'wayIds'])
  })
})
