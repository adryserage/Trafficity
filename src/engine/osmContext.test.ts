import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { addContext, buildNetwork, contextQuery, mergeResponses, osmBusStops, streetsQuery, type OverpassResponse } from './osm'
import { buildingKindIn, DEFAULT_DEMAND } from './demand'

const bbox: [number, number, number, number] = [-73.58, 45.52, -73.57, 45.53]
const square = (lon: number, lat: number, d = 0.0002) => [
  { lat, lon },
  { lat, lon: lon + d },
  { lat: lat + d, lon: lon + d },
  { lat: lat + d, lon },
  { lat, lon },
]

const response: OverpassResponse = {
  elements: [
    { type: 'node', id: 1, lat: 45.525, lon: -73.575, tags: { highway: 'bus_stop', name: 'Rachel / Saint-Denis' } },
    { type: 'node', id: 2, lat: 45.526, lon: -73.574, tags: { amenity: 'bicycle_rental', name: 'BIXI', capacity: '23' } },
    { type: 'node', id: 3, lat: 45.6, lon: -73.5, tags: { highway: 'bus_stop' } },
    { type: 'way', id: 10, nodes: [], tags: { landuse: 'commercial' }, geometry: [{ lat: 45.52, lon: -73.58 }, { lat: 45.52, lon: -73.575 }, { lat: 45.53, lon: -73.575 }, { lat: 45.53, lon: -73.58 }, { lat: 45.52, lon: -73.58 }] },
    { type: 'way', id: 11, nodes: [], tags: { building: 'yes' }, geometry: square(-73.578, 45.525) },
    { type: 'way', id: 12, nodes: [], tags: { building: 'yes' }, geometry: square(-73.572, 45.525) },
    { type: 'way', id: 13, nodes: [], tags: { building: 'house' }, geometry: square(-73.577, 45.527) },
  ],
}

describe('OSM context', () => {
  const base = buildNetwork({ elements: [] }, bbox)
  const net = addContext(base, response)

  it('reads bus stops and bike stations inside the sector', () => {
    expect(net.busStops).toEqual([{ at: [-73.575, 45.525], name: 'Rachel / Saint-Denis' }])
    expect(net.bikeStations).toEqual([{ at: [-73.574, 45.526], name: 'BIXI', capacity: 23 }])
    expect(net.activityPoints).toHaveLength(0)
    expect(net.landuseZones).toHaveLength(1)
  })

  it('tags untyped buildings with the zone they sit in, and keeps precise types', () => {
    const byId = (id: number) => net.buildings.find((b) => b.id === id)!
    expect(byId(11).landuse).toBe('commercial')
    expect(byId(12).landuse).toBeUndefined()
    expect(byId(13).kind).toBe('residential')
    expect(byId(13).landuse).toBeUndefined()
  })

  it('turns the zone into a demand kind through the editable table', () => {
    const b = net.buildings.find((x) => x.id === 11)!
    expect(buildingKindIn(b, DEFAULT_DEMAND)).toBe('commercial')
    expect(buildingKindIn(b, { ...DEFAULT_DEMAND, landuseKinds: { commercial: 'industrial' } })).toBe('industrial')
    expect(buildingKindIn(net.buildings.find((x) => x.id === 12)!, DEFAULT_DEMAND)).toBe('other')
  })

  it('lets a GTFS stop replace the OSM one within 30 m', () => {
    const withFeed = { ...net, gtfs: { source: 'x', importedAt: '', serviceDate: '', matched: 1, created: 0, unmatched: [] }, transitLines: [{ id: 1, ref: '1', name: 'L', wayIds: [], gtfs: { routeId: 'r', passagesByHour: [], minPerKm: null, stops: [[-73.57501, 45.52501] as [number, number]] } }] }
    expect(osmBusStops(withFeed)).toHaveLength(0)
    expect(osmBusStops(net)).toHaveLength(1)
  })
})

