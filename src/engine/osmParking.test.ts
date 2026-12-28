import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { addContext, buildGroupNetwork, buildNetwork, contextQuery, mergeResponses, PARKING_M2_PER_SPACE, type OverpassResponse } from './osm'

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

describe('tags d’un stationnement', () => {
  const INHERITED = Object.getOwnPropertyNames(Object.prototype)
  const KINDS = ['surface', 'multi-storey', 'underground']
  const parkingNet = (tags: Record<string, string>) =>
    buildNetwork({ elements: [way(40, [1, 2, 3, 4, 1], square(LAT0 + 0.0005, LON0 + 0.0005), { amenity: 'parking', ...tags })] }, bbox)

  it('un nom hérité d’Object.prototype en parking donne « other » sur un réseau clonable', () => {
    for (const parking of INHERITED) {
      const net = buildNetwork({ elements: [{ type: 'node', id: 20, lat: LAT0, lon: LON0, tags: { amenity: 'parking', parking } }] }, bbox)
      expect(net.parkingLots![0].kind, parking).toBe('other')
      expect(() => structuredClone(net), parking).not.toThrow()
    }
  })

  it('garde les trois types reconnus', () => {
    for (const parking of KINDS) expect(parkingNet({ parking }).parkingLots![0].kind).toBe(parking)
  })

  it('propriété : tout parking donne un des quatre types', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.constantFrom(...KINDS, ...INHERITED), fc.string()), (parking) => {
        expect([...KINDS, 'other']).toContain(parkingNet({ parking }).parkingLots![0].kind)
      }),
      { examples: INHERITED.map((name): [string] => [name]) },
    )
  })

  const tag = fc.oneof(
    fc.string(),
    fc.integer({ min: -1000, max: 1_000_000 }).map(String),
    fc.double({ min: -10, max: Number.MAX_VALUE }).map(String),
    fc.constantFrom('Infinity', '-Infinity', 'NaN', '0.2', '1e308', String(Number.MAX_VALUE)),
  )
  const tags = fc
    .record({ parking: fc.constantFrom(...KINDS, 'other'), capacity: tag, 'parking:levels': tag }, { requiredKeys: [] })
    .map((drawn) => drawn as Record<string, string>)
  const lotOf = (drawn: Record<string, string>) => parkingNet(drawn).parkingLots![0]

  it('propriété : la capacité est un entier fini, positif ou nul', async () => {
    await fc.assert(
      fc.property(tags, (drawn) => {
        const { capacity } = lotOf(drawn)
        expect(Number.isInteger(capacity)).toBe(true)
        expect(capacity).toBeGreaterThanOrEqual(0)
      }),
      { numRuns: 300, examples: [[{ parking: 'multi-storey', 'parking:levels': '1e308' }]] },
    )
  })

  it('des étages dont la surface déborde valent un parking:levels illisible', () => {
    expect(lotOf({ parking: 'multi-storey', 'parking:levels': '1e308' })).toEqual(lotOf({ parking: 'multi-storey' }))
  })

  it('propriété : la capacité est estimée sauf si le tag capacity est un nombre fini et positif', async () => {
    await fc.assert(
      fc.property(tags, (drawn) => {
        const mapped = Number(drawn.capacity)
        expect(lotOf(drawn).capacityEstimated).toBe(!(Number.isFinite(mapped) && mapped > 0))
      }),
    )
  })

  it('propriété : hors stationnement étagé, parking:levels ne change pas la capacité', async () => {
    await fc.assert(
      fc.property(fc.constantFrom('surface', 'underground', 'other'), tag, (parking, levels) => {
        expect(lotOf({ parking, 'parking:levels': levels }).capacity).toBe(lotOf({ parking }).capacity)
      }),
    )
  })

  it('propriété : à aire égale, plus d’étages ne donne jamais moins de places', async () => {
    // Up to 1e300 levels the estimate of this square stays finite.
    const levels = fc.double({ min: Number.MIN_VALUE, max: 1e300, noNaN: true })
    const places = (n: number) => lotOf({ parking: 'multi-storey', 'parking:levels': String(n) }).capacity
    await fc.assert(
      fc.property(levels, levels, (a, b) => {
        expect(places(Math.min(a, b))).toBeLessThanOrEqual(places(Math.max(a, b)))
      }),
    )
  })
})

