import type { LngLat } from './types'

/**
 * Rough outline of the island of Montréal, clockwise from its western tip. Precise to a few hundred metres:
 * enough to tell the island from Laval, Longueuil and the rest of the province.
 */
const ISLAND_OF_MONTREAL: LngLat[] = [
  [-73.97, 45.43],
  [-73.87, 45.5],
  [-73.72, 45.55],
  [-73.62, 45.6],
  [-73.57, 45.65],
  [-73.5, 45.7],
  [-73.48, 45.65],
  [-73.52, 45.58],
  [-73.55, 45.5],
  [-73.62, 45.43],
  [-73.68, 45.42],
  [-73.78, 45.43],
  [-73.83, 45.42],
  [-73.92, 45.4],
]

export function onIslandOfMontreal(lon: number, lat: number): boolean {
  let inside = false
  for (let i = 0, j = ISLAND_OF_MONTREAL.length - 1; i < ISLAND_OF_MONTREAL.length; j = i++) {
    const [xi, yi] = ISLAND_OF_MONTREAL[i]
    const [xj, yj] = ISLAND_OF_MONTREAL[j]
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/**
 * Right turn on red: allowed across Québec (Code de la sécurité routière, art. 359) except on the island of Montréal,
 * where it is banned. A sign can ban it elsewhere, which the user records as a rule on the intersection.
 */
export function rightOnRedDefault(lon: number, lat: number): boolean {
  return !onIslandOfMontreal(lon, lat)
}
