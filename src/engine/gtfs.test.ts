import * as fc from 'fast-check'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { repairGtfs } from '../state/projectFile'
import { assignDaySteps } from './assign'
import { DEFAULT_DEMAND } from './demand'
import { distToSegment, haversineM, LocalProjection } from './geo'
import { applyEdits } from './graph'
import { agencyOfLine, applyGtfs, applyGtfsFeeds, carryGtfs, CsvParser, type GtfsFeed, type GtfsRoute, isBusRouteType, readGtfsZip, SHARE_NEAR_STOPS, STOP_SNAP_M, timetableGroups, withoutGtfs } from './gtfs'
import type { GtfsCellAgency } from './gtfsCell'
import { GTFS_SOURCES } from './gtfsSources'
import { zipOf } from './odSurvey/essai/zipOf'
import { addContext, buildNetwork, type OverpassResponse } from './osm'
import { ROAD_CLASSES } from './roadClasses'
import { busLines, simulate } from './simulate'
import type { Network, TransitLine } from './types'
import { readZipText, zipTextStream } from './zip'

/** Reads the files as the application does, from a zip of them. */
const readFeed = async (files: Record<string, string>, onDate?: string) => readGtfsZip(await zipOf(files, () => 0), onDate)

const STEP = 0.0015
const LAT0 = 45.5
const LON0 = -73.6

/** Small feed: weekday, weekend and short-season services, a holiday removed from the weekday service. */
const stopLines = [
  'stop_id,stop_name,stop_lat,stop_lon',
  ...[0, 3, 6].map((c) => `A${c},"Rangée 3, arrêt ${c}",${LAT0 + 3 * STEP},${LON0 + c * STEP}`),
  ...[0, 3, 6].map((c) => `B${c},Rangée 5 ${c},${LAT0 + 5 * STEP},${LON0 + c * STEP}`),
  'F1,Loin 1,46.5,-72.0',
  'F2,Loin 2,46.5,-71.99',
]
const trips: [string, string, string, string][] = [] // service, route, direction, departure
const weekday = (route: string, direction: string, times: string[]) => times.forEach((t) => trips.push(['WK', route, direction, t]))
weekday('24', '0', ['07:05:00', '07:20:00', '07:35:00', '07:50:00', '08:10:00'])
weekday('24', '1', ['07:10:00', '07:40:00', '08:00:00', '08:30:00'])
weekday('25', '0', ['07:00:00', '07:30:00'])
weekday('30', '0', ['09:00:00'])
for (let k = 0; k < 6; k++) trips.push(['WE', '24', '0', `07:${String(k * 10).padStart(2, '0')}:00`])
for (let k = 0; k < 5; k++) trips.push(['SUM', '24', '0', `07:${String(k * 10).padStart(2, '0')}:00`])
trips.push(['WE', '99', '0', '10:00:00'])

