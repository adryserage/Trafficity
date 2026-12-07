import { boxAround } from '../engine/studyArea.ts'

/** Sectors are cells of a fixed 1 km grid: rows of equal latitude height, columns 1 km wide at the row's centre. */
export interface Tile {
  x: number
  y: number
}

const KM_PER_DEG_LAT = 111.32
export const TILE_KM = 1
const DLAT = TILE_KM / KM_PER_DEG_LAT

const dLonAt = (y: number) => TILE_KM / (KM_PER_DEG_LAT * Math.cos(((y + 0.5) * DLAT * Math.PI) / 180))

export function tileAt(lon: number, lat: number): Tile {
  const y = Math.floor(lat / DLAT)
  return { x: Math.floor(lon / dLonAt(y)), y }
}

/** [west, south, east, north] */
export function tileBbox({ x, y }: Tile): [number, number, number, number] {
  const dLon = dLonAt(y)
  return [x * dLon, y * DLAT, (x + 1) * dLon, (y + 1) * DLAT]
}

/** The up to 8 cells around a sector that lie inside Quebec. Rows are staggered by their own width, so each neighbour is the cell holding the point one cell away from the sector's centre. */
export function neighborTiles(tile: Tile): Tile[] {
  const [w, s, e, n] = tileBbox(tile)
  const lon = (w + e) / 2
  const lat = (s + n) / 2
  const out: Tile[] = []
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue
      const t = tileAt(lon + dx * (e - w), lat + dy * DLAT)
      if (inQuebec(t)) out.push(t)
    }
  }
  return out
}

/** The 3 × 3 km square around a sector: the area whose counts feed calibration. */
export function ringBbox(tile: Tile): [number, number, number, number] {
  return boxAround([tile, ...neighborTiles(tile)].map(tileBbox))
}

export const tileKey = (t: Tile) => `${t.x}:${t.y}`

/** Rough outline of the province, used to keep sectors inside Quebec for version 1. */
const QUEBEC: [number, number, number, number] = [-79.8, 44.99, -57.1, 62.6]

export function inQuebec(t: Tile): boolean {
  const [w, s, e, n] = tileBbox(t)
  return w >= QUEBEC[0] && e <= QUEBEC[2] && s >= QUEBEC[1] && n <= QUEBEC[3]
}

/** Grid lines covering a viewport, as GeoJSON for the map. */
export function gridLines([w, s, e, n]: [number, number, number, number]): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = []
  const y0 = Math.floor(s / DLAT)
  const y1 = Math.ceil(n / DLAT)
  if (y1 - y0 > 80) return { type: 'FeatureCollection', features }
  for (let y = y0; y <= y1; y++) {
    features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[w, y * DLAT], [e, y * DLAT]] } })
    const dLon = dLonAt(y)
    for (let x = Math.floor(w / dLon); x <= Math.ceil(e / dLon); x++) {
      features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[x * dLon, y * DLAT], [x * dLon, (y + 1) * DLAT]] } })
    }
  }
  return { type: 'FeatureCollection', features }
}

export function tilePolygon(t: Tile): GeoJSON.Polygon {
  const [w, s, e, n] = tileBbox(t)
  return { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }
}
