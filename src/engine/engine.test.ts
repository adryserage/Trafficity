import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { assignDay, controlDelay, leftGapCapacity, modeShares, movementCode, movementDelay, stopCapacity, stopDelay, STOP_MAX_DELAY_S, STOP_MIN_CAPACITY, TRUCK_ROUTE_FACTOR, truckLinkCosts } from './assign'
import { calibrationFactors, compassOf, fitSites, fitTurns, geh, keepRingSites, matchSites, parseMontrealCounts } from './counts'
import { frontageFinder } from './access'
import { buildDemand, buildingKindIn, buildZones, DEFAULT_DEMAND, hourShare, type Zone } from './demand'
import { approachService, intersectionService, levelOfService, type ControlType } from './service'
import { applyEdits, buildGraph, connectivity, type Graph, nextRef, pathTo, Router } from './graph'
import { MONTREAL_SIGNALS_URL, parseMontrealSignals, touchesMontreal } from './montrealSignals'
import { buildGroupNetwork, buildNetwork, contextQuery, parseMaxspeed, type OverpassResponse } from './osm'
import type { Bbox } from './overpassQueries'
import { parseTruckAccess, ROAD_CLASSES } from './roadClasses'
import { AssignPool, PoolError, poolHandler, type PoolWorker } from './assignPool'
import { edgeVolumes, gatewayAccess, sampleTrips, simulate, simulateWith, tripWeights, type SimulationInput } from './simulate'
import { MODES, type CountSite, type Edit, type HcmParams, type Mode, type SiteFit } from './types'

const SIZE = 7
const STEP = 0.0015
const LAT0 = 45.5
const LON0 = -73.6

/**
 * A 7 x 7 street grid whose streets run one block past the sector edge. Row 3 is a primary
 * arterial with a bus line and a signal at its centre; homes fill the north, shops the south.
 */
function gridResponse(): OverpassResponse {
  const elements: OverpassResponse['elements'] = []
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const point = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const way = (wid: number, cells: [number, number][], tags: Record<string, string>) =>
    elements.push({ type: 'way', id: wid, nodes: cells.map(([r, c]) => id(r, c)), geometry: cells.map(([r, c]) => point(r, c)), tags })
  for (let r = 0; r < SIZE; r++) {
    const cells = Array.from({ length: SIZE + 2 }, (_, k) => [r, k - 1] as [number, number])
    way(1000 + r, cells, { highway: r === 3 ? 'primary' : 'residential', name: `Rangée ${r}` })
  }
  for (let c = 0; c < SIZE; c++) {
    const cells = Array.from({ length: SIZE + 2 }, (_, k) => [k - 1, c] as [number, number])
    way(2000 + c, cells, { highway: 'residential', name: `Colonne ${c}` })
  }
  let bid = 5000
  const building = (r: number, c: number, tag: string, levels: string) => {
    const a = point(r + 0.2, c + 0.2)
    const b = point(r + 0.8, c + 0.8)
    const ring = [
      { lat: a.lat, lon: a.lon },
      { lat: a.lat, lon: b.lon },
      { lat: b.lat, lon: b.lon },
      { lat: b.lat, lon: a.lon },
      { lat: a.lat, lon: a.lon },
    ]
    elements.push({ type: 'way', id: bid++, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building: tag, 'building:levels': levels } })
  }
  for (let r = 4; r < SIZE - 1; r++) for (let c = 0; c < SIZE - 1; c++) building(r, c, 'apartments', '3')
  for (let c = 0; c < SIZE - 1; c++) building(1, c, 'retail', '1')
  elements.push({ type: 'node', id: 9, ...point(3, 3), tags: { highway: 'traffic_signals' } })
  elements.push({ type: 'relation', id: 77, members: [{ type: 'way', ref: 1003, role: '' }], tags: { route: 'bus', ref: '24' } })
  return { elements }
}

