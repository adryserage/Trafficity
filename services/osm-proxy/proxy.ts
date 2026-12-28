import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { GTFS_FORMAT, GTFS_FORMAT_HEADER } from '../../src/engine/gtfsCell.ts'
import { contextQuery, streetsQuery, type Bbox } from '../../src/engine/overpassQueries.ts'
import { QUERY_HASH_HEADER, queryHash } from '../../src/engine/queryHash.ts'
import { inQuebec, tileAt, tileBbox, tileKey, type Tile } from '../../src/state/tiles.ts'
import { createGtfsVolume, type GtfsVolume } from './gtfs-volume.ts'

export type CellType = 'rues' | 'contexte'

export interface ProxyConfig {
  /** Internal Overpass base URL, without trailing slash (`http://overpass` on the deployment's network). */
  overpassUrl: string
  /** Origins allowed to read the answers in a browser (the web demo). */
  allowedOrigins: string[]
  /** Requests per visitor IP per window. */
  rateLimit: number
  rateWindowMs: number
  /** Overpass queries running at once, and queries waiting for a turn. */
  maxConcurrent: number
  maxQueue: number
  cacheTtlMs: number
  cacheMaxBytes: number
  upstreamTimeoutMs: number
  /**
   * Secret shared with the Cloudflare relay in front of the proxy. Set: a request without it in `x-trafficity-relais`
   * gets 403, and the others are counted against the visitor IP the relay gives in `x-trafficity-client-ip`.
   * Empty: every request is served and those headers are ignored.
   */
  relaisSecret: string
  /** `GTFS_ACTIVE=oui`: serve /api/gtfs and the `gtfs` key of /api/status from the volume the cutting service writes. */
  gtfsActive: boolean
  gtfsDir: string
}

export function configFromEnv(env: Record<string, string | undefined>): ProxyConfig {
  /** The variable times `unit`; the default when it is not a number from 0, or when the product passes `max`. */
  const num = (name: string, fallback: number, unit = 1, max = Number.MAX_VALUE) => {
    const value = Number(env[name]) * unit
    return env[name]?.trim() && value >= 0 && value <= max ? value : fallback * unit
  }
  const maxConcurrent = Number(env.MAX_CONCURRENT || 2)
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new Error(`MAX_CONCURRENT doit être un entier d’au moins 1 (valeur reçue : « ${env.MAX_CONCURRENT} »). Avec 0, aucune demande de case ne reçoit de réponse.`)
  }
  return {
    overpassUrl: (env.OVERPASS_URL || 'http://overpass').replace(/\/+$/, ''),
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    rateLimit: num('RATE_LIMIT_PER_MIN', 30),
    rateWindowMs: 60_000,
    maxConcurrent,
    maxQueue: num('MAX_QUEUE', 20),
    cacheTtlMs: num('CACHE_HOURS', 6, 3_600_000),
    cacheMaxBytes: num('CACHE_MAX_MB', 256, 1_048_576),
    // AbortSignal.timeout takes a whole number of ms, up to the largest Node timer. Rounded up so a tiny value does not become 0.
    upstreamTimeoutMs: Math.ceil(num('UPSTREAM_TIMEOUT_S', 95, 1000, 2_147_483_647)),
    relaisSecret: env.RELAIS_SECRET ?? '',
    gtfsActive: env.GTFS_ACTIVE === 'oui',
    gtfsDir: env.GTFS_DIR || '/data/gtfs',
  }
}

const digest = (value: string) => createHash('sha256').update(value).digest()

/** Whether `header` is the relay's secret, compared in constant time; never with an empty secret. */
export function fromRelay(header: string | string[] | undefined, secret: string): boolean {
  return secret !== '' && typeof header === 'string' && timingSafeEqual(digest(header), digest(secret))
}

/** How long /api/status and /api/timestamp reuse the data date before asking Overpass again. */
export const STATUS_TTL_MS = 60_000

/** Origins of the Tauri 2 desktop app: `http://tauri.localhost` on Windows, `tauri://localhost` on macOS and Linux. No web page can send them, so they are accepted on top of `ALLOWED_ORIGINS`. */
export const TAURI_ORIGINS = ['tauri://localhost', 'http://tauri.localhost']

