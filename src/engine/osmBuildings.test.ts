import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { addContext, buildGroupNetwork, buildNetwork, mergeResponses } from './osm'

const LON0 = -73.6
const LAT0 = 45.5
const D = 0.0005
const bbox: [number, number, number, number] = [LON0 - 0.001, LAT0 - 0.001, LON0 + 0.003, LAT0 + 0.003]
const ring = [
  [LAT0, LON0],
  [LAT0, LON0 + D],
  [LAT0 + D, LON0 + D],
  [LAT0 + D, LON0],
  [LAT0, LON0],
].map(([lat, lon]) => ({ lat, lon }))

const netOf = (building: string, levels?: string) =>
  buildNetwork(
    {
      elements: [
        { type: 'way', id: 1, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building, ...(levels === undefined ? {} : { 'building:levels': levels }) } },
      ],
    },
    bbox,
  )
const floorM2 = (building: string, levels?: string) => netOf(building, levels).buildings[0].floorM2
const area = floorM2('yes', '1')

const RESIDENTIAL = ['house', 'apartments', 'residential']
const OTHER = ['yes', 'retail', 'industrial', 'school']
const kept = fc.constantFrom(...RESIDENTIAL, ...OTHER)
const anyBuilding = fc.oneof(kept, fc.string())
const levelsTag = fc.oneof(
  fc.string(),
  fc.integer({ min: -1000, max: 1_000_000 }).map(String),
  fc.double({ min: -10, max: Number.MAX_VALUE }).map(String),
  fc.constantFrom('Infinity', '-Infinity', 'NaN', '0', '0.5', '1e304', '1e308', String(Number.MAX_VALUE)),
)

describe('étages d’un immeuble OSM', () => {
  it('propriété : la surface de plancher est finie, positive ou nulle', async () => {
    await fc.assert(
      fc.property(anyBuilding, levelsTag, (building, levels) => {
        for (const b of netOf(building, levels).buildings) {
          expect(Number.isFinite(b.floorM2)).toBe(true)
          expect(b.floorM2).toBeGreaterThanOrEqual(0)
        }
      }),
      { numRuns: 300, examples: [['yes', '1e308'], ['house', String(Number.MAX_VALUE)]] },
    )
  })

  it('des étages dont la surface déborde valent un building:levels absent', () => {
    for (const building of [...RESIDENTIAL, ...OTHER]) {
      for (const levels of ['1e308', String(Number.MAX_VALUE)]) {
        expect(netOf(building, levels).buildings, `${building} ${levels}`).toEqual(netOf(building).buildings)
      }
    }
  })

  it('multiplie l’aire au sol par le nombre d’étages', () => {
    expect(area).toBeGreaterThan(0)
    for (const building of [...RESIDENTIAL, ...OTHER]) expect(floorM2(building, '3')).toBeCloseTo(area * 3)
  })

  it('compte 2 étages en résidentiel et 1 ailleurs quand le tag est absent, nul, négatif ou non numérique', () => {
    for (const levels of [undefined, '', '0', '-1', 'abc', 'NaN', 'Infinity']) {
      for (const building of RESIDENTIAL) expect(floorM2(building, levels), `${building} ${levels}`).toBeCloseTo(area * 2)
      for (const building of OTHER) expect(floorM2(building, levels), `${building} ${levels}`).toBeCloseTo(area)
    }
  })

  it('propriété : à aire égale, tant que la surface reste finie, plus d’étages ne donne jamais une surface plus petite', async () => {
    const levels = fc.double({ min: 0, max: Number.MAX_VALUE / area / 2, minExcluded: true, noNaN: true })
    await fc.assert(
      fc.property(kept, levels, levels, (building, a, b) => {
        expect(floorM2(building, String(Math.min(a, b)))).toBeLessThanOrEqual(floorM2(building, String(Math.max(a, b))))
      }),
    )
  })

  it('propriété : building:levels ne change que floorM2', async () => {
    const rest = (building: string, levels?: string) => netOf(building, levels).buildings.map((b) => ({ ...b, floorM2: 0 }))
    await fc.assert(
      fc.property(anyBuilding, levelsTag, (building, levels) => {
        expect(rest(building, levels)).toEqual(rest(building))
      }),
    )
  })
})

describe('identifiants des immeubles importés', () => {
  const way = fc.record({ id: fc.integer({ min: 1, max: 4 }), building: kept }).map(({ id, building }) => ({ type: 'way' as const, id, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building } }))
  const response = fc.array(way, { maxLength: 10 }).map((elements) => ({ elements }))
  const empty = buildNetwork({ elements: [] }, bbox)
  const east: [number, number, number, number] = [bbox[2], bbox[1], 2 * bbox[2] - bbox[0], bbox[3]]
  const once = (buildings: { id: number }[], responses: { elements: { id: number }[] }[]) => {
    const ids = buildings.map((b) => b.id)
    expect(ids.toSorted((a, b) => a - b)).toEqual([...new Set(responses.flatMap((r) => r.elements.map((e) => e.id)))].sort((a, b) => a - b))
  }

  it('propriété : un chemin répété ne donne qu’un immeuble par id, en secteur comme en groupe', async () => {
    await fc.assert(
      fc.property(response, response, (a, b) => {
        once(addContext(empty, a).buildings, [a])
        const group = buildGroupNetwork([{ elements: [] }, { elements: [] }], [bbox, east])
        once(addContext(group, mergeResponses([a, b])).buildings, [a, b])
      }),
    )
  })
})
