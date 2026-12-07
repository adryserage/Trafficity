import { describe, expect, it } from 'vitest'
import { buildNetwork, streetsQuery, type OverpassResponse } from './osm'

const bbox: [number, number, number, number] = [-73.58, 45.52, -73.57, 45.53]
const way = (id: number, nodes: number[], geometry: [number, number][], tags: Record<string, string>) => ({
  type: 'way' as const,
  id,
  nodes,
  geometry: geometry.map(([lon, lat]) => ({ lon, lat })),
  tags: { highway: 'primary', ...tags },
})
const node = (id: number, lon: number, lat: number, tags: Record<string, string>) => ({ type: 'node' as const, id, lon, lat, tags })

// Three streets, each 200 m long and apart from the others.
const response: OverpassResponse = {
  elements: [
    way(1, [1, 2], [[-73.578, 45.522], [-73.5755, 45.522]], { name: 'Rue A', busway: 'lane' }),
    way(2, [3, 4], [[-73.578, 45.525], [-73.5755, 45.525]], { name: 'Rue B', oneway: 'yes', lanes: '3', 'lanes:bus': '1' }),
    way(3, [5, 6], [[-73.578, 45.528], [-73.5755, 45.528]], { name: 'Rue C' }),
    way(4, [7, 8], [[-73.5775, 45.5245], [-73.5775, 45.5255]], { name: 'Rue D', 'busway:right': 'lane' }),
    way(5, [9, 12], [[-73.578, 45.5265], [-73.5755, 45.5265]], { name: 'Rue E', oneway: 'yes', busway: 'opposite_lane', lanes: '2' }),
    node(10, -73.5775, 45.5251, { highway: 'crossing', crossing: 'traffic_signals' }),
    node(11, -73.5, 45.5, { highway: 'crossing' }),
  ],
}

describe('streetsQuery', () => {
  it('asks for crossings along with signals and stops', () => {
    expect(streetsQuery(bbox)).toContain('traffic_signals|stop|crossing')
  })
})

describe('bus lanes and crossings from OSM', () => {
  const net = buildNetwork(response, bbox)
  const byName = (n: string) => net.segments.find((s) => s.name === n)!

  it('reads busway=lane on a two-way street as one bus lane per direction', () => {
    const a = byName('Rue A')
    expect([a.busLanesForward, a.busLanesBackward]).toEqual([1, 1])
  })
  it('takes lanes:bus out of a one-way street with a mapped lane count', () => {
    const b = byName('Rue B')
    expect([b.lanesForward, b.lanesBackward]).toEqual([2, 0])
    expect([b.busLanesForward, b.busLanesBackward]).toEqual([1, 0])
  })
  it('reads busway:right=lane as a forward bus lane', () => {
    expect(byName('Rue D').busLanesForward).toBe(1)
  })
  it('keeps a contraflow bus lane of a one-way street in the opposing direction', () => {
    const e = byName('Rue E')
    expect([e.busLanesForward, e.busLanesBackward]).toEqual([0, 1])
    expect(e.lanesForward).toBe(2)
  })
  it('leaves a street with no bus tag as before', () => {
    const c = byName('Rue C')
    expect(c.busLanesForward).toBeUndefined()
    expect(c.busLanesBackward).toBeUndefined()
    expect(c.lanesForward).toBe(c.lanesBackward)
  })
  it('keeps the class default lane count when OSM maps a bus lane but no lane count', () => {
    const plain = buildNetwork({ elements: [way(1, [1, 2], [[-73.578, 45.522], [-73.5755, 45.522]], { name: 'X' })] }, bbox)
    expect(byName('Rue A').lanesForward).toBe(plain.segments[0].lanesForward)
  })
  it('keeps a crossing inside the sector out of activityPoints and ties it to the nearest street', () => {
    expect(net.activityPoints).toEqual([])
    expect(net.crossings).toHaveLength(1)
    expect(net.crossings![0]).toMatchObject({ kind: 'traffic_signals', signalised: true })
    expect(net.crossings![0].segId).toBeGreaterThanOrEqual(0)
  })
})