const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + (SIZE - 0.5) * STEP, LAT0 + (SIZE - 0.5) * STEP]
const network = buildNetwork(gridResponse(), bbox)
const params = { ...DEFAULT_DEMAND, zoneSizeM: 300 }
const input = (edits: Edit[] = [], extra: Partial<SimulationInput> = {}): SimulationInput => ({
  scenarioKey: 'test',
  network,
  edits,
  params,
  sites: [],
  factors: null,
  calibrate: false,
  ...extra,
})
const base = simulate(input())
const probeSite = (id: string): CountSite => ({ id, source: 'csv', name: id, lon: LON0, lat: LAT0, target: 'node', hourly: {}, daily: null, year: null })
const segmentOf = (name: string) => network.segments.filter((s) => s.name === name)
const daily = (series: Float32Array[], segIds: number[]) =>
  series.reduce((sum, v) => sum + segIds.reduce((s, id) => s + v[id * 2] + v[id * 2 + 1], 0), 0)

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
      const weights = tripWeights(sim.demand, p, hour)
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
    const here = intersectionService(base.result, hour, node)
    expect(here.approaches).toHaveLength(slots.length)
    const volume = here.approaches.reduce((sum, a) => sum + a.volume, 0)
    const mean = here.approaches.reduce((sum, a) => sum + a.delayS * a.volume, 0) / volume
    expect(here.delayS).toBeCloseTo(mean, 5)
    expect(here.level).toBe(levelOfService(mean, 'signal', here.vc!))

    const slow = simulate(input([{ kind: 'signal', node, cycleS: 150, mainGreenShare: 0.2 }]))
    expect(slow.result.nSlots).toBe(base.result.nSlots)
    const before = approachService(base.result, hour, slots[0])!
    const after = approachService(slow.result, hour, slots[0])!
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
    const fits = fitTurns(site, { siteId: 'test', slots: inSlots, distanceM: 0 }, day.turns)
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

  it('propriété rue de bord fermée : the autoroute gateways keep their entering and leaving volumes', () => {
    fc.assert(
      fc.property(fc.double({ min: 0.2, max: SIZE - 1.2, noNaN: true }), fc.nat(), (x, pick) => {
        const net = buildNetwork(gridWithMotorway(x), bbox)
        const gates = localGates(net)
        expectSameMotorway(run(net, []), run(net, closeGates(net, [gates[pick % gates.length]])))
      }),
      { numRuns: 10 },
    )
  }, 30000)

  it('propriété conservation du volume de bord : closing edge streets keeps the total entering and leaving volumes', () => {
    fc.assert(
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
  }, 30000)

  it('propriété scénario vide : with no edit, every gateway keeps the volume of the imported network', () => {
    fc.assert(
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
  }, 30000)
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
  it('propriété composante : a building along a cul-de-sac of a separate street puts cars on it over the day', () => {
    fc.assert(
      fc.property(columnOf, rowOf, fc.double({ min: 0.6, max: 1, noNaN: true }), (x, y, along) => {
        const net = buildNetwork(gridWithSeparateStreet(x, y, along), bbox)
        expect(separateCars(net, simulate(input([], { network: net })).result.car, 'Impasse séparée')).toBeGreaterThan(0)
      }),
      { numRuns: 10 },
    )
  })

  it('propriété zones desservies : every zone can be driven to and from, and every trip between zones has a car path', () => {
    const closable = network.segments.map((sg) => sg.id)
    fc.assert(
      fc.property(columnOf, rowOf, fc.subarray(closable, { maxLength: 12 }), (x, y, closed) => {
        const net = buildNetwork(gridWithSeparateStreet(x, y, 0.9), bbox)
        const sim = simulate(input(closed.map((segId) => ({ kind: 'close', segId })), { network: net }))
        const { zones, outbound, inbound, external } = sim.demand
        const n = zones.length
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

  it('propriété surface conservée : the zones share out all the floor area of the buildings, wherever they stand', () => {
    const tags = ['apartments', 'retail', 'industrial', 'house', 'yes', 'office'] as const
    fc.assert(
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

describe('edge demand properties', () => {
  it('propriété autoroute : an autoroute crossing the grid without a common node carries cars over the day', () => {
    fc.assert(
      fc.property(fc.double({ min: 0.2, max: SIZE - 1.2, noNaN: true }), fc.integer({ min: 1, max: 3 }), fc.integer({ min: 2, max: 9 }), (x, past, points) => {
        const net = buildNetwork(gridWithMotorway(x, past, points), bbox)
        expect(motorwayCars(net, simulate(input([], { network: net })).result.car)).toBeGreaterThan(0)
      }),
      { numRuns: 12 },
    )
  })

  it('propriété transit atteignable : every through trip goes to a gateway a car can drive to from where it enters', () => {
    const closable = network.segments.map((sg) => sg.id)
    fc.assert(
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

  it('propriété volumes de bord : finite, never negative, growing with the DJMA, the edge factor and the ramp coefficient', () => {
    fc.assert(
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
          for (const [node, v] of low) {
            expect(Number.isFinite(v.daily) && v.daily >= 0).toBe(true)
            expect(high.get(node)!.daily).toBeGreaterThanOrEqual(v.daily)
            if (v.section) expect(high.get(node)!.daily).toBeGreaterThan(v.daily)
          }
          const zones = (edgeTrafficFactor: number) => simulate(input([], { network: built, params: { ...params, edgeTrafficFactor } })).demand.zones
          const [a, b] = [zones(factor), zones(factor + moreFactor + 0.01)]
          a.forEach((z, i) => {
            expect(b[i].throughDaily).toBeGreaterThanOrEqual(z.throughDaily)
            expect(b[i].exitDaily).toBeGreaterThanOrEqual(z.exitDaily)
          })
        },
      ),
      { numRuns: 15 },
    )
  })

  it('propriété volumes de bord : without DJMA, a ramp coefficient of 1 and lanes within the class default, the volumes are the ones before', () => {
    fc.assert(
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

  it('propriété conservation du transit : a gateway hands out exactly its through share when it reaches an exit', () => {
    const gateway = fc.record({
      lon: fc.integer({ min: -20, max: 20 }).map((k) => -73.6 + k * 0.001),
      throughDaily: fc.double({ min: 0, max: 50000, noNaN: true }),
      exitDaily: fc.oneof(fc.constant(0), fc.double({ min: 1, max: 50000, noNaN: true })),
      open: fc.boolean(),
      toInside: fc.boolean(),
      reach: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
    })
    fc.assert(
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

  it('propriété une case : un groupe d’une seule case donne les mêmes charges que le secteur seul', () => {
    const cut = fc.double({ min: 0, max: 1.5, noNaN: true })
    fc.assert(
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
  const run = (elements: Element[], edits: Edit[] = []) => {
    const response = gridResponse()
    response.elements.push(...elements)
    const net = buildNetwork(response, bbox)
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

  it('rue la plus proche : tout tronçon ouvert bordé d’un immeuble porte des voitures', () => {
    fc.assert(
      fc.property(sector, ({ elements, closed }) => {
        const first = run(elements)
        const { sim } = run(elements, closures(first.net, closed))
        for (const { b, front } of frontages(sim)) {
          if (!front) continue
          expect(daily(sim.result.car, [front.seg]), `immeuble ${b.id}, tronçon ${front.seg}`).toBeGreaterThan(0)
        }
      }),
      runs,
    )
  })

  it('conservation de la demande : les zones gardent les logements et l’activité de tous les lieux', () => {
    fc.assert(
      fc.property(sector, ({ elements }) => {
        const { net, sim } = run(elements)
        const internal = sim.demand.zones.filter((z) => z.kind === 'internal')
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

  it('slots alignés : mêmes tronçons et mêmes slots entre scénarios et entre modes', () => {
    fc.assert(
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

  it('chargement sur tronçon ouvert : aucune zone ni aucun volume sur un tronçon fermé, hors du cœur ou interdit aux voitures', () => {
    fc.assert(
      fc.property(sector, ({ elements, closed }) => {
        const first = run(elements)
        const { sim } = run(elements, closures(first.net, closed))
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