const stopsOf = (route: string) => (route === '25' ? ['B0', 'B3', 'B6'] : route === '30' ? ['F1', 'F2'] : ['A0', 'A3', 'A6'])
const clock = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:00`
const stopTimes = ['trip_id,arrival_time,departure_time,stop_id,stop_sequence']
trips.forEach(([, route, , time], i) => {
  const [h, m] = time.split(':').map(Number)
  stopsOf(route).forEach((stop, k) => {
    const t = clock(h * 3600 + m * 60 + k * 240)
    stopTimes.push(`T${i},${t},${t},${stop},${k + 1}`)
  })
})

const feed: Record<string, string> = {
  'routes.txt': ['route_id,route_short_name,route_long_name', 'R24,24,"Avenue, est"', 'R25,25,Rue cinq', 'R30,30,Lointaine', 'R99,99,Fin de semaine'].join('\n'),
  'trips.txt': [
    'route_id,service_id,trip_id,direction_id',
    ...trips.map(([service, route, direction], i) => `R${route},${service},T${i},${direction}`),
  ].join('\r\n'),
  'stop_times.txt': stopTimes.join('\n'),
  'stops.txt': stopLines.join('\n'),
  'calendar.txt': [
    'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
    'WK,1,1,1,1,1,0,0,20260105,20260227',
    'WE,0,0,0,0,0,1,1,20260105,20260227',
    'SUM,1,1,1,1,1,0,0,20260301,20260314',
  ].join('\n'),
  'calendar_dates.txt': ['service_id,date,exception_type', 'WK,20260211,2', 'WE,20260211,1'].join('\n'),
}

describe('GTFS reader', () => {
  let parsed: GtfsFeed
  beforeAll(async () => {
    parsed = await readFeed(feed)
  })
  const route = (name: string) => parsed.routes.find((r) => r.shortName === name)

  it('picks a typical weekday, not a holiday or another season', () => {
    expect(parsed.serviceDate).toMatch(/^2026-0[12]-(?:0[6-9]|[12]\d)$/)
    expect(['2', '3']).toContain(String(new Date(parsed.serviceDate).getUTCDay()))
    expect(parsed.serviceDate).not.toBe('2026-02-11')
  })

  it('counts departures per hour and direction, ignoring other services', () => {
    const r = route('24')!
    expect(r.passagesByHour[7]).toBe(3)
    expect(r.passagesByHour[8]).toBe(1.5)
    expect(r.passagesByHour[9]).toBe(0)
    expect(route('25')!.passagesByHour[7]).toBe(2)
    expect(route('99')).toBeUndefined()
  })

  it('takes the scheduled pace between stops and keeps the real stops', () => {
    const r = route('24')!
    expect(r.stops).toHaveLength(3)
    expect(r.minPerKm).toBeCloseTo(8 / 0.702, 1)
    expect(r.longName).toBe('Avenue, est')
  })

  it('follows an exception that adds service on the chosen date when asked for it', async () => {
    expect((await readFeed(feed, '2026-02-11')).routes.find((r) => r.shortName === '24')!.passagesByHour[7]).toBe(6)
  })
})

describe('GTFS on a sector', () => {
  const elements: OverpassResponse['elements'] = []
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  for (let r = 0; r < 7; r++) {
    const cells = Array.from({ length: 9 }, (_, k) => [r, k - 1] as [number, number])
    elements.push({ type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential', name: `Rangée ${r}` } })
  }
  elements.push({ type: 'relation', id: 77, members: [{ type: 'way', ref: 1003, role: '' }], tags: { route: 'bus', ref: '24' } })
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 6.5 * STEP]
  const network = buildNetwork({ elements }, bbox)
  let result: Network
  beforeAll(async () => {
    result = applyGtfs(network, await readFeed(feed), 'essai', new Date('2026-01-01T00:00:00Z'))
  })

  it('gives the line of the same number its timetable', () => {
    expect(result.transitLines.find((l) => l.ref === '24')!.gtfs!.passagesByHour[7]).toBe(3)
  })

  it('builds a line OSM does not know on the streets of its stops, and lists the ones outside the sector', () => {
    const made = result.transitLines.find((l) => l.ref === '25')!
    expect(made.wayIds).toEqual([1005])
    expect(result.gtfs).toMatchObject({ source: 'essai', matched: 1, created: 1, unmatched: ['30 Lointaine'] })
  })
})

describe('Second GTFS on the same sector', () => {
  const elements: OverpassResponse['elements'] = []
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  for (let r = 0; r < 7; r++) {
    const cells = Array.from({ length: 9 }, (_, k) => [r, k - 1] as [number, number])
    elements.push({ type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential' } })
  }
  elements.push({ type: 'relation', id: 77, members: [{ type: 'way', ref: 1003, role: '' }], tags: { route: 'bus', ref: '24' } })
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 6.5 * STEP]
  let first: Network
  let second: Network
  beforeAll(async () => {
    first = applyGtfs(buildNetwork({ elements }, bbox), await readFeed(feed), 'premier')
    // Second feed: only route 24, with a single weekday departure at 7 h.
    second = applyGtfs(
      first,
      await readFeed({
        ...feed,
        'routes.txt': ['route_id,route_short_name,route_long_name', 'R24,24,Autre société'].join('\n'),
        'trips.txt': ['route_id,service_id,trip_id,direction_id', 'R24,WK,T0,0'].join('\n'),
      }),
      'second',
    )
  })

  it('drops the lines the first import created and keeps only the second timetable on OSM lines', () => {
    expect(first.transitLines.some((l) => l.id < -1_000_000)).toBe(true)
    expect(second.transitLines.some((l) => l.id < -1_000_000)).toBe(false)
    expect(second.transitLines.find((l) => l.ref === '25')).toBeUndefined()
    expect(second.transitLines.find((l) => l.ref === '24')!.gtfs!.passagesByHour[7]).toBe(1)
    expect(second.gtfs).toMatchObject({ source: 'second', matched: 1, created: 0 })
  })
})

describe('The same GTFS applied twice', () => {
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const streets: OverpassResponse['elements'] = Array.from({ length: 5 }, (_, r) => {
    const cells = Array.from({ length: 7 }, (_, c) => [r, c] as [number, number])
    return { type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential' } }
  })
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 4.5 * STEP]
  const ref = fc.constantFrom('', '24', '25')
  const row = fc.integer({ min: 0, max: 4 })
  // Row 9 and column 20 are outside the sector.
  const stop = fc.tuple(fc.oneof(row, fc.constant(9)), fc.oneof(fc.integer({ min: 0, max: 6 }), fc.constant(20))).map(([r, c]): [number, number] => [pt(r, c).lon, pt(r, c).lat])
  const relations = fc.array(fc.record({ ref, row }), { maxLength: 4 })
  const routes = fc.array(fc.record({ shortName: ref, stops: fc.array(stop, { maxLength: 4 }) }), { maxLength: 5 })

  it('gives the same lines as applied once, none created twice', async () => {
    const now = new Date('2026-01-01T00:00:00Z')
    await fc.assert(
      fc.property(relations, routes, (osm, list) => {
        const lines = osm.map((l, i): OverpassResponse['elements'][number] => ({ type: 'relation', id: 1 + i, members: [{ type: 'way', ref: 1000 + l.row, role: '' }], tags: { route: 'bus', ref: l.ref } }))
        const parsed = { serviceDate: '2026-01-06', routes: list.map((r, i) => ({ ...r, id: `R${i}`, longName: '', passagesByHour: new Array(24).fill(1), minPerKm: null })) }
        const once = applyGtfs(buildNetwork({ elements: [...streets, ...lines] }, bbox), parsed, 'essai', now)
        const twice = applyGtfs(once, parsed, 'essai', now)
        expect(twice.transitLines).toEqual(once.transitLines)
        expect(twice.gtfs).toEqual(once.gtfs)
        expect(new Set(twice.transitLines.map((l) => l.id)).size).toBe(twice.transitLines.length)
      }),
    )
  })
})

describe('GTFS and the context of a sector, in either order', () => {
  type Element = OverpassResponse['elements'][number]
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const streets: Element[] = Array.from({ length: 5 }, (_, r) => {
    const cells = Array.from({ length: 7 }, (_, c) => [r, c] as [number, number])
    return { type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential' } }
  })
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 4.5 * STEP]
  // Way 2000 runs 33 m from row 0, way 2001 along row 2.5, far from every street.
  const paths: Element[] = [0.2, 2.5].map((r, i) => ({
    type: 'way',
    id: 2000 + i,
    nodes: Array.from({ length: 7 }, (_, c) => 2000 + i * 100 + c),
    geometry: Array.from({ length: 7 }, (_, c) => pt(r, c)),
    tags: { highway: 'cycleway' },
  }))
  const sector = buildNetwork({ elements: [...streets, ...paths] }, bbox)
  const now = new Date('2026-01-01T00:00:00Z')

  const ref = fc.constantFrom('', '24', '25')
  // Way 1009 is no way of the sector. Two relations with one number are one relation per direction.
  const members = fc.oneof(
    fc.array(fc.constantFrom<number>(1000, 1001, 1002, 1003, 1004, 1009, 2000, 2001), { minLength: 1, maxLength: 3 }),
    fc.array(fc.constantFrom<number>(2000, 2001), { minLength: 1, maxLength: 2 }),
  )
  const relations = fc
    .array(fc.record({ ref: fc.option(ref, { nil: undefined }), ways: members }), { maxLength: 4 })
    .map((list) => list.map((l, i): Element => ({ type: 'relation', id: 1 + i, members: l.ways.map((way) => ({ type: 'way', ref: way, role: '' })), tags: { route: 'bus', ...(l.ref !== undefined && { ref: l.ref }) } })))
  // Row 2.5 is in the sector and far from every street; row 9 and column 20 are outside it.
  const stopAt = (rows: number[]) => fc.tuple(fc.constantFrom(...rows), fc.constantFrom(0, 1, 2, 3, 4, 5, 6, 20)).map(([r, c]): [number, number] => [pt(r, c).lon, pt(r, c).lat])
  const route = fc.record({
    shortName: ref,
    longName: fc.constantFrom('', 'Avenue'),
    passagesByHour: fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 24, maxLength: 24 }),
    minPerKm: fc.option(fc.integer({ min: 1, max: 9 })),
    // The second form makes routes with no stop near a street frequent.
    stops: fc.oneof(fc.array(stopAt([0, 1, 2, 2.5, 3, 4, 9]), { maxLength: 4 }), fc.array(stopAt([2.5]), { minLength: 2, maxLength: 3 })),
  })
  const feeds = fc.array(route, { maxLength: 5 }).map((list) => ({ serviceDate: '2026-01-06', routes: list.map((r, i) => ({ ...r, id: `R${i}` })) }))
  const timetabled = (lines: { gtfs?: { routeId: string } }[]) => new Set(lines.flatMap((l) => (l.gtfs ? [l.gtfs.routeId] : [])))
  /** Every route of the feed is counted once: matched, created or unmatched. */
  const counted = ({ gtfs }: Network) => gtfs!.matched + gtfs!.created + gtfs!.unmatched.length

  it('gives the same lines and the same notice, and keeps every timetable', async () => {
    await fc.assert(
      fc.property(relations, feeds, (osm, list) => {
        const before = applyGtfs(sector, list, 'essai', now)
        const gtfsFirst = addContext(before, { elements: osm })
        const contextFirst = applyGtfs(addContext(sector, { elements: osm }), list, 'essai', now)
        expect(gtfsFirst.transitLines).toEqual(contextFirst.transitLines)
        expect(gtfsFirst.gtfs).toStrictEqual(contextFirst.gtfs)
        for (const n of [before, gtfsFirst, contextFirst]) expect(counted(n)).toBe(list.routes.length)
        if (gtfsFirst.gtfs!.matched + gtfsFirst.gtfs!.created > 0) expect(timetabled(gtfsFirst.transitLines).size).toBeGreaterThan(0)
        for (const routeId of timetabled(before.transitLines)) expect(timetabled(gtfsFirst.transitLines)).toContain(routeId)
      }),
      { numRuns: 1000 },
    )
  })

  it('counts as matched the routes timetabled on OpenStreetMap lines, none of them also on a created line', async () => {
    await fc.assert(
      fc.property(relations, feeds, feeds, (osm, first, second) => {
        const before = applyGtfs(sector, first, 'essai', now)
        const contextFirst = applyGtfs(addContext(sector, { elements: osm }), first, 'essai', now)
        for (const n of [before, addContext(before, { elements: osm }), contextFirst, applyGtfs(contextFirst, second, 'essai', now)]) {
          const onOsm = timetabled(n.transitLines.filter((l) => l.id > -1_000_000))
          const onCreated = timetabled(n.transitLines.filter((l) => l.id <= -1_000_000))
          expect(n.gtfs!.matched).toBe(onOsm.size)
          expect([...onOsm].filter((routeId) => onCreated.has(routeId))).toEqual([])
        }
      }),
      { numRuns: 1000 },
    )
  })

  it('keeps nothing of a first feed once a second one is imported, before or after the context', async () => {
    await fc.assert(
      fc.property(relations, feeds, feeds, (osm, first, second) => {
        const twice = applyGtfs(applyGtfs(sector, first, 'essai', now), second, 'essai', now)
        const once = applyGtfs(sector, second, 'essai', now)
        expect(twice.transitLines).toEqual(once.transitLines)
        expect(twice.gtfs).toStrictEqual(once.gtfs)
        const later = addContext(twice, { elements: osm })
        const direct = applyGtfs(addContext(sector, { elements: osm }), second, 'essai', now)
        expect(later.transitLines).toEqual(direct.transitLines)
        expect(later.gtfs).toStrictEqual(direct.gtfs)
      }),
      { numRuns: 500 },
    )
  })

  /** Every line with a timetable has a slot for its buses. */
  const expectDriven = (network: Network) => {
    const buses = busLines(applyEdits(network, []))
    network.transitLines.forEach((line, i) => {
      if (line.gtfs) expect(buses[i].slots.length).toBeGreaterThan(0)
    })
  }

  it('puts a timetable only on a line its buses drive, matched or created', async () => {
    await fc.assert(
      fc.property(relations, feeds, (osm, list) => {
        expectDriven(applyGtfs(addContext(sector, { elements: osm }), list, 'essai', now))
        expectDriven(addContext(applyGtfs(sector, list, 'essai', now), { elements: osm }))
      }),
      { numRuns: 500 },
    )
  })

  /** The networks a sector goes through: an import, a second one, then the context, or the context first. */
  const imports = (osm: Element[], first: GtfsFeed, second: GtfsFeed) => {
    const once = applyGtfs(sector, first, 'essai', now)
    const twice = applyGtfs(once, second, 'essai', now)
    const known = applyGtfs(addContext(sector, { elements: osm }), first, 'essai', now)
    return [once, twice, addContext(once, { elements: osm }), addContext(twice, { elements: osm }), known, applyGtfs(known, second, 'essai', now)]
  }
  const isCreated = ({ id }: { id: number }) => id <= -1_000_000

  it('property: the count of created lines is the number of lines the import created', async () => {
    await fc.assert(
      fc.property(relations, feeds, feeds, (osm, first, second) => {
        for (const n of imports(osm, first, second)) expect(n.gtfs!.created).toBe(n.transitLines.filter(isCreated).length)
      }),
      { numRuns: 500 },
    )
  })

  it('property: created lines have ids of their own, apart from those of the OpenStreetMap lines', async () => {
    await fc.assert(
      fc.property(relations, feeds, feeds, (osm, first, second) => {
        const ofOsm = new Set(addContext(sector, { elements: osm }).transitLines.map((l) => l.id))
        for (const n of imports(osm, first, second)) {
          expect(new Set(n.transitLines.map((l) => l.id)).size).toBe(n.transitLines.length)
          for (const line of n.transitLines) expect(ofOsm.has(line.id)).toBe(!isCreated(line))
        }
      }),
      { numRuns: 500 },
    )
  })

  it('gives the same result applied twice and counts every feed line once, cycle path relations included', async () => {
    await fc.assert(
      fc.property(relations, feeds, (osm, list) => {
        const once = applyGtfs(addContext(sector, { elements: osm }), list, 'essai', now)
        const twice = applyGtfs(once, list, 'essai', now)
        expect(twice.transitLines).toEqual(once.transitLines)
        expect(twice.gtfs).toStrictEqual(once.gtfs)
        expect(counted(once)).toBe(list.routes.length)
      }),
      { numRuns: 500 },
    )
  })

  describe('with a relation made only of cycle paths under the number of a feed line', () => {
    const way = (id: number, lat: number, highway: string): Element => ({
      type: 'way',
      id,
      nodes: [id * 10, id * 10 + 1],
      geometry: [{ lat, lon: -73.6 }, { lat, lon: -73.5995 }],
      tags: { highway },
    })
    const streetsOnly = buildNetwork({ elements: [way(1, 45.5, 'residential'), way(2, 45.50015, 'cycleway')] }, [-73.601, 45.499, -73.598, 45.501])
    const onPath: Element = { type: 'relation', id: 9, members: [{ type: 'way', ref: 2, role: '' }], tags: { route: 'bus', ref: '24' } }
    const list = { serviceDate: '2026-01-06', routes: [{ ...route24('R24', 0), stops: [[-73.6, 45.5001], [-73.5995, 45.5001]] as [number, number][] }] }
    const saved: Network = { ...streetsOnly, contextLoaded: true, transitLines: [{ id: 9, ref: '24', name: '24', wayIds: [2] }] }

    it.each([
      ['context then GTFS', () => applyGtfs(addContext(streetsOnly, { elements: [onPath] }), list, 'essai', now)],
      ['GTFS then context', () => addContext(applyGtfs(streetsOnly, list, 'essai', now), { elements: [onPath] })],
      ['GTFS on a saved sector', () => applyGtfs(saved, list, 'essai', now)],
    ])('creates the line on the street: %s', (_, run) => {
      const result = run()
      expect(result.gtfs).toMatchObject({ matched: 0, created: 1, unmatched: [] })
      expect(result.transitLines.map((l) => [l.wayIds, l.gtfs?.routeId])).toEqual([[[2], undefined], [[1], 'R24']])
      expect(busLines(applyEdits(result, []))[1].slots.length).toBeGreaterThan(0)
    })
  })

  const line24: Element = { type: 'relation', id: 1, members: [{ type: 'way', ref: 1000, role: '' }], tags: { route: 'bus', ref: '24' } }
  const route24 = (routeId: string, row: number) => ({ id: routeId, shortName: '24', longName: '', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: [0, 1].map((c): [number, number] => [pt(row, c).lon, pt(row, c).lat]) })

  it('joins a route far from every street to the OSM line of its number when the context comes after', () => {
    const street = buildNetwork(
      { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lat: 45.5, lon: -73.6 }, { lat: 45.5, lon: -73.597 }], tags: { highway: 'residential' } }] },
      [-73.601, 45.499, -73.596, 45.502],
    )
    const far = { ...route24('R24', 0), stops: [[-73.6, 45.501], [-73.5985, 45.501]] as [number, number][] }
    const before = applyGtfs(street, { serviceDate: '2026-01-06', routes: [far] }, 'essai', now)
    const after = addContext(before, { elements: [{ ...line24, members: [{ type: 'way', ref: 1, role: '' }] }] })
    expect(after.gtfs).toMatchObject({ matched: 1, created: 0, unmatched: [] })
    expect(after.transitLines.map((l) => l.gtfs?.routeId)).toEqual(['R24'])
  })

  it('gives the OSM line to the lowest route_id of two routes with its number and no stop near it', () => {
    const list = { serviceDate: '2026-01-06', routes: [route24('loin', 2.5), route24('sur-rue', 1)] }
    const gtfsFirst = addContext(applyGtfs(sector, list, 'essai', now), { elements: [line24] })
    const contextFirst = applyGtfs(addContext(sector, { elements: [line24] }), list, 'essai', now)
    expect(contextFirst.transitLines.map((l) => l.gtfs?.routeId)).toEqual(['loin', 'sur-rue'])
    expect(gtfsFirst.transitLines).toEqual(contextFirst.transitLines)
    expect(gtfsFirst.gtfs).toStrictEqual(contextFirst.gtfs)
  })

  describe('when relations have as many stops near their streets', () => {
    const relation = (id: number, ways: number[], ref?: string): Element => ({ type: 'relation', id, members: ways.map((way) => ({ type: 'way', ref: way, role: '' })), tags: { route: 'bus', ...(ref !== undefined && { ref }) } })
    const routeThrough = (rows: number[], shortName = '') => ({ ...route24('R', 0), shortName, stops: rows.map((r, c): [number, number] => [pt(r, c).lon, pt(r, c).lat]) })
    const feedOf = (...routes: GtfsRoute[]) => ({ serviceDate: '2026-01-06', routes })
    const shuffled = (osm: Element[]) => fc.tuple(fc.constant(osm), fc.shuffledSubarray(osm, { minLength: osm.length }))

    // Two streets for up to four relations and for the stops: equal shares are frequent.
    const crowded = fc
      .array(fc.record({ ref: fc.constantFrom(undefined, '', '24', '25', '24-N', '24-S'), ways: fc.subarray([1000, 1001], { minLength: 1 }) }), { minLength: 2, maxLength: 4 })
      .map((list) => list.map((l, i) => relation(1 + i, l.ways, l.ref)))
    const crowdedFeeds = fc
      .array(fc.record({ shortName: ref, rows: fc.array(fc.constantFrom(0, 1), { minLength: 2, maxLength: 4 }) }), { minLength: 1, maxLength: 3 })
      .map((list) => feedOf(...list.map((r, i) => ({ ...routeThrough(r.rows, r.shortName), id: `R${i}` }))))
    const byId = ({ transitLines }: Network) => [...transitLines].sort((a, b) => a.id - b.id)

    it('property: the order of the OpenStreetMap relations does not change the timetable each one gets', async () => {
      await fc.assert(
        fc.property(fc.oneof(crowded, relations).chain(shuffled), fc.oneof(crowdedFeeds, feeds), ([osm, other], list) => {
          const run = (elements: Element[]) => [applyGtfs(addContext(sector, { elements }), list, 'essai', now), addContext(applyGtfs(sector, list, 'essai', now), { elements })]
          const expected = run(osm)
          run(other).forEach((network, i) => {
            expect(byId(network)).toEqual(byId(expected[i]))
            expect(network.gtfs).toStrictEqual(expected[i].gtfs)
          })
        }),
        { numRuns: 1000 },
      )
    })

    it('property: a route without a number joins the relation with the largest share of its stops, 60% at least, then the lowest id', async () => {
      const rows = [0, 1, 2]
      const osm = fc
        .array(fc.subarray(rows, { minLength: 1 }), { minLength: 1, maxLength: 4 })
        .map((list) => list.map((served, i) => ({ id: 1 + i, served })))
        .chain((list) => fc.shuffledSubarray(list, { minLength: list.length }))
      await fc.assert(
        fc.property(osm, fc.array(fc.constantFrom(...rows), { minLength: 2, maxLength: 5 }), (list, stops) => {
          const share = (served: number[]) => stops.filter((r) => served.includes(r)).length / stops.length
          const [best] = list.filter((l) => share(l.served) >= SHARE_NEAR_STOPS).sort((a, b) => share(b.served) - share(a.served) || a.id - b.id)
          const elements = list.map((l) => relation(l.id, l.served.map((r) => 1000 + r)))
          const result = applyGtfs(addContext(sector, { elements }), feedOf(routeThrough(stops)), 'essai', now)
          expect(result.transitLines.filter((l) => l.id > -1_000_000 && l.gtfs).map((l) => l.id)).toEqual(best ? [best.id] : [])
        }),
        { numRuns: 500 },
      )
    })

    // Relation 2 passes near the three stops, relation 1 near two of them.
    const worse = relation(1, [1001])
    const better = relation(2, [1001, 1003])
    it.each([
      ['first', [better, worse]],
      ['last', [worse, better]],
    ])('gives the timetable to the relation with the larger share, listed %s', (_, elements) => {
      const result = applyGtfs(addContext(sector, { elements }), feedOf(routeThrough([1, 1, 3])), 'essai', now)
      expect(result.transitLines.filter((l) => l.gtfs).map((l) => l.id)).toEqual([2])
    })

    /** The routes of the feed by what became of them: on an OpenStreetMap line, on a created line, or left out. */
    const outcome = ({ transitLines, gtfs }: Network, list: GtfsFeed) => {
      const onOsm = timetabled(transitLines.filter((l) => l.id > -1_000_000))
      const created = timetabled(transitLines.filter((l) => l.id <= -1_000_000))
      return {
        timetables: byId({ ...sector, transitLines }).flatMap((l) => (l.id > -1_000_000 ? [[l.id, l.gtfs]] : [])),
        matched: [...onOsm].sort(),
        created: [...created].sort(),
        unmatched: list.routes.map((r) => r.id).filter((id) => !onOsm.has(id) && !created.has(id)).sort(),
        labels: [...gtfs!.unmatched].sort(),
      }
    }
    const reordered = (list: GtfsFeed) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list.routes, { minLength: list.routes.length }).map((routes) => ({ ...list, routes })))

    it('property: the order of the feed lines does not change the timetable each relation gets, nor which routes are matched, created or left out', async () => {
      await fc.assert(
        fc.property(fc.oneof(crowded, relations), fc.oneof(crowdedFeeds, feeds).chain(reordered), (elements, [list, other]) => {
          const run = (routes: GtfsFeed) => [applyGtfs(addContext(sector, { elements }), routes, 'essai', now), addContext(applyGtfs(sector, routes, 'essai', now), { elements })]
          const expected = run(list)
          run(other).forEach((network, i) => expect(outcome(network, other)).toEqual(outcome(expected[i], list)))
        }),
        { numRuns: 1000 },
      )
    })

    it('property: a numbered route never joins a relation with another number', async () => {
      await fc.assert(
        fc.property(crowded, crowdedFeeds, (elements, list) => {
          for (const line of applyGtfs(addContext(sector, { elements }), list, 'essai', now).transitLines) {
            const number = line.gtfs?.shortName
            if (line.id > -1_000_000 && number && line.ref) expect(line.ref.replace(/-[NS]$/, '')).toBe(number)
          }
        }),
        { numRuns: 500 },
      )
    })

    it('property: routes without a number competing for relations join only with 60% of their stops, and no better pair is left apart', async () => {
      const rows = [0, 1, 2]
      const osm = fc.array(fc.subarray(rows, { minLength: 1 }), { minLength: 1, maxLength: 4 })
      const lists = fc.array(fc.array(fc.constantFrom(...rows), { minLength: 2, maxLength: 5 }), { minLength: 2, maxLength: 4 })
      await fc.assert(
        fc.property(osm, lists, (served, stops) => {
          const elements = served.map((on, i) => relation(1 + i, on.map((r) => 1000 + r)))
          const list = feedOf(...stops.map((on, i) => ({ ...routeThrough(on), id: `R${i}` })))
          const lines = applyGtfs(addContext(sector, { elements }), list, 'essai', now).transitLines.filter((l) => l.id > -1_000_000)
          const share = (route: number, line: number) => stops[route].filter((r) => served[line].includes(r)).length / stops[route].length
          /** Whether the pair (a route, a relation) comes before another one: share, route_id, relation id. */
          const before = (a: [number, number], b: [number, number]) => (share(...b) - share(...a) || a[0] - b[0] || a[1] - b[1]) < 0
          const joined = lines.flatMap((l, line): [number, number][] => (l.gtfs ? [[Number(l.gtfs.routeId.slice(1)), line]] : []))
          for (const pair of joined) expect(share(...pair)).toBeGreaterThanOrEqual(SHARE_NEAR_STOPS)
          expect(new Set(joined.map(([route]) => route)).size).toBe(joined.length)
          stops.forEach((_, route) =>
            served.forEach((_, line) => {
              if (share(route, line) < SHARE_NEAR_STOPS) return
              const held = joined.filter(([r, l]) => r === route || l === line)
              expect(held.some((pair) => (pair[0] === route && pair[1] === line) || before(pair, [route, line]))).toBe(true)
            }),
          )
        }),
        { numRuns: 500 },
      )
    })

    describe('and several routes want one', () => {
      const numbered = (id: string, rows: number[], shortName = '') => ({ ...routeThrough(rows, shortName), id })
      const onOne = (ref?: string) => [relation(1, [1001], ref)]
      // Relation 1 runs on row 1, relation 2 on row 3.
      const eachSide = [relation(1, [1001], '24'), relation(2, [1003], '24')]

      it.each([
        ['two routes 24 on the same stops, the lowest route_id', onOne('24'), numbered('A', [1, 1], '24'), numbered('B', [1, 1], '24'), { 1: 'A' }],
        ['two routes without a number, the lowest route_id', onOne(), numbered('A', [1, 1]), numbered('B', [1, 1]), { 1: 'A' }],
        ['routes 5 and 7 on a relation without a number, the lowest route_id', onOne(), numbered('A', [1, 1], '5'), numbered('B', [1, 1], '7'), { 1: 'A' }],
        ['the larger share of stops over the lowest route_id', onOne(), numbered('A', [1, 1, 1, 1, 3, 3]), numbered('B', [1, 1, 1, 1, 1, 1]), { 1: 'B' }],
        ['the number over the stops', onOne('24'), numbered('A', [1, 1], '24'), numbered('B', [1, 1]), { 1: 'A' }],
        ['the number over the stops, even with its stops far from the street', onOne('24'), numbered('A', [3, 3], '24'), numbered('B', [1, 1]), { 1: 'A' }],
        ['one route 24 for every relation 24, the lowest route_id', eachSide, numbered('A', [1, 1], '24'), numbered('B', [3, 3], '24'), { 1: 'A', 2: 'A' }],
        ['one route 24 for every relation 24, the best share on one of them', eachSide, numbered('A', [1, 1, 4], '24'), numbered('B', [3, 3, 3], '24'), { 1: 'B', 2: 'B' }],
      ])('gives it by %s, in either order', (_, elements, a, b, expected) => {
        for (const list of [feedOf(a, b), feedOf(b, a)]) {
          const result = applyGtfs(addContext(sector, { elements }), list, 'essai', now)
          expect(Object.fromEntries(result.transitLines.filter((l) => l.id > -1_000_000 && l.gtfs).map((l) => [l.id, l.gtfs!.routeId]))).toEqual(expected)
          expect(result.gtfs).toMatchObject({ matched: 1, created: 1, unmatched: [] })
        }
      })
    })
  })

  it('gives the lines of OpenStreetMap alone to a sector without GTFS', async () => {
    await fc.assert(
      fc.property(relations, (osm) => {
        const result = addContext(sector, { elements: osm })
        const expected = osm.flatMap((r) =>
          r.type === 'relation' && r.members.some((m) => m.ref !== 1009)
            ? [{ id: r.id, ref: r.tags?.ref ?? '', name: r.tags?.ref ?? 'Ligne', wayIds: r.members.map((m) => m.ref) }]
            : [],
        )
        expect(result.transitLines).toStrictEqual(expected)
        expect('gtfs' in result).toBe(false)
      }),
    )
  })
})

describe('GTFS on a sector with a relation per direction', () => {
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const elements: OverpassResponse['elements'] = []
  for (let r = 0; r < 7; r++) {
    const cells = Array.from({ length: 9 }, (_, k) => [r, k - 1] as [number, number])
    elements.push({ type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential' } })
  }
  for (const [relation, way] of [[77, 1003], [78, 1004]]) {
    elements.push({ type: 'relation', id: relation, members: [{ type: 'way', ref: way, role: '' }], tags: { route: 'bus', ref: '24' } })
  }
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 6.5 * STEP]
  let result: Network
  beforeAll(async () => {
    result = applyGtfs(buildNetwork({ elements }, bbox), await readFeed(feed), 'essai')
  })

  it('keeps both directions when cycle paths join them, and leaves a relation of paths alone', async () => {
    const path = { type: 'way' as const, id: 2000, nodes: [9001, 9002], geometry: [pt(0.5, 0), pt(0.5, 3)], tags: { highway: 'cycleway' } }
    const withPaths = elements.map((e) => (e.type === 'relation' ? { ...e, members: [...e.members, { type: 'way', ref: 2000, role: '' }] } : e))
    const onPath = { type: 'relation' as const, id: 79, members: [{ type: 'way', ref: 2000, role: '' }], tags: { route: 'bus', ref: '24' } }
    const mixed = applyGtfs(buildNetwork({ elements: [...withPaths, path, onPath] }, bbox), await readFeed(feed), 'essai')
    expect(mixed.transitLines.filter((l) => l.ref === '24').map((l) => [l.id, l.gtfs?.passagesByHour[7]])).toEqual([[77, 3], [78, 3], [79, undefined]])
    expect(mixed.gtfs!.matched).toBe(1)
  })

  it('puts the timetable on both lines numbered 24 and counts the feed line once', () => {
    const lines = result.transitLines.filter((l) => l.ref === '24')
    expect(lines).toHaveLength(2)
    for (const l of lines) expect(l.gtfs!.passagesByHour[7]).toBe(3)
    expect(result.gtfs!.matched).toBe(1)
  })
})

describe('GTFS with a repeated route_id', () => {
  const ids = ['R1', 'R2', 'R3']
  const routeRow = fc.record({ id: fc.constantFrom(...ids), name: fc.constantFrom('Avenue', 'Avenue bis', 'Rue', '') })
  // Stops 0 and 1 are 111 m apart, stop 2 is 1.1 km further: the pace is known for some routes only.
  const trip = fc.record({
    route: fc.constantFrom(...ids),
    direction: fc.constantFrom('0', '1', ''),
    runs: fc.boolean(),
    start: fc.option(fc.integer({ min: 0, max: 30 * 3600 }), { nil: null }),
    legs: fc.array(fc.record({ stop: fc.integer({ min: 0, max: 2 }), after: fc.integer({ min: -600, max: 1800 }) }), { maxLength: 3 }),
  })
  const rows = fc.array(routeRow, { maxLength: 8 })
  const trips = fc.array(trip, { maxLength: 12 })
  type Row = { id: string; name: string }
  type Trip = typeof trip extends fc.Arbitrary<infer T> ? T : never

  const files = (routes: Row[], list: Trip[]): Record<string, string> => ({
    'routes.txt': ['route_id,route_short_name,route_long_name', ...routes.map((r, i) => `${r.id},${i},${r.name}`)].join('\n'),
    'stops.txt': 'stop_id,stop_lat,stop_lon\nS0,45.5,-73.6\nS1,45.501,-73.6\nS2,45.511,-73.6',
    'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260105,20260227',
    'trips.txt': ['route_id,service_id,trip_id,direction_id', ...list.map((t, i) => `${t.route},${t.runs ? 'WK' : 'OFF'},T${i},${t.direction}`)].join('\n'),
    'stop_times.txt': [
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
      ...list.flatMap((t, i) =>
        [{ stop: 0, after: 0 }, ...t.legs].map((leg, k) => {
          const time = t.start === null ? '' : clock(Math.max(0, t.start + k * leg.after))
          return `T${i},${time},${time},S${leg.stop},${k + 1}`
        }),
      ),
    ].join('\n'),
  })
  /** The trips of a route that have a departure on the day read. */
  const dated = (list: Trip[], id: string) => list.filter((t) => t.route === id && t.runs && t.start !== null)

  it('gives one route per route_id, named and ordered by its first row', async () => {
    await fc.assert(
      fc.property(rows, trips, async (routes, list) => {
        const expected = routes
          .map((r, i) => ({ id: r.id, shortName: String(i), longName: r.name }))
          .filter((r, i) => routes.findIndex((o) => o.id === r.id) === i && dated(list, r.id).length > 0)
        const got = (await readFeed(files(routes, list), '2026-01-06')).routes
        expect(got.map((r) => ({ id: r.id, shortName: r.shortName, longName: r.longName }))).toEqual(expected)
      }),
    )
  })

  it('is not changed by rows that repeat a route_id further down', async () => {
    const base = fc.uniqueArray(routeRow, { selector: (r) => r.id, minLength: 1 })
    await fc.assert(
      fc.property(base, fc.array(fc.tuple(fc.nat(), fc.nat())), trips, async (routes, repeats, list) => {
        // Each repeat goes anywhere after the row it copies, under another name and number.
        const more: (Row & { number: string })[] = routes.map((r) => ({ ...r, number: r.id }))
        for (const [which, where] of repeats) {
          const from = which % more.length
          const at = from + 1 + (where % (more.length - from))
          more.splice(at, 0, { id: more[from].id, name: `${more[from].name} bis`, number: 'x' })
        }
        const text = (all: (Row & { number: string })[]) => ({
          ...files([], list),
          'routes.txt': ['route_id,route_short_name,route_long_name', ...all.map((r) => `${r.id},${r.number},${r.name}`)].join('\n'),
        })
        expect(await readFeed(text(more), '2026-01-06')).toEqual(await readFeed(text(routes.map((r) => ({ ...r, number: r.id }))), '2026-01-06'))
      }),
    )
  })

  it('keeps every dated trip, in finite and non-negative values', async () => {
    await fc.assert(
      fc.property(rows, trips, async (routes, list) => {
        for (const r of (await readFeed(files(routes, list), '2026-01-06')).routes) {
          const mine = dated(list, r.id)
          const directions = new Set(mine.map((t) => t.direction || '0')).size
          expect(r.passagesByHour).toHaveLength(24)
          for (const n of r.passagesByHour) expect(Number.isFinite(n) && n >= 0).toBe(true)
          expect(mine.length).toBeGreaterThan(0)
          expect(r.passagesByHour.reduce((a, b) => a + b, 0) * directions).toBeCloseTo(mine.length, 8)
          if (r.minPerKm !== null) expect(Number.isFinite(r.minPerKm) && r.minPerKm >= 0).toBe(true)
        }
      }),
    )
  })

  it('does not count the buses of the OSM line twice', async () => {
    const parsed = await readFeed({
      'routes.txt': 'route_id,route_short_name,route_long_name\nR24,24,Avenue\nR24,24,Avenue bis',
      'stops.txt': 'stop_id,stop_lat,stop_lon\nA,45.5,-73.6\nB,45.501,-73.6',
      'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260105,20260227',
      'trips.txt': 'route_id,service_id,trip_id,direction_id\nR24,WK,T1,0',
      'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,07:00:00,07:00:00,A,1\nT1,07:05:00,07:05:00,B,2',
    })
    const way = [0, 1].map((k) => ({ lat: LAT0 + k * 0.001, lon: LON0 }))
    const network = buildNetwork(
      {
        elements: [
          { type: 'way', id: 1, nodes: [1, 2], geometry: way, tags: { highway: 'residential' } },
          { type: 'relation', id: 77, members: [{ type: 'way', ref: 1, role: '' }], tags: { route: 'bus', ref: '24' } },
        ],
      },
      [LON0 - STEP, LAT0 - STEP, LON0 + STEP, LAT0 + STEP],
    )
    expect(applyGtfs(network, parsed, 'essai').gtfs).toMatchObject({ matched: 1, created: 0 })
  })
})

describe('GTFS stops without a usable position', () => {
  // Stops 0 to 3 are about 111 m, 1.1 km and 2.2 km apart. A bound of the range is still a position.
  const places: [string, string][] = [['45.5', '-73.6'], ['45.501', '-73.6'], ['45.511', '-73.6'], ['45.531', '-73.6']]
  const bad = (limit: number) =>
    fc.oneof(
      fc.constantFrom('', '  ', 'abc', 'NaN', 'Infinity', '-Infinity', '1000', `${limit}.0001`, `-${limit}.0001`),
      fc.double({ noNaN: true }).filter((v) => Math.abs(v) > limit).map(String),
    )
  /** `null`: no row in stops.txt. A pair: a row with an unreadable latitude, longitude or both. */
  const damage = fc.oneof(
    fc.constant(null),
    fc.tuple(bad(90), bad(180)),
    bad(90).map((lat): [string, string] => [lat, '-73.6']),
    bad(180).map((lon): [string, string] => ['45.5', lon]),
  )
  /** For each stop, `undefined` when its position is sound. */
  const damaged = fc.tuple(...places.map(() => fc.option(damage, { nil: undefined })))
  type Damage = [string, string] | null | undefined
  // Rows come in stop_sequence order; any of them may have no time.
  const call = fc.record({ stop: fc.integer({ min: 0, max: 3 }), after: fc.integer({ min: 0, max: 900 }), timed: fc.boolean() })
  const trips = fc.array(
    fc.record({ route: fc.constantFrom('R1', 'R2'), direction: fc.constantFrom('0', '1'), start: fc.integer({ min: 0, max: 26 * 3600 }), calls: fc.array(call, { maxLength: 5 }) }),
    { maxLength: 6 },
  )
  type Trips = typeof trips extends fc.Arbitrary<infer T> ? T : never

  const files = (list: Trips, damages: Damage[], keep: (stop: number) => boolean = () => true): Record<string, string> => ({
    'routes.txt': 'route_id,route_short_name,route_long_name\nR1,1,Une\nR2,2,Deux',
    'stops.txt': [
      'stop_id,stop_lat,stop_lon',
      ...places.flatMap((place, i) => {
        const d = damages[i]
        return d === null ? [] : [`S${i},${(d ?? place).join(',')}`]
      }),
    ].join('\n'),
    'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260105,20260227',
    'trips.txt': ['route_id,service_id,trip_id,direction_id', ...list.map((t, i) => `${t.route},WK,T${i},${t.direction}`)].join('\n'),
    'stop_times.txt': [
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
      ...list.flatMap((t, i) => {
        let at = t.start
        return t.calls.flatMap((c, k) => {
          at += c.after
          const time = c.timed ? clock(at) : ''
          return keep(c.stop) ? [`T${i},${time},${time},S${c.stop},${k + 1}`] : []
        })
      }),
    ].join('\n'),
  })
  const read = (text: Record<string, string>) => readFeed(text, '2026-01-06')
  const sound: Damage[] = places.map(() => undefined)

  it('measures the pace from the first to the last positioned stop', async () => {
    const one: Trips = [{ route: 'R1', direction: '0', start: 7 * 3600, calls: [0, 300, 60].map((after, k) => ({ stop: [0, 2, 1][k], after, timed: true })) }]
    // Stops 0, 2, 1 in that order: 1223 m then 1112 m, in 5 min then 1 min.
    const pace = async (missing: number) => (await read(files(one, sound.map((_, i) => (i === missing ? null : undefined))))).routes[0].minPerKm
    expect(await pace(3)).toBeCloseTo(6 / 2.335, 2)
    expect(await pace(0)).toBeCloseTo(1 / 1.112, 2)
    expect(await pace(2)).toBeNull() // 111 m left: too short for a pace
    expect(await pace(1)).toBeCloseTo(5 / 1.223, 2)
  })

  it('reads a stop with unreadable coordinates as one missing from stops.txt', async () => {
    await fc.assert(
      fc.property(trips, damaged, async (list, damages) => {
        expect(await read(files(list, damages))).toEqual(await read(files(list, damages.map((d) => (d === undefined ? d : null)))))
      }),
      { numRuns: 300 },
    )
  })

  it('keeps the pace of the same file without the calls at unpositioned stops', async () => {
    await fc.assert(
      fc.property(trips, damaged, async (list, damages) => {
        const without = (await read(files(list, damages, (stop) => damages[stop] === undefined))).routes
        for (const r of (await read(files(list, damages))).routes) {
          expect(r.minPerKm).toBe(without.find((o) => o.id === r.id)?.minPerKm ?? null)
        }
      }),
      { numRuns: 300 },
    )
  })

  it('gives the same routes and passages whether the stops have a position or not', async () => {
    const timetable = async (text: Record<string, string>) => (await read(text)).routes.map((r) => ({ id: r.id, passagesByHour: r.passagesByHour }))
    await fc.assert(
      fc.property(trips, damaged, async (list, damages) => {
        expect(await timetable(files(list, damages))).toEqual(await timetable(files(list, sound)))
      }),
    )
  })

  it('gives only positions in range and a finite, non-negative pace', async () => {
    await fc.assert(
      fc.property(trips, damaged, async (list, damages) => {
        for (const r of (await read(files(list, damages))).routes) {
          for (const [lon, lat] of r.stops) expect(Math.abs(lon) <= 180 && Math.abs(lat) <= 90).toBe(true)
          if (r.minPerKm !== null) expect(Number.isFinite(r.minPerKm) && r.minPerKm >= 0).toBe(true)
        }
      }),
    )
  })

  it('keeps a stop on the bounds of the range', async () => {
    const one: Trips = [{ route: 'R1', direction: '0', start: 0, calls: [0, 1].map((stop) => ({ stop, after: 60, timed: true })) }]
    expect((await read(files(one, [['90', '180'], ['-90', '-180'], undefined, undefined]))).routes[0].stops).toEqual([[180, 90], [-180, -90]])
  })
})

describe('GTFS stop_times rows in any order', () => {
  // Not on one line, from about 100 m to 3 km apart: skipping or reordering a stop changes the distance.
  const places: [number, number][] = [[-73.6, 45.5], [-73.6, 45.51], [-73.599, 45.511], [-73.575, 45.502], [-73.59, 45.525]]
  const call = fc.record({
    seq: fc.nat(60),
    stop: fc.integer({ min: 0, max: places.length - 1 }),
    time: fc.option(fc.integer({ min: 0, max: 28 * 60 }).map((minutes) => minutes * 60), { nil: null }),
    positioned: fc.boolean(),
  })
  const trip = fc.record({
    route: fc.constantFrom('R1', 'R2'),
    direction: fc.constantFrom('0', '1'),
    calls: fc.uniqueArray(call, { selector: (c) => c.seq, maxLength: 7 }),
  })
  const trips = fc.array(trip, { maxLength: 5 })

  /** The rows as generated, and the same rows permuted, across trips too. */
  const permuted = trips.chain((list) => {
    // A call at an unpositioned stop names one that stops.txt does not list.
    const rows = list.flatMap((t, i) =>
      t.calls.map((c) => {
        const time = c.time === null ? '' : clock(c.time)
        return `T${i},${time},${time},${c.positioned ? 'S' : 'X'}${c.stop},${c.seq}`
      }),
    )
    return fc.record({ list: fc.constant(list), rows: fc.constant(rows), shuffled: fc.shuffledSubarray(rows, { minLength: rows.length }) })
  })

  const files = (list: { route: string; direction: string }[], rows: string[]): Record<string, string> => ({
    'routes.txt': 'route_id,route_short_name,route_long_name\nR1,1,Une\nR2,2,Deux',
    'stops.txt': ['stop_id,stop_lat,stop_lon', ...places.map(([lon, lat], i) => `S${i},${lat},${lon}`)].join('\n'),
    'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260105,20260227',
    'trips.txt': ['route_id,service_id,trip_id,direction_id', ...list.map((t, i) => `${t.route},WK,T${i},${t.direction}`)].join('\n'),
    'stop_times.txt': ['trip_id,arrival_time,departure_time,stop_id,stop_sequence', ...rows].join('\n'),
  })
  /** The order of `stops` follows the rows: it is not part of the result. */
  const unordered = (read: GtfsFeed) => ({ ...read, routes: read.routes.map((r) => ({ ...r, stops: r.stops.map(String).sort() })) })
  const read = (text: Record<string, string>) => readFeed(text, '2026-01-06')

  it('gives the same feed whatever the order of the rows', async () => {
    await fc.assert(
      fc.property(permuted, async ({ list, rows, shuffled }) => {
        expect(unordered(await read(files(list, shuffled)))).toEqual(unordered(await read(files(list, rows))))
      }),
      { numRuns: 300 },
    )
  })

  it('sums the legs between positioned stops in stop_sequence order, timed from the first to the last of them', async () => {
    await fc.assert(
      fc.property(permuted, async ({ list, shuffled }) => {
        for (const r of (await read(files(list, shuffled))).routes) {
          let seconds = 0
          let meters = 0
          for (const t of list.filter((o) => o.route === r.id)) {
            const calls = t.calls.filter((c) => c.positioned).sort((a, b) => a.seq - b.seq)
            const start = calls[0]?.time ?? null
            const end = calls.at(-1)?.time ?? null
            if (start === null || end === null || end <= start) continue
            seconds += end - start
            for (let k = 1; k < calls.length; k++) meters += haversineM(places[calls[k - 1].stop], places[calls[k].stop])
          }
          if (meters < 500) expect(r.minPerKm).toBeNull()
          else expect(r.minPerKm).toBeCloseTo(seconds / 60 / (meters / 1000), 8)
        }
      }),
      { numRuns: 300 },
    )
  })

  // Few sequences, times and stops, so that rows often share a sequence, a time or both.
  const loose = fc.record({
    seq: fc.oneof(
      { weight: 4, arbitrary: fc.nat(3).map(String) },
      { weight: 1, arbitrary: fc.constantFrom('00', '01', '9007199254740991') },
      { weight: 2, arbitrary: fc.constantFrom('', '-1', '1.5', 'Infinity', 'x', '1e3', '+1', '0x1', '9007199254740992') },
    ),
    stop: fc.integer({ min: 0, max: places.length - 1 }),
    time: fc.option(fc.integer({ min: 0, max: 40 }).map((n) => n * 600), { nil: null }),
    positioned: fc.boolean(),
  })
  const looseTrips = fc.array(
    fc.record({ route: fc.constantFrom('R1', 'R2'), direction: fc.constantFrom('0', '1'), calls: fc.array(loose, { maxLength: 7 }) }),
    { maxLength: 4 },
  )
  type Loose = typeof looseTrips extends fc.Arbitrary<infer T> ? T : never
  type LooseCall = Loose[number]['calls'][number]
  const stopId = (c: LooseCall) => `${c.positioned ? 'S' : 'X'}${c.stop}`
  const looseRows = (list: Loose) =>
    list.flatMap((t, i) =>
      t.calls.map((c) => {
        const time = c.time === null ? '' : clock(c.time)
        return `T${i},${time},${time},${stopId(c)},${c.seq}`
      }),
    )
  const loosePermuted = looseTrips.chain((list) => {
    const rows = looseRows(list)
    return fc.record({ list: fc.constant(list), rows: fc.constant(rows), shuffled: fc.shuffledSubarray(rows, { minLength: rows.length }) })
  })

  /** One row per readable sequence, in order: timed first, then earliest, then lowest `stop_id`. */
  const standing = (calls: LooseCall[]) => {
    const readable = calls.filter((c) => /^\d+$/.test(c.seq) && Number.isSafeInteger(Number(c.seq)))
    return [...new Set(readable.map((c) => Number(c.seq)))]
      .sort((a, b) => a - b)
      .map(
        (seq) =>
          readable
            .filter((c) => Number(c.seq) === seq)
            .sort((a, b) => Number(a.time === null) - Number(b.time === null) || a.time! - b.time! || stopId(a).localeCompare(stopId(b)))[0],
      )
  }

  it('gives the same feed whatever the order of rows with repeated, empty or unreadable sequences', async () => {
    await fc.assert(
      fc.property(loosePermuted, async ({ list, rows, shuffled }) => {
        expect(unordered(await read(files(list, shuffled)))).toEqual(unordered(await read(files(list, rows))))
      }),
      { numRuns: 500 },
    )
  })

  it('takes the hour, both ends of the pace and the distance from the same choice of row for a sequence', async () => {
    await fc.assert(
      fc.property(loosePermuted, async ({ list, shuffled }) => {
        const got = (await read(files(list, shuffled))).routes
        const counted = (route: string) => list.filter((t) => t.route === route && (standing(t.calls)[0]?.time ?? null) !== null)
        expect(got.map((r) => r.id)).toEqual(['R1', 'R2'].filter((id) => counted(id).length > 0))
        for (const r of got) {
          const mine = list.filter((t) => t.route === r.id)
          const directions = [...new Set(counted(r.id).map((t) => t.direction))]
          const hours = new Array(24).fill(0)
          for (const t of counted(r.id)) hours[Math.floor(standing(t.calls)[0].time! / 3600) % 24] += 1 / directions.length
          r.passagesByHour.forEach((n, h) => expect(n).toBeCloseTo(hours[h], 8))
          let seconds = 0
          let meters = 0
          for (const t of mine) {
            const calls = standing(t.calls.filter((c) => c.positioned))
            const start = calls[0]?.time ?? null
            const end = calls.at(-1)?.time ?? null
            if (start === null || end === null || end <= start) continue
            seconds += end - start
            for (let k = 1; k < calls.length; k++) meters += haversineM(places[calls[k - 1].stop], places[calls[k].stop])
          }
          if (meters < 500) expect(r.minPerKm).toBeNull()
          else expect(r.minPerKm).toBeCloseTo(seconds / 60 / (meters / 1000), 8)
          // The line serves every positioned stop of its trips, whatever the sequence of the row.
          const served = new Set(mine.flatMap((t) => t.calls.filter((c) => c.positioned).map((c) => String(places[c.stop]))))
          expect(r.stops.map(String).sort()).toEqual([...served].sort())
        }
      }),
      { numRuns: 500 },
    )
  })

  it('counts a trip at most once and gives a null or finite positive pace', async () => {
    await fc.assert(
      fc.property(loosePermuted, async ({ list, shuffled }) => {
        for (const r of (await read(files(list, shuffled))).routes) {
          const total = r.passagesByHour.reduce((a, b) => a + b, 0)
          expect(total).toBeLessThanOrEqual(list.filter((t) => t.route === r.id).length + 1e-9)
          if (r.minPerKm !== null) expect(Number.isFinite(r.minPerKm) && r.minPerKm > 0).toBe(true)
        }
      }),
      { numRuns: 500 },
    )
  })
})

describe('GTFS with a repeated stop_id or trip_id', () => {
  // Latitudes and longitudes shared between rows, and written so that text order differs from number order.
  const stopRow = fc.record({
    id: fc.constantFrom('S0', 'S1', 'S2'),
    lat: fc.constantFrom('45.5', '45.50', '45.51', '45.525', '9.5', '', 'x', '91'),
    lon: fc.constantFrom('-73.6', '-73.59', '-73.575', '', '181'),
  })
  const tripRow = fc.record({
    id: fc.constantFrom('T0', 'T1', 'T2'),
    route: fc.constantFrom('R1', 'R10', 'R2'),
    direction: fc.constantFrom('', '0', '1'),
    runs: fc.boolean(),
  })
  const call = fc.record({ stop: fc.constantFrom('S0', 'S1', 'S2'), after: fc.integer({ min: 0, max: 50 }) })
  type StopRow = Record<'id' | 'lat' | 'lon', string>
  type TripRow = typeof tripRow extends fc.Arbitrary<infer T> ? T : never
  type Calls = (typeof call extends fc.Arbitrary<infer T> ? T : never)[][]
  const feeds = fc.record({
    stops: fc.array(stopRow, { maxLength: 10 }),
    trips: fc.array(tripRow, { maxLength: 8 }),
    calls: fc.array(fc.array(call, { maxLength: 4 }), { minLength: 3, maxLength: 3 }),
  })

  /** Trip Tn leaves during hour n, so each hour of a result belongs to one `trip_id`. */
  const files = (stops: StopRow[], trips: TripRow[], calls: Calls): Record<string, string> => ({
    'routes.txt': 'route_id,route_short_name,route_long_name\nR1,1,Une\nR10,10,Dix\nR2,2,Deux',
    'stops.txt': ['stop_id,stop_lat,stop_lon', ...stops.map((s) => `${s.id},${s.lat},${s.lon}`)].join('\n'),
    'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260105,20260227',
    'trips.txt': ['route_id,service_id,trip_id,direction_id', ...trips.map((t) => `${t.route},${t.runs ? 'WK' : 'OFF'},${t.id},${t.direction}`)].join('\n'),
    'stop_times.txt': [
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
      ...calls.flatMap((list, n) => {
        let minute = 0
        return list.map((c, k) => {
          minute = k === 0 ? 0 : Math.min(59, minute + c.after)
          const time = clock(n * 3600 + minute * 60)
          return `T${n},${time},${time},${c.stop},${k + 1}`
        })
      }),
    ].join('\n'),
  })
  const read = (text: Record<string, string>) => readFeed(text, '2026-01-06')

  /** Same feed: `stops` in any order, the pace to 1e-9 relative since it is summed in the order of the trips. */
  const expectSame = (got: GtfsFeed, want: GtfsFeed) => {
    const rest = (f: typeof got) => ({ ...f, routes: f.routes.map((r) => ({ ...r, minPerKm: r.minPerKm === null, stops: r.stops.map(String).sort() })) })
    expect(rest(got)).toEqual(rest(want))
    got.routes.forEach((r, i) => {
      const pace = want.routes[i].minPerKm
      if (pace !== null) expect(Math.abs(r.minPerKm! - pace)).toBeLessThanOrEqual(1e-9 * Math.abs(pace))
    })
  }
  const shuffled = <T,>(rows: T[]) => fc.shuffledSubarray(rows, { minLength: rows.length })
  /** The rows, some of them written again identically, in any order. */
  const repeated = <T,>(rows: T[]) =>
    fc.array(fc.nat(), { maxLength: rows.length && 6 }).chain((again) => shuffled([...rows, ...again.map((i) => rows[i % rows.length])]))

  it('gives the same feed whatever the order of stops.txt and trips.txt', async () => {
    const permuted = feeds.chain((f) => fc.record({ f: fc.constant(f), stops: shuffled(f.stops), trips: shuffled(f.trips) }))
    await fc.assert(
      fc.property(permuted, async ({ f, stops, trips }) => {
        expectSame(await read(files(stops, trips, f.calls)), await read(files(f.stops, f.trips, f.calls)))
      }),
      { numRuns: 500 },
    )
  })

  it('reads the lowest position of a stop_id and the lowest route and direction of a running trip_id', async () => {
    const positioned = (s: StopRow) => s.lat !== '' && s.lon !== '' && Math.abs(Number(s.lat)) <= 90 && Math.abs(Number(s.lon)) <= 180
    const first = <T extends { id: string }>(rows: T[], order: (a: T, b: T) => number) =>
      [...rows].sort(order).filter((r, i, all) => all.findIndex((o) => o.id === r.id) === i)
    const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
    await fc.assert(
      fc.property(feeds, async ({ stops, trips, calls }) => {
        const keptStops = first(stops.filter(positioned), (a, b) => Number(a.lat) - Number(b.lat) || Number(a.lon) - Number(b.lon))
        const keptTrips = first(
          trips.filter((t) => t.runs),
          (a, b) => text(a.route, b.route) || text(a.direction || '0', b.direction || '0'),
        )
        expectSame(await read(files(stops, trips, calls)), await read(files(keptStops, keptTrips, calls)))
      }),
      { numRuns: 500 },
    )
  })

  it('counts a trip_id once, in one route', async () => {
    await fc.assert(
      fc.property(feeds, async ({ stops, trips, calls }) => {
        const got = (await read(files(stops, trips, calls))).routes
        calls.forEach((list, n) => {
          const counted = list.length > 0 && trips.some((t) => t.id === `T${n}` && t.runs)
          expect(got.filter((r) => r.passagesByHour[n] > 0)).toHaveLength(counted ? 1 : 0)
        })
      }),
      { numRuns: 500 },
    )
  })

  it('is not changed by identical rows of stops.txt or trips.txt', async () => {
    const doubled = feeds.chain((f) => fc.record({ f: fc.constant(f), stops: repeated(f.stops), trips: repeated(f.trips) }))
    await fc.assert(
      fc.property(doubled, async ({ f, stops, trips }) => {
        expectSame(await read(files(stops, trips, f.calls)), await read(files(f.stops, f.trips, f.calls)))
      }),
      { numRuns: 500 },
    )
  })

  it('is not changed by a stops.txt row without a readable position', async () => {
    const unreadable: fc.Arbitrary<StopRow> = fc.record({
      id: fc.constantFrom('S0', 'S1', 'S2'),
      lat: fc.constantFrom('', 'x', '91', '-91'),
      lon: fc.constantFrom('-73.6', '', '181'),
    })
    const added = feeds.chain((f) =>
      fc.array(unreadable, { maxLength: 4 }).chain((rows) => fc.record({ f: fc.constant(f), stops: shuffled<StopRow>([...f.stops, ...rows]), rows: fc.constant(rows) })),
    )
    await fc.assert(
      fc.property(added, async ({ f, stops, rows }) => {
        expectSame(await read(files(stops, f.trips, f.calls)), await read(files(stops.filter((s) => !rows.includes(s)), f.trips, f.calls)))
      }),
      { numRuns: 500 },
    )
  })

  it('is not changed by a trips.txt row whose service does not run that day', async () => {
    await fc.assert(
      fc.property(feeds, async ({ stops, trips, calls }) => {
        const running = trips.filter((t) => t.runs)
        expectSame(await read(files(stops, trips, calls)), await read(files(stops, running, calls)))
      }),
      { numRuns: 500 },
    )
  })
})

describe('GTFS calendar exceptions', () => {
  const services = ['S0', 'S1', 'S2']
  // Monday 5 to Friday 16 January 2026, and the 6th as often as all the others so that rows meet on one pair.
  const date = fc.oneof(fc.constant(6), fc.integer({ min: 5, max: 16 })).map((d) => `202601${String(d).padStart(2, '0')}`)
  const exception = fc.record({ service: fc.constantFrom(...services), date, type: fc.constantFrom('1', '2', '1', '2', '', '0', '3') })
  const period = fc.record({
    service: fc.constantFrom(...services),
    days: fc.array(fc.constantFrom('0', '1'), { minLength: 7, maxLength: 7 }),
    start: date,
    end: date,
  })
  type Exception = Record<'service' | 'date' | 'type', string>
  type Period = { service: string; days: string[]; start: string; end: string }
  const calendars = fc.record({ periods: fc.array(period, { maxLength: 5 }), exceptions: fc.array(exception, { maxLength: 10 }) })

  /** One route and one trip per service: the routes of a feed are the services running on its date. */
  const files = (periods: Period[], exceptions: Exception[]): Record<string, string> => ({
    'routes.txt': ['route_id,route_short_name,route_long_name', ...services.map((s) => `${s},${s},${s}`)].join('\n'),
    'stops.txt': 'stop_id,stop_lat,stop_lon\nA,45.5,-73.6',
    'trips.txt': ['route_id,service_id,trip_id', ...services.map((s) => `${s},${s},T${s}`)].join('\n'),
    'stop_times.txt': ['trip_id,departure_time,stop_id,stop_sequence', ...services.map((s) => `T${s},07:00:00,A,1`)].join('\n'),
    'calendar.txt': [
      'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
      ...periods.map((p) => [p.service, ...p.days, p.start, p.end].join(',')),
    ].join('\n'),
    'calendar_dates.txt': ['service_id,date,exception_type', ...exceptions.map((e) => `${e.service},${e.date},${e.type}`)].join('\n'),
  })
  /** The date and routes of a feed, or why it is refused. */
  const outcome = async (text: Record<string, string>, onDate?: string) => {
    try {
      return await readFeed(text, onDate)
    } catch (error) {
      return (error as Error).message
    }
  }
  const onDates = [undefined, '2026-01-06']
  const shuffled = <T,>(rows: T[]) => fc.shuffledSubarray(rows, { minLength: rows.length })

  it.each([
    ['1', '2'],
    ['2', '1'],
  ])('does not run a service with exceptions %s then %s on the same date', async (first, second) => {
    const weekdays = { service: 'S0', days: ['1', '1', '1', '1', '1', '0', '0'], start: '20260105', end: '20260227' }
    const rows = [first, second].map((type) => ({ service: 'S0', date: '20260106', type }))
    expect((await readFeed(files([weekdays], rows), '2026-01-06')).routes).toEqual([])
  })

  it('gives the same feed whatever the order of calendar.txt and calendar_dates.txt', async () => {
    const permuted = calendars.chain((c) => fc.record({ c: fc.constant(c), periods: shuffled(c.periods), exceptions: shuffled(c.exceptions) }))
    await fc.assert(
      fc.property(permuted, async ({ c, periods, exceptions }) => {
        for (const onDate of onDates) expect(await outcome(files(periods, exceptions), onDate)).toEqual(await outcome(files(c.periods, c.exceptions), onDate))
      }),
      { numRuns: 1000 },
    )
  })

  it('is not changed by identical rows of calendar_dates.txt', async () => {
    const doubled = calendars.chain((c) =>
      fc
        .array(fc.tuple(fc.nat(), fc.nat()), { maxLength: c.exceptions.length && 6 })
        .map((again) => {
          const rows = [...c.exceptions]
          for (const [from, to] of again) rows.splice(to % (rows.length + 1), 0, c.exceptions[from % c.exceptions.length])
          return { c, rows }
        }),
    )
    await fc.assert(
      fc.property(doubled, async ({ c, rows }) => {
        for (const onDate of onDates) expect(await outcome(files(c.periods, rows), onDate)).toEqual(await outcome(files(c.periods, c.exceptions), onDate))
      }),
      { numRuns: 1000 },
    )
  })

  it('runs the services of calendar.txt, plus the additions, minus the removals', async () => {
    await fc.assert(
      fc.property(calendars, date, async ({ periods, exceptions }, key) => {
        const onDate = `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6)}`
        const weekday = (new Date(onDate).getUTCDay() + 6) % 7 // Monday first, as the columns of calendar.txt
        const has = (service: string, type: string) => exceptions.some((e) => e.service === service && e.date === key && e.type === type)
        const running = services.filter(
          (s) => (periods.some((p) => p.service === s && p.days[weekday] === '1' && p.start <= key && key <= p.end) || has(s, '1')) && !has(s, '2'),
        )
        expect((await readFeed(files(periods, exceptions), onDate)).routes.map((r) => r.id)).toEqual(running)
      }),
      { numRuns: 1000 },
    )
  })
})

describe('CSV stream', () => {
  const text = '﻿a,b,c\r\n1,"x, ""y""",3\r\n\r\n"multi\nline",,\n7,8,9'
  const parse = (chunks: string[]) => {
    const rows: string[][] = []
    const csv = new CsvParser((r) => rows.push(r))
    for (const c of chunks) csv.write(c)
    csv.end()
    return rows
  }

  it('gives the same rows whatever the chunk size, even with quotes and CRLF cut in two', () => {
    const whole = parse([text])
    expect(whole).toEqual([['a', 'b', 'c'], ['1', 'x, "y"', '3'], ['multi\nline', '', ''], ['7', '8', '9']])
    expect(parse([...text])).toEqual(whole)
  })
})

describe('bus lines only', () => {
  it('takes 3 and 700 to 799 as buses, and an empty or missing type too', () => {
    for (const type of ['3', '700', '715', '799', ' 3 ', '', ' ', undefined]) expect(isBusRouteType(type), String(type)).toBe(true)
    for (const type of ['0', '1', '2', '4', '11', '200', '699', '800', '1501', '3.0', '-3', 'bus', '03x']) expect(isBusRouteType(type), type).toBe(false)
  })

  // The STM has 4 metro lines (type 1), the trains of exo are type 2, shared taxis of exo type 1501, the RTL uses 700.
  const typed: Record<string, string> = {
    ...feed,
    'routes.txt': [
      'route_id,route_short_name,route_long_name,route_type',
      'R24,24,"Avenue, est",3',
      'R25,25,Rue cinq,700',
      'R30,30,Lointaine,1',
      'R99,99,Fin de semaine,2',
    ].join('\n'),
  }

  it('leaves out metro, train and shared taxi lines, from a stored or a deflated zip', async () => {
    expect((await readFeed(typed)).routes.map((r) => r.id)).toEqual(['R24', 'R25'])
    expect((await readGtfsZip(await zipOf(typed))).routes.map((r) => r.id)).toEqual(['R24', 'R25'])
  })

  it('keeps every value of the bus lines it keeps', async () => {
    const all = await readFeed(feed)
    expect(await readFeed(typed)).toEqual({ ...all, routes: all.routes.filter((r) => r.id === 'R24' || r.id === 'R25') })
  })

  /** A random small feed: lines of random types, their trips on one weekday service, some trips of unknown lines. */
  const randomFeed = fc
    .record({
      stops: fc.array(fc.tuple(fc.integer({ min: -60, max: 60 }), fc.integer({ min: -60, max: 60 })), { minLength: 1, maxLength: 6 }),
      routes: fc.uniqueArray(
        fc.record({ id: fc.constantFrom('R1', 'R2', 'R3', 'R4', 'R5', '1', 'x"y'), type: fc.constantFrom('3', '700', '799', '1', '2', '4', '1501', '', ' 3') }),
        { selector: (r) => r.id, maxLength: 5 },
      ),
      trips: fc.array(
        fc.record({
          route: fc.constantFrom('R1', 'R2', 'R3', 'R4', 'R5', '1', 'x"y', 'inconnue'),
          direction: fc.constantFrom('0', '1', ''),
          start: fc.integer({ min: 0, max: 27 * 3600 }),
          stops: fc.array(fc.nat({ max: 5 }), { minLength: 1, maxLength: 5 }),
          step: fc.integer({ min: 0, max: 900 }),
        }),
        { maxLength: 12 },
      ),
      typeColumn: fc.boolean(),
    })
    .map(({ stops, routes, trips, typeColumn }) => {
      const quote = (v: string) => `"${v.replaceAll('"', '""')}"`
      const hms = (t: number) => [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60].map((n) => String(n).padStart(2, '0')).join(':')
      const routesTxt = (typeOf: (type: string) => string) =>
        [
          typeColumn ? 'route_id,route_short_name,route_long_name,route_type' : 'route_id,route_short_name,route_long_name',
          ...routes.map((r) => [quote(r.id), quote(`L${r.id}`), 'Nom', ...(typeColumn ? [typeOf(r.type)] : [])].join(',')),
        ].join('\n')
      const files: Record<string, string> = {
        'routes.txt': routesTxt((type) => type),
        'stops.txt': ['stop_id,stop_lat,stop_lon', ...stops.map(([a, b], i) => `S${i},${LAT0 + a * STEP},${LON0 + b * STEP}`)].join('\n'),
        'calendar.txt': ['service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date', 'WK,1,1,1,1,1,0,0,20260105,20260227'].join('\n'),
        'trips.txt': ['route_id,service_id,trip_id,direction_id', ...trips.map((t, i) => `${quote(t.route)},WK,T${i},${t.direction}`)].join('\n'),
        'stop_times.txt': [
          'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
          ...trips.flatMap((t, i) => t.stops.map((s, k) => `T${i},${hms(t.start + k * t.step)},${hms(t.start + k * t.step)},S${s % stops.length},${k + 1}`)),
        ].join('\n'),
      }
      const bus = new Set<string>(routes.filter((r) => !typeColumn || isBusRouteType(r.type)).map((r) => r.id))
      return { files, allBus: { ...files, 'routes.txt': routesTxt(() => '3') }, bus }
    })

  it('gives 24 finite counts of 0 or more per line, and the filter changes no value of a line it keeps', async () => {
    await fc.assert(
      fc.property(randomFeed, async ({ files, allBus, bus }) => {
        const read = await readFeed(files)
        for (const r of read.routes) {
          expect(r.passagesByHour).toHaveLength(24)
          for (const v of r.passagesByHour) expect(Number.isFinite(v) && v >= 0, String(v)).toBe(true)
          expect(r.minPerKm === null || (Number.isFinite(r.minPerKm) && r.minPerKm >= 0)).toBe(true)
        }
        const every = await readFeed(allBus)
        expect(read).toEqual({ ...every, routes: every.routes.filter((r) => bus.has(r.id)) })
      }),
    )
  })
})