describe('type OSM d’un stationnement', () => {
  type Element = OverpassResponse['elements'][number]
  const types = (lots: { id: number; osmType?: string }[]) => lots.map((l) => [l.id, l.osmType]).sort()
  const EXPECTED = [[10, 'way'], [11, 'way'], [20, 'node'], [21, 'node']]

  it('buildNetwork, addContext et le réseau d’un groupe gardent nœud ou chemin', () => {
    const streets = { elements: response().elements.filter((e) => e.id < 10) }
    expect(types(buildNetwork(response(), bbox).parkingLots!)).toEqual(EXPECTED)
    expect(types(addContext(buildNetwork(streets, bbox), response()).parkingLots!)).toEqual(EXPECTED)
    const [w, s, e, n] = bbox
    const cells: [number, number, number, number][] = [bbox, [e, s, e + (e - w), n]]
    const group = addContext(buildGroupNetwork([streets, streets], cells), mergeResponses([response(), response()]))
    expect(types(group.parkingLots!)).toEqual(EXPECTED)
  })

  /** What `contextQuery` returns for these elements: one copy for each of its statements an element matches. */
  const answer = (elements: Element[]): OverpassResponse => {
    const nodes = elements.filter((e) => e.type === 'node')
    const ways = elements.filter((e) => e.type === 'way')
    const tagged = (list: Element[], key: string, value?: string) => list.filter((e) => e.tags?.[key] !== undefined && (value === undefined || e.tags[key] === value))
    return {
      elements: [
        ...tagged(ways, 'building'),
        ...tagged(ways, 'landuse'),
        ...nodes.filter((e) => e.tags?.shop || e.tags?.office).map((e) => ({ ...e, tags: undefined })),
        ...tagged(nodes, 'amenity'),
        ...tagged(nodes, 'highway', 'bus_stop'),
        ...tagged(ways, 'amenity', 'parking'),
      ],
    }
  }

  it('propriété : le type, l’id et le center désignent un seul stationnement d’un réseau importé', async () => {
    const tags = fc.record(
      {
        amenity: fc.constantFrom('parking', 'cafe', 'bicycle_rental'),
        shop: fc.constant('bakery'),
        office: fc.constant('company'),
        highway: fc.constantFrom('bus_stop', 'crossing', 'stop'),
        traffic_calming: fc.constant('bump'),
        building: fc.constant('retail'),
        landuse: fc.constant('retail'),
      },
      { requiredKeys: [] },
    )
    // Few ids and one center, so that a node and a way often share both.
    const elements = fc.uniqueArray(fc.record({ type: fc.constantFrom('node' as const, 'way' as const), id: fc.integer({ min: 1, max: 3 }), tags }), { selector: (e) => `${e.type}:${e.id}`, maxLength: 6 })
    const ring = square(LAT0 + 0.0005, LON0 + 0.0005)
    const mean = (k: 0 | 1) => ring.reduce((a, p) => a + p[k], 0) / ring.length
    await fc.assert(
      fc.property(elements, (drawn) => {
        const osm = drawn.map((e): Element => {
          const own = e.tags as Record<string, string>
          return e.type === 'node' ? { type: 'node', id: e.id, lat: mean(0), lon: mean(1), tags: own } : way(e.id, [1, 2, 3, 4, 1], ring, own)
        })
        const sector = addContext(buildNetwork({ elements: [] }, bbox), answer(osm))
        const merged = addContext(buildNetwork({ elements: [] }, bbox), mergeResponses([answer(osm), answer(osm)]))
        for (const { parkingLots = [] } of [sector, merged]) {
          expect(new Set(parkingLots.map((l) => `${l.osmType}:${l.id}:${l.center}`)).size).toBe(parkingLots.length)
          for (const lot of parkingLots) expect(osm.find((e) => e.type === lot.osmType && e.id === lot.id)?.tags?.amenity).toBe('parking')
        }
      }),
      { numRuns: 500 },
    )
  })
})
