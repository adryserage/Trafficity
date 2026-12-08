import type { LngLat } from '../types'

// EPSG:32188, NAD83 / MTM zone 8: transverse Mercator on the GRS 1980 ellipsoid, central meridian 73.5° W, scale 0.9999,
// false easting 304 800 m. NAD83 is read as WGS84, as PROJ does for this pair: the datums differ by about a metre in
// Quebec, less than the drawing of a survey sector.
const A = 6378137
const F = 1 / 298.257222101
const K0 = 0.9999
const FALSE_EASTING = 304800
const CENTRAL_MERIDIAN = -73.5

const N = F / (2 - F)
const RECTIFYING = (A / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64)
// Krüger series to n³, from the transverse Mercator plane back to the conformal latitude, then to the geodetic latitude.
const BETA = [N / 2 - (2 * N ** 2) / 3 + (37 * N ** 3) / 96, N ** 2 / 48 + N ** 3 / 15, (17 * N ** 3) / 480]
const DELTA = [2 * N - (2 * N ** 2) / 3 - 2 * N ** 3, (7 * N ** 2) / 3 - (8 * N ** 3) / 5, (56 * N ** 3) / 15]

/** Longitude and latitude (WGS84) of a point given in metres in EPSG:32188, within a millimetre of PROJ. */
export function epsg32188ToWgs84(x: number, y: number): LngLat {
  const xi = y / (K0 * RECTIFYING)
  const eta = (x - FALSE_EASTING) / (K0 * RECTIFYING)
  let xiP = xi
  let etaP = eta
  BETA.forEach((b, k) => {
    const j = 2 * (k + 1)
    xiP -= b * Math.sin(j * xi) * Math.cosh(j * eta)
    etaP -= b * Math.cos(j * xi) * Math.sinh(j * eta)
  })
  const chi = Math.asin(Math.sin(xiP) / Math.cosh(etaP))
  const lat = DELTA.reduce((phi, d, k) => phi + d * Math.sin(2 * (k + 1) * chi), chi)
  const lon = CENTRAL_MERIDIAN + (Math.atan2(Math.sinh(etaP), Math.cos(xiP)) * 180) / Math.PI
  return [lon, (lat * 180) / Math.PI]
}