describe('zip reader', () => {
  it('reads stored and deflated entries', async () => {
    const text = 'a,b\n1,2\n'
    const zip = await zipOf({ 'stops.txt': text, 'trips.txt': text }, (path) => (path === 'stops.txt' ? 8 : 0))
    expect(await readZipText(zip, () => true)).toEqual({ 'stops.txt': text, 'trips.txt': text })
    expect(await readZipText(zip, (n) => n === 'trips.txt')).toEqual({ 'trips.txt': text })
  })

  it('gives back the text of every entry, under its base name', async () => {
    // Two limits of the reader: it keeps the base name only, and its TextDecoder drops a leading byte order mark.
    // A lone surrogate does not survive UTF-8 either.
    const decodable = (s: string) => new TextDecoder().decode(new TextEncoder().encode(s)) === s
    const entry = fc.record({
      folder: fc.constantFrom('', 'xl/', 'a/b/'),
      name: fc.oneof(fc.constant('__proto__'), fc.string({ unit: 'binary', minLength: 1, maxLength: 12 })).filter((s) => !s.includes('/') && decodable(s)),
      text: fc.string({ unit: 'binary', maxLength: 200 }).filter(decodable),
      method: fc.constantFrom<0 | 8>(0, 8),
    })
    await fc.assert(
      fc.property(fc.uniqueArray(entry, { selector: (e) => e.name, maxLength: 6 }), async (entries) => {
        const methods = new Map(entries.map((e) => [e.folder + e.name, e.method]))
        const zip = await zipOf(Object.fromEntries(entries.map((e) => [e.folder + e.name, e.text])), (path) => methods.get(path)!)
        expect(await readZipText(zip, () => true)).toEqual(Object.fromEntries(entries.map((e) => [e.name, e.text])))
      }),
    )
  })

  it('gives back an entry named __proto__ like any other', async () => {
    const zip = await zipOf(Object.fromEntries([['a/__proto__', 'x'], ['constructor', 'y']]))
    const read = await readZipText(zip, () => true)
    expect(Object.keys(read)).toEqual(['__proto__', 'constructor'])
    expect(read['__proto__']).toBe('x')
  })

  it('has one own key per wanted base name, and reads any other name as undefined, even one Object inherits', async () => {
    const name = fc.oneof(fc.constantFrom(...Object.getOwnPropertyNames(Object.prototype)), fc.constantFrom('n.txt', 'm.txt'))
    const path = fc.tuple(fc.constantFrom('', 'a/', 'b/'), name).map(([folder, base]) => folder + base)
    await fc.assert(
      fc.property(fc.uniqueArray(path, { maxLength: 6 }), fc.array(name), fc.array(name), async (paths, wanted, asked) => {
        const zip = await zipOf(Object.fromEntries(paths.map((p) => [p, p])))
        const read = await readZipText(zip, (n) => wanted.includes(n))
        const kept = new Set(paths.map((p) => p.split('/').pop()!).filter((n) => wanted.includes(n)))
        expect(Object.keys(read).sort()).toEqual([...kept].sort())
        for (const n of [...asked, '__proto__', 'constructor', 'toString']) if (!kept.has(n)) expect(read[n]).toBeUndefined()
      }),
    )
  })
})