const BUSY = 'Serveur occupé. Réessayez dans une minute.'
const DOWN = 'Overpass ne répond pas.'

/** The date of the data Overpass holds, or why there is none: `BUSY` (Overpass was not asked) or `DOWN`. */
type DataDate = { date: string } | { error: typeof BUSY | typeof DOWN }

const COORD = /^-?\d{1,3}(\.\d{1,20})?$/

/** Reads `type` and `bbox`, and nothing else: the bbox must be one cell of the app's 1 km grid, inside Quebec. Returns an error message otherwise. */
export function parseCell(params: URLSearchParams): { type: CellType; tile: Tile; query: string } | string {
  const keys = [...params.keys()]
  if (keys.length !== 2 || !keys.includes('type') || !keys.includes('bbox')) return 'Paramètres attendus : type et bbox, rien d’autre.'
  const type = params.get('type')
  if (type !== 'rues' && type !== 'contexte') return 'type doit valoir rues ou contexte.'
  const tile = parseBbox(params.get('bbox')!)
  if (typeof tile === 'string') return tile
  const bbox: Bbox = tileBbox(tile)
  return { type, tile, query: type === 'rues' ? streetsQuery(bbox) : contextQuery(bbox) }
}

/** Reads `bbox` and nothing else, checked as by `parseCell`: the route of the GTFS timetables. */
export function parseGtfsCellQuery(params: URLSearchParams): Tile | string {
  const keys = [...params.keys()]
  if (keys.length !== 1 || keys[0] !== 'bbox') return 'Paramètre attendu : bbox, rien d’autre.'
  return parseBbox(params.get('bbox')!)
}

/** The cell of the grid whose bbox is exactly `value` (west,south,east,north), inside Quebec, or an error message. */
function parseBbox(value: string): Tile | string {
  const parts = value.split(',')
  if (parts.length !== 4 || !parts.every((p) => COORD.test(p))) return 'bbox attend ouest,sud,est,nord en degrés.'
  const [w, s, e, n] = parts.map(Number)
  if (!(w < e && s < n)) return 'bbox attend ouest,sud,est,nord en degrés.'
  const tile = tileAt((w + e) / 2, (s + n) / 2)
  const cell = tileBbox(tile)
  if (![w, s, e, n].every((v, i) => Math.abs(v - cell[i]) <= 1e-9)) return 'La case ne suit pas la grille de 1 km.'
  if (!inQuebec(tile)) return 'La case est hors du Québec.'
  return tile
}

/** A complete Overpass answer: JSON with an `elements` array and no `remark` (Overpass adds one when it stops midway). */
function complete(body: Buffer): boolean {
  try {
    const parsed = JSON.parse(body.toString('utf8'))
    return Array.isArray(parsed?.elements) && parsed.remark === undefined
  } catch {
    return false
  }
}

interface Deps {
  fetch?: typeof fetch
  /** Milliseconds, only compared with one another. The default never moves back when the server's wall clock is corrected. */
  now?: () => number
  /** Volume of the GTFS cells; by default read from `config.gtfsDir`. Unused while `config.gtfsActive` is false. */
  gtfs?: GtfsVolume
}

