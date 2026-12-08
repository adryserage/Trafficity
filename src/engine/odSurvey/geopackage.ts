import type { OdZone } from '../od'
import type { LngLat } from '../types'
import { epsg32188ToWgs84 } from './mtm'

/** Bytes of the envelope that follows the 8-byte GeoPackage header, by the envelope code of its flags. */
const ENVELOPE_BYTES = [0, 32, 48, 48, 64]

/**
 * Outer rings of a GeoPackage geometry (Polygon or MultiPolygon), in the coordinates of its layer: the GeoPackage header,
 * then the well-known binary. Holes are left out: a survey zone has one outline.
 */
export function gpkgRings(blob: Uint8Array): LngLat[][] {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  if (blob.length < 8 || blob[0] !== 0x47 || blob[1] !== 0x50) throw new Error('Géométrie illisible : en-tête GeoPackage absent.')
  const envelope = ENVELOPE_BYTES[(blob[3] >> 1) & 7]
  if (envelope === undefined) throw new Error('Géométrie illisible : enveloppe GeoPackage inconnue.')
  let p = 8 + envelope
  const rings: LngLat[][] = []
  const geometry = (inMulti: boolean) => {
    const little = blob[p] === 1
    const type = view.getUint32(p + 1, little)
    p += 5
    const base = type % 1000
    if (base === 6 && !inMulti) {
      const count = view.getUint32(p, little)
      p += 4
      for (let k = 0; k < count; k++) geometry(true)
      return
    }
    if (base !== 3) throw new Error(`Géométrie de type ${type} : seuls Polygon et MultiPolygon sont lus.`)
    const dims = [2, 3, 3, 4][Math.floor(type / 1000)] ?? 2
    const ringCount = view.getUint32(p, little)
    p += 4
    for (let r = 0; r < ringCount; r++) {
      const points = view.getUint32(p, little)
      p += 4
      const ring: LngLat[] = []
      for (let k = 0; k < points; k++, p += 8 * dims) ring.push([view.getFloat64(p, little), view.getFloat64(p + 8, little)])
      if (r === 0) rings.push(ring)
    }
  }
  geometry(false)
  return rings
}

const planarArea = (ring: LngLat[]) => Math.abs(ring.reduce((s, [x, y], k) => s + (k > 0 ? ring[k - 1][0] * y - x * ring[k - 1][1] : 0), 0)) / 2
/** Six decimals of a degree: about 10 cm, well below the drawing of a survey sector. */
const round6 = (v: number) => Math.round(v * 1e6) / 1e6

/**
 * A survey sector of a GeoPackage layer in EPSG:32188, as a zone of the `trafficity-od` format. A sector in several pieces
 * keeps its largest one: a zone has a single outline.
 */
export function sectorZone(id: string, blob: Uint8Array): OdZone {
  const rings = gpkgRings(blob)
  if (rings.length === 0) throw new Error(`Secteur ${id} : géométrie vide.`)
  const largest = rings.reduce((best, r) => (planarArea(r) > planarArea(best) ? r : best))
  return { id, ring: largest.map(([x, y]) => epsg32188ToWgs84(x, y).map(round6) as LngLat) }
}