describe('zip reader, damaged archive', () => {
  it('fails with a message in French, whatever the cut or the altered bytes, in both readers', async () => {
    const zip = new Uint8Array(await zipOf({ 'stops.txt': 'stop_id,stop_lat,stop_lon\na,45.5,-73.6\n'.repeat(20), 'routes.txt': 'route_id\nr\n' }))
    const message = /^(Archive zip abîmée|Ce fichier n’est pas une archive zip|Compression zip non prise en charge|Format ZIP64 non pris en charge|Il manque )/
    const said = async (read: () => Promise<unknown>) => {
      try {
        await read()
      } catch (error) {
        expect((error as Error).message).toMatch(message)
      }
    }
    const altered = fc.array(fc.tuple(fc.nat(zip.length - 1), fc.nat(255)), { maxLength: 4 })
    await fc.assert(
      fc.property(altered, fc.nat(zip.length), async (bytes, length) => {
        const copy = zip.slice()
        for (const [at, value] of bytes) copy[at] = value
        for (const file of [copy, copy.slice(0, length), copy.slice(length)]) {
          await said(() => readZipText(file.buffer, () => true))
          await said(async () => {
            const stream = zipTextStream(file.buffer, 'stops.txt')
            if (!stream) throw new Error('Il manque stops.txt')
            await new Response(stream.pipeThrough(new TextEncoderStream())).text()
          })
        }
      }),
      // The deflated data of the first entry starts after its header: an invalid block type there.
      { examples: [[[[39, 0xff]], 0]] },
    )
  })
})

describe('zip reader, altered directory', () => {
  it('never reads the text of an entry from a wrong place, compressed or not', async () => {
    for (const method of [0, 8] as const) {
      const zip = await zipOf({ 'stops.txt': 'stop_id,stop_lat,stop_lon\na,45.5,-73.6\n' }, () => method)
      const directory = new DataView(zip).getUint32(zip.byteLength - 6, true)
      await fc.assert(
        fc.property(fc.integer({ min: 1, max: zip.byteLength }), async (start) => {
          const altered = zip.slice(0)
          new DataView(altered).setUint32(directory + 42, start, true)
          await expect(readZipText(altered, () => true)).rejects.toThrow('Archive zip abîmée')
        }),
        { examples: [[5]] },
      )
    }
  })

  it('says that ZIP64 is not supported, rather than asking for another download', async () => {
    const zip = await zipOf({ 'stops.txt': 'stop_id\n' })
    new DataView(zip).setUint32(zip.byteLength - 6, 0xffffffff, true)
    await expect(readZipText(zip, () => true)).rejects.toThrow('ZIP64')
  })
})

describe('zip reader, duplicate base names', () => {
  /** The text of one entry through the streaming reader, null when the archive has no such name. */
  const streamed = async (zip: ArrayBuffer, name: string) => {
    const stream = zipTextStream(zip, name)
    return stream && (await new Response(stream.pipeThrough(new TextEncoderStream())).text())
  }

  /** Writes a method into one header of the central directory, the one both readers go by. */
  const setCentralMethod = (zip: ArrayBuffer, index: number, method: number) => {
    const view = new DataView(zip)
    let p = view.getUint32(zip.byteLength - 22 + 16, true)
    for (let k = 0; k < index; k++) p += 46 + view.getUint16(p + 28, true)
    view.setUint16(p + 10, method, true)
  }

  const names = ['n.txt', 'm.txt', 'workbook.xml', 'constructor', '__proto__']
  const folders = ['', 'a/', 'b/', 'c/d/']
  const method = fc.constantFrom<0 | 8>(0, 8)
  const file = fc.record({ folder: fc.constantFrom(...folders), name: fc.constantFrom(...names), method })
  // The same name in two folders at least, plus other files, in any order. Every text starts with its path, so two entries
  // never read alike.
  const archive = fc
    .tuple(fc.constantFrom(...names), fc.uniqueArray(fc.constantFrom(...folders), { minLength: 2 }), fc.array(file, { maxLength: 5 }), method, method)
    .chain(([name, twice, others, first, second]) => {
      const all = [...twice.map((folder, i) => ({ folder, name, method: i ? second : first })), ...others]
      const files = [...new Map(all.map((f) => [f.folder + f.name, f])).values()]
      return fc.shuffledSubarray(files, { minLength: files.length })
    })
    .map((files) => files.map((f) => ({ ...f, path: f.folder + f.name, text: `${f.folder}${f.name} é\n` })))
  type Files = typeof archive extends fc.Arbitrary<infer T> ? T : never
  const zipFiles = (files: Files) => {
    const methods = new Map(files.map((f) => [f.path, f.method]))
    return zipOf(Object.fromEntries(files.map((f) => [f.path, f.text])), (path) => methods.get(path)!)
  }
  /** What each name must read: its first entry in the central directory. */
  const firstTexts = (files: Files) => new Map([...files].reverse().map((f) => [f.name, f.text]))

  it('keeps the first of two entries with the same base name in both readers', async () => {
    const zip = await zipOf({ 'a/n.txt': 'premier', 'b/n.txt': 'second' })
    expect(await readZipText(zip, () => true)).toEqual({ 'n.txt': 'premier' })
    expect(await streamed(zip, 'n.txt')).toBe('premier')
  })

  it('picks the same entry in both readers, whatever the filter and the compression', async () => {
    await fc.assert(
      fc.property(archive, fc.subarray(names), async (files, wanted) => {
        const zip = await zipFiles(files)
        const first = firstTexts(files)
        const read = await readZipText(zip, (n) => wanted.includes(n))
        // A name the archive does not hold gives no key on one side and null on the other.
        expect(read).toEqual(Object.fromEntries([...first].filter(([name]) => wanted.includes(name))))
        for (const name of names) expect(await streamed(zip, name)).toBe(first.get(name) ?? null)
      }),
    )
  })

  it('never decompresses an entry it leaves out, even one of an unsupported method', async () => {
    await fc.assert(
      fc.property(archive, fc.integer({ min: 1, max: 65535 }).filter((m) => m !== 8), async (files, unsupported) => {
        const zip = await zipFiles(files)
        files.forEach((f, i) => {
          if (files.findIndex((g) => g.name === f.name) !== i) setCentralMethod(zip, i, unsupported)
        })
        const first = firstTexts(files)
        expect(await readZipText(zip, () => true)).toEqual(Object.fromEntries(first))
        for (const [name, text] of first) expect(await streamed(zip, name)).toBe(text)
      }),
    )
  })

  it('does not fail on a second entry of an unsupported method', async () => {
    const zip = await zipOf({ 'a/n.txt': 'premier', 'b/n.txt': 'second' })
    setCentralMethod(zip, 1, 99)
    expect(await readZipText(zip, () => true)).toEqual({ 'n.txt': 'premier' })
    expect(await streamed(zip, 'n.txt')).toBe('premier')
  })
})

describe('GTFS with oversized hours', () => {
  const two = (n: number) => String(n).padStart(2, '0')
  const digits = (min: number, max: number) => fc.string({ unit: fc.constantFrom(...'0123456789'), minLength: min, maxLength: max })
  /** `seconds` is what the reader must make of the text, null when it is unreadable. */
  type Time = { text: string; seconds: number | null }
  const readable: fc.Arbitrary<Time> = fc
    .tuple(digits(1, 3), fc.integer({ min: 0, max: 99 }), fc.integer({ min: 0, max: 99 }))
    .map(([h, m, s]) => ({ text: `${h}:${two(m)}:${two(s)}`, seconds: Number(h) * 3600 + m * 60 + s }))
  // From 4 digits to far past the length where the number of seconds stops being finite.
  const oversized: fc.Arbitrary<Time> = fc
    .oneof(digits(4, 420), fc.constantFrom(4, 300, 304, 305, 400).map((n) => '9'.repeat(n)))
    .map((h) => ({ text: `${h}:00:00`, seconds: null }))
  const time = fc.oneof(readable, oversized, fc.constantFrom<Time>({ text: 'abc', seconds: null }, { text: '', seconds: null }))
  const call = fc.record({ arrival: time, departure: time })
  const trips = fc.array(
    fc.record({ route: fc.constantFrom('R1', 'R2'), direction: fc.constantFrom('0', '1'), first: call, last: call }),
    { minLength: 1, maxLength: 8 },
  )
  type Trips = typeof trips extends fc.Arbitrary<infer T> ? T : never

  // The two stops are about 1.1 km apart: every counted trip with both times has a pace.
  const files = (list: Trips, write: (t: Time) => string = (t) => t.text): Record<string, string> => ({
    'routes.txt': 'route_id,route_short_name,route_long_name\nR1,1,Une\nR2,2,Deux',
    'stops.txt': 'stop_id,stop_lat,stop_lon\nA,45.5,-73.6\nB,45.51,-73.6',
    'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260105,20260227',
    'trips.txt': ['route_id,service_id,trip_id,direction_id', ...list.map((t, i) => `${t.route},WK,T${i},${t.direction}`)].join('\n'),
    'stop_times.txt': [
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
      ...list.flatMap((t, i) => [
        `T${i},${write(t.first.arrival)},${write(t.first.departure)},A,1`,
        `T${i},${write(t.last.arrival)},${write(t.last.departure)},B,2`,
      ]),
    ].join('\n'),
  })
  const read = (text: Record<string, string>) => readFeed(text, '2026-01-06')
  /** The departure field, or the arrival one when it is empty. */
  const used = (c: Trips[number]['first']) => (c.departure.text ? c.departure : c.arrival).seconds
  const departing = (list: Trips, route: string) => list.filter((t) => t.route === route && used(t.first) !== null)

  it('reads an hour of 4 digits or more like any unreadable text', async () => {
    await fc.assert(
      fc.property(trips, async (list) => {
        const abc = (t: Time) => (t.seconds === null && t.text ? 'abc' : t.text)
        expect(await read(files(list))).toEqual(await read(files(list, abc)))
      }),
    )
  })

  it('gives each route at least one passage and a finite or null pace', async () => {
    await fc.assert(
      fc.property(trips, async (list) => {
        for (const r of (await read(files(list))).routes) {
          expect(r.passagesByHour.reduce((a, b) => a + b, 0)).toBeGreaterThan(0)
          if (r.minPerKm !== null) expect(Number.isFinite(r.minPerKm)).toBe(true)
        }
      }),
    )
  })

  it('counts each trip with a readable departure once, at its hour of the day', async () => {
    await fc.assert(
      fc.property(trips, async (list) => {
        const got = (await read(files(list))).routes
        expect(got.map((r) => r.id)).toEqual(['R1', 'R2'].filter((id) => departing(list, id).length > 0))
        for (const r of got) {
          const mine = departing(list, r.id)
          const directions = new Set(mine.map((t) => t.direction)).size
          const hours = new Array(24).fill(0)
          for (const t of mine) hours[Math.floor(used(t.first)! / 3600) % 24]++
          expect(r.passagesByHour).toEqual(hours.map((n) => n / directions))
        }
      }),
    )
  })

  it('takes the pace from hours of 1 to 3 digits, past 24 h too', async () => {
    await fc.assert(
      fc.property(readable, readable, async (a, b) => {
        const [from, to] = a.seconds! < b.seconds! ? [a, b] : [b, a]
        fc.pre(from.seconds! < to.seconds!)
        const trip: Trips[number] = { route: 'R1', direction: '0', first: { arrival: from, departure: from }, last: { arrival: to, departure: to } }
        const [route] = (await read(files([trip]))).routes
        const km = haversineM([-73.6, 45.5], [-73.6, 45.51]) / 1000
        expect(route.minPerKm).toBeCloseTo((to.seconds! - from.seconds!) / 60 / km, 6)
        expect(route.passagesByHour[Math.floor(from.seconds! / 3600) % 24]).toBe(1)
      }),
    )
  })
})

describe('GTFS stops measured to the line of a street', () => {
  type Metres = [number, number]
  const box: [number, number, number, number] = [-73.63, 45.48, -73.57, 45.52]
  const ky = (6_371_008.8 * Math.PI) / 180
  const kx = ky * Math.cos((45.5 * Math.PI) / 180)
  /** Metres east and north of the middle of the sector. */
  const at = ([x, y]: Metres): [number, number] => [-73.6 + x / kx, 45.5 + y / ky]

  type Tags = Record<string, string>
  /** A cycle path. `from` starts it on a vertex of a street, with the node they share in OpenStreetMap. */
  type Path = { line: Metres[]; tags?: Tags; from?: { street: number; vertex: number } }

  const sectorOf = (streets: Metres[][], relation: number[] = [], paths: Path[] = [], pathMembers: number[] = [], streetTags: Tags[] = [], relationTags: Tags = {}) => {
    const way = (id: number, line: Metres[], nodes: number[], tags: Tags): OverpassResponse['elements'][number] => ({
      type: 'way',
      id,
      nodes,
      geometry: line.map((p) => ({ lon: at(p)[0], lat: at(p)[1] })),
      tags,
    })
    const nodeOf = (street: number, vertex: number) => (street + 1) * 1000 + vertex
    // Paths come first, so that every street has other segment indexes than without them.
    const elements = paths.map(({ line, tags, from }, i) => {
      const nodes = line.map((_, k) => (i + 101) * 1000 + k)
      const points = [...line]
      if (from && streets.length > 0) {
        const street = from.street % streets.length
        const vertex = from.vertex % streets[street].length
        nodes[0] = nodeOf(street, vertex)
        points[0] = streets[street][vertex]
      }
      return way(2000 + i, points, nodes, tags ?? { highway: 'cycleway' })
    })
    elements.push(...streets.map((street, i) => way(1000 + i, street, street.map((_, k) => nodeOf(i, k)), streetTags[i] ?? { highway: 'residential' })))
    const members = [...relation.map((i) => 1000 + i), ...pathMembers.map((i) => 2000 + i)]
    if (members.length > 0) elements.push({ type: 'relation', id: 1, members: members.map((ref) => ({ type: 'way', ref, role: '' })), tags: { route: 'bus', ...relationTags } })
    return buildNetwork({ elements }, box)
  }
  const flow = (routes: Metres[][]) => ({
    serviceDate: '2026-01-06',
    routes: routes.map((stops, i) => ({ id: `R${i}`, shortName: `${i}`, longName: '', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: stops.map(at) })),
  })
  const apply = (network: ReturnType<typeof sectorOf>, routes: Metres[][]) => applyGtfs(network, flow(routes), 'essai', new Date('2026-01-01T00:00:00Z'))

  /** Metres from a point to a street, worked out here: the reference the import is held to. */
  const toStreet = ([px, py]: Metres, street: Metres[]) =>
    Math.min(
      ...street.slice(1).map(([bx, by], k) => {
        const [ax, ay] = street[k]
        const len2 = (bx - ax) ** 2 + (by - ay) ** 2
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2))
        return Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay))
      }),
    )
  const nearest = (p: Metres, streets: Metres[][]) => Math.min(...streets.map((s) => toStreet(p, s)))
  /** Away from the 40 m limit by more than rounding can move a distance. */
  const clear = (d: number) => Math.abs(d - 40) > 0.1
  /** The streets at the shortest distance from a point: more than one at a tie. */
  const closest = (p: Metres, streets: Metres[][]) => streets.flatMap((s, i) => (toStreet(p, s) <= nearest(p, streets) + 0.01 ? [1000 + i] : []))

  // Integers: fc.double draws mostly tiny values, which would keep every stop at a vertex.
  const fraction = fc.integer({ min: 0, max: 1000 }).map((n) => n / 1000)
  const coord = fc.integer({ min: -600, max: 600 })
  const vertex = fc.tuple(coord, coord)
  // Short and long streets, which cross each other.
  const street = fc.oneof(
    fc.array(vertex, { minLength: 2, maxLength: 4 }),
    fc.tuple(vertex, fc.integer({ min: -60, max: 60 }), fc.integer({ min: -60, max: 60 })).map(([[x, y], dx, dy]): Metres[] => [[x, y], [x + dx, y + dy]]),
  ).filter((line) => line.slice(1).every(([x, y], k) => x !== line[k][0] || y !== line[k][1]))
  const streets = fc.array(street, { minLength: 1, maxLength: 5 })
  // A stop beside a drawn street, on either side of 40 m, or anywhere.
  const beside = fc.record({ street: fc.nat(), piece: fc.nat(), t: fraction, dx: fc.integer({ min: -60, max: 60 }), dy: fc.integer({ min: -60, max: 60 }) })
  const spot = fc.oneof({ weight: 4, arbitrary: beside }, { weight: 1, arbitrary: vertex })
  const place = (list: Metres[][], s: Metres | { street: number; piece: number; t: number; dx: number; dy: number }): Metres => {
    if (Array.isArray(s)) return s
    const line = list[s.street % list.length]
    const k = s.piece % (line.length - 1)
    return [line[k][0] + (line[k + 1][0] - line[k][0]) * s.t + s.dx, line[k][1] + (line[k + 1][1] - line[k][1]) * s.t + s.dy]
  }
  const spots = fc.array(spot, { minLength: 2, maxLength: 5 })
  const scene = fc.tuple(streets, fc.array(spots, { minLength: 1, maxLength: 3 })).map(([list, routes]) => ({ list, routes: routes.map((r) => r.map((s) => place(list, s))) }))

  it('creates a line on a straight street whose stops are between its two vertices', () => {
    const elements: OverpassResponse['elements'] = [
      { type: 'way', id: 1, nodes: [1, 2], geometry: [{ lat: 45.5, lon: -73.6 }, { lat: 45.5, lon: -73.596 }], tags: { highway: 'residential' } },
    ]
    const network = buildNetwork({ elements }, [-73.601, 45.499, -73.595, 45.501])
    const route = { id: 'R24', shortName: '24', longName: '', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: [[-73.599, 45.5], [-73.597, 45.5]] as [number, number][] }
    const result = applyGtfs(network, { serviceDate: '2026-01-06', routes: [route] }, 'essai')
    expect(result.gtfs).toMatchObject({ created: 1, matched: 0, unmatched: [] })
    expect(result.transitLines.map((l) => l.wayIds)).toEqual([[1]])
  })

  it('counts a stop less than 40 m beside any part of a street as on the network', async () => {
    const stop = fc.record({ along: fraction, aside: fc.integer({ min: -399, max: 399 }).map((n) => n / 10) })
    await fc.assert(
      fc.property(fc.integer({ min: 20, max: 2000 }), fc.integer({ min: 0, max: 179 }).map((deg) => (deg * Math.PI) / 180), stop, (length, angle, a) => {
        const [ux, uy] = [Math.cos(angle), Math.sin(angle)]
        const beside = ({ along, aside }: typeof a): Metres => [ux * length * (along - 0.5) - uy * aside, uy * length * (along - 0.5) + ux * aside]
        const line: Metres[] = [[(-ux * length) / 2, (-uy * length) / 2], [(ux * length) / 2, (uy * length) / 2]]
        const result = apply(sectorOf([line]), [[beside(a), beside(a)]])
        expect(result.gtfs).toMatchObject({ created: 1, unmatched: [] })
        expect(result.transitLines[0].wayIds).toEqual([1000])
      }),
    )
  })

  it('creates a line only from stops within 40 m of a street, each on the nearest one, and counts every feed line once', async () => {
    await fc.assert(
      fc.property(scene, ({ list, routes }) => {
        fc.pre(routes.flat().every((p) => clear(nearest(p, list))))
        const result = apply(sectorOf(list), routes)
        const { matched, created, unmatched } = result.gtfs!
        expect(matched + created + unmatched.length).toBe(routes.length)
        for (const line of result.transitLines) expect(new Set(line.wayIds).size).toBe(line.wayIds.length)
        routes.forEach((stops) => {
          const own = apply(sectorOf(list), [stops])
          const on = stops.filter((p) => nearest(p, list) <= 40)
          if (on.length === 0) {
            expect(own.gtfs).toMatchObject({ created: 0, unmatched: ['0'] })
            return
          }
          const ways = own.transitLines[0].wayIds
          for (const p of on) expect(closest(p, list).some((way) => ways.includes(way))).toBe(true)
          for (const way of ways) expect(on.some((p) => closest(p, list).includes(way))).toBe(true)
        })
        const again = apply(result, routes)
        expect(again.transitLines).toEqual(result.transitLines)
        expect(again.gtfs).toEqual(result.gtfs)
      }),
      { numRuns: 500 },
    )
  })

  it('gives the same lines and counts when aligned vertices cut the streets in more pieces', async () => {
    const cuts = fc.array(fc.integer({ min: 1, max: 99 }).map((n) => n / 100), { maxLength: 6 })
    const cut = (line: Metres[], at: number[]): Metres[] =>
      line.flatMap((a, k) => {
        const b = line[k + 1]
        return b ? [a, ...[...at].sort((x, y) => x - y).map((t): Metres => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])] : [a]
      })
    await fc.assert(
      fc.property(scene, fc.array(cuts, { minLength: 5, maxLength: 5 }), fc.subarray([0, 1, 2, 3, 4]), ({ list, routes }, where, members) => {
        const relation = members.filter((i) => i < list.length)
        fc.pre(routes.flat().every((p) => list.every((s) => clear(toStreet(p, s))) && (nearest(p, list) > 40 || closest(p, list).length === 1)))
        const whole = apply(sectorOf(list, relation), routes)
        const pieces = apply(sectorOf(list.map((s, i) => cut(s, where[i])), relation), routes)
        expect(pieces.transitLines).toEqual(whole.transitLines)
        expect(pieces.gtfs).toEqual(whole.gtfs)
      }),
      { numRuns: 500 },
    )
  })

  it('joins an unnumbered OSM line when enough stops are within 40 m of its streets', async () => {
    await fc.assert(
      fc.property(streets, fc.subarray([0, 1, 2, 3, 4], { minLength: 1 }), spots, (list, members, drawn) => {
        const relation = members.filter((i) => i < list.length)
        fc.pre(relation.length > 0)
        const stops = drawn.map((s) => place(list, s))
        const own = relation.map((i) => list[i])
        fc.pre(stops.every((p) => clear(nearest(p, own))))
        const share = stops.filter((p) => nearest(p, own) <= 40).length / stops.length
        expect(apply(sectorOf(list, relation), [stops]).gtfs!.matched).toBe(share >= SHARE_NEAR_STOPS ? 1 : 0)
      }),
      { numRuns: 500 },
    )
  })

  const pathTags = fc.constantFrom<Tags>({ highway: 'cycleway' }, { highway: 'path', bicycle: 'designated' }, { highway: 'footway', bicycle: 'yes' })
  const path: fc.Arbitrary<Path> = fc.record(
    { line: street, tags: pathTags, from: fc.record({ street: fc.nat(), vertex: fc.nat() }) },
    { requiredKeys: ['line', 'tags'] },
  )
  const paths = fc.array(path, { minLength: 1, maxLength: 4 })
  /** Streets and paths, with stops beside either of them. */
  const mixed = fc.tuple(streets, paths, fc.array(spots, { minLength: 1, maxLength: 3 })).map(([list, tracks, drawn]) => {
    const lines = [...list, ...tracks.map((t) => t.line)]
    return { list, tracks, routes: drawn.map((r) => r.map((s) => place(lines, s))) }
  })
  const isPath = (way: number) => way >= 2000
  const createdLines = (network: ReturnType<typeof sectorOf>) => network.transitLines.filter((l) => l.id <= -1_000_000)

  it('creates the line on the street when a cycle path is closer to its stops', () => {
    const way = (id: number, lat: number, highway: string): OverpassResponse['elements'][number] => ({
      type: 'way',
      id,
      nodes: [id * 10, id * 10 + 1],
      geometry: [{ lat, lon: -73.6 }, { lat, lon: -73.5995 }],
      tags: { highway },
    })
    const network = buildNetwork({ elements: [way(1, 45.5, 'residential'), way(2, 45.50015, 'cycleway')] }, [-73.601, 45.499, -73.598, 45.501])
    const route = { id: 'R24', shortName: '24', longName: '', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: [[-73.6, 45.5001], [-73.5995, 45.5001]] as [number, number][] }
    const result = applyGtfs(network, { serviceDate: '2026-01-06', routes: [route] }, 'essai')
    expect(result.gtfs).toMatchObject({ created: 1, unmatched: [] })
    expect(result.transitLines.map((l) => l.wayIds)).toEqual([[1]])
  })

  it('never creates a line on a way closed to cars', async () => {
    await fc.assert(
      fc.property(mixed, ({ list, tracks, routes }) => {
        const network = sectorOf(list, [], tracks)
        const closed = new Set(network.segments.filter((sg) => !ROAD_CLASSES[sg.roadClass].cars).map((sg) => sg.wayId))
        for (const line of createdLines(apply(network, routes))) expect(line.wayIds.filter((way) => closed.has(way))).toEqual([])
      }),
      { numRuns: 500 },
    )
  })

  it('leaves unmatched a route whose stops are near cycle paths only, and counts every feed line once', async () => {
    const beyond = fc.array(street, { maxLength: 3 })
    const drawn = fc.array(fc.array(beside, { minLength: 2, maxLength: 4 }), { minLength: 1, maxLength: 3 })
    await fc.assert(
      fc.property(beyond, paths, drawn, (list, tracks, routes) => {
        // Without a shared node: the stops are placed on the lines as drawn.
        const loose = tracks.map(({ line, tags }) => ({ line, tags }))
        const lines = loose.map((t) => t.line)
        // The stops of each route that are beside a path and away from every street.
        const kept = routes.map((r) => r.map((s) => place(lines, s)).filter((p) => nearest(p, lines) <= 39.9 && nearest(p, list) > 40.1))
        fc.pre(kept.every((r) => r.length >= 2))
        const result = apply(sectorOf(list, [], loose), kept)
        const { matched, created, unmatched } = result.gtfs!
        expect({ matched, created }).toEqual({ matched: 0, created: 0 })
        expect(matched + created + unmatched.length).toBe(kept.length)
        expect(result.transitLines).toEqual([])
      }),
    )
  })

  it('puts each stop on the nearest street, even when a cycle path is closer', async () => {
    await fc.assert(
      fc.property(mixed, ({ list, tracks, routes }) => {
        fc.pre(routes.flat().every((p) => clear(nearest(p, list))))
        const network = sectorOf(list, [], tracks)
        const all = apply(network, routes).gtfs!
        expect(all.matched + all.created + all.unmatched.length).toBe(routes.length)
        for (const stops of routes) {
          const own = apply(network, [stops])
          const on = stops.filter((p) => nearest(p, list) <= 40)
          if (on.length === 0) {
            expect(own.gtfs).toMatchObject({ created: 0, unmatched: ['0'] })
            continue
          }
          const ways = own.transitLines[0].wayIds
          for (const p of on) expect(closest(p, list).some((way) => ways.includes(way))).toBe(true)
          for (const way of ways) expect(on.some((p) => closest(p, list).includes(way))).toBe(true)
        }
      }),
      { numRuns: 500 },
    )
  })

  it('gives the same created lines, timetables and counts with or without cycle paths, in a bus relation or not', async () => {
    // The feed lines are numbered 0 to 2: the relation may carry one of these numbers.
    const number = fc.constantFrom<Tags>({}, { ref: '0' }, { ref: '1' })
    await fc.assert(
      fc.property(mixed, fc.subarray([0, 1, 2, 3, 4]), fc.subarray([0, 1, 2, 3]), number, ({ list, tracks, routes }, members, pathMembers, tags) => {
        const relation = members.filter((i) => i < list.length)
        const without = apply(sectorOf(list, relation, [], [], [], tags), routes)
        const result = apply(sectorOf(list, relation, tracks, pathMembers.filter((i) => i < tracks.length), [], tags), routes)
        // A relation of paths alone is a line of the sector with the paths only: it gets nothing, and the ids of the created lines move down by one.
        const created = (n: typeof result) => createdLines(n).map((l) => (relation.length > 0 ? l : { ...l, id: 0 }))
        expect(created(result)).toEqual(created(without))
        const onStreets = (n: typeof result) => n.transitLines.filter((l) => l.wayIds.some((way) => !isPath(way)))
        const timetables = (n: typeof result) => onStreets(n).map((l) => l.gtfs)
        expect(timetables(result)).toEqual(timetables(without))
        for (const l of result.transitLines.filter((l) => l.wayIds.every(isPath))) expect(l.gtfs).toBeUndefined()
        expect(result.gtfs).toEqual(without.gtfs)
        expect(result.transitLines.flatMap((l) => (l.id <= -1_000_000 ? l.wayIds.filter(isPath) : []))).toEqual([])
      }),
      { numRuns: 500 },
    )
  })

  it('gives every line it creates a direction its buses drive', async () => {
    const tags: fc.Arbitrary<Tags> = fc.record(
      {
        highway: fc.constantFrom('motorway', 'motorway_link', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street'),
        oneway: fc.constantFrom('yes', '-1', 'no'),
        junction: fc.constant('roundabout'),
        lanes: fc.constantFrom('0', '0.5', '1', '2', '3'),
        'lanes:bus': fc.constantFrom('1', '2', '4'),
        busway: fc.constantFrom('lane', 'opposite_lane'),
      },
      { requiredKeys: ['highway'] },
    )
    await fc.assert(
      fc.property(mixed, fc.array(tags, { minLength: 5, maxLength: 5 }), ({ list, tracks, routes }, streetTags) => {
        const result = apply(sectorOf(list, [], tracks, [], streetTags), routes)
        const buses = busLines(applyEdits(result, []))
        result.transitLines.forEach((line, i) => {
          if (line.id <= -1_000_000) expect(buses[i].slots.length).toBeGreaterThan(0)
        })
      }),
      { numRuns: 500 },
    )
  })
})