describe('contextQuery', () => {
  it('asks for node coordinates with `out body`, not `out tags`', () => {
    expect(contextQuery(bbox)).toMatch(/node\["highway"="bus_stop"\];\nout body;/)
    expect(contextQuery(bbox)).not.toContain('out tags')
  })
})

type Element = OverpassResponse['elements'][number]
type Node = Extract<Element, { type: 'node' }>

// One node per position, so an entry of a list names the node it comes from.
const node = (id: number, tags?: Record<string, string>): Node => ({ type: 'node', id, lat: 45.521 + id * 0.0004, lon: -73.575, ...(tags ? { tags } : {}) })
const bare = ({ type, id, lat, lon }: Node): Node => ({ type, id, lat, lon })

// Two streets crossing the column of nodes, so signs, calming and crossings have something to attach to.
const roads: Element[] = [
  { type: 'way', id: 100, nodes: [900, 901, 902], tags: { highway: 'residential' }, geometry: [{ lat: 45.521, lon: -73.575 }, { lat: 45.523, lon: -73.575 }, { lat: 45.529, lon: -73.575 }] },
  { type: 'way', id: 101, nodes: [903, 901, 904], tags: { highway: 'residential' }, geometry: [{ lat: 45.523, lon: -73.577 }, { lat: 45.523, lon: -73.575 }, { lat: 45.523, lon: -73.573 }] },
]

const tagsArb = fc.record(
  {
    shop: fc.constant('bakery'),
    office: fc.constant('company'),
    amenity: fc.constantFrom('cafe', 'school', 'parking', 'bicycle_rental', 'shelter'),
    highway: fc.constantFrom('bus_stop', 'crossing', 'traffic_signals', 'stop', 'give_way'),
    traffic_calming: fc.constantFrom('table', 'bump'),
    railway: fc.constant('level_crossing'),
  },
  { requiredKeys: [] },
)
const nodesArb = fc.array(tagsArb, { minLength: 1, maxLength: 12 }).map((all) => all.map((tags, i) => node(i + 1, tags)))

// What Overpass returns for these nodes: one copy per statement of the query that the node matches.
const streetsAnswer = (nodes: Node[]): OverpassResponse => ({
  elements: [
    ...roads,
    ...nodes.filter((n) => /^(traffic_signals|stop|crossing|give_way)$/.test(n.tags?.highway ?? '')),
    ...nodes.filter((n) => n.tags?.traffic_calming || n.tags?.railway === 'level_crossing'),
  ],
})
const contextAnswer = (nodes: Node[]): OverpassResponse => ({
  elements: [
    ...nodes.filter((n) => n.tags?.shop || n.tags?.office).map(bare),
    ...nodes.filter((n) => n.tags?.amenity),
    ...nodes.filter((n) => n.tags?.highway === 'bus_stop'),
  ],
})

const sector = (streets: OverpassResponse, context: OverpassResponse) => ({ ...addContext(buildNetwork(streets, bbox), context), importedAt: '' })

const LISTS = ['activityPoints', 'parkingLots', 'busStops', 'bikeStations', 'crossings'] as const
const lists = (net: ReturnType<typeof sector>) => LISTS.map((k) => (net[k] ?? []).map((x) => JSON.stringify(x)).sort())

/** Any response made of copies of a few nodes, with or without tags, in any order. */
const copiesArb = nodesArb.chain((nodes) => fc.array(fc.constantFrom(...nodes.flatMap((n) => [n, bare(n)])), { minLength: 1, maxLength: 30 }))

/** The fullest copy of each node, once, in the order the nodes first appear. */
const once = (copies: Node[]): Node[] => {
  const kept = new Map<number, Node>()
  for (const c of copies) if (!kept.get(c.id)?.tags) kept.set(c.id, c)
  return [...kept.values()]
}

