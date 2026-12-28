import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { buildNetwork, type OverpassResponse } from './osm'
import { parseHighway, ROAD_CLASSES } from './roadClasses'

const CLASSES = Object.keys(ROAD_CLASSES)
const PROTOTYPE_NAMES = Object.getOwnPropertyNames(Object.prototype)
const INHERITED = PROTOTYPE_NAMES.flatMap((name) => [name, `${name}_link`])

const known = fc.constantFrom(...CLASSES, 'path', 'footway')
const highway = fc.oneof(
  fc.tuple(fc.oneof(known, fc.constantFrom(...PROTOTYPE_NAMES), fc.string()), fc.constantFrom('', '_link')).map(([base, suffix]) => base + suffix),
  fc.string(),
)
const bicycle = fc.record({ bicycle: fc.constantFrom('designated', 'yes', 'no') }, { requiredKeys: [] })
/** Every inherited name is run on each pass, whatever the random draw. */
const examples = [...INHERITED, 'cycleway_link'].map((value): [string, Record<string, string>] => [value, {}])

/** A street of about 390 m with the given tags. */
function network(tags: Record<string, string>) {
  const response: OverpassResponse = {
    elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lat: 45.5, lon: -73.6 }, { lat: 45.5, lon: -73.595 }], tags }],
  }
  return buildNetwork(response, [-73.61, 45.49, -73.58, 45.51])
}

describe('highway from OSM', () => {
  it('ignores every name inherited from Object.prototype, ramps included', () => {
    for (const value of INHERITED) {
      expect(parseHighway(value, {}), value).toBeNull()
      expect(network({ highway: value }).segments, value).toEqual([])
    }
  })

  it('gives null or one of our classes, and a ramp only for a `_link` road', async () => {
    await fc.assert(
      fc.property(highway, bicycle, (value, tags) => {
        const parsed = parseHighway(value, tags)
        if (parsed === null) return
        expect(CLASSES).toContain(parsed.roadClass)
        if (!parsed.ramp) return
        expect(value.endsWith('_link')).toBe(true)
        expect(parsed.roadClass).not.toBe('cycleway')
      }),
      { examples, numRuns: 500 },
    )
  })

  it('imports only segments of our classes with a finite positive speed', async () => {
    await fc.assert(
      fc.property(highway, bicycle, (value, tags) => {
        for (const segment of network({ ...tags, highway: value }).segments) {
          expect(CLASSES).toContain(segment.roadClass)
          expect(Number.isFinite(segment.speedKmh)).toBe(true)
          expect(segment.speedKmh).toBeGreaterThan(0)
        }
      }),
      { examples, numRuns: 500 },
    )
  })

  it('keeps every recognised value', () => {
    for (const roadClass of CLASSES.filter((name) => name !== 'cycleway')) {
      expect(parseHighway(roadClass, {})).toEqual({ roadClass, ramp: false })
      expect(parseHighway(`${roadClass}_link`, {})).toEqual({ roadClass, ramp: true })
    }
    const cycleway = { roadClass: 'cycleway', ramp: false }
    expect(parseHighway('cycleway', {})).toEqual(cycleway)
    expect(parseHighway('cycleway_link', {})).toBeNull()
    for (const value of ['path', 'footway']) {
      for (const access of ['designated', 'yes']) expect(parseHighway(value, { bicycle: access })).toEqual(cycleway)
      expect(parseHighway(value, {})).toBeNull()
    }
  })
})