describe('GTFS with a required column absent from a header', () => {
  const rowsOf = (text: string) => {
    const rows: string[][] = []
    const csv = new CsvParser((row) => rows.push(row))
    csv.write(text)
    csv.end()
    return rows
  }
  const csvOf = (rows: string[][]) => rows.map((row) => row.map((v) => `"${v.replaceAll('"', '""')}"`).join(',')).join('\n')
  /** The same file with its columns picked and ordered by `pick`, which gets the header. */
  const columnsOf = (text: string, pick: (header: string[]) => string[]) => {
    const [header, ...rows] = rowsOf(text)
    const at = pick(header).map((name) => header.indexOf(name))
    return csvOf([header, ...rows].map((row) => at.map((i) => row[i])))
  }
  const without = (files: Record<string, string>, name: string, columns: string[]) => ({
    ...files,
    [name]: columnsOf(files[name], (header) => header.filter((c) => !columns.includes(c))),
  })
  const single = (name: string, columns: string[]) =>
    columns.map((column) => ({ name, columns: [column], refusal: `Il manque la colonne ${column} dans ${name}.` }))
  const required = [
    ...single('routes.txt', ['route_id']),
    ...single('stops.txt', ['stop_id', 'stop_lat', 'stop_lon']),
    ...single('calendar.txt', ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date']),
    ...single('calendar_dates.txt', ['service_id', 'date', 'exception_type']),
    ...single('trips.txt', ['route_id', 'service_id', 'trip_id']),
    ...single('stop_times.txt', ['trip_id', 'stop_sequence', 'stop_id']),
    { name: 'stop_times.txt', columns: ['arrival_time', 'departure_time'], refusal: 'Il manque les colonnes arrival_time et departure_time dans stop_times.txt.' },
  ]

  it('refuses the feed with a message naming the column and the file', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...required), fc.constantFrom(undefined, '2026-01-06'), async ({ name, columns, refusal }, onDate) => {
        await expect(readFeed(without(feed, name, columns), onDate)).rejects.toThrow(refusal)
      }),
      { examples: required.map((c): [(typeof required)[number], undefined] => [c, undefined]) },
    )
  })

  const missingFile = (name: string) => `Il manque ${name} dans ce GTFS.`
  const NO_CALENDAR = 'Ce GTFS n’a ni calendar.txt ni calendar_dates.txt exploitable.'
  const NO_WEEKDAY = 'Ce GTFS n’a aucun service un mardi ou un mercredi.'
  const [calendarHeader, , weekendRow] = feed['calendar.txt'].split('\n')
  /** Calendar files by what they hold: a service on a Tuesday or Wednesday, one on other days only, or no service at all. */
  const calendars = {
    'calendar.txt': {
      weekday: feed['calendar.txt'],
      otherDays: [calendarHeader, weekendRow].join('\n'),
      none: calendarHeader,
    },
    'calendar_dates.txt': {
      weekday: feed['calendar_dates.txt'],
      otherDays: 'service_id,date,exception_type\nWE,20260214,1',
      none: 'service_id,date,exception_type\nWK,20260211,2',
    },
  }
  type Holds = keyof (typeof calendars)['calendar.txt']
  type Broken = { absent: typeof required; dropped: string[]; bare: string[]; holds: [Holds, Holds] }
  /** The feed with those calendars, then without the columns of `absent`, the rows of `bare` and the files of `dropped`. */
  const broken = ({ absent, dropped, bare, holds }: Broken) => {
    let files: Record<string, string> = { ...feed, 'calendar.txt': calendars['calendar.txt'][holds[0]], 'calendar_dates.txt': calendars['calendar_dates.txt'][holds[1]] }
    for (const { name, columns } of absent) files = without(files, name, columns)
    for (const name of bare) files[name] = files[name].split('\n')[0]
    for (const name of dropped) delete files[name]
    return files
  }
  /** The first defect in the order the files are read, worked out from what was broken. Undefined when the feed reads. */
  const firstRefusal = (defects: Broken, onDate?: string) => {
    const { absent, dropped, holds } = defects
    const files = broken(defects)
    /** Without a row: dropped, bare, or left with no column at all. */
    const empty = (name: string) => dropped.includes(name) || rowsOf(files[name]).length < 2
    const column = (name: string) => (empty(name) ? undefined : required.find((r) => r.name === name && absent.includes(r))?.refusal)
    const file = (name: string) => (dropped.includes(name) ? missingFile(name) : column(name))
    const rowsHold = (name: 'calendar.txt' | 'calendar_dates.txt', i: number): Holds | undefined => (empty(name) ? undefined : holds[i])
    const calendar = () => {
      const periods = rowsHold('calendar.txt', 0)
      const exceptions = rowsHold('calendar_dates.txt', 1)
      // A header or a removal alone bounds no search: periods and additions do.
      const bounded = (periods !== undefined && periods !== 'none') || (exceptions !== undefined && exceptions !== 'none')
      if (onDate) return undefined
      if (!bounded) return NO_CALENDAR
      return periods === 'weekday' || exceptions === 'weekday' ? undefined : NO_WEEKDAY
    }
    return file('routes.txt') ?? file('stops.txt') ?? column('calendar.txt') ?? column('calendar_dates.txt') ?? file('trips.txt') ?? calendar() ?? file('stop_times.txt')
  }
  const names = Object.keys(feed)
  const onDates = fc.constantFrom(undefined, '2026-01-06')
  const holds = fc.constantFrom<Holds>('weekday', 'otherDays', 'none')
  /** Few defects at a time, so that the later refusals and the feeds that read come up too. */
  const fewDefects = fc.record({
    absent: fc.subarray(required, { maxLength: 2 }),
    dropped: fc.subarray(names, { maxLength: 2 }),
    bare: fc.subarray(names, { maxLength: 2 }),
    holds: fc.tuple(holds, holds),
  })
  const expectRefusal = async (defects: Broken, onDate?: string) => {
    const expected = firstRefusal(defects, onDate)
    const read = readFeed(broken(defects), onDate)
    if (expected === undefined) await expect(read).resolves.toHaveProperty('serviceDate')
    else await expect(read).rejects.toThrow(expected)
  }

  it('refuses at the first defect in reading order, however many columns are absent', async () => {
    await fc.assert(
      fc.property(fc.subarray(required, { minLength: 1 }), fc.subarray(names), fc.subarray(names), onDates, async (absent, dropped, bare, onDate) => {
        await expectRefusal({ absent, dropped, bare, holds: ['weekday', 'weekday'] }, onDate)
      }),
      {
        numRuns: 300,
        examples: [
          // A column of routes.txt comes before the absence of stops.txt.
          [[required[0]], ['stops.txt'], [], undefined],
          // Without any of its columns, calendar_dates.txt has no row left to check.
          [required.filter((r) => r.name === 'calendar_dates.txt'), [], [], undefined],
        ],
      },
    )
  })

  it('refuses a calendar without a usable day after trips.txt and before stop_times.txt', async () => {
    await fc.assert(fc.property(fewDefects, onDates, expectRefusal), { numRuns: 1000 })
  })

  const settled = (read: Promise<GtfsFeed>) =>
    read.then(
      (value) => ({ value }),
      (error: Error) => ({ refusal: error.message }),
    )

  it('gives the same result or refusal whether the zip entries are stored or deflated', async () => {
    const methods = fc.record(Object.fromEntries(names.map((name) => [name, fc.constantFrom<0 | 8>(0, 8)])))
    await fc.assert(
      fc.property(fewDefects, onDates, methods, async (defects, onDate, methodOf) => {
        const files = broken(defects)
        const stored = await settled(readFeed(files, onDate))
        for (const method of [() => 8 as const, (name: string) => methodOf[name]]) {
          expect(await settled(readGtfsZip(await zipOf(files, method), onDate))).toEqual(stored)
        }
      }),
      { numRuns: 300 },
    )
  })

  it('reads an absent calendar file as one reduced to its header', async () => {
    const calendar = fc.constantFrom('calendar.txt', 'calendar_dates.txt')
    await fc.assert(
      fc.property(fewDefects, calendar, onDates, async (defects, name, onDate) => {
        const files = broken(defects)
        const header = { ...files, [name]: feed[name].split('\n')[0] }
        const absent = { ...files }
        delete absent[name]
        expect(await settled(readFeed(absent, onDate))).toEqual(await settled(readFeed(header, onDate)))
      }),
      { numRuns: 300 },
    )
  })

  it('gives the same result whatever the order of the columns, with or without unknown ones', async () => {
    const expected = await readFeed(feed)
    const unknown = fc.uniqueArray(fc.string().map((text) => `x_${text.trim()}`), { maxLength: 3 })
    const rewritten = (text: string) => {
      const [header, ...rows] = rowsOf(text)
      return fc.tuple(unknown, fc.string()).chain(([extra, value]) => {
        const wider = csvOf([[...header, ...extra], ...rows.map((row) => [...row, ...extra.map(() => value)])])
        const width = header.length + extra.length
        return fc.shuffledSubarray([...header, ...extra], { minLength: width, maxLength: width }).map((order) => columnsOf(wider, () => order))
      })
    }
    await fc.assert(
      fc.property(fc.record(Object.fromEntries(Object.entries(feed).map(([name, text]) => [name, rewritten(text)]))), async (files) => {
        expect(await readFeed(files)).toEqual(expected)
      }),
    )
  })

  it('reads a feed without what GTFS lets it leave out', async () => {
    const expected = await readFeed(feed)
    const optional = [
      ['routes.txt', 'route_short_name'],
      ['routes.txt', 'route_long_name'],
      ['trips.txt', 'direction_id'],
    ]
    const calendars = ['calendar.txt', 'calendar_dates.txt']
    await fc.assert(
      fc.property(
        fc.subarray(optional),
        fc.constantFrom(null, 'arrival_time', 'departure_time'),
        fc.constantFrom(null, 'location_id', 'location_group_id'),
        fc.option(fc.record({ name: fc.constantFrom(...calendars), left: fc.constantFrom('nothing', 'header') })),
        async (absent, time, place, calendar) => {
          let files: Record<string, string> = { ...feed }
          for (const [name, column] of absent) files = without(files, name, [column])
          if (time) files = without(files, 'stop_times.txt', [time])
          if (place) files['stop_times.txt'] = files['stop_times.txt'].replace('stop_id', place)
          if (calendar?.left === 'header') files[calendar.name] = files[calendar.name].split('\n')[0]
          if (calendar?.left === 'nothing') delete files[calendar.name]
          const read = await readFeed(files)
          expect(read.routes.length).toBeGreaterThan(0)
          // Both times are equal in this feed, so one of them says as much as both.
          if (!calendar && !place && !absent.some(([name]) => name === 'trips.txt')) {
            expect(read.routes.map((r) => [r.id, r.passagesByHour, r.minPerKm, r.stops])).toEqual(
              expected.routes.map((r) => [r.id, r.passagesByHour, r.minPerKm, r.stops]),
            )
          }
        },
      ),
      { numRuns: 200 },
    )
  })
})

describe('GTFS with missing columns or files', () => {
  /** One street along row 0; row 2 is in the sector and far from it. */
  const street = Array.from({ length: 5 }, (_, c) => ({ lat: LAT0, lon: LON0 + c * STEP }))
  const sector = buildNetwork(
    { elements: [{ type: 'way', id: 1000, nodes: street.map((_, c) => c + 1), geometry: street, tags: { highway: 'residential' } }] },
    [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 4.5 * STEP, LAT0 + 2.5 * STEP],
  )
  const csv = (columns: Record<string, string>[], absent: string[]) => {
    const names = Object.keys(columns[0]).filter((name) => !absent.includes(name))
    return [names, ...columns.map((row) => names.map((name) => row[name]))].map((row) => row.join(',')).join('\n')
  }
  /** One departure per route, between two stops on the street or two far from it. */
  const feedOf = (far: boolean[], absentFromRoutes: string[], absentFromTrips: string[]): Record<string, string> => ({
    'routes.txt': csv(far.map((_, i) => ({ route_id: `R${i}`, route_short_name: `${i + 1}`, route_long_name: `Avenue ${i}`, route_type: '3' })), absentFromRoutes),
    'trips.txt': csv(far.map((_, i) => ({ route_id: `R${i}`, service_id: 'WK', trip_id: `T${i}` })), absentFromTrips),
    'stop_times.txt': ['trip_id,departure_time,stop_id,stop_sequence', ...far.flatMap((isFar, i) => [0, 1].map((k) => `T${i},07:0${k}:00,${isFar ? 'F' : 'S'}${k},${k}`))].join('\n'),
    'stops.txt': ['stop_id,stop_lat,stop_lon', ...[0, 1].flatMap((k) => [`S${k},${LAT0},${LON0 + k * STEP}`, `F${k},${LAT0 + 2 * STEP},${LON0 + k * STEP}`])].join('\n'),
    'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260105,20260227',
  })
  const far = fc.array(fc.boolean(), { minLength: 1, maxLength: 4 })
  const absentId = fc.subarray(['route_id'])
  const absentNames = fc.subarray(['route_short_name', 'route_long_name'])

  it('refuses a file without the route_id column, and gives every timetable a text routeId', async () => {
    await fc.assert(
      fc.property(far, absentId, absentId, async (list, fromRoutes, fromTrips) => {
        const files = feedOf(list, fromRoutes, fromTrips)
        const missing = fromRoutes.length > 0 ? 'routes.txt' : fromTrips.length > 0 ? 'trips.txt' : null
        if (missing) {
          await expect(readFeed(files)).rejects.toThrow(`Il manque la colonne route_id dans ${missing}.`)
          return
        }
        const result = applyGtfs(sector, await readFeed(files), 'essai')
        const timetables = [...result.transitLines, ...(result.gtfs!.waiting ?? [])].flatMap((l) => (l.gtfs ? [l.gtfs] : []))
        expect(timetables.length).toBeGreaterThan(0)
        for (const t of timetables) expect(typeof t.routeId).toBe('string')
      }),
    )
  })

  it('reads an absent name as an empty text, and keeps every waiting route through a save', async () => {
    await fc.assert(
      fc.property(far, absentNames, async (list, absent) => {
        const parsed = await readFeed(feedOf(list, absent, []))
        expect(parsed.routes).toHaveLength(list.length)
        parsed.routes.forEach((r, i) => {
          expect(r.shortName).toBe(absent.includes('route_short_name') ? '' : `${i + 1}`)
          expect(r.longName).toBe(absent.includes('route_long_name') ? '' : `Avenue ${i}`)
        })
        const result = applyGtfs(sector, parsed, 'essai')
        // Without a number, a route far from every street has nothing to wait for.
        expect(result.gtfs!.waiting?.length ?? 0).toBe(absent.includes('route_short_name') ? 0 : list.filter(Boolean).length)
        for (const l of result.transitLines) expect([typeof l.ref, typeof l.name]).toEqual(['string', 'string'])
        const saved = JSON.parse(JSON.stringify(result)) as Network
        repairGtfs(saved)
        expect(saved).toEqual(JSON.parse(JSON.stringify(result)))
      }),
    )
  })
})

