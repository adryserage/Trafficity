import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DEMAND } from './demand'
import { applyEdits, buildGraph } from './graph'
import { buildNetwork, MAX_MAXSPEED_KMH, MIN_MAXSPEED_KMH, parseMaxspeed, type OverpassResponse } from './osm'

const PROTOTYPE_NAMES = Object.getOwnPropertyNames(Object.prototype)
const ZONES = ['CA:urban', 'CA:rural', 'CA:QC:urban', 'CA:QC:rural', 'walk']
const UNITS = ['', ' km/h', 'kmh', ' mph']
const HOSTILE = [
  '0',
  '0 mph',
  '0.2 mph',
  `0.${'0'.repeat(37)}1`,
  `1${'0'.repeat(60)}`,
  '9'.repeat(400),
  `${'9'.repeat(400)} mph`,
  ...PROTOTYPE_NAMES,
]

const digits = (min: number, max: number) => fc.string({ unit: fc.constantFrom(...'0123456789'), minLength: min, maxLength: max })
const numberText = fc.oneof(
  fc.constant('0'),
  fc.integer({ min: 0, max: 200 }).map(String),
  digits(1, 60).map((d) => `0.${d}`),
  digits(3, 400).map((d) => `9${d}`),
)
const maxspeed = fc.oneof(
  fc.tuple(numberText, fc.constantFrom(...UNITS)).map(([n, unit]) => n + unit),
  fc.constantFrom(...HOSTILE, ...ZONES, 'signals', 'none'),
  fc.string(),
)
/** Every hostile value is run on each pass, whatever the random draw. */
const examples = HOSTILE.map((v): [string] => [v])

/** A street of about 390 m with the given tags. */
function network(tags: Record<string, string>) {
  const response: OverpassResponse = {
    elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lat: 45.5, lon: -73.6 }, { lat: 45.5, lon: -73.595 }], tags }],
  }
  return buildNetwork(response, [-73.61, 45.49, -73.58, 45.51])
}

const importedSpeed = (value: string, highway = 'residential') => network({ highway, maxspeed: value }).segments[0].speedKmh

describe('maxspeed from OSM', () => {
  it('gives null or a finite number inside the bounds', async () => {
    await fc.assert(
      fc.property(maxspeed, (value) => {
        const speed = parseMaxspeed(value)
        if (speed === null) return
        expect(Number.isFinite(speed)).toBe(true)
        expect(speed).toBeGreaterThanOrEqual(MIN_MAXSPEED_KMH)
        expect(speed).toBeLessThanOrEqual(MAX_MAXSPEED_KMH)
      }),
      { examples, numRuns: 500 },
    )
  })

  it('imports every segment with a finite positive speed', async () => {
    await fc.assert(
      fc.property(maxspeed, (value) => {
        const speed = importedSpeed(value)
        expect(Number.isFinite(speed)).toBe(true)
        expect(speed).toBeGreaterThan(0)
      }),
      { examples },
    )
  })

  it('gives the class default, ramps included, for an unusable value', () => {
    for (const value of HOSTILE) {
      expect(importedSpeed(value), value).toBe(50)
      expect(importedSpeed(value, 'motorway'), value).toBe(100)
      expect(importedSpeed(value, 'motorway_link'), value).toBe(60)
      expect(importedSpeed(value, 'living_street'), value).toBe(20)
    }
  })

  it('keeps a number inside the bounds and drops one outside, after the mph conversion', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 300 }), fc.constantFrom(...UNITS), (n, unit) => {
        const kmh = unit === ' mph' ? Math.round(n * 1.609) : n
        expect(parseMaxspeed(`${n}${unit}`)).toBe(kmh >= MIN_MAXSPEED_KMH && kmh <= MAX_MAXSPEED_KMH ? kmh : null)
      }),
    )
  })

  it('accepts both bounds and nothing past them', () => {
    expect(parseMaxspeed(String(MIN_MAXSPEED_KMH))).toBe(MIN_MAXSPEED_KMH)
    expect(parseMaxspeed(String(MAX_MAXSPEED_KMH))).toBe(MAX_MAXSPEED_KMH)
    expect(parseMaxspeed(String(MIN_MAXSPEED_KMH - 0.1))).toBeNull()
    expect(parseMaxspeed(String(MAX_MAXSPEED_KMH + 0.1))).toBeNull()
  })

  it('keeps every zone code inside the bounds', () => {
    expect(ZONES.map(parseMaxspeed)).toEqual([50, 80, 50, 90, 10])
  })

  it('gives every car arc a finite positive free time, with and without the default slowing', async () => {
    const highway = fc.constantFrom('motorway', 'motorway_link', 'residential', 'living_street')
    const extra = fc.record({ traffic_calming: fc.constantFrom('bump', 'table', 'no') }, { requiredKeys: [] })
    await fc.assert(
      fc.property(maxspeed, highway, extra, (value, kind, tags) => {
        const scenario = applyEdits(network({ ...tags, highway: kind, maxspeed: value }), [])
        for (const slowing of [undefined, DEFAULT_DEMAND]) {
          const { freeTime } = buildGraph(scenario, 'car', undefined, slowing)
          expect(freeTime.length).toBeGreaterThan(0)
          for (const time of freeTime) {
            expect(Number.isFinite(time)).toBe(true)
            expect(time).toBeGreaterThan(0)
          }
        }
      }),
      { examples: HOSTILE.map((v): [string, string, object] => [v, 'residential', {}]) },
    )
  })
})
