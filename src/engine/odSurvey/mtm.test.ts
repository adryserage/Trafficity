import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { haversineM } from '../geo'
import { epsg32188ToWgs84 } from './mtm'

describe('EPSG:32188 to WGS84', () => {
  it('lands within a centimetre of PROJ', () => {
    // PROJ 9.8.1 (pyproj 3.8.0), Transformer.from_crs(32188, 4326, always_xy=True): "Inverse of MTM zone 8 + NAD83 to WGS 84 (1)".
    const reference: [number, number, number, number][] = [
      [300000, 5040000, -73.561420048, 45.499905578],
      [304800, 5000000, -73.5, 45.139973292],
      [330000, 5100000, -73.174421248, 46.039338862],
      [250000, 4990000, -74.195667333, 45.047863736],
    ]
    for (const [x, y, lon, lat] of reference) expect(haversineM(epsg32188ToWgs84(x, y), [lon, lat])).toBeLessThan(0.01)
  })

  it('places a counted intersection of the city of Montréal where the city does, within a metre', () => {
    // Rue du Poitou / rue René-Lévesque, file of counts 2026-2028: Localisation_X, Localisation_Y, Longitude, Latitude.
    expect(haversineM(epsg32188ToWgs84(304914.162, 5056320.276), [-73.498535, 45.646777])).toBeLessThan(1)
  })

  it('keeps a step of 100 m about 100 m long anywhere in the Montréal region', async () => {
    await fc.assert(
      fc.property(fc.double({ min: 250_000, max: 360_000, noNaN: true }), fc.double({ min: 4_980_000, max: 5_120_000, noNaN: true }), fc.boolean(), (x, y, east) => {
        const step = haversineM(epsg32188ToWgs84(x, y), epsg32188ToWgs84(east ? x + 100 : x, east ? y : y + 100))
        // The scale of the projection stays within 1 part in 10 000 of 1 inside the zone; the sphere of haversineM adds up to 0.5 %.
        expect(step).toBeGreaterThan(99.4)
        expect(step).toBeLessThan(100.6)
      }),
    )
  })
})