describe('Dates of the GTFS calendar', () => {
  const REFUSAL = 'Ce GTFS n’a ni calendar.txt ni calendar_dates.txt exploitable.'
  const UNREADABLE = ['', 'abc', '2026-01-06', '99999999', '20260230']
  const HEADER = 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date'
  const weekdays = (start: string, end: string, id = 'WK') => `${id},1,1,1,1,1,0,0,${start},${end}`
  /** One route and one trip per service: the routes of a result name the services running on its date. */
  const feedWith = (calendar: string[] | null, exceptions: string[] = [], services = ['WK']): Record<string, string> => ({
    'routes.txt': ['route_id', ...services].join('\n'),
    'stops.txt': 'stop_id,stop_lat,stop_lon\nS,45.5,-73.6',
    'trips.txt': ['route_id,service_id,trip_id', ...services.map((s) => `${s},${s},T${s}`)].join('\n'),
    'stop_times.txt': ['trip_id,departure_time,stop_id,stop_sequence', ...services.map((s) => `T${s},07:00:00,S,1`)].join('\n'),
    ...(calendar ? { 'calendar.txt': [HEADER, ...calendar].join('\n') } : {}),
    'calendar_dates.txt': ['service_id,date,exception_type', ...exceptions].join('\n'),
  })
  const base = [weekdays('20260105', '20260227')]
  const outcome = (read: () => unknown) =>
    Promise.resolve()
      .then(read)
      .then(
        (value) => ({ value }),
        (error: Error) => ({ refusal: `${error.name}: ${error.message}` }),
      )
  const readOutcome = (files: Record<string, string>, onDate?: string) => outcome(() => readFeed(files, onDate))

  for (const date of UNREADABLE) {
    for (const type of ['1', '2']) {
      it(`ignores an exception of type ${type} dated "${date}", with or without calendar.txt`, async () => {
        const row = `WK,${date},${type}`
        expect(await readOutcome(feedWith(base, [row]))).toMatchObject({ value: { serviceDate: '2026-01-06' } })
        expect(await readOutcome(feedWith(base, [row]))).toEqual(await readOutcome(feedWith(base)))
        expect(await readOutcome(feedWith(null, ['WK,20260113,1', row]))).toEqual(await readOutcome(feedWith(null, ['WK,20260113,1'])))
        expect(await readOutcome(feedWith(null, [row]))).toEqual({ refusal: `Error: ${REFUSAL}` })
      })
    }

    it(`does not bound the search with a calendar date "${date}"`, async () => {
      for (const [start, end] of [[date, '20260227'], ['20260105', date], [date, date]]) {
        // Alone, the row leaves a side of the search without a readable date.
        expect(await readOutcome(feedWith([weekdays(start, end)]))).toEqual({ refusal: `Error: ${REFUSAL}` })
        const mixed = await readOutcome(feedWith([...base, weekdays(start, end, 'X')], [], ['WK', 'X']))
        const { serviceDate } = (mixed as { value: { serviceDate: string } }).value
        expect(serviceDate >= '2026-01-05' && serviceDate <= '2026-02-27').toBe(true)
      }
    })
  }

  it('examines few days when a service runs until 9999-12-31', async () => {
    let examined = 0
    const getUTCDay = Date.prototype.getUTCDay
    const spy = vi.spyOn(Date.prototype, 'getUTCDay').mockImplementation(function (this: Date) {
      // Thrown at once: reading every day until 9999 would take seconds, or never end.
      if (++examined > 100) throw new Error('Too many days examined')
      return getUTCDay.call(this)
    })
    try {
      expect((await readFeed(feedWith([weekdays('20260105', '99991231')]))).serviceDate).toBe('2026-01-06')
      expect(examined).toBeGreaterThan(0)
    } finally {
      spy.mockRestore()
    }
  })

  const HALF_READABLE: [string, string][] = [
    ['', '20260227'],
    ['20260105', 'abc'],
    ['20260105', '99999999'],
    ['2026-01-05', '20260227'],
    ['20260105', '2026-02-27'],
    ['', ''],
  ]
  for (const [start, end] of HALF_READABLE) {
    it(`never runs a service dated "${start}" to "${end}"`, async () => {
      const files = feedWith([weekdays(start, end, 'X')], [], ['X'])
      for (const asked of ['2025-06-03', '2027-06-01']) {
        expect(await readOutcome(files, asked)).toEqual({ value: { serviceDate: asked, routes: [] } })
      }
    })
  }

  for (const [start, end] of [['', '20260109'], ['', '20261231'], ['20260105', ''], ['20260105', 'abc'], ['2026-01-05', '20260227']]) {
    it(`keeps the typical day of the readable service beside one dated "${start}" to "${end}"`, async () => {
      const result = await readOutcome(feedWith([...base, weekdays(start, end, 'X')], [], ['WK', 'X']))
      expect(result).toMatchObject({ value: { serviceDate: '2026-01-06', routes: [{ id: 'WK' }] } })
    })
  }

  const dayAt = (offset: number) => new Date(Date.UTC(2026, 0, 1 + offset))
  const compact = (d: Date) => d.toISOString().slice(0, 10).replaceAll('-', '')
  const SERVICES = ['a', 'b', 'c']
  const offset = fc.integer({ min: 0, max: 60 })
  const calendarRow = fc.record({
    id: fc.constantFrom(...SERVICES),
    days: fc.array(fc.boolean(), { minLength: 7, maxLength: 7 }),
    from: offset,
    length: fc.integer({ min: 0, max: 30 }),
  })
  const exception = fc.record({ id: fc.constantFrom(...SERVICES), at: offset, type: fc.constantFrom('1', '2') })
  const calendarLine = (c: { id: string; days: boolean[]; from: number; length: number }) =>
    `${c.id},${c.days.map(Number).join(',')},${compact(dayAt(c.from))},${compact(dayAt(c.from + c.length))}`
  const exceptionLine = (e: { id: string; at: number; type: string }) => `${e.id},${compact(dayAt(e.at))},${e.type}`

  it('gives the same day and lines when rows with an empty or unreadable date are added', async () => {
    const junk = fc.oneof(
      fc.constantFrom(...UNREADABLE),
      fc.stringMatching(/^[0-9a-z/-]{0,10}$/).filter((s) => !/^\d{8}$/.test(s)),
    )
    const rows = fc.array(fc.record({ id: fc.constantFrom(...SERVICES), date: junk, type: fc.constantFrom('1', '2') }), { maxLength: 4 })
    const read = async (files: Record<string, string>) => {
      try {
        return await readFeed(files)
      } catch (error) {
        return (error as Error).message
      }
    }
    await fc.assert(
      fc.property(fc.array(calendarRow, { maxLength: 3 }), fc.array(exception, { maxLength: 4 }), rows, async (calendar, exceptions, added) => {
        const valid = exceptions.map(exceptionLine)
        const lines = calendar.length > 0 ? calendar.map(calendarLine) : null
        const noisy = [...added.map((r) => `${r.id},${r.date},${r.type}`), ...valid]
        expect(await read(feedWith(lines, noisy, SERVICES))).toEqual(await read(feedWith(lines, valid, SERVICES)))
      }),
      // First, an empty date: the code that let it bound the search fails here at once instead of looping.
      { examples: [[[], [{ id: 'a', at: 5, type: '1' }], [{ id: 'a', date: '', type: '1' }]]] },
    )
  })

  const unreadable = fc.oneof(
    fc.constantFrom(...UNREADABLE),
    fc.stringMatching(/^[0-9a-z/-]{0,10}$/).filter((s) => !/^\d{8}$/.test(s)),
    offset.map((at) => dayAt(at).toISOString().slice(0, 10)),
    fc.integer({ min: 1, max: 12 }).map((month) => `2026${String(month).padStart(2, '0')}32`),
  )
  /** The other date of an unreadable row: unreadable too, near the valid rows, or years away from them. */
  const otherDate = fc.oneof(unreadable, offset.map((at) => compact(dayAt(at))), fc.constantFrom('20200101', '20301231'))
  const ignoredRow = fc
    .record({
      id: fc.constantFrom(...SERVICES),
      days: fc.array(fc.boolean(), { minLength: 7, maxLength: 7 }),
      dates: fc.tuple(unreadable, otherDate),
      swapped: fc.boolean(),
    })
    .map(({ id, days, dates: [bad, other], swapped }) => `${id},${days.map(Number).join(',')},${swapped ? `${other},${bad}` : `${bad},${other}`}`)

  it('gives the same day, lines and refusal when calendar.txt rows with an unreadable date are added', async () => {
    await fc.assert(
      fc.property(
        fc.array(calendarRow, { maxLength: 3 }),
        fc.array(exception, { maxLength: 4 }),
        fc.array(ignoredRow, { minLength: 1, maxLength: 4 }),
        fc.option(offset, { nil: undefined }),
        async (calendar, exceptions, added, asked) => {
          const valid = calendar.map(calendarLine)
          const rows = exceptions.map(exceptionLine)
          const onDate = asked === undefined ? undefined : dayAt(asked).toISOString().slice(0, 10)
          expect(await readOutcome(feedWith([...added, ...valid], rows, SERVICES), onDate)).toEqual(await readOutcome(feedWith(valid, rows, SERVICES), onDate))
        },
      ),
    )
  })

  it('runs on a date the services of its readable rows and exceptions, whatever the order of calendar.txt', async () => {
    const feeds = fc
      .record({ calendar: fc.array(calendarRow, { maxLength: 4 }), ignored: fc.array(ignoredRow, { maxLength: 3 }) })
      .chain(({ calendar, ignored }) => {
        const lines = [...calendar.map(calendarLine), ...ignored]
        return fc.record({
          calendar: fc.constant(calendar),
          lines: fc.shuffledSubarray(lines, { minLength: lines.length }),
          exceptions: fc.array(exception, { maxLength: 6 }),
          asked: offset,
        })
      })
    await fc.assert(
      fc.property(feeds, async ({ calendar, lines, exceptions, asked }) => {
        const files = feedWith(lines, exceptions.map(exceptionLine), SERVICES)
        // A drawn date, and both sides of each bound of the first readable row.
        const [row] = calendar
        const bounds = row ? [row.from - 1, row.from, row.from + row.length, row.from + row.length + 1] : []
        for (const at of [asked, ...bounds]) {
          const day = (dayAt(at).getUTCDay() + 6) % 7
          const running = SERVICES.filter((id) => {
            const on = exceptions.filter((e) => e.id === id && e.at === at)
            if (on.some((e) => e.type === '2')) return false
            return on.length > 0 || calendar.some((c) => c.id === id && c.days[day] && c.from <= at && at <= c.from + c.length)
          })
          const onDate = dayAt(at).toISOString().slice(0, 10)
          expect((await readFeed(files, onDate)).routes.map((r) => r.id)).toEqual(running)
        }
        const readable = feedWith(calendar.map(calendarLine), exceptions.map(exceptionLine), SERVICES)
        expect(await readOutcome(files)).toEqual(await readOutcome(readable))
      }),
    )
  })

  it('picks the earliest Tuesday or Wednesday of the most common set of services, whatever the order of the rows', async () => {
    const feeds = fc
      .record({ calendar: fc.array(calendarRow, { maxLength: 4 }), exceptions: fc.array(exception, { maxLength: 8 }) })
      .chain(({ calendar, exceptions }) =>
        fc.record({
          calendar: fc.constant(calendar),
          exceptions: fc.constant(exceptions),
          shuffledCalendar: fc.shuffledSubarray(calendar, { minLength: calendar.length }),
          shuffledExceptions: fc.shuffledSubarray(exceptions, { minLength: exceptions.length }),
          asked: offset,
        }),
      )
    await fc.assert(
      fc.property(feeds, async ({ calendar, exceptions, shuffledCalendar, shuffledExceptions, asked }) => {
        /** The services of a day, read from the generated rows: inside their two dates, a removal winning. */
        const running = (at: number) => {
          const day = (dayAt(at).getUTCDay() + 6) % 7
          return SERVICES.filter((id) => {
            const on = exceptions.filter((e) => e.id === id && e.at === at)
            if (on.some((e) => e.type === '2')) return false
            return on.length > 0 || calendar.some((c) => c.id === id && c.days[day] && c.from <= at && at <= c.from + c.length)
          })
        }
        const added = exceptions.filter((e) => e.type === '1').map((e) => e.at)
        const first = Math.min(...calendar.map((c) => c.from), ...added)
        const last = Math.max(...calendar.map((c) => c.from + c.length), ...added)
        const files = feedWith(calendar.map(calendarLine), exceptions.map(exceptionLine), SERVICES)
        const shuffled = feedWith(shuffledCalendar.map(calendarLine), shuffledExceptions.map(exceptionLine), SERVICES)
        const askedDate = dayAt(asked).toISOString().slice(0, 10)
        expect((await readFeed(files, askedDate)).routes.map((r) => r.id)).toEqual(running(asked))

        const candidates = Number.isFinite(first)
          ? Array.from({ length: last - first + 1 }, (_, i) => first + i).filter((at) => [2, 3].includes(dayAt(at).getUTCDay()) && running(at).length > 0)
          : []
        if (candidates.length === 0) {
          await expect(readFeed(files)).rejects.toThrow(Number.isFinite(first) ? 'aucun service un mardi ou un mercredi' : REFUSAL)
          return
        }
        const count = (at: number) => candidates.filter((other) => running(other).join() === running(at).join()).length
        // `sort` is stable: among the most common sets, the earliest date stays first.
        const expected = [...candidates].sort((x, y) => count(y) - count(x))[0]
        const result = await readFeed(files)
        expect(result.serviceDate).toBe(dayAt(expected).toISOString().slice(0, 10))
        expect(result.routes.map((r) => r.id)).toEqual(running(expected))
        expect(await readFeed(shuffled)).toEqual(result)
      }),
      { numRuns: 300 },
    )
  })

  it('counts {a, b} and {a|b} as two different sets of services', async () => {
    const dated = (other: string) =>
      feedWith(
        null,
        ['a,20260106,1', 'b,20260106,1', `${other},20260113,1`, 'c,20260120,1', 'c,20260121,1'],
        ['a', 'b', other, 'c'],
      )
    for (const other of ['a|b', 'z']) {
      expect(await readOutcome(dated(other))).toMatchObject({ value: { serviceDate: '2026-01-20' } })
    }
  })

  it('picks the same day when services whose ids hold separators are renamed', async () => {
    // Together, these sets look alike once their ids are glued with `|`, `,` or nothing.
    const SETS = [['a', 'b'], ['a|b'], ['a,b'], ['ab'], ['', 'a'], ['|a'], ['a"', 'b'], ['a"|b'], ['c']]
    const IDS = [...new Set(SETS.flat())]
    // Tuesdays and Wednesdays, in order.
    const DATES = [5, 6, 12, 13, 19, 20, 26, 27].map((at) => compact(dayAt(at)))
    const csv = (id: string) => `"${id.replaceAll('"', '""')}"`
    /** One route per service, named by its position: renaming the services must leave the whole result as it is. */
    const read = (rows: [string, string][], name: (id: string) => string) =>
      readFeed({
        ...feedWith(null),
        'routes.txt': ['route_id', ...IDS.map((_, i) => `r${i}`)].join('\n'),
        'trips.txt': ['route_id,service_id,trip_id', ...IDS.map((id, i) => `r${i},${csv(name(id))},T${i}`)].join('\n'),
        'stop_times.txt': ['trip_id,departure_time,stop_id,stop_sequence', ...IDS.map((_, i) => `T${i},07:00:00,S,1`)].join('\n'),
        'calendar_dates.txt': ['service_id,date,exception_type', ...rows.map(([id, date]) => `${csv(name(id))},${date},1`)].join('\n'),
      })
    const feeds = fc
      .array(fc.constantFrom(...SETS), { minLength: 1, maxLength: DATES.length })
      .chain((days) => {
        const rows = days.flatMap((set, i) => set.map((id): [string, string] => [id, DATES[i]]))
        return fc.record({ days: fc.constant(days), rows: fc.shuffledSubarray(rows, { minLength: rows.length }) })
      })
    await fc.assert(
      fc.property(feeds, async ({ days, rows }) => {
        const result = await read(rows, (id) => id)
        expect(result).toEqual(await read(rows, (id) => `s${IDS.indexOf(id)}`))
        // Counted set against set, without any key; `indexOf` keeps the earliest of the most common ones.
        const same = (x: string[], y: string[]) => x.length === y.length && x.every((id) => y.includes(id))
        const counts = days.map((set) => days.filter((other) => same(set, other)).length)
        const best = counts.indexOf(Math.max(...counts))
        expect(compact(new Date(result.serviceDate))).toBe(DATES[best])
        expect(result.routes.map((r) => r.id)).toEqual(days[best].map((id) => `r${IDS.indexOf(id)}`).sort())
      }),
      { numRuns: 300 },
    )
  })
})

describe('Timetables of several agencies on one sector', () => {
  type Element = OverpassResponse['elements'][number]
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const at = (r: number, c: number): [number, number] => [pt(r, c).lon, pt(r, c).lat]
  const node = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  // Five streets, one per row: a stop on a row is on its street and 167 m from the next one.
  const streets: Element[] = Array.from({ length: 5 }, (_, r) => {
    const cells = Array.from({ length: 7 }, (_, c) => [r, c] as [number, number])
    return { type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => node(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential' } }
  })
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 4.5 * STEP]
  const now = new Date('2026-12-07T00:00:00Z')
  const relation = (id: number, row: number, tags: Record<string, string>): Element => ({ type: 'relation', id, members: [{ type: 'way', ref: 1000 + row, role: '' }], tags: { route: 'bus', ...tags } })
  const agency = (id: string, routes: GtfsCellAgency['routes'], fileDate = '2026-11-03'): GtfsCellAgency => ({ id, name: id.toUpperCase(), attribution: `Données ${id}`, fileDate, serviceDate: '2026-11-03', routes })
  const route = (id: string, shortName: string, stops: [number, number][], perHour = 4) => ({ id, shortName, longName: '', passagesByHour: new Array(24).fill(perHour), minPerKm: null, stops })
  const timetableOf = (n: Network, id: number) => n.transitLines.find((l) => l.id === id)?.gtfs?.routeId

  it('gives the 44 of each agency to its own line only, the same number on both', () => {
    // The STM 44 runs on row 0, the RTL 44 on row 4: each one's stops are on the other's street too, by number only.
    const sector = buildNetwork({ elements: [...streets, relation(1, 0, { ref: '44', network: 'STM' }), relation(2, 4, { ref: '44', operator: 'Réseau de transport de Longueuil' })] }, bbox)
    const stm = agency('stm', [route('44', '44', [at(0, 1), at(0, 3), at(0, 5)], 6)])
    const rtl = agency('rtl', [route('44', '44', [at(4, 1), at(4, 3), at(4, 5)], 2)])
    for (const agencies of [[stm, rtl], [rtl, stm]]) {
      const result = applyGtfsFeeds(sector, agencies, now)
      expect(timetableOf(result, 1)).toBe('stm:44')
      expect(timetableOf(result, 2)).toBe('rtl:44')
      expect(result.gtfs).toMatchObject({ origin: 'preload', matched: 2, created: 0, unmatched: [] })
      expect(result.gtfs!.agencies!.map((a) => [a.id, a.matched, a.created])).toEqual(agencies.map((a) => [a.id, 1, 0]))
    }
    // A zip read by hand keeps the rule of one feed: the number alone is enough.
    expect(timetableOf(applyGtfs(sector, { serviceDate: '2026-11-03', routes: [route('44', '44', [at(4, 1), at(4, 3)])] }, 'rtl.zip', now), 1)).toBe('44')
  })

  it('links a line without tags by its stops only, never by its number, when the cell has two agencies', () => {
    // Line 3 carries no tag and the number 44, on row 2; the stops of both 44 are elsewhere.
    const sector = buildNetwork({ elements: [...streets, relation(3, 2, { ref: '44' })] }, bbox)
    const stm = agency('stm', [route('44', '44', [at(0, 1), at(0, 3)])])
    const rtl = agency('rtl', [route('44', '44', [at(4, 1), at(4, 3)])])
    const two = applyGtfsFeeds(sector, [stm, rtl], now)
    expect(timetableOf(two, 3)).toBeUndefined()
    expect(two.gtfs!.created).toBe(2)
    // One agency in the cell: the number links it, as for a zip.
    expect(timetableOf(applyGtfsFeeds(sector, [stm], now), 3)).toBe('stm:44')
    // Its stops on the line's street link it among two agencies too.
    const near = agency('rtl', [route('44', '44', [at(2, 1), at(2, 3), at(2, 5)])])
    expect(timetableOf(applyGtfsFeeds(sector, [stm, near], now), 3)).toBe('rtl:44')
  })

  it('gives an agency the relations of its number written with the direction, as a zip does', () => {
    // The STM writes the direction in the number of its relations, on rows 0 and 2; the RTL 44 runs on row 4.
    const osm = [relation(1, 0, { ref: '44-N', network: 'STM' }), relation(2, 2, { ref: '44-S', network: 'STM' }), relation(3, 4, { ref: '44', network: 'RTL' })]
    const sector = buildNetwork({ elements: [...streets, ...osm] }, bbox)
    const stm = agency('stm', [route('44', '44', [at(0, 1), at(0, 3), at(0, 5)])])
    const rtl = agency('rtl', [route('44', '44', [at(4, 1), at(4, 3), at(4, 5)])])
    for (const agencies of [[stm, rtl], [rtl, stm]]) {
      const result = applyGtfsFeeds(sector, agencies, now)
      expect([1, 2, 3].map((id) => timetableOf(result, id))).toEqual(['stm:44', 'stm:44', 'rtl:44'])
      expect(result.gtfs).toMatchObject({ matched: 2, created: 0, unmatched: [] })
    }
  })

  it('names one agency at most for each value of the OSM tags, and every agency has some', () => {
    const values = GTFS_SOURCES.flatMap((source) => source.osmNetworks ?? [])
    expect(new Set(values.map((v) => v.toLowerCase().replaceAll('’', "'"))).size).toBe(values.length)
    for (const source of GTFS_SOURCES) expect(source.osmNetworks?.length, source.id).toBeGreaterThan(0)
    expect(agencyOfLine({ id: 1, ref: '', name: '', wayIds: [], network: 'EXO', operator: 'EXO' })).toBeUndefined()
    expect(agencyOfLine({ id: 1, ref: '', name: '', wayIds: [], network: 'exo-La Presqu’Île', operator: 'EXO' })).toBe('exo-citpi')
  })

  it('property: one agency whose tags every line carries or lacks places a feed as a zip does, numbers written with the direction included', async () => {
    const numbers = fc.constantFrom('34', '34E', '34O', '34-N', '12')
    const osmLines = fc.array(fc.record({ ref: numbers, row: fc.integer({ min: 0, max: 4 }), tags: fc.constantFrom<Record<string, string>>({}, { network: 'STM' }) }), { maxLength: 6 })
    const feedRoutes = fc.array(fc.record({ shortName: numbers, row: fc.integer({ min: 0, max: 4 }), perHour: fc.integer({ min: 1, max: 9 }) }), { maxLength: 5 })
    await fc.assert(
      fc.property(osmLines, feedRoutes, (osm, list) => {
        const sector = buildNetwork({ elements: [...streets, ...osm.map((l, i) => relation(1 + i, l.row, { ...l.tags, ref: l.ref }))] }, bbox)
        const routes = list.map((r, i) => route(`R${i}`, r.shortName, [at(r.row, 1), at(r.row, 3), at(r.row, 5)], r.perHour))
        const asZip = applyGtfs(sector, { serviceDate: '2026-11-03', routes }, 'essai', now)
        const asCell = applyGtfsFeeds(sector, [agency('stm', routes)], now)
        const shape = (n: Network) => n.transitLines.map((l) => ({ id: l.id, ref: l.ref, wayIds: l.wayIds, routeId: l.gtfs?.routeId.replace(/^stm:/, ''), shortName: l.gtfs?.shortName, passages: l.gtfs?.passagesByHour }))
        expect(shape(asCell)).toEqual(shape(asZip))
        expect(asCell.gtfs).toMatchObject({ matched: asZip.gtfs!.matched, created: asZip.gtfs!.created, unmatched: asZip.gtfs!.unmatched })
      }),
      { numRuns: 300 },
    )
  })

  // Tags of lines: none, each agency of the draw, an agency the cell lacks, and values naming no agency.
  const TAGS: Record<string, string>[] = [{}, { network: 'STM' }, { network: 'RTL' }, { operator: 'STL' }, { network: 'exo-Laurentides' }, { network: 'EXO', operator: 'EXO' }, { network: 'STLévis' }]
  const ref = fc.constantFrom('', '44', '45')
  const row = fc.integer({ min: 0, max: 4 })
  // Row 9 and column 20 are outside the sector.
  const stop = fc.tuple(fc.oneof(row, fc.constant(9)), fc.oneof(fc.integer({ min: 0, max: 6 }), fc.constant(20))).map(([r, c]) => at(r, c))
  const relations = fc.array(fc.record({ ref, row, tags: fc.constantFrom(...TAGS) }), { maxLength: 5 }).map((list) => list.map((l, i) => relation(1 + i, l.row, { ...l.tags, ...(l.ref && { ref: l.ref }) })))
  const routes = fc.array(fc.record({ shortName: ref, stops: fc.array(stop, { maxLength: 4 }), perHour: fc.integer({ min: 0, max: 9 }) }), { maxLength: 4 })
  const agencies = fc
    .uniqueArray(fc.constantFrom('stm', 'rtl', 'stl'), { maxLength: 3 })
    .chain((ids) => fc.tuple(...ids.map((id) => routes.map((list) => agency(id, list.map((r, i) => route(`R${i}`, r.shortName, r.stops, r.perHour)))))))
  const sectorOf = (osm: Element[]) => buildNetwork({ elements: [...streets, ...osm] }, bbox)
  const proj = new LocalProjection(LON0, LAT0)
  /** Share of `stops` within `STOP_SNAP_M` of the streets of the line. */
  const nearShare = (n: Network, wayIds: number[], stops: [number, number][]) => {
    const pieces = n.segments.filter((sg) => wayIds.includes(sg.wayId)).flatMap((sg) => sg.coords.slice(1).map((b, i) => [sg.coords[i], b] as const))
    return stops.filter((p) => pieces.some(([a, b]) => distToSegment(p, a, b, proj) <= STOP_SNAP_M)).length / stops.length
  }

  it('property: a line gets one timetable at most, never one its tags exclude, and the created lines have unique ids across agencies', async () => {
    await fc.assert(
      fc.property(relations, agencies, (osm, list) => {
        const result = applyGtfsFeeds(sectorOf(osm), list, now)
        expect(new Set(result.transitLines.map((l) => l.id)).size).toBe(result.transitLines.length)
        for (const line of result.transitLines) {
          if (!line.gtfs) continue
          const from = line.gtfs.routeId.split(':')[0]
          expect(list.map((a) => a.id)).toContain(from)
          const owner = agencyOfLine(line)
          expect(owner === undefined || owner === from, `${line.id} ${owner} ${from}`).toBe(true)
          // Among several agencies, a line without tags is linked through the stops near its streets, never its number.
          if (line.id > 0 && owner === undefined && list.length > 1) expect(nearShare(result, line.wayIds, line.gtfs.stops)).toBeGreaterThanOrEqual(SHARE_NEAR_STOPS)
        }
      }),
      { numRuns: 300 },
    )
  })

  it('property: for each agency, matched, created and unmatched lines add up to the lines it sent', async () => {
    await fc.assert(
      fc.property(relations, agencies, (osm, list) => {
        const result = applyGtfsFeeds(sectorOf(osm), list, now)
        if (list.length === 0) {
          expect(result.gtfs).toBeUndefined()
          return
        }
        let unmatched = 0
        for (const a of list) {
          const info = result.gtfs!.agencies!.find((i) => i.id === a.id)!
          const of = (osmLine: boolean) => new Set(result.transitLines.filter((l) => l.gtfs?.routeId.startsWith(`${a.id}:`) && l.id > 0 === osmLine).map((l) => l.gtfs!.routeId))
          expect(info.matched).toBe(of(true).size)
          expect(info.created).toBe(result.transitLines.filter((l) => l.id < 0 && l.gtfs!.routeId.startsWith(`${a.id}:`)).length)
          expect(info.matched + info.created).toBeLessThanOrEqual(a.routes.length)
          unmatched += a.routes.length - info.matched - info.created
        }
        expect(result.gtfs!.unmatched).toHaveLength(unmatched)
        expect(result.gtfs!.matched + result.gtfs!.created + result.gtfs!.unmatched.length).toBe(list.reduce((sum, a) => sum + a.routes.length, 0))
      }),
      { numRuns: 300 },
    )
  })

  it('property: applied twice gives the same network, and applied then removed gives back the OpenStreetMap lines', async () => {
    await fc.assert(
      fc.property(relations, agencies, agencies, (osm, list, other) => {
        const sector = sectorOf(osm)
        const once = applyGtfsFeeds(sector, list, now)
        expect(applyGtfsFeeds(once, list, now)).toStrictEqual(once)
        // Whatever came before, zip or other agencies, goes.
        expect(applyGtfsFeeds(applyGtfsFeeds(sector, other, now), list, now)).toStrictEqual(once)
        const removed = withoutGtfs(once)
        expect(removed.transitLines).toStrictEqual(sector.transitLines)
        expect(removed).toStrictEqual(sector)
      }),
      { numRuns: 300 },
    )
  })
})

describe('Place of the routes waiting for the context', () => {
  const sector = buildNetwork(
    { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lat: 45.5, lon: -73.6 }, { lat: 45.5, lon: -73.597 }], tags: { highway: 'residential' } }] },
    [-73.601, 45.499, -73.596, 45.502],
  )
  // On the street, far from it, or outside the sector.
  const route = fc.record({ shortName: fc.constantFrom('', '24'), lat: fc.constantFrom(45.5, 45.501, 46) })

  it('counts the created lines before each one: never fewer further in the feed, never more than created', async () => {
    await fc.assert(
      fc.property(fc.array(route, { maxLength: 8 }), (list) => {
        const routes = list.map(({ shortName, lat }, i): GtfsRoute => ({ id: `R${i}`, shortName, longName: '', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: [[-73.599, lat], [-73.598, lat]] }))
        const { gtfs, transitLines } = applyGtfs(sector, { serviceDate: '2026-01-06', routes }, 'essai')
        const waiting = [...(gtfs!.waiting ?? [])].sort((a, b) => a.unmatchedAt - b.unmatchedAt)
        const counts = waiting.map((w) => w.createdBefore)
        expect(counts).toEqual([...counts].sort((a, b) => a - b))
        expect(counts.every((n) => n >= 0 && n <= gtfs!.created)).toBe(true)
        expect(transitLines).toHaveLength(gtfs!.created)
      }),
      { numRuns: 300 },
    )
  })
})

