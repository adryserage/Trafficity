import { describe, expect, it } from 'vitest'
import { addContext, buildNetwork, contextQuery, PARKING_M2_PER_SPACE, type OverpassResponse } from './osm'

const LON0 = -73.6
const LAT0 = 45.5
const D = 0.0005
const bbox: [number, number, number, number] = [LON0 - 0.001, LAT0 - 0.001, LON0 + 0.003, LAT0 + 0.003]

const way = (id: number, nodes: number[], pts: [number, number][], tags: Record<string, string>) => ({
  type: 'way' as const,
  id,
  nodes,
  geometry: pts.map(([lat, lon]) => ({ lat, lon })),
  tags,
})
const square = (lat: number, lon: number): [number, number][] => [
  [lat, lon],
  [lat, lon + D],
  [lat + D, lon + D],
  [lat + D, lon],
  [lat, lon],
]

function response(): OverpassResponse {
  return {
    elements: [
      way(1, [1, 2], [[LAT0, LON0], [LAT0, LON0 + 0.002]], { highway: 'residential', 'parking:lane:both': 'parallel' }),
      way(2, [3, 4], [[LAT0 + 0.001, LON0], [LAT0 + 0.001, LON0 + 0.002]], { highway: 'residential', 'parking:lane:left': 'diagonal', 'parking:lane:right': 'no_parking' }),
      way(3, [5, 6], [[LAT0 + 0.002, LON0], [LAT0 + 0.002, LON0 + 0.002]], { highway: 'primary' }),
      way(10, [1, 2, 3, 4, 1], square(LAT0 + 0.0005, LON0 + 0.0005), { amenity: 'parking', parking: 'surface', capacity: '40', access: 'customers' }),
      way(11, [1, 2, 3, 4, 1], square(LAT0 + 0.0005, LON0 + 0.0012), { amenity: 'parking', parking: 'multi-storey' }),
      { type: 'node', id: 20, lat: LAT0 + 0.0025, lon: LON0 + 0.0003, tags: { amenity: 'parking', capacity: '12' } },
      { type: 'node', id: 21, lat: LAT0 + 0.0026, lon: LON0 + 0.0004, tags: { amenity: 'parking' } },
      { type: 'node', id: 22, lat: LAT0 + 0.0027, lon: LON0 + 0.0005, tags: { amenity: 'cafe' } },
    ],
  }
}

describe('stationnement OSM', () => {
  const net = buildNetwork(response(), bbox)

  it('lit les côtés de stationnement des rues, avec la valeur par défaut quand OSM se tait', () => {
    const byWay = (id: number) => net.segments.find((s) => s.wayId === id)!.parking!
    expect(byWay(1)).toEqual({ left: 'parallel', right: 'parallel', source: 'osm' })
    expect(byWay(2)).toEqual({ left: 'diagonal', right: 'none', source: 'osm' })
    expect(byWay(3)).toEqual({ left: 'none', right: 'none', source: 'default' })
  })

  it('lit un parking surfacique avec capacité', () => {
    const lot = net.parkingLots!.find((l) => l.id === 10)!
    expect(lot).toMatchObject({ kind: 'surface', capacity: 40, capacityEstimated: false, access: 'customers' })
  })

  it('estime la capacité d’un parking sans capacité à partir de son aire et la marque estimée', () => {
    const lot = net.parkingLots!.find((l) => l.id === 11)!
    expect(lot.kind).toBe('multi-storey')
    expect(lot.capacityEstimated).toBe(true)
    expect(lot.capacity).toBeGreaterThan(0)
    const surface = buildNetwork({ elements: [way(12, [1, 2, 3, 4, 1], square(LAT0 + 0.0005, LON0 + 0.0005), { amenity: 'parking', parking: 'surface' })] }, bbox).parkingLots![0]
    expect(surface.capacity).toBeGreaterThan(0)
    expect(lot.capacity).toBeCloseTo(surface.capacity * 2, -1)
    expect(PARKING_M2_PER_SPACE).toBeGreaterThan(0)
  })

  it('garde les nœuds parking hors de activityPoints', () => {
    expect(net.parkingLots!.filter((l) => l.id >= 20).map((l) => [l.id, l.capacity, l.capacityEstimated])).toEqual([[20, 12, false], [21, 0, true]])
    expect(net.activityPoints).toHaveLength(1)
  })

  it('addContext ajoute les stationnements au réseau', () => {
    const streetsOnly = buildNetwork({ elements: response().elements.filter((e) => e.id < 10) }, bbox)
    const full = addContext(streetsOnly, response())
    expect(full.parkingLots).toHaveLength(4)
    expect(full.activityPoints).toHaveLength(1)
  })

  it('la requête de contexte télécharge les parkings avec leurs tags', () => {
    const q = contextQuery(bbox)
    expect(q).toContain('node["amenity"];\nout body;')
    expect(q).toContain('way["amenity"="parking"];\nout body geom;')
  })

  it('un way building=parking + amenity=parking, sorti deux fois par Overpass, donne un seul parking', () => {
    const dup = way(30, [1, 2, 3, 4, 1], square(LAT0 + 0.0005, LON0 + 0.0005), { amenity: 'parking', building: 'parking', capacity: '100' })
    const n = addContext(buildNetwork({ elements: [] }, bbox), { elements: [dup, dup] })
    expect(n.parkingLots).toHaveLength(1)
    expect(n.parkingLots![0].capacity).toBe(100)
    expect(n.buildings).toHaveLength(1)
  })

  it('un way building=retail + amenity=parking reste dans buildings et compte comme parking', () => {
    const mall = way(31, [1, 2, 3, 4, 1], square(LAT0 + 0.0005, LON0 + 0.0005), { amenity: 'parking', building: 'retail' })
    const n = addContext(buildNetwork({ elements: [] }, bbox), { elements: [mall] })
    expect(n.buildings).toHaveLength(1)
    expect(n.buildings[0]).toMatchObject({ id: 31, kind: 'commercial' })
    expect(n.parkingLots!.map((l) => l.id)).toEqual([31])
  })
})
