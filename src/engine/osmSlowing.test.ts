import { describe, expect, it } from 'vitest'
import { DEFAULT_DEMAND } from './demand'
import { applyEdits, buildGraph } from './graph'
import { buildNetwork, calmingKind, streetsQuery, type OverpassResponse } from './osm'

const LAT0 = 45.5
const LON0 = -73.6
const STEP = 0.0015
const bbox: [number, number, number, number] = [LON0 - STEP, LAT0 - STEP, LON0 + 4 * STEP, LAT0 + 2 * STEP]

/** Three streets in a row, each 2 blocks long, with a cross street in the middle so they are separate segments. */
function response(extra: OverpassResponse['elements'] = []): OverpassResponse {
  const at = (lat: number, c: number) => ({ lat: LAT0 + lat * STEP, lon: LON0 + c * STEP })
  const street = (id: number, nodes: number[], geometry: { lat: number; lon: number }[], tags: Record<string, string>) => ({ type: 'way' as const, id, nodes, geometry, tags })
  return {
    elements: [
      street(1, [1, 2, 3], [at(0, 0), at(0, 1), at(0, 2)], { highway: 'residential', name: 'Rue A', maxspeed: '50' }),
      street(2, [4, 2, 5], [at(-0.5, 1), at(0, 1), at(0.5, 1)], { highway: 'residential', name: 'Rue B', maxspeed: '50' }),
      street(3, [6, 3, 7], [at(-0.5, 2), at(0, 2), at(0.5, 2)], { highway: 'residential', name: 'Rue C', maxspeed: '50' }),
      ...extra,
    ],
  }
}

const driveTime = (net: ReturnType<typeof buildNetwork>, name: string) => {
  const g = buildGraph(applyEdits(net, []), 'car', undefined, DEFAULT_DEMAND)
  const id = net.segments.find((s) => s.name === name)!.id
  return g.freeTime[g.slot.findIndex((s) => s >> 1 === id)]
}

describe('traffic calming and level crossings from OSM', () => {
  const bump = { type: 'node' as const, id: 91, lat: LAT0, lon: LON0 + 0.5 * STEP, tags: { traffic_calming: 'bump', highway: 'traffic_calming' } }
  const table = { type: 'node' as const, id: 92, lat: LAT0 + 0.25 * STEP, lon: LON0 + STEP, tags: { traffic_calming: 'table' } }
  const crossing = { type: 'node' as const, id: 93, lat: LAT0, lon: LON0 + 1.5 * STEP, tags: { railway: 'level_crossing' } }

  it('asks Overpass for them', () => {
    const q = streetsQuery(bbox)
    expect(q).toContain('node["traffic_calming"]')
    expect(q).toContain('node["railway"="level_crossing"]')
  })

  it('pins a bump, a table and a level crossing on the right streets', () => {
    const net = buildNetwork(response([bump, table, crossing]), bbox)
    const [a1, a2] = net.segments.filter((s) => s.name === 'Rue A')
    const [first, second] = a1.coords[0][0] < a2.coords[0][0] ? [a1, a2] : [a2, a1]
    expect(first.calming).toBe('bump')
    expect(second.calming).toBeUndefined()
    expect(second.levelCrossings).toBe(1)
    expect(first.levelCrossings).toBeUndefined()
    const b = net.segments.filter((s) => s.name === 'Rue B')
    expect(b.filter((s) => s.calming === 'table')).toHaveLength(1)
    expect(net.activityPoints).toHaveLength(0)
  })

  it('slows the street to the default of its device and adds the crossing delay', () => {
    const plain = buildNetwork(response(), bbox)
    const net = buildNetwork(response([bump, crossing]), bbox)
    const [p1, p2] = plain.segments.filter((s) => s.name === 'Rue A')
    const [n1, n2] = net.segments.filter((s) => s.name === 'Rue A')
    const time = (n: typeof net, id: number) => {
      const g = buildGraph(applyEdits(n, []), 'car', undefined, DEFAULT_DEMAND)
      return g.freeTime[g.slot.findIndex((s) => s >> 1 === id)]
    }
    const bumped = n1.calming ? n1 : n2
    const crossed = n1.levelCrossings ? n1 : n2
    const pbumped = bumped.id === n1.id ? p1 : p2
    const pcrossed = crossed.id === n1.id ? p1 : p2
    expect(time(net, bumped.id)).toBeCloseTo(time(plain, pbumped.id) * (50 / DEFAULT_DEMAND.calmingSpeedKmh.bump), 3)
    expect(time(net, crossed.id)).toBeCloseTo(time(plain, pcrossed.id) + DEFAULT_DEMAND.levelCrossingDelayS, 3)
  })

  it('follows the values the user sets and never raises a lower posted speed', () => {
    const net = buildNetwork(response([bump]), bbox)
    const withBump = net.segments.find((s) => s.calming)!
    const slow = { ...DEFAULT_DEMAND, calmingSpeedKmh: { ...DEFAULT_DEMAND.calmingSpeedKmh, bump: 10 } }
    const time = (params: typeof slow, n = net) => {
      const g = buildGraph(applyEdits(n, []), 'car', undefined, params)
      return g.freeTime[g.slot.findIndex((s) => s >> 1 === withBump.id)]
    }
    expect(time(slow)).toBeGreaterThan(time(DEFAULT_DEMAND))
    const crawl = { ...net, segments: net.segments.map((s) => (s.id === withBump.id ? { ...s, speedKmh: 15 } : s)) }
    const crawlsAnyway = time({ ...DEFAULT_DEMAND, calmingSpeedKmh: { ...DEFAULT_DEMAND.calmingSpeedKmh, bump: 40 } }, crawl)
    expect(crawlsAnyway).toBeCloseTo(time(DEFAULT_DEMAND, crawl), 5)
  })

  it('leaves the network unchanged when nothing is tagged', () => {
    const net = buildNetwork(response(), bbox)
    expect(net.segments.every((s) => s.calming === undefined && s.levelCrossings === undefined)).toBe(true)
    expect(driveTime(net, 'Rue A')).toBe(driveTime(buildNetwork(response(), bbox), 'Rue A'))
  })

  it('groups OSM values', () => {
    expect([calmingKind('hump'), calmingKind('choker'), calmingKind('yes'), calmingKind('no'), calmingKind(undefined)]).toEqual(['bump', 'chicane', 'other', undefined, undefined])
  })
})