describe('GTFS lines sharing a number, one per direction', () => {
  type Element = OverpassResponse['elements'][number]
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  // Three two-way streets, ways 1000 to 1002.
  const streets: Element[] = Array.from({ length: 3 }, (_, r) => {
    const cells = Array.from({ length: 7 }, (_, c) => [r, c] as [number, number])
    return { type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential' } }
  })
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 2.5 * STEP]
  const sector = buildNetwork({ elements: streets }, bbox)
  const relation = (n: number, ref: string, rows: number[]): Element => ({ type: 'relation', id: n, members: rows.map((r) => ({ type: 'way', ref: 1000 + r, role: '' })), tags: { route: 'bus', ref } })
  const now = new Date('2026-01-01T00:00:00Z')

  const route = (routeId: string, shortName: string, passagesByHour: number[], rows = [0]): GtfsRoute => ({
    id: routeId,
    shortName,
    longName: '',
    passagesByHour,
    minPerKm: null,
    stops: rows.flatMap((r) => [1, 3, 5].map((c): [number, number] => [pt(r, c).lon, pt(r, c).lat])),
  })
  const at7 = (n: number) => Array.from({ length: 24 }, (_, h) => (h === 7 ? n : 0))
  const imported = (routes: GtfsRoute[], osm: Element[] = [], onto = addContext(sector, { elements: osm })) => applyGtfs(onto, { serviceDate: '2026-01-06', routes }, 'essai', now)

  const run = (network: Network) => simulate({ scenarioKey: 'jumelles', network, edits: [], params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false })
  /** Buses of each hour on each direction of each segment of a way. */
  const onWay = (network: Network, way: number) => {
    const { result } = run(network)
    const slots = network.segments.filter((sg) => sg.wayId === way).flatMap((sg) => [sg.id * 2, sg.id * 2 + 1])
    expect(slots.length).toBeGreaterThan(0)
    return result.bus.map((hour) => slots.map((slot) => hour[slot]))
  }
  const expectEverywhere = (hours: number[][], expected: number[]) =>
    hours.forEach((slots, h) => slots.forEach((buses) => expect(buses).toBeCloseTo(expected[h], 3)))

  // No relation: both lines are created. A relation of the number goes to the first route, the second gets a created line.
  const origins: [string, Element[]][] = [
    ['two lines created from the stops', []],
    ['an OpenStreetMap line and a created one', [relation(1, '12', [0])]],
    ['two relations for the first route and a created line', [relation(1, '12', [0]), relation(2, '12', [0])]],
  ]

  it.each(origins)('gives each direction one line worth of buses: %s', (_, osm) => {
    for (const [a, b, expected] of [[4, 4, 4], [4, 6, 5]]) {
      const network = imported([route('12E', '12', at7(a)), route('12O', '12', at7(b))], osm)
      expectEverywhere(onWay(network, 1000), at7(expected))
    }
  })

  it('gives each direction one line worth of buses when the relations carry the direction', () => {
    const network = imported([route('OCTO12E', '12', at7(4)), route('OCTO12O', '12', at7(6))], [relation(1, '12E', [0]), relation(2, '12O', [0])])
    expect(network.transitLines.map((l) => [l.ref, l.gtfs?.routeId])).toEqual([['12E', 'OCTO12E'], ['12O', 'OCTO12O']])
    expectEverywhere(onWay(network, 1000), at7(5))
  })

  it('keeps the buses of a street only one of the two runs on', () => {
    const network = imported([route('12E', '12', at7(4), [0, 1]), route('12O', '12', at7(6), [0, 2])])
    expectEverywhere(onWay(network, 1000), at7(5))
    expectEverywhere(onWay(network, 1001), at7(4))
    expectEverywhere(onWay(network, 1002), at7(6))
  })

  it.each([
    ['different numbers', '12', '13'],
    ['no number', '', ''],
    ['one number and none', '12', ''],
  ])('adds the buses of lines with %s', (_, first, second) => {
    expectEverywhere(onWay(imported([route('A', first, at7(4)), route('B', second, at7(6))]), 1000), at7(10))
  })

  it('counts a route once whatever its number of relations', () => {
    const network = imported([route('12E', '12', at7(4)), route('12O', '12', at7(6))], [relation(1, '12', [0]), relation(2, '12', [0]), relation(3, '12', [0])])
    expect(network.transitLines.map((l) => l.gtfs!.routeId)).toEqual(['12E', '12E', '12E', '12O'])
    expectEverywhere(onWay(network, 1000), at7(5))
  })

  const passages = fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 24, maxLength: 24 })

  it('property: a common street gets the mean of the two, hour by hour', async () => {
    await fc.assert(
      fc.property(passages, passages, fc.constantFrom(...origins), (a, b, [, osm]) => {
        const network = imported([route('12E', '12', a), route('12O', '12', b)], osm)
        expectEverywhere(onWay(network, 1000), a.map((n, h) => (n + b[h]) / 2))
      }),
      { numRuns: 30 },
    )
  })

  // Lines written straight into the network: any share of routes, relations and streets, with or without timetable.
  const ways = fc.subarray([1000, 1001, 1002], { minLength: 1 })
  const routesOf = (number: fc.Arbitrary<string>) => fc.array(fc.record({ shortName: number, passagesByHour: passages }), { minLength: 1, maxLength: 5 })
  const drawn = fc.array(fc.record({ of: fc.option(fc.nat(4)), ways }), { minLength: 1, maxLength: 7 })
  type Drawn = { of: number | null; ways: number[] }[]
  type Routes = { shortName: string; passagesByHour: number[] }[]
  const withLines = (routes: Routes, lines: Drawn, numbered = true): Network => ({
    ...sector,
    transitLines: lines.map((l, i): TransitLine => {
      const line = { id: i + 1, ref: '', name: '', wayIds: l.ways }
      if (l.of === null) return line
      const k = l.of % routes.length
      const { shortName, passagesByHour } = routes[k]
      return { ...line, gtfs: { routeId: `R${k}`, ...(numbered && shortName && { shortName }), passagesByHour, minPerKm: null, stops: [] } }
    }),
  })
  const anyNumber = fc.constantFrom('', '12', '13')

  const lettered = fc.constantFrom('34E', '34O', '34N', '34S', '34', '12')
  // Relations on no street and without timetable: they only say which lettered numbers an agency has.
  const declared = fc.array(fc.record({ ref: lettered, network: fc.constantFrom('STM', 'RTL', undefined) }), { maxLength: 8 })
  type Declared = { ref: string; network?: string }[]
  const withRelations = (network: Network, relations: Declared): Network => ({
    ...network,
    transitLines: [...network.transitLines, ...relations.map((r, i): TransitLine => ({ id: 100 + i, name: '', wayIds: [], ...r }))],
  })
  /** The numbers that are directions of one line, written apart from the engine: opposite letters of one agency, joined across agencies. */
  const groupOf = (number: string, relations: Declared) => {
    const group = new Set([number])
    for (const agency of ['STM', 'RTL']) {
      const has = (ref: string) => relations.some((r) => r.network === agency && r.ref === ref)
      const pairs = [['34E', '34O'], ['34N', '34S']].filter((pair) => pair.every(has))
      if (pairs.flat().includes(number)) for (const ref of pairs.flat()) group.add(ref)
    }
    return [...group].sort().join()
  }

  it('property: a street gets, for each number on it, the mean of its distinct routes', async () => {
    await fc.assert(
      fc.property(routesOf(anyNumber), drawn, (routes, lines) => {
        for (const way of [1000, 1001, 1002]) {
          const here = lines.filter((l) => l.ways.includes(way))
          const onIt = [...new Set(here.flatMap((l) => (l.of === null ? [] : [l.of % routes.length])))]
          // A route without a number is a group of its own.
          const groups = new Map<string | number, number[]>()
          for (const k of onIt) groups.set(routes[k].shortName || k, [...(groups.get(routes[k].shortName || k) ?? []), k])
          const untimed = here.filter((l) => l.of === null).length
          const expected = DEFAULT_DEMAND.busesPerHour.map(
            (perLine, h) => untimed * perLine + [...groups.values()].reduce((sum, group) => sum + group.reduce((s, k) => s + routes[k].passagesByHour[h], 0) / group.length, 0),
          )
          expectEverywhere(onWay(withLines(routes, lines), way), expected)
        }
      }),
      { numRuns: 20 },
    )
  })

  it('property: the order of the lines does not change the buses', async () => {
    const shuffled = fc.tuple(drawn, declared).chain(([lines, relations]) => {
      const network = (routes: Routes) => withRelations(withLines(routes, lines), relations)
      const order = lines.length + relations.length
      return fc.tuple(fc.constant(network), fc.shuffledSubarray([...Array(order).keys()], { minLength: order }))
    })
    await fc.assert(
      fc.property(routesOf(fc.oneof(anyNumber, lettered)), shuffled, (routes, [network, order]) => {
        const before = network(routes)
        const expected = run(before).result.bus
        const other = { ...before, transitLines: order.map((i) => before.transitLines[i]) }
        run(other).result.bus.forEach((hour, h) => hour.forEach((buses, slot) => expect(buses).toBeCloseTo(expected[h][slot], 3)))
      }),
      { numRuns: 20 },
    )
  })

  it('property: without a lettered pair or a repeated number, the buses are exactly those of timetables without one', async () => {
    const numbers = fc.shuffledSubarray(['34E', '34O', '34N', '34S', '34'], { minLength: 5 })
    const unique = fc.tuple(routesOf(fc.constant('')), numbers).map(([routes, list]) => routes.map((r, i) => ({ ...r, shortName: list[i] })))
    await fc.assert(
      fc.property(unique, drawn, declared, (routes, lines, relations) => {
        fc.pre(routes.every((r) => groupOf(r.shortName, relations) === r.shortName))
        expect(run(withRelations(withLines(routes, lines), relations)).result.bus).toEqual(run(withLines(routes, lines, false)).result.bus)
      }),
      { numRuns: 20 },
    )
  })

  it('property: a street gets, for each line on it, the mean of its distinct timetables, between the lowest and the highest', async () => {
    await fc.assert(
      fc.property(routesOf(lettered), drawn.map((lines) => lines.filter((l) => l.of !== null)), declared, (routes, lines, relations) => {
        const network = withRelations(withLines(routes, lines), relations)
        for (const way of [1000, 1001, 1002]) {
          const onIt = [...new Set(lines.filter((l) => l.ways.includes(way)).map((l) => l.of! % routes.length))]
          const groups = new Map<string, number[][]>()
          for (const k of onIt) {
            const group = groupOf(routes[k].shortName, relations)
            groups.set(group, [...(groups.get(group) ?? []), routes[k].passagesByHour])
          }
          const hours = onWay(network, way)
          const mean = (group: number[][], h: number) => group.reduce((sum, p) => sum + p[h], 0) / group.length
          expectEverywhere(hours, DEFAULT_DEMAND.busesPerHour.map((_, h) => [...groups.values()].reduce((sum, group) => sum + mean(group, h), 0)))
          if (groups.size !== 1) continue
          const [group] = groups.values()
          hours.forEach((slots, h) => {
            for (const buses of slots) {
              expect(buses).toBeGreaterThanOrEqual(Math.min(...group.map((p) => p[h])) - 1e-3)
              expect(buses).toBeLessThanOrEqual(Math.max(...group.map((p) => p[h])) + 1e-3)
            }
          })
        }
      }),
      {
        numRuns: 40,
        examples: [
          // Both pairs in one agency make one line; in two agencies, two.
          ...[['STM', 'STM'], ['STM', 'RTL']].map(([eo, ns]): [Routes, Drawn, Declared] => [
            ['34E', '34O', '34N', '34S'].map((shortName, k) => ({ shortName, passagesByHour: at7(2 * k + 2) })),
            [0, 1, 2, 3].map((of) => ({ of, ways: [1000] })),
            [{ ref: '34E', network: eo }, { ref: '34O', network: eo }, { ref: '34N', network: ns }, { ref: '34S', network: ns }],
          ]),
        ],
      },
    )
  })

  it('property: a timetable counts once on a street, whatever the number of relations that carry it', async () => {
    await fc.assert(
      fc.property(routesOf(lettered), drawn, declared, fc.integer({ min: 2, max: 3 }), (routes, lines, relations, copies) => {
        const timed = lines.filter((l) => l.of !== null)
        const repeated = Array.from({ length: copies }, () => timed).flat()
        const expected = run(withRelations(withLines(routes, timed), relations)).result.bus
        run(withRelations(withLines(routes, repeated), relations)).result.bus.forEach((hour, h) => hour.forEach((buses, slot) => expect(buses).toBeCloseTo(expected[h][slot], 3)))
      }),
      { numRuns: 20 },
    )
  })

  it('property: the wait and the pace offered to an origin still come from the frequency of its best line', async () => {
    // A building at each end of the streets: their zones are the origins and destinations.
    const homes: Element[] = [1, 5].map((c) => {
      const { lat, lon } = pt(1.2, c)
      const ring = [[0, 0], [0, 0.0002], [0.0002, 0.0002], [0, 0]].map(([y, x]) => ({ lat: lat + y, lon: lon + x }))
      return { type: 'way', id: 3000 + c, nodes: [3000 + c * 10, 3001 + c * 10, 3002 + c * 10, 3000 + c * 10], geometry: ring, tags: { building: 'apartments' } }
    })
    const { buildings } = buildNetwork({ elements: [...streets, ...homes] }, bbox)
    expect(buildings).toHaveLength(2)
    const transitAt0 = (network: Network) => {
      const { car, bike, demand, net } = run({ ...network, buildings })
      const factors = { through: new Array(24).fill(1), local: new Array(24).fill(1) }
      const step = assignDaySteps(car, bike, demand, DEFAULT_DEMAND, busLines(net), net.segments.length * 2, factors, () => {}).next()
      if (step.done) throw new Error('no step')
      return [...step.value.hour.transit]
    }
    await fc.assert(
      fc.property(routesOf(fc.constantFrom('12', '34E', '34O')), drawn, declared, (routes, lines, relations) => {
        fc.pre(lines.some((l) => l.of !== null))
        const flat = routes.map((r) => ({ ...r, passagesByHour: new Array(24).fill(r.passagesByHour[0] + 1) }))
        const minutes = transitAt0(withRelations(withLines(flat, lines), relations))
        expect(minutes.some(Number.isFinite)).toBe(true)
        expect(minutes).toEqual(transitAt0(withLines(flat, lines, false)))
      }),
      { numRuns: 20 },
    )
  })

  it('gives the same buses when the context arrives after the import', async () => {
    const osm = [relation(1, '12', [0])]
    await fc.assert(
      fc.property(passages, passages, (a, b) => {
        const routes = [route('12E', '12', a), route('12O', '12', b)]
        const later = carryGtfs(imported(routes, [], sector), addContext(sector, { elements: osm }))
        expect(run(later).result.bus).toEqual(run(imported(routes, osm)).result.bus)
      }),
      { numRuns: 10 },
    )
  })

  const inAgency = (network: string, element: Element): Element => ({ ...element, tags: { ...element.tags, network } })
  const stm = (...refs: string[]) => refs.map((ref, i) => inAgency('STM', relation(i + 1, ref, [0])))
  const lettersFeed = (e: number[], o: number[], plain?: number[]) => [route('R34E', '34E', e), route('R34O', '34O', o), ...(plain ? [route('R34', '34', plain)] : [])]

  it('property: 34E and 34O of one network give a common street their mean, 34 of the feed adding its own', async () => {
    await fc.assert(
      fc.property(passages, passages, fc.option(passages, { nil: undefined }), fc.boolean(), (e, o, plain, relation34) => {
        const network = imported(lettersFeed(e, o, plain), stm('34E', '34O', ...(relation34 ? ['34'] : [])))
        expectEverywhere(onWay(network, 1000), e.map((n, h) => (n + o[h]) / 2 + (plain?.[h] ?? 0)))
      }),
      { numRuns: 30, examples: [[at7(4), at7(6), undefined, false], [at7(4), at7(6), undefined, true], [at7(4), at7(6), at7(2), true]] },
    )
  })

  describe('preloaded timetables of several agencies', () => {
    type Agency = 'stm' | 'rtl' | 'manual'
    const routeOf = (agency: Agency, id: string) => (agency === 'manual' ? id : `${agency}:${id}`)
    const timetable = (agency: Agency, id: string, shortName: string, passagesByHour = at7(4)): TransitLine['gtfs'] => ({ routeId: routeOf(agency, id), shortName, passagesByHour, minPerKm: null, stops: [] })
    const lineOf = (i: number, agency: Agency, number: string, id = `R${i}`): TransitLine => ({ id: i + 1, ref: number, name: '', wayIds: [1000], network: agency.toUpperCase(), gtfs: timetable(agency, id, number) })

    it('gives the same number of two agencies two groups, and of one agency one', () => {
      const [stm44, rtl44, stm44b] = timetableGroups([lineOf(0, 'stm', '44'), lineOf(1, 'rtl', '44'), lineOf(2, 'stm', '44', 'other')])
      expect(stm44).not.toBe(rtl44)
      expect(stm44b).toBe(stm44)
    })

    it('keeps the group of a feed imported by hand, even for a route id with a colon', () => {
      expect(timetableGroups([lineOf(0, 'manual', '44'), lineOf(1, 'manual', '44', 'x:44'), lineOf(2, 'manual', '34E'), lineOf(3, 'manual', '34O')])).toEqual(['44', '44', '["34E","34O"]', '["34E","34O"]'])
    })

    it('adds the buses of the same number from two agencies, and averages those of one agency', () => {
      const on = (lines: TransitLine[]) => onWay({ ...sector, transitLines: lines }, 1000)
      expectEverywhere(on([lineOf(0, 'stm', '44'), { ...lineOf(1, 'rtl', '44'), gtfs: timetable('rtl', 'R1', '44', at7(6)) }]), at7(10))
      expectEverywhere(on([lineOf(0, 'stm', '44'), { ...lineOf(1, 'stm', '44'), gtfs: timetable('stm', 'R1', '44', at7(6)) }]), at7(5))
    })

    const agency = fc.constantFrom<Agency>('stm', 'rtl', 'manual')
    const number = fc.constantFrom('', '12', '34', '34E', '34O', '34N', '34S')
    const listed = fc.array(fc.record({ agency, number }), { minLength: 1, maxLength: 8 })

    it('property: two preloaded timetables of different agencies never share a group, those of one agency and number always do', async () => {
      await fc.assert(
        fc.property(listed, (list) => {
          const lines = list.map((l, i) => lineOf(i, l.agency, l.number))
          const groups = timetableGroups(lines)
          list.forEach((a, i) =>
            list.forEach((b, j) => {
              if (!a.number || !b.number) return
              if (a.agency !== b.agency && a.agency !== 'manual' && b.agency !== 'manual') expect(groups[i]).not.toBe(groups[j])
              if (a.agency === b.agency && a.number === b.number) expect(groups[i]).toBe(groups[j])
            }),
          )
        }),
        { numRuns: 200 },
      )
    })

    it('property: a street gets the sum, over the distinct agencies and numbers on it, of the mean of their timetables', async () => {
      const timetables = fc.array(fc.record({ agency: fc.constantFrom<Agency>('stm', 'rtl'), shortName: anyNumber, passagesByHour: passages }), { minLength: 1, maxLength: 5 })
      await fc.assert(
        fc.property(timetables, drawn, (list, lines) => {
          const network: Network = {
            ...sector,
            transitLines: lines.map((l, i): TransitLine => {
              const base = { id: i + 1, ref: '', name: '', wayIds: l.ways }
              if (l.of === null) return base
              const k = l.of % list.length
              const { agency, shortName, passagesByHour } = list[k]
              return { ...base, gtfs: { routeId: routeOf(agency, `R${k}`), ...(shortName && { shortName }), passagesByHour, minPerKm: null, stops: [] } }
            }),
          }
          for (const way of [1000, 1001, 1002]) {
            const here = lines.filter((l) => l.ways.includes(way))
            const onIt = [...new Set(here.flatMap((l) => (l.of === null ? [] : [l.of % list.length])))]
            // A timetable without a number is a group of its own.
            const groups = new Map<string, number[]>()
            for (const k of onIt) {
              const key = list[k].shortName ? `${list[k].agency}:${list[k].shortName}` : `#${k}`
              groups.set(key, [...(groups.get(key) ?? []), k])
            }
            const untimed = here.filter((l) => l.of === null).length
            const expected = DEFAULT_DEMAND.busesPerHour.map(
              (perLine, h) => untimed * perLine + [...groups.values()].reduce((sum, group) => sum + group.reduce((s, k) => s + list[k].passagesByHour[h], 0) / group.length, 0),
            )
            expectEverywhere(onWay(network, way), expected)
          }
        }),
        { numRuns: 30 },
      )
    })
  })

  it('pairs a timetable placed on a line created from its stops', () => {
    // The relation 34O is drawn on a cycle path only: its timetable gets a created line on the streets of its stops.
    const path: Element = { type: 'way', id: 1003, nodes: [901, 902], geometry: [pt(2.4, 0), pt(2.4, 6)], tags: { highway: 'cycleway' } }
    const onto = addContext(buildNetwork({ elements: [...streets, path] }, bbox), { elements: [...stm('34E'), inAgency('STM', relation(2, '34O', [3]))] })
    const network = imported(lettersFeed(at7(4), at7(6)), [], onto)
    expect(network.gtfs).toMatchObject({ matched: 1, created: 1 })
    expectEverywhere(onWay(network, 1000), at7(5))
  })

  it.each([
    ['34E without 34O in its network', stm('34E')],
    ['34E and 34O of different networks', [inAgency('STM', relation(1, '34E', [0])), inAgency('RTL', relation(2, '34O', [0]))]],
    ['no relation', []],
    ['relations without network', [relation(1, '34E', [0]), relation(2, '34O', [0])]],
  ])('adds the buses of 34E and 34O: %s', (_, osm) => {
    expectEverywhere(onWay(imported(lettersFeed(at7(4), at7(6)), osm), 1000), at7(10))
  })

  it('keeps the buses of a street only 34E or 34O runs on', () => {
    const osm = [inAgency('STM', relation(1, '34E', [0, 1])), inAgency('STM', relation(2, '34O', [0, 2]))]
    const network = imported([route('R34E', '34E', at7(4), [0, 1]), route('R34O', '34O', at7(6), [0, 2])], osm)
    expectEverywhere(onWay(network, 1000), at7(5))
    expectEverywhere(onWay(network, 1001), at7(4))
    expectEverywhere(onWay(network, 1002), at7(6))
  })

  it('property: lettered numbers give the same buses when the context arrives after the import', async () => {
    const refs = fc.subarray(['34E', '34O', '34'], { minLength: 1 })
    await fc.assert(
      fc.property(passages, passages, fc.option(passages, { nil: undefined }), refs, (e, o, plain, list) => {
        const osm = stm(...list)
        const routes = lettersFeed(e, o, plain)
        const later = carryGtfs(imported(routes, [], sector), addContext(sector, { elements: osm }))
        expect(run(later).result.bus).toEqual(run(imported(routes, osm)).result.bus)
      }),
      { numRuns: 15 },
    )
  })
})

