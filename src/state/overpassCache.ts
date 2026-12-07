import { del, get, set } from 'idb-keyval'
import { OVERPASS_CACHE_DAYS } from '../config'
import { contextQuery, streetsQuery, type Bbox } from '../engine/overpassQueries'
import { queryHash } from '../engine/queryHash'
import { fetchCell, type OverpassResponse, type QueryKind } from '../engine/osm'

interface Entry {
  savedAt: number
  response: OverpassResponse
}

export interface CacheStore {
  get(key: string): Promise<Entry | undefined>
  set(key: string, entry: Entry): Promise<void>
  del(key: string): Promise<void>
}

const idbStore: CacheStore = { get: (k) => get<Entry>(k), set: (k, v) => set(k, v), del: (k) => del(k) }

const DAY_MS = 86_400_000

/** A complete answer: an `elements` array and no `remark` (Overpass adds one when it stops midway, leaving `elements` partial). */
const complete = (r: unknown): r is OverpassResponse =>
  typeof r === 'object' && r !== null && Array.isArray((r as OverpassResponse).elements) && (r as OverpassResponse).remark === undefined

/** Raw Overpass answer for one 1 km tile and one kind of query: served from IndexedDB while it is younger than the validity period and complete, else fetched. Only complete answers are stored: a failed fetch or a partial answer writes nothing. */
export async function cachedOverpass(
  tileId: string,
  kind: QueryKind,
  bbox: Bbox,
  onBytes?: (bytes: number) => void,
  { store = idbStore, now = Date.now, days = OVERPASS_CACHE_DAYS, fetcher = fetchCell } = {},
): Promise<OverpassResponse> {
  const query = (kind === 'streets' ? streetsQuery : contextQuery)(bbox)
  const key = `trafficity:overpass:v1:${queryHash(query)}:${tileId}:${kind}`
  const hit = await store.get(key).catch(() => undefined)
  if (hit && typeof hit.savedAt === 'number' && now() - hit.savedAt < days * DAY_MS && complete(hit.response)) return hit.response
  const response = await fetcher(kind, bbox, onBytes)
  if (!complete(response)) return response
  await store.set(key, { savedAt: now(), response }).catch(() => store.del(key).catch(() => {}))
  return response
}
