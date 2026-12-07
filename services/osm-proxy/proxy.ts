import type { IncomingMessage, ServerResponse } from 'node:http'
import { contextQuery, streetsQuery, type Bbox } from '../../src/engine/overpassQueries.ts'
import { QUERY_HASH_HEADER, queryHash } from '../../src/engine/queryHash.ts'
import { inQuebec, tileAt, tileBbox, tileKey, type Tile } from '../../src/state/tiles.ts'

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
}

export function configFromEnv(env: Record<string, string | undefined>): ProxyConfig {
  const num = (name: string, fallback: number) => {
    const value = Number(env[name])
    return env[name] && Number.isFinite(value) && value >= 0 ? value : fallback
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
    cacheTtlMs: num('CACHE_HOURS', 6) * 3_600_000,
    cacheMaxBytes: num('CACHE_MAX_MB', 256) * 1_048_576,
    upstreamTimeoutMs: num('UPSTREAM_TIMEOUT_S', 95) * 1000,
  }
}

/** How long /api/status and /api/timestamp reuse the data date before asking Overpass again. */
export const STATUS_TTL_MS = 60_000

const COORD = /^-?\d{1,3}(\.\d{1,20})?$/

/** Reads `type` and `bbox`, and nothing else: the bbox must be one cell of the app's 1 km grid, inside Quebec. Returns an error message otherwise. */
export function parseCell(params: URLSearchParams): { type: CellType; tile: Tile; query: string } | string {
  const keys = [...params.keys()]
  if (keys.length !== 2 || !keys.includes('type') || !keys.includes('bbox')) return 'Paramètres attendus : type et bbox, rien d’autre.'
  const type = params.get('type')
  if (type !== 'rues' && type !== 'contexte') return 'type doit valoir rues ou contexte.'
  const parts = params.get('bbox')!.split(',')
  if (parts.length !== 4 || !parts.every((p) => COORD.test(p))) return 'bbox attend ouest,sud,est,nord en degrés.'
  const [w, s, e, n] = parts.map(Number)
  if (!(w < e && s < n)) return 'bbox attend ouest,sud,est,nord en degrés.'
  const tile = tileAt((w + e) / 2, (s + n) / 2)
  const cell = tileBbox(tile)
  if (![w, s, e, n].every((v, i) => Math.abs(v - cell[i]) <= 1e-9)) return 'La case ne suit pas la grille de 1 km.'
  if (!inQuebec(tile)) return 'La case est hors du Québec.'
  const bbox: Bbox = cell
  return { type, tile, query: type === 'rues' ? streetsQuery(bbox) : contextQuery(bbox) }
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
  now?: () => number
}

export function createProxy(config: ProxyConfig, { fetch: upstream = globalThis.fetch, now = Date.now }: Deps = {}) {
  const hits = new Map<string, { start: number; count: number }>()
  let lastPrune = 0
  /** Counts the request against its IP; false once the IP is over the limit for the current window. */
  function allow(ip: string): boolean {
    const t = now()
    if (t - lastPrune > config.rateWindowMs) {
      for (const [k, v] of hits) if (t - v.start >= config.rateWindowMs) hits.delete(k)
      lastPrune = t
    }
    const entry = hits.get(ip)
    if (!entry || t - entry.start >= config.rateWindowMs) {
      hits.set(ip, { start: t, count: 1 })
      return true
    }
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
  /** A turn to query Overpass, or false when too many queries already wait. */
  async function turn(): Promise<boolean> {
    if (active < config.maxConcurrent) {
      active++
      return true
    }
    if (waiting.length >= config.maxQueue) return false
    await new Promise<void>((resolve) => waiting.push(resolve))
    return true
  }

  const cache = new Map<string, { body: Buffer; expires: number }>()
  let cacheBytes = 0
  function cached(key: string): Buffer | undefined {
    const entry = cache.get(key)
    if (!entry) return undefined
    cache.delete(key)
    if (entry.expires <= now()) {
      cacheBytes -= entry.body.length
      return undefined
    }
    cache.set(key, entry)
    return entry.body
  }
  function store(key: string, body: Buffer) {
    if (body.length > config.cacheMaxBytes) return
    const old = cache.get(key)
    if (old) cacheBytes -= old.body.length
    cache.delete(key)
    cache.set(key, { body, expires: now() + config.cacheTtlMs })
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

  let status: { value: string; expires: number } | undefined
  let statusPending: Promise<string | null> | undefined
  /** Date of the data Overpass holds, read from a tiny query at most once a minute, within the same cap as the cells. Null when Overpass does not answer or too many queries wait. */
  async function timestamp(): Promise<string | null> {
    if (status && status.expires > now()) return status.value
    statusPending ??= (async () => {
      if (!(await turn())) return null
      try {
        const response = await interpreter('[out:json][timeout:5];node(1);out ids;', 10_000)
        if (!response.ok) return null
        const value = ((await response.json()) as { osm3s?: { timestamp_osm_base?: unknown } }).osm3s?.timestamp_osm_base
        if (typeof value !== 'string') return null
        status = { value, expires: now() + STATUS_TTL_MS }
        return value
      } catch {
        return null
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
    if (origin && config.allowedOrigins.includes(origin)) {
      headers['access-control-allow-origin'] = origin
      headers['access-control-expose-headers'] = QUERY_HASH_HEADER
    }
    const send = (status: number, body: string | Buffer, type = 'application/json; charset=utf-8', extra: Record<string, string> = {}) => {
      res.writeHead(status, { ...headers, 'content-type': type, ...extra })
      res.end(body)
    }
    const error = (status: number, message: string, extra?: Record<string, string>) => send(status, JSON.stringify({ error: message }), undefined, extra)

    const url = new URL(req.url ?? '/', 'http://proxy')
    const route = url.pathname
    if (route !== '/api/cell' && route !== '/api/status' && route !== '/api/timestamp') return error(404, 'Introuvable.')
    const forwarded = req.headers['cf-connecting-ip']
    const ip = (typeof forwarded === 'string' && forwarded) || req.socket.remoteAddress || 'inconnue'
    if (!allow(ip)) return error(429, 'Trop de requêtes. Réessayez dans une minute.', { 'retry-after': String(Math.ceil(config.rateWindowMs / 1000)) })

    if (route === '/api/status' || route === '/api/timestamp') {
      const ts = await timestamp()
      if (route === '/api/timestamp') return ts ? send(200, ts, 'text/plain; charset=utf-8') : error(503, 'Overpass ne répond pas.')
      return ts ? send(200, JSON.stringify({ status: 'ok', timestamp: ts })) : error(503, 'Overpass ne répond pas.')
    }

    const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined
    if (req.method !== 'GET' || hasBody) return error(400, 'Seul GET sans corps est accepté.')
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

    let settle: (body: Buffer | null) => void = () => {}
    inflight.set(key, new Promise((resolve) => (settle = resolve)))
    let body: Buffer | null = null
    try {
      if (!(await turn())) return error(503, 'Serveur occupé. Réessayez dans une minute.')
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