describe('OpenStreetMap numbers that carry the direction', () => {
  type Element = OverpassResponse['elements'][number]
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const streets: Element[] = Array.from({ length: 5 }, (_, r) => {
    const cells = Array.from({ length: 7 }, (_, c) => [r, c] as [number, number])
    return { type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential' } }
  })
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 4.5 * STEP]
  const sector = buildNetwork({ elements: streets }, bbox)
  const now = new Date('2026-01-01T00:00:00Z')

  const relation = (relationId: number, ref: string, ...rows: number[]): Element => ({
    type: 'relation',
    id: relationId,
    members: rows.map((r) => ({ type: 'way', ref: 1000 + r, role: '' })),
    tags: { route: 'bus', ...(ref && { ref }) },
  })
  const inNetwork = (network: string, element: Element): Element => ({ ...element, tags: { ...element.tags, network } })
  const stopsOn = (...rows: number[]) => rows.flatMap((r) => [0, 3, 6].map((c): [number, number] => [pt(r, c).lon, pt(r, c).lat]))
  const outside: [number, number][] = [[-72, 46.5], [-71.99, 46.5]]
  const route = (routeId: string, shortName: string, stops: [number, number][]): GtfsRoute => ({ id: routeId, shortName, longName: '', passagesByHour: new Array(24).fill(1), minPerKm: null, stops })
  const feedOf = (...routes: GtfsRoute[]): GtfsFeed => ({ serviceDate: '2026-01-06', routes })
  const apply = (osm: Element[], list: GtfsFeed) => applyGtfs(addContext(sector, { elements: osm }), list, 'essai', now)
  /** The route that gave each line its timetable, by relation `ref`. */
  const given = (network: Network) => Object.fromEntries(network.transitLines.map((l) => [l.ref, l.gtfs?.routeId]))

  it.each([
    ['44', '44-N', '44-S'],
    ['44', '44-E', '44-O'],
    ['100', '100 S', '100 N'],
    ['12', '12O', '12E'],
    ['48X', '48X-E', '48X-O'],
    ['20B', '20B S', '20B N'],
  ])('gives both directions of line %s (%s, %s) its timetable', (number, first, second) => {
    const result = apply([relation(1, first, 1), relation(2, second, 3)], feedOf(route('R', number, stopsOn(1))))
    expect(given(result)).toEqual({ [first]: 'R', [second]: 'R' })
    expect(result.gtfs).toMatchObject({ matched: 1, created: 0, unmatched: [] })
  })

  it('property: the relations of one line without timetable get the timetable of an import all together or not at all', async () => {
    const relations = fc.array(fc.record({ ref: fc.constantFrom('34', '34E', '34O', '34-N', '34 S', '12'), row: fc.nat(4) }), { minLength: 2, maxLength: 4 })
    const routes = fc.array(fc.record({ shortName: fc.constantFrom('34', '34E', '34O', '12', ''), row: fc.nat(4) }), { maxLength: 4 })
    await fc.assert(
      fc.property(relations, routes, (osm, list) => {
        const before = addContext(sector, { elements: osm.map((l, i) => inNetwork('STM', relation(i + 1, l.ref, l.row))) })
        const keys = busLines(applyEdits(before, [])).map((l) => l.osmLine)
        const after = applyGtfs(before, feedOf(...list.map((r, i) => route(`R${i}`, r.shortName, stopsOn(r.row)))), 'essai', now).transitLines
        keys.forEach((key, i) => keys.forEach((other, j) => key === other && expect(!!after[i].gtfs).toBe(!!after[j].gtfs)))
      }),
      {
        numRuns: 500,
        examples: [
          [[{ ref: '34-N', row: 0 }, { ref: '34 S', row: 1 }], [{ shortName: '34', row: 0 }]],
          [[{ ref: '34O', row: 0 }, { ref: '34E', row: 0 }], [{ shortName: '34E', row: 0 }]],
          [[{ ref: '34E', row: 0 }, { ref: '34O', row: 0 }, { ref: '34', row: 0 }], [{ shortName: '34E', row: 0 }, { shortName: '34O', row: 0 }]],
        ],
      },
    )
  })

  it.each([
    ['34E', 'R'],
    ['34O', 'R'],
    ['34E', ''],
    ['34O', ''],
  ])('gives every relation of the line the timetable of %s, the only number of the feed (number of the matched line: "%s")', (letter, matchedBy) => {
    const osm = [relation(1, '34E', 1), relation(2, '34O', 1), relation(3, '34', 2), relation(4, '34-N', 3)].map((r) => inNetwork('STM', r))
    // Without a number, the line is matched through its stops; the numbered one, outside the sector, only names the number.
    const list = matchedBy ? feedOf(route('R', letter, stopsOn(1))) : feedOf(route('R', '', stopsOn(1)), route('X', letter, outside))
    const result = apply(osm, list)
    expect(given(result)).toEqual({ '34E': 'R', '34O': 'R', '34': 'R', '34-N': 'R' })
    expect(result.gtfs).toMatchObject({ matched: 1, created: 0 })
    // No line is left to count at the default frequency.
    expect(busLines(applyEdits(result, [])).map((l) => l.timetable)).toEqual(['R', 'R', 'R', 'R'])
  })

  it.each([
    ['alone in its network', [inNetwork('STM', relation(1, '34E', 1)), inNetwork('STM', relation(2, '34', 2))]],
    ['facing a 34O of another network', [inNetwork('STM', relation(1, '34E', 1)), inNetwork('RTL', relation(2, '34O', 2))]],
    ['without network', [relation(1, '34E', 1), relation(2, '34O', 2), relation(3, '34', 3)]],
  ])('keeps 34E a line of its own, %s', (_, osm) => {
    const result = apply(osm, feedOf(route('R', '34E', stopsOn(1))))
    expect(result.transitLines.map((l) => l.gtfs?.routeId)).toEqual(osm.map((_, i) => (i ? undefined : 'R')))
  })

  const stm = (...refs: [string, ...number[]][]) => refs.map(([ref, ...rows], i) => inNetwork('STM', relation(i + 1, ref, ...rows)))

  it.each([
    [['34E', '34O', '34'], ['34E', '34O'], { '34E': 'R34E', '34O': 'R34O', '34': 'R34E' }],
    [['34E', '34O', '34-N'], ['34E', '34O'], { '34E': 'R34E', '34O': 'R34O', '34-N': 'R34E' }],
    [['34E', '34N', '34O', '34S'], ['34E', '34N'], { '34E': 'R34E', '34N': 'R34N', '34O': 'R34E', '34S': 'R34E' }],
  ])('shares between the relations %j the lettered timetables %j', (refs, letters, expected) => {
    const result = apply(stm(...refs.map((ref): [string, number] => [ref, 1])), feedOf(...letters.map((n) => route(`R${n}`, n, stopsOn(1)))))
    expect(given(result)).toEqual(expected)
    expect(result.gtfs).toMatchObject({ matched: 2, created: 0 })
    expect(busLines(applyEdits(result, [])).filter((l) => l.timetable === undefined)).toEqual([])
  })

  it('gives 34 the placeable lettered timetable and leaves 34O, a number of the feed, without one', () => {
    const list = feedOf(route('R34E', '34E', stopsOn(1)), route('R34O', '34O', outside))
    const result = apply(stm(['34E', 1], ['34O', 1], ['34', 1]), list)
    expect(given(result)).toEqual({ '34E': 'R34E', '34O': undefined, '34': 'R34E' })
    expect(result.gtfs).toMatchObject({ matched: 1, created: 0 })
  })

  it.each([
    ['the most stops near its streets', [1], [3, 4], 'B'],
    ['the lowest route id on a tie', [3], [3], 'A'],
    ['the lowest route id with no stop near', [1], [2], 'A'],
  ])('gives 34 the lettered timetable with %s, whatever the order of the feed', (_, first, second, expected) => {
    const osm = stm(['34E', 1], ['34O', 2], ['34', 3, 4])
    const routes = [route('B', '34O', stopsOn(...second)), route('A', '34E', stopsOn(...first))]
    for (const list of [feedOf(...routes), feedOf(...[...routes].reverse())]) expect(given(apply(osm, list))['34']).toBe(expected)
  })

  it('matches to 34 a lettered timetable whose own relation has no street for cars', () => {
    const path: Element = { type: 'way', id: 2000, nodes: [901, 902], geometry: [pt(0.5, 0), pt(0.5, 6)], tags: { highway: 'cycleway' } }
    const cycleOnly: Element = { type: 'relation', id: 1, members: [{ type: 'way', ref: 2000, role: '' }], tags: { route: 'bus', ref: '34E', network: 'STM' } }
    const onto = addContext(buildNetwork({ elements: [...streets, path] }, bbox), { elements: [cycleOnly, ...[relation(2, '34O', 3), relation(3, '34', 1)].map((r) => inNetwork('STM', r))] })
    const result = applyGtfs(onto, feedOf(route('R34E', '34E', stopsOn(1)), route('R34O', '34O', stopsOn(3))), 'essai', now)
    expect(given(result)).toEqual({ '34E': undefined, '34O': 'R34O', '34': 'R34E' })
    expect(result.gtfs).toMatchObject({ matched: 2, created: 0 })
  })

  it.each([
    ['the feed holds 34', stm(['34E', 1], ['34O', 2], ['34', 3]), ['34', '34E', '34O'], ['34E', '34O', '34']],
    ['the relations have no network', [relation(1, '34E', 1), relation(2, '34O', 2), relation(3, '34', 3)], ['34E', '34O'], ['34E', '34O', undefined]],
    ['34E is alone in its network', [...stm(['34E', 1], ['34', 3]), inNetwork('RTL', relation(3, '34O', 2))], ['34E', '34O'], ['34E', undefined, '34O']],
  ])('shares nothing when %s', (_, osm, numbers, expected) => {
    const rows: Record<string, number> = { '34E': 1, '34O': 2, '34': 3 }
    const result = apply(osm, feedOf(...numbers.map((n) => route(n, n, stopsOn(rows[n])))))
    expect(result.transitLines.filter((l) => l.id > -1_000_000).map((l) => l.gtfs?.routeId)).toEqual(expected)
  })

  it('property: a relation whose ref the feed does not know takes the lettered timetable with most stops near it, then the lowest route id', async () => {
    const rows = fc.subarray([0, 1, 2, 3, 4], { minLength: 1, maxLength: 3 })
    const refs = fc.subarray(['34', '34-N', '34 S'], { minLength: 1 })
    await fc.assert(
      fc.property(refs, fc.array(rows, { minLength: 3, maxLength: 3 }), fc.array(fc.tuple(fc.constantFrom('34E', '34O'), rows), { minLength: 2, maxLength: 4 }), (others, streetsOf, drawn) => {
        fc.pre(['34E', '34O'].every((n) => drawn.some(([number]) => number === n)))
        const osm = stm(['34E', 0], ['34O', 0], ...others.map((ref, i): [string, ...number[]] => [ref, ...streetsOf[i]]))
        const got = given(apply(osm, feedOf(...drawn.map(([number, on], i) => route(`R${i}`, number, stopsOn(...on))))))
        others.forEach((ref, i) => {
          // Three stops per street, and the streets stand too far apart to share one.
          const near = drawn.map(([, on]) => on.filter((row) => streetsOf[i].includes(row)).length)
          expect(got[ref]).toBe(`R${near.indexOf(Math.max(...near))}`)
        })
      }),
      { numRuns: 200 },
    )
  })

  it('shares the relations of the line between two feed lines numbered 34E', () => {
    const osm = [relation(1, '34E', 1), relation(2, '34O', 3)].map((r) => inNetwork('STM', r))
    const result = apply(osm, feedOf(route('A', '34E', stopsOn(1)), route('B', '34E', stopsOn(3))))
    expect(given(result)).toEqual({ '34E': 'A', '34O': 'B' })
    expect(result.gtfs).toMatchObject({ matched: 2, created: 0 })
  })

  it('keeps for the context a plain number of the feed it cannot place beside its lettered one', () => {
    const list = feedOf(route('R34', '34', outside), route('R34E', '34E', stopsOn(1)))
    const osm = [relation(1, '34E', 1), relation(2, '34O', 1)].map((r) => inNetwork('STM', r))
    const later = addContext(applyGtfs(sector, list, 'essai', now), { elements: osm })
    expect(later.transitLines).toEqual(apply(osm, list).transitLines)
    expect(given(later)).toEqual({ '34E': 'R34E', '34O': undefined })
  })

  it('property: whatever the number and the direction form, the feed line joins its relations and none is created', async () => {
    const digits = fc.integer({ min: 1, max: 999 }).map(String)
    const lettered = fc.tuple(digits, fc.constantFrom('', 'A', 'B', 'C', 'X')).map((parts) => parts.join(''))
    const direction = fc.constantFrom('E', 'O', 'N', 'S')
    const numbered = fc.oneof(fc.tuple(lettered, fc.constantFrom('-', ' ')), fc.tuple(digits, fc.constant('')))
    await fc.assert(
      fc.property(numbered, fc.uniqueArray(direction, { minLength: 1, maxLength: 2 }), ([number, separator], directions) => {
        const osm = directions.map((d, i) => relation(i + 1, `${number}${separator}${d}`, 1 + 2 * i))
        const result = apply(osm, feedOf(route('R', number, stopsOn(1))))
        expect(result.transitLines.map((l) => l.gtfs?.routeId)).toEqual(directions.map(() => 'R'))
        expect(result.gtfs).toMatchObject({ matched: 1, created: 0, unmatched: [] })
      }),
    )
  })

  it('matches through the stops a line without number and extends it to the other direction of the number', () => {
    const result = apply([relation(1, '44-N', 1), relation(2, '44-S', 3), relation(3, '45-N', 4)], feedOf(route('R', '', stopsOn(1))))
    expect(given(result)).toEqual({ '44-N': 'R', '44-S': 'R', '45-N': undefined })
    expect(result.gtfs).toMatchObject({ matched: 1, created: 0 })
  })

  const couplet = [relation(1, '12O', 1), relation(2, '12E', 3)]
  const west = route('W', '12', stopsOn(1))
  const east = route('Z', '12', stopsOn(3))

  it.each([
    ['in file order', feedOf(west, east)],
    ['in reverse order', feedOf(east, west)],
  ])('gives each of two feed lines of one number the relation near its stops, %s', (_, list) => {
    const result = apply(couplet, list)
    expect(given(result)).toEqual({ '12O': 'W', '12E': 'Z' })
    expect(result.gtfs).toMatchObject({ matched: 2, created: 0, unmatched: [] })
  })

  it('leaves a relation to the feed line that has no other one near its stops', () => {
    const both = route('A', '12', stopsOn(1, 3))
    const one = route('B', '12', stopsOn(1))
    const osm = [relation(1, '12E', 1), relation(2, '12O', 1, 3)]
    expect(given(apply(osm, feedOf(both, one)))).toEqual({ '12E': 'B', '12O': 'A' })
  })

  it('on shared streets, gives each direction the route whose id ends with its letter', () => {
    const osm = [relation(1, '12E', 1), relation(2, '12O', 1)]
    const list = feedOf(route('OCTO12O', '12', stopsOn(1)), route('OCTO12E', '12', stopsOn(1)))
    expect(given(apply(osm, list))).toEqual({ '12E': 'OCTO12E', '12O': 'OCTO12O' })
  })

  it('creates a line for the second feed line of a number when one relation is in the sector', () => {
    const result = apply([couplet[0]], feedOf(east, west))
    expect(result.transitLines[0].gtfs?.routeId).toBe('W')
    expect(result.gtfs).toMatchObject({ matched: 1, created: 1 })
  })

  it.each([
    ['34 first', ['34', '34E']],
    ['34E first', ['34E', '34']],
  ])('keeps a ref that is a number of the feed for that line, %s', (_, order) => {
    const list = feedOf(...order.map((n) => route(n, n, stopsOn(n === '34' ? 1 : 3))))
    const result = apply([relation(1, '34', 1), relation(2, '34E', 3), relation(3, '34-N', 2)], list)
    expect(given(result)).toEqual({ '34': '34', '34E': '34E', '34-N': '34' })
  })

  it('does not give the relation 20B to line 20', () => {
    const result = apply([relation(1, '20B', 1)], feedOf(route('R', '20', stopsOn(1))))
    expect(given(result)).toEqual({ '20B': undefined, '20': 'R' })
  })

  it('keeps for the context the numbers of the feed lines it cannot place', () => {
    const list = feedOf(route('R34', '34', stopsOn(1)), route('R34E', '34E', outside))
    const osm = [relation(1, '34E', 1)]
    const before = applyGtfs(sector, list, 'essai', now)
    expect(before.gtfs!.directionNumbers).toEqual(['34', '34E'])
    const later = addContext(before, { elements: osm })
    expect(later.transitLines).toEqual(apply(osm, list).transitLines)
    expect(later.gtfs).toStrictEqual(apply(osm, list).gtfs)
    expect(later.transitLines[0].gtfs).toBeUndefined()
  })

  it('drops from an opened file a list of feed numbers it cannot read', () => {
    const saved = applyGtfs(sector, feedOf(route('R', '34E', stopsOn(1))), 'essai', now)
    const repaired = (directionNumbers: unknown) => {
      const network = structuredClone({ ...saved, gtfs: { ...saved.gtfs!, directionNumbers } })
      repairGtfs(network)
      return network.gtfs.directionNumbers
    }
    expect(repaired(['34E'])).toEqual(['34E'])
    for (const bad of [5, '34E', [5], null]) expect(repaired(bad)).toBeUndefined()
  })

  const numbers = ['24', '25', '24E', '24O', '20B']
  const refs = [...numbers, '24-N', '24 S', '25-E', '20B S', '20']
  const members = fc.array(fc.constantFrom(0, 1, 2, 3, 4), { minLength: 1, maxLength: 3 })
  const agency = fc.constantFrom('', 'STM', 'STM', 'RTL')
  const relations = (ref: fc.Arbitrary<string>) =>
    fc.array(fc.tuple(ref, members, agency), { maxLength: 5 }).map((list) => list.map(([r, rows, name], i) => inNetwork(name, relation(i + 1, r, ...rows))))
  const stops = fc.oneof(fc.subarray([0, 1, 2, 3, 4], { minLength: 1, maxLength: 3 }).map((rows) => stopsOn(...rows)), fc.constant(outside))
  const feeds = (shortName: fc.Arbitrary<string>) => fc.array(fc.tuple(shortName, stops), { maxLength: 5 }).map((list) => feedOf(...list.map(([n, s], i) => route(`R${i}`, n, s))))
  // Two draws in one: any numbers, or one line with lettered numbers in the feed and never the plain one.
  const letteredRefs = ['24', '24-N', '24E', '24O', '24N', '24S']
  const letteredNumbers = ['24E', '24O', '24N']
  const drawnImport = (extra: string[]) =>
    fc.oneof(
      fc.tuple(relations(fc.constantFrom(...extra, ...refs)), feeds(fc.constantFrom(...extra, ...numbers))),
      fc.tuple(relations(fc.constantFrom(...extra, ...letteredRefs)), feeds(fc.constantFrom(...extra, ...letteredNumbers))),
    )

  it('property: each line gets one timetable at most, each feed line counts once, and applying twice changes nothing', async () => {
    await fc.assert(
      fc.property(drawnImport(['']), ([osm, list]) => {
        const once = apply(osm, list)
        const { matched, created, unmatched } = once.gtfs!
        expect(matched + created + unmatched.length).toBe(list.routes.length)
        const onOsm = once.transitLines.filter((l) => l.id > -1_000_000 && l.gtfs)
        expect(new Set(onOsm.map((l) => l.gtfs!.routeId)).size).toBe(matched)
        const twice = applyGtfs(once, list, 'essai', now)
        expect(twice.transitLines).toEqual(once.transitLines)
        expect(twice.gtfs).toStrictEqual(once.gtfs)
      }),
      { numRuns: 500 },
    )
  })

  // Numbered on both sides. Relations without a number are covered with the ties between relations, above.
  it('property: the order of the relations and of the feed lines does not change what each numbered relation gets', async () => {
    await fc.assert(
      fc.property(drawnImport([]), ([osm, list]) => {
        const once = apply(osm, list)
        const reversed = apply([...osm].reverse(), list)
        const byId = (n: Network) => n.transitLines.filter((l) => l.id > -1_000_000).map((l) => [l.id, l.gtfs?.routeId]).sort(([a], [b]) => Number(a) - Number(b))
        expect(byId(reversed)).toEqual(byId(once))
        expect(byId(apply(osm, feedOf(...[...list.routes].reverse())))).toEqual(byId(once))
        // Feed lines of one number share its relations the same way whatever their order, when each has a direction to take.
        const twins = list.routes.filter((r) => r.shortName === '24' && r.stops !== outside)
        const directions = [relation(11, '24-N', 1), relation(12, '24 S', 3)]
        if (twins.length === 2) expect(given(apply(directions, feedOf(...twins)))).toEqual(given(apply(directions, feedOf(twins[1], twins[0]))))
      }),
      { numRuns: 500 },
    )
  })

  it('property: an import before the context gives the same timetables as one made with it', async () => {
    await fc.assert(
      fc.property(drawnImport(['']), ([osm, list]) => {
        const later = addContext(applyGtfs(sector, list, 'essai', now), { elements: osm })
        const direct = apply(osm, list)
        expect(later.transitLines).toEqual(direct.transitLines)
        expect(later.gtfs).toStrictEqual(direct.gtfs)
      }),
      { numRuns: 1000 },
    )
  })
})