export function createProxy(config: ProxyConfig, { fetch: upstream = globalThis.fetch, now = () => performance.now(), gtfs: volume }: Deps = {}) {
  // The volume dates the updates of the agencies by the wall clock, not by the clock of the rate limit and the cache.
  const gtfs = config.gtfsActive ? (volume ?? createGtfsVolume(config.gtfsDir)) : null
  const hits = new Map<string, { start: number; count: number }>()
  let lastPrune = 0
  let lastSeen = 0
  /** Counts the request against its IP; false once the IP is over the limit for the current window. */
  function allow(ip: string): boolean {
    const t = now()
    // A clock that moved back prunes at once: no window left starts after `t`, which would make it outlast `rateWindowMs`.
    if (t < lastSeen || t - lastPrune > config.rateWindowMs) {
      for (const [k, v] of hits) if (v.start > t || t - v.start >= config.rateWindowMs) hits.delete(k)
      lastPrune = t
    }
    lastSeen = t
    let entry = hits.get(ip)
    if (!entry || t - entry.start >= config.rateWindowMs) hits.set(ip, (entry = { start: t, count: 0 }))
    entry.count++
    return entry.count <= config.rateLimit
  }

  let active = 0
  const waiting: (() => void)[] = []
  const release = () => {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
  /** A turn to query Overpass, resolved once it comes, or null at once when too many queries already wait. */
  function turn(): Promise<void> | null {
    if (active < config.maxConcurrent) {
      active++
      return Promise.resolve()
    }
    if (waiting.length >= config.maxQueue) return null
    return new Promise<void>((resolve) => waiting.push(resolve))
  }

  /** True while the age of an entry is within its lifetime. A negative age (the clock moved back since the write) is stale, or the entry would outlive its lifetime. */
  const fresh = (savedAt: number, ttl: number) => {
    const age = now() - savedAt
    return age >= 0 && age < ttl
  }

  const cache = new Map<string, { body: Buffer; savedAt: number }>()
  let cacheBytes = 0
  function cached(key: string): Buffer | undefined {
    const entry = cache.get(key)
    if (!entry) return undefined
    cache.delete(key)
    if (!fresh(entry.savedAt, config.cacheTtlMs)) {
      cacheBytes -= entry.body.length
      return undefined
    }
    cache.set(key, entry)
    return entry.body
  }
  function store(key: string, body: Buffer) {
    if (body.length > config.cacheMaxBytes) return
    cache.set(key, { body, savedAt: now() })
    cacheBytes += body.length
    for (const [k, v] of cache) {
      if (cacheBytes <= config.cacheMaxBytes) break
      cache.delete(k)
      cacheBytes -= v.body.length
    }
  }
  /** Answers being fetched: a second request for the same cell waits for the first one instead of asking Overpass again. */
  const inflight = new Map<string, Promise<Buffer | null>>()

  async function interpreter(query: string, timeoutMs: number): Promise<Response> {
    return upstream(`${config.overpassUrl}/api/interpreter`, { method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(timeoutMs) })
  }

  let status: { value: string; savedAt: number } | undefined
  let statusPending: Promise<DataDate> | undefined
  /** Read from a tiny query at most once a minute, within the same cap as the cells. Only a date is kept: after an error, the next request tries again. */
  async function timestamp(): Promise<DataDate> {
    if (status && fresh(status.savedAt, STATUS_TTL_MS)) return { date: status.value }
    statusPending ??= (async (): Promise<DataDate> => {
      const myTurn = turn()
      if (!myTurn) return { error: BUSY }
      await myTurn
      try {
        const response = await interpreter('[out:json][timeout:5];node(1);out ids;', 10_000)
        if (!response.ok) return { error: DOWN }
        const value = ((await response.json()) as { osm3s?: { timestamp_osm_base?: unknown } }).osm3s?.timestamp_osm_base
        if (typeof value !== 'string' || !value) return { error: DOWN }
        status = { value, savedAt: now() }
        return { date: value }
      } catch {
        return { error: DOWN }
      } finally {
        release()
      }
    })().finally(() => (statusPending = undefined))
    return statusPending
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.on('error', () => {})
    const headers: Record<string, string> = { vary: 'Origin', 'x-content-type-options': 'nosniff' }
    const origin = req.headers.origin
    if (origin && (config.allowedOrigins.includes(origin) || TAURI_ORIGINS.includes(origin))) {
      headers['access-control-allow-origin'] = origin
      headers['access-control-expose-headers'] = `${QUERY_HASH_HEADER}, retry-after, ${GTFS_FORMAT_HEADER}`
    }
    const send = (status: number, body: string | Buffer, type = 'application/json; charset=utf-8', extra: Record<string, string> = {}) => {
      res.writeHead(status, { ...headers, 'content-type': type, ...extra })
      res.end(body)
    }
    const error = (status: number, message: string, extra?: Record<string, string>) => send(status, JSON.stringify({ error: message }), undefined, extra)

    // `//a:b` and the like are valid request targets that `URL` refuses.
    const url = URL.parse(req.url ?? '/', 'http://proxy')
    const route = url?.pathname
    if (!url || (route !== '/api/cell' && route !== '/api/status' && route !== '/api/timestamp' && !(route === '/api/gtfs' && gtfs))) return error(404, 'Introuvable.')
    const viaRelay = fromRelay(req.headers['x-trafficity-relais'], config.relaisSecret)
    if (config.relaisSecret !== '' && !viaRelay) return error(403, 'Accès réservé au relais.')
    const relayed = req.headers['x-trafficity-client-ip']
    const forwarded = viaRelay && typeof relayed === 'string' && relayed ? relayed : req.headers['cf-connecting-ip']
    const ip = (typeof forwarded === 'string' && forwarded) || req.socket.remoteAddress || 'inconnue'
    if (!allow(ip)) return error(429, 'Trop de requêtes. Réessayez dans une minute.', { 'retry-after': String(Math.ceil(config.rateWindowMs / 1000)) })

    if (route === '/api/status' || route === '/api/timestamp') {
      const data = await timestamp()
      if (route === '/api/timestamp') return 'error' in data ? error(503, data.error) : send(200, data.date, 'text/plain; charset=utf-8')
      const timetables = gtfs ? { gtfs: await gtfs.status() } : {}
      if ('error' in data) return send(503, JSON.stringify({ error: data.error, ...timetables }))
      return send(200, JSON.stringify({ status: 'ok', timestamp: data.date, ...timetables }))
    }

    const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined
    if (req.method !== 'GET' || hasBody) return error(400, 'Seul GET sans corps est accepté.')

    // Timetables come from the volume, never from Overpass: no turn in its queue.
    if (gtfs && route === '/api/gtfs') {
      headers[GTFS_FORMAT_HEADER] = String(GTFS_FORMAT)
      const tile = parseGtfsCellQuery(url.searchParams)
      if (typeof tile === 'string') return error(400, tile)
      const key = tileKey(tile)
      const agencies = await gtfs.cell(key)
      return send(200, `{"format":${GTFS_FORMAT},"cell":${JSON.stringify(key)},"agencies":[${agencies.join(',')}]}`, undefined, { 'cache-control': 'public, max-age=3600' })
    }

    const cell = parseCell(url.searchParams)
    if (typeof cell === 'string') return error(400, cell)

    const key = `${cell.type}:${tileKey(cell.tile)}`
    headers[QUERY_HASH_HEADER] = queryHash(cell.query)
    const hit = cached(key)
    if (hit) return send(200, hit, undefined, { 'x-cache': 'HIT' })
    const pending = inflight.get(key)
    if (pending) {
      const body = await pending
      return body ? send(200, body, undefined, { 'x-cache': 'HIT' }) : error(502, 'Overpass n’a pas répondu.')
    }

    // A refused cell never enters `inflight`: nothing waits for it, and each of its requests gets this same 503.
    const myTurn = turn()
    if (!myTurn) return error(503, BUSY)
    let settle: (body: Buffer | null) => void = () => {}
    inflight.set(key, new Promise((resolve) => (settle = resolve)))
    let body: Buffer | null = null
    try {
      await myTurn
      try {
        const response = await interpreter(cell.query, config.upstreamTimeoutMs).catch(() => null)
        if (!response?.ok || !response.body) return error(502, 'Overpass n’a pas répondu.')
        res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8', 'x-cache': 'MISS' })
        const chunks: Buffer[] = []
        try {
          for await (const chunk of response.body) {
            const buffer = Buffer.from(chunk)
            chunks.push(buffer)
            res.write(buffer)
          }
        } catch {
          res.destroy()
          return
        }
        res.end()
        body = Buffer.concat(chunks)
        if (complete(body)) store(key, body)
      } finally {
        release()
      }
    } finally {
      inflight.delete(key)
      settle(body)
    }
  }
}