describe('a node returned by several statements', () => {
  const activity = (elements: Element[]) => addContext(buildNetwork({ elements: [] }, bbox), { elements })

  it('counts a shop with an amenity once, from its tagged copy', () => {
    const full = node(1, { shop: 'bakery', amenity: 'cafe' })
    expect(activity([bare(full), full]).activityPoints).toHaveLength(1)
  })

  it('gives a shop that is a car park no activity point', () => {
    const full = node(1, { shop: 'x', amenity: 'parking' })
    const net = activity([bare(full), full])
    expect(net.activityPoints).toHaveLength(0)
    expect(net.parkingLots).toHaveLength(1)
  })

  it('counts a bus stop with an amenity once', () => {
    const stop = node(1, { highway: 'bus_stop', amenity: 'shelter' })
    expect(activity([stop, stop]).busStops).toHaveLength(1)
  })

  it('counts a raised crossing once', () => {
    const crossing = node(1, { highway: 'crossing', traffic_calming: 'table' })
    expect(buildNetwork({ elements: [crossing, crossing] }, bbox).crossings).toHaveLength(1)
  })

  it('reads each node once, from its fullest copy', async () => {
    await fc.assert(
      fc.property(copiesArb, (copies) => {
        const net = sector({ elements: [...roads, ...copies] }, { elements: copies })
        expect(net).toEqual(sector({ elements: [...roads, ...once(copies)] }, { elements: once(copies) }))
        for (const k of LISTS) {
          const places = (net[k] ?? []).map((x) => String('at' in x ? x.at : x.center))
          expect(new Set(places).size).toBe(places.length)
        }
      }),
    )
  })

  it('gives a one-cell sector the same lists as the same content merged for a group', async () => {
    await fc.assert(
      fc.property(nodesArb, (nodes) => {
        const streets = streetsAnswer(nodes)
        const context = contextAnswer(nodes)
        expect(lists(sector(streets, context))).toEqual(lists(sector(mergeResponses([streets]), mergeResponses([context]))))
      }),
    )
  })

  it('does not depend on which copy of a node comes first', async () => {
    const arb = copiesArb.chain((copies) => fc.tuple(fc.constant(copies), fc.shuffledSubarray(copies, { minLength: copies.length, maxLength: copies.length })))
    await fc.assert(
      fc.property(arb, ([copies, shuffled]) => {
        // Each node keeps its places in the response; only which of its copies sits in which place changes.
        const queues = new Map<number, Node[]>()
        for (const c of shuffled) queues.set(c.id, [...(queues.get(c.id) ?? []), c])
        const swapped = copies.map((c) => queues.get(c.id)!.shift()!)
        expect(sector({ elements: [...roads, ...swapped] }, { elements: swapped })).toEqual(sector({ elements: [...roads, ...copies] }, { elements: copies }))
      }),
    )
  })

  it('is unchanged when a node already read comes back again', async () => {
    const arb = fc.tuple(copiesArb, fc.nat(), fc.nat(), fc.boolean())
    await fc.assert(
      fc.property(arb, ([copies, which, where, stripped]) => {
        const i = which % copies.length
        const repeat = stripped ? bare(copies[i]) : copies[i]
        const at = i + 1 + (where % (copies.length - i))
        const repeated = [...copies.slice(0, at), repeat, ...copies.slice(at)]
        expect(sector({ elements: [...roads, ...repeated] }, { elements: repeated })).toEqual(sector({ elements: [...roads, ...copies] }, { elements: copies }))
      }),
    )
  })
})

describe('copies of a way', () => {
  it.each([streetsQuery, contextQuery])('are all asked with `out body geom` (%o)', (query) => {
    // A statement, or a union in parentheses, followed by the `out` that prints it.
    const printed = [...query(bbox).matchAll(/(\([^)]*\)|(?:way|node|relation|nwr|nw|wr)\[[^\n]*);\s*(out[^;]*);/g)]
    expect(printed).toHaveLength(query(bbox).match(/^out/gm)!.length)
    const ways = printed.filter(([, set]) => /\b(way|nwr|nw|wr)\[/.test(set))
    expect(ways.length).toBeGreaterThan(0)
    for (const [, , out] of ways) expect(out).toBe('out body geom')
  })
})
