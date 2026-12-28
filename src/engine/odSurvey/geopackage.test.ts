import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { LngLat } from '../types'
import { gpkgRings, sectorZone } from './geopackage'
import { epsg32188ToWgs84 } from './mtm'

type Polygon = LngLat[][]

/** Well-known binary of a polygon (type 3) or of several (type 6), with `dims` coordinates per point (Z or M filled with 7). */
function wkb(polygons: Polygon[], little: boolean, dims = 2): Uint8Array {
  const out: number[] = []
  const u32 = (v: number) => {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setUint32(0, v, little)
    out.push(...b)
  }
  const f64 = (v: number) => {
    const b = new Uint8Array(8)
    new DataView(b.buffer).setFloat64(0, v, little)
    out.push(...b)
  }
  const extra = dims === 2 ? 0 : dims === 4 ? 3000 : 1000
  const polygon = (rings: Polygon) => {
    out.push(little ? 1 : 0)
    u32(3 + extra)
    u32(rings.length)
    for (const ring of rings) {
      u32(ring.length)
      for (const [x, y] of ring) [x, y, 7, 7].slice(0, dims).forEach(f64)
    }
  }
  if (polygons.length === 1) polygon(polygons[0])
  else {
    out.push(little ? 1 : 0)
    u32(6 + extra)
    u32(polygons.length)
    polygons.forEach(polygon)
  }
  return new Uint8Array(out)
}

/**
 * A GeoPackage geometry: header 'GP', version 0, flags (envelope code, byte order), SRS 32188, envelope of zeros, then the
 * WKB in the other byte order, which the WKB states for itself.
 */
function gpkg(polygons: Polygon[], { little = true, envelope = 1, dims = 2 } = {}): Uint8Array {
  const sizes = [0, 32, 48, 48, 64]
  const head = new Uint8Array(8 + sizes[envelope])
  head.set([0x47, 0x50, 0, (envelope << 1) | (little ? 1 : 0)])
  new DataView(head.buffer).setInt32(4, 32188, little)
  const body = wkb(polygons, !little, dims)
  const blob = new Uint8Array(head.length + body.length)
  blob.set(head)
  blob.set(body, head.length)
  return blob
}

const box = (x: number, y: number, side: number): LngLat[] => [
  [x, y],
  [x + side, y],
  [x + side, y + side],
  [x, y + side],
  [x, y],
]

describe('GeoPackage geometries', () => {
  it('reads the outer ring of a polygon and leaves its holes out', () => {
    const outer = box(299000, 5040000, 1000)
    expect(gpkgRings(gpkg([[outer, box(299100, 5040100, 50)]]))).toEqual([outer])
  })

  it('reads every piece of a multipolygon, whatever the byte order, the envelope or the extra coordinates', () => {
    const a = box(299000, 5040000, 1000)
    const b = box(310000, 5050000, 20)
    for (const little of [true, false]) {
      for (const envelope of [0, 1, 2, 3, 4]) {
        for (const dims of [2, 3, 4]) expect(gpkgRings(gpkg([[a], [b, box(310001, 5050001, 2)]], { little, envelope, dims }))).toEqual([a, b])
      }
    }
  })

  it('gives back the outer rings it was given, for any polygons', async () => {
    const point = fc.tuple(fc.double({ min: 0, max: 1e6, noNaN: true }), fc.double({ min: 4e6, max: 6e6, noNaN: true })) as fc.Arbitrary<LngLat>
    const ring = fc.array(point, { minLength: 3, maxLength: 12 }).map((p) => [...p, p[0]])
    const polygon = fc.array(ring, { minLength: 1, maxLength: 3 })
    await fc.assert(
      fc.property(fc.array(polygon, { minLength: 1, maxLength: 4 }), fc.boolean(), fc.integer({ min: 0, max: 4 }), (polygons, little, envelope) => {
        expect(gpkgRings(gpkg(polygons, { little, envelope }))).toEqual(polygons.map((p) => p[0]))
      }),
    )
  })

  it('refuses what is not a GeoPackage polygon', () => {
    expect(() => gpkgRings(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow('en-tête GeoPackage absent')
    const point = gpkg([[box(0, 0, 1)]])
    new DataView(point.buffer).setUint32(8 + 32 + 1, 1, false)
    expect(() => gpkgRings(point)).toThrow('seuls Polygon et MultiPolygon')
  })
})

describe('Survey sector as a zone', () => {
  it('keeps the largest piece, in WGS84 to six decimals, closed', () => {
    const island = box(296000, 5035000, 200)
    const main = box(299000, 5040000, 1500)
    const zone = sectorZone('1027', gpkg([[island], [main]]))
    expect(zone.id).toBe('1027')
    expect(zone.ring).toHaveLength(5)
    expect(zone.ring[0]).toEqual(zone.ring[4])
    zone.ring.forEach(([lon, lat], k) => {
      const [x, y] = epsg32188ToWgs84(...main[k])
      expect(lon).toBeCloseTo(x, 6)
      expect(lat).toBeCloseTo(y, 6)
      expect(Math.round(lon * 1e6) / 1e6).toBe(lon)
    })
  })
})
