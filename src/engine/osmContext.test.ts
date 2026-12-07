import { describe, expect, it } from 'vitest'
import { addContext, buildNetwork, contextQuery, osmBusStops, type OverpassResponse } from './osm'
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
