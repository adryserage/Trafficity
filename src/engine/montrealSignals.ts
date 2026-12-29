import type { LngLat } from './types'

type Bbox = [number, number, number, number]

/** Ville de Montréal, « Feux de circulation : emplacements toutes intersections » (CSV en ligne, lu par l'API de données ouvertes, qui autorise les appels depuis un navigateur). */
export const MONTREAL_SIGNALS_URL =
  'https://donnees.montreal.ca/api/3/action/datastore_search?resource_id=e69f6f40-8241-4f21-b104-b2091d1cf122&limit=10000'

/** Rough box around the island and its neighbours: a sector outside it never asks the city for its list. */
const MONTREAL: Bbox = [-74.0, 45.38, -73.45, 45.72]

export function touchesMontreal([w, s, e, n]: Bbox): boolean {
  return w <= MONTREAL[2] && e >= MONTREAL[0] && s <= MONTREAL[3] && n >= MONTREAL[1]
}

interface SignalRecord {
  Longitude?: string
  Latitude?: string
  PERMANENT_OU_TEMPORAIRE?: string
}

/** Signal locations of the city's list that fall inside the box. One point per intersection. Temporary signals (`PERMANENT_OU_TEMPORAIRE` = `Temporaire`, 107 of 2357) are left out: they are not part of the permanent network. */
export function parseMontrealSignals(json: unknown, bbox: Bbox): LngLat[] {
  const records = (json as { result?: { records?: SignalRecord[] } } | null)?.result?.records
  if (!Array.isArray(records)) throw new Error('La liste des feux de Montréal n’a pas le format attendu.')
  const [w, s, e, n] = bbox
  const out: LngLat[] = []
  for (const r of records) {
    if (!r) continue
    if (r.PERMANENT_OU_TEMPORAIRE === 'Temporaire') continue
    const lon = Number(r.Longitude)
    const lat = Number(r.Latitude)
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || r.Longitude === '' || r.Latitude === '') continue
    if (lon >= w && lon <= e && lat >= s && lat <= n) out.push([lon, lat])
  }
  return out
}
