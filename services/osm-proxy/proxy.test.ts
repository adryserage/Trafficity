import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GtfsRoute } from '../../src/engine/gtfs'
import { parseGtfsCell } from '../../src/engine/gtfsCell'
import { GTFS_SOURCES } from '../../src/engine/gtfsSources'
import { contextQuery, streetsQuery } from '../../src/engine/osm'
import { queryHash } from '../../src/engine/queryHash'
import { neighborTiles, tileAt, tileBbox, tileKey } from '../../src/state/tiles'
import { createGtfsVolume, GTFS_RELOAD_MS, GTFS_STALE_MS, type GtfsState, type GtfsVolume } from './gtfs-volume'
import { configFromEnv, createProxy, fromRelay, STATUS_TTL_MS, type ProxyConfig } from './proxy'

const config: ProxyConfig = {
  overpassUrl: 'http://overpass',
  allowedOrigins: ['https://demo.example'],
  rateLimit: 100,
  rateWindowMs: 60_000,
  maxConcurrent: 2,
  maxQueue: 5,
  cacheTtlMs: 3_600_000,
  cacheMaxBytes: 10_000_000,
  upstreamTimeoutMs: 5_000,
  relaisSecret: '',
  gtfsActive: false,
  gtfsDir: '',
}

/** The Plateau-Mont-Royal cell measured for `EXPECTED_BYTES`. */
const plateau = tileBbox(tileAt(-73.58, 45.523))
const cellUrl = (type: string, bbox: number[] = plateau) => `/api/cell?type=${type}&bbox=${bbox.join(',')}`
const answer = JSON.stringify({ elements: [{ type: 'way', id: 1, nodes: [], tags: { highway: 'residential' } }] })

let server: Server | undefined
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())))

async function start(upstream: typeof fetch, overrides: Partial<ProxyConfig> = {}, now?: () => number, gtfs?: GtfsVolume) {
  const handle = createProxy({ ...config, ...overrides }, { fetch: upstream, now, gtfs })
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return (path: string, { method = 'GET', headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new Promise<{ status: number; headers: Record<string, unknown>; text: string }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text }))
      })
      req.on('error', reject)
      req.end(body)
    })
}

const upstreamOk = () => vi.fn(async () => new Response(answer)) as unknown as typeof fetch & ReturnType<typeof vi.fn>
const sentQuery = (mock: ReturnType<typeof vi.fn>, call = 0) => new URLSearchParams(String((mock.mock.calls[call][1] as RequestInit).body)).get('data')

describe('osm-proxy', () => {
  it('builds the same queries as the app and relays the answer', async () => {
    const upstream = upstreamOk()
    const get = await start(upstream)
    const streets = await get(cellUrl('rues'))
    expect(streets.status).toBe(200)
    expect(streets.text).toBe(answer)
    expect(upstream.mock.calls[0][0]).toBe('http://overpass/api/interpreter')
    expect(sentQuery(upstream, 0)).toBe(streetsQuery(plateau))
    await get(cellUrl('contexte'))
    expect(sentQuery(upstream, 1)).toBe(contextQuery(plateau))
  })

  it('serves the second identical request from its cache, but never a partial answer', async () => {
    const upstream = upstreamOk()
    const get = await start(upstream)
    expect((await get(cellUrl('rues'))).headers['x-cache']).toBe('MISS')
    expect((await get(cellUrl('rues'))).headers['x-cache']).toBe('HIT')
    expect(upstream).toHaveBeenCalledTimes(1)

    const partial = vi.fn(async () => new Response(JSON.stringify({ elements: [], remark: 'runtime error: Query timed out' }))) as unknown as typeof fetch & ReturnType<typeof vi.fn>
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    const again = await start(partial)
    await again(cellUrl('rues'))
    await again(cellUrl('rues'))
    expect(partial).toHaveBeenCalledTimes(2)
  })

  it('answers 404 to a request target that is no URL', async () => {
    const get = await start(upstreamOk(), { rateLimit: Infinity })
    const target = fc.string({ unit: fc.constantFrom('/', ':', '[', ']', '@', '?', '%', '\\', '.', 'a', '0') }).map((rest) => `/${rest}`)
    await fc.assert(
      fc.property(target, async (path) => {
        expect((await get(path)).status).toBe(404)
      }),
      { examples: [['//a:b'], ['//'], ['//[']] },
    )
  })

  it('refuses anything but one Quebec cell of the grid, without asking Overpass', async () => {
    const upstream = upstreamOk()
    const get = await start(upstream)
    const toronto = tileBbox(tileAt(-79.38, 43.65))
    const shifted = plateau.map((v, i) => (i % 2 === 0 ? v + 0.001 : v))
    const refused = [
      cellUrl('autre'),
      cellUrl('rues', [-80, 40, -60, 50]),
      cellUrl('rues', shifted),
      cellUrl('rues', toronto),
      `${cellUrl('rues')}&data=${encodeURIComponent('[out:json];node(1);out;')}`,
      `/api/cell?data=${encodeURIComponent('[out:json];node(1);out;')}`,
      '/api/cell?type=rues&bbox=Infinity,0,1,1',
    ]
    for (const path of refused) expect((await get(path)).status, path).toBe(400)
    expect((await get(cellUrl('rues'), { method: 'POST', body: 'data=[out:json];node(1);out;' })).status).toBe(400)
    expect((await get('/api/interpreter', { method: 'POST', body: 'data=[out:json];node(1);out;' })).status).toBe(404)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('gives the hash of the query it ran, on a fresh and on a cached answer, and exposes it to the demo origin', async () => {
    const get = await start(upstreamOk())
    const origin = { origin: 'https://demo.example' }
    const miss = await get(cellUrl('rues'), { headers: origin })
    const hit = await get(cellUrl('rues'), { headers: origin })
    expect(miss.headers['x-query-hash']).toBe(queryHash(streetsQuery(plateau)))
    expect(hit.headers['x-query-hash']).toBe(queryHash(streetsQuery(plateau)))
    expect(miss.headers['access-control-expose-headers']).toBe('x-query-hash, retry-after, x-gtfs-format')
  })

  it('lets only the demo origin read the answers', async () => {
    const get = await start(upstreamOk())
    expect((await get(cellUrl('rues'), { headers: { origin: 'https://demo.example' } })).headers['access-control-allow-origin']).toBe('https://demo.example')
    expect((await get(cellUrl('rues'), { headers: { origin: 'https://evil.example' } })).headers['access-control-allow-origin']).toBeUndefined()
  })

  it('lets the desktop app read the answers and their Retry-After, without its origins in ALLOWED_ORIGINS', async () => {
    const get = await start(upstreamOk())
    for (const origin of ['tauri://localhost', 'http://tauri.localhost']) {
      const res = await get(cellUrl('rues'), { headers: { origin } })
      expect(res.headers['access-control-allow-origin']).toBe(origin)
      expect(res.headers['access-control-expose-headers']).toContain('retry-after')
    }
    for (const origin of ['https://tauri.localhost', 'tauri://localhost.evil.example', 'http://localhost:5173']) {
      expect((await get(cellUrl('rues'), { headers: { origin } })).headers['access-control-allow-origin'], origin).toBeUndefined()
    }
  })

  it('answers 429 past the limit for one visitor IP, other IPs still pass', async () => {
    const get = await start(upstreamOk(), { rateLimit: 3 })
    const statuses = []
    for (let i = 0; i < 5; i++) statuses.push((await get(cellUrl('rues'), { headers: { 'cf-connecting-ip': '203.0.113.7' } })).status)
    expect(statuses).toEqual([200, 200, 200, 429, 429])
    expect((await get(cellUrl('rues'), { headers: { 'cf-connecting-ip': '203.0.113.8' } })).status).toBe(200)
  })

  it('answers 503 instead of queueing without bound', async () => {
    let unblock: () => void = () => {}
    const blocked = new Promise<void>((resolve) => (unblock = resolve))
    const upstream = vi.fn(async () => {
      await blocked
      return new Response(answer)
    }) as unknown as typeof fetch
    const get = await start(upstream, { maxConcurrent: 1, maxQueue: 0 })
    const first = get(cellUrl('rues'))
    await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1))
    expect((await get(cellUrl('contexte'))).status).toBe(503)
    unblock()
    expect((await first).status).toBe(200)
  })

  it('reports the data date on /api/status and /api/timestamp, 503 when Overpass is down', async () => {
    const date = '2026-12-05T21:21:03Z'
    const get = await start(vi.fn(async () => new Response(JSON.stringify({ osm3s: { timestamp_osm_base: date }, elements: [] }))) as unknown as typeof fetch)
    const status = await get('/api/status')
    expect(status.status).toBe(200)
    expect(JSON.parse(status.text)).toEqual({ status: 'ok', timestamp: date })
    expect((await get('/api/timestamp')).text).toBe(date)
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    const down = await start(vi.fn(async () => Promise.reject(new Error('refused'))) as unknown as typeof fetch)
    for (const route of ['/api/status', '/api/timestamp']) {
      expect(await down(route)).toMatchObject({ status: 503, text: JSON.stringify({ error: 'Overpass ne répond pas.' }) })
    }
  })

  it('asks Overpass for the data date at most once a minute, for /api/status and /api/timestamp together', async () => {
    let clock = 1_000_000
    const upstream = vi.fn(async () => new Response(JSON.stringify({ osm3s: { timestamp_osm_base: '2026-12-05T21:21:03Z' }, elements: [] }))) as unknown as typeof fetch & ReturnType<typeof vi.fn>
    const get = await start(upstream, {}, () => clock)
    await Promise.all([get('/api/status'), get('/api/status'), get('/api/timestamp')])
    expect(upstream).toHaveBeenCalledTimes(1)
    clock += STATUS_TTL_MS - 1
    expect((await get('/api/timestamp')).status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(1)
    clock += 2
    expect((await get('/api/status')).status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(2)
  })

  it('reads the data date within the cap on Overpass queries', async () => {
    let unblock: () => void = () => {}
    const blocked = new Promise<void>((resolve) => (unblock = resolve))
    const upstream = vi.fn(async () => {
      await blocked
      return new Response(answer)
    }) as unknown as typeof fetch
    const get = await start(upstream, { maxConcurrent: 1, maxQueue: 0 })
    const first = get(cellUrl('rues'))
    await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1))
    expect(await get('/api/status')).toMatchObject({ status: 503, text: JSON.stringify({ error: 'Serveur occupé. Réessayez dans une minute.' }) })
    expect(upstream).toHaveBeenCalledTimes(1)
    unblock()
    await first
  })
})

describe('IP du visiteur derrière le relais Cloudflare', () => {
  const relais = (secret: string | null, ip: string) => ({ 'cf-connecting-ip': '198.51.100.1', 'x-trafficity-client-ip': ip, ...(secret === null ? {} : { 'x-trafficity-relais': secret }) })
  /** Statuses of three requests from the same relay: visitor A, visitor B, then A again, with a limit of one per IP. */
  const statuts = async (relaisSecret: string, secret: string | null) => {
    const get = await start(upstreamOk(), { rateLimit: 1, relaisSecret })
    const statuses = []
    for (const ip of ['203.0.113.7', '203.0.113.8', '203.0.113.7']) statuses.push((await get(cellUrl('rues'), { headers: relais(secret, ip) })).status)
    return statuses
  }

  it('secret bon : compte chaque visiteur à l’IP que le relais transmet', async () => {
    expect(await statuts('s3cret', 's3cret')).toEqual([200, 200, 429])
  })
  it('secret faux : 403 sur chaque route, sans appeler Overpass', async () => {
    expect(await statuts('s3cret', 'autre')).toEqual([403, 403, 403])
  })
  it('secret absent : 403, même pour /api/status et /api/timestamp', async () => {
    expect(await statuts('s3cret', null)).toEqual([403, 403, 403])
    const upstream = upstreamOk()
    const get = await start(upstream, { relaisSecret: 's3cret' })
    for (const route of ['/api/status', '/api/timestamp']) expect((await get(route)).status).toBe(403)
    expect(upstream).not.toHaveBeenCalled()
  })
  it('route inconnue : 404 avant le contrôle du relais', async () => {
    const get = await start(upstreamOk(), { relaisSecret: 's3cret' })
    expect((await get('/autre')).status).toBe(404)
  })
  it('variable RELAIS_SECRET vide : ignore l’IP transmise, même avec un en-tête vide', async () => {
    expect(await statuts('', '')).toEqual([200, 429, 429])
    expect(configFromEnv({}).relaisSecret).toBe('')
    expect(configFromEnv({ RELAIS_SECRET: 's3cret' }).relaisSecret).toBe('s3cret')
  })
  it('fromRelay : vrai seulement pour le secret exact, jamais avec un secret vide', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.string(), (header, secret) => {
        expect(fromRelay(header, secret)).toBe(secret !== '' && header === secret)
        expect(fromRelay(secret, secret)).toBe(secret !== '')
      }),
    )
    expect(fromRelay(['s3cret'], 's3cret')).toBe(false)
    expect(fromRelay(undefined, 's3cret')).toBe(false)
  })
})

describe('rate limit properties', () => {
  const window = config.rateWindowMs
  const limit = fc.oneof(fc.constantFrom(0, 0.5, 1, 2.5), fc.double({ min: 0, max: 6, noNaN: true }))
  const route = fc.constantFrom('/api/cell', '/api/status', '/api/timestamp')
  /** Time since the previous request, often right at the edge of the window. */
  const delay = fc.oneof(fc.constantFrom(0, 1, window - 1, window, window + 1), fc.nat({ max: 2 * window }))
  const traffic = fc.array(fc.record({ delay, ip: fc.constantFrom('203.0.113.1', '203.0.113.2', '203.0.113.3'), route }), { maxLength: 60 })

  const timed = (requests: { delay: number; ip: string; route: string }[]) => {
    let at = 1_000_000
    return requests.map((r) => ({ ...r, at: (at += r.delay) }))
  }
  /** One proxy without a socket; each call sends one request and gives the status and headers of the answer. */
  function limiter(rateLimit: number, now?: () => number) {
    const handle = createProxy({ ...config, rateLimit }, { fetch: async () => new Response('', { status: 500 }), now })
    return async (ip = '203.0.113.1', route = '/api/cell') => {
      const answer = { status: 0, headers: {} as Record<string, string> }
      const req = { url: route, method: 'GET', headers: { 'cf-connecting-ip': ip }, socket: {} }
      const res = { on: () => {}, writeHead: (status: number, headers: Record<string, string>) => Object.assign(answer, { status, headers }), end: () => {} }
      await handle(req as unknown as IncomingMessage, res as unknown as ServerResponse)
      return answer
    }
  }
  /** Sends the requests to one proxy, each at its own time; true for each one that gets past the limit. */
  async function passed(rateLimit: number, requests: { at: number; ip: string; route: string }[]): Promise<boolean[]> {
    let clock = 0
    const send = limiter(rateLimit, () => clock)
    const results: boolean[] = []
    for (const { at, ip, route } of requests) {
      clock = at
      results.push((await send(ip, route)).status !== 429)
    }
    return results
  }
  /** How far the clock moves back, often by about one window. */
  const back = fc.oneof(fc.constantFrom(1, window - 1, window, window + 1, 3_600_000), fc.integer({ min: 1, max: 1_000_000_000 }))

  it('lets through exactly the first floor(limit) requests of a window, on every route', async () => {
    const inWindow = fc.array(fc.record({ offset: fc.nat({ max: window - 1 }), route }), { minLength: 1, maxLength: 12 })
    await fc.assert(
      fc.property(limit, inWindow, async (rateLimit, sent) => {
        const first = Math.min(...sent.map((r) => r.offset))
        const offsets = sent.map((r) => r.offset - first).sort((a, b) => a - b)
        const requests = sent.map((r, i) => ({ at: 1_000_000 + offsets[i], ip: '203.0.113.1', route: r.route }))
        expect(await passed(rateLimit, requests)).toEqual(requests.map((_, i) => i < Math.floor(rateLimit)))
      }),
    )
  })

  it('answers one IP the same with or without the requests of other IPs', async () => {
    await fc.assert(
      fc.property(limit, traffic, async (rateLimit, sent) => {
        const requests = timed(sent)
        const together = await passed(rateLimit, requests)
        for (const ip of new Set(requests.map((r) => r.ip))) {
          const alone = await passed(rateLimit, requests.filter((r) => r.ip === ip))
          expect(together.filter((_, i) => requests[i].ip === ip), ip).toEqual(alone)
        }
      }),
    )
  })

  it('starts a new quota one window after the first request of the previous one, refused requests and pruning aside', async () => {
    await fc.assert(
      fc.property(limit, traffic, async (rateLimit, sent) => {
        const requests = timed(sent)
        /** Per IP, the times of the requests since its window opened; nothing is ever pruned here. */
        const windows = new Map<string, number[]>()
        const expected = requests.map(({ at, ip }) => {
          let times = windows.get(ip)
          if (!times || at - times[0] >= window) windows.set(ip, (times = []))
          times.push(at)
          return times.length <= rateLimit
        })
        expect(await passed(rateLimit, requests)).toEqual(expected)
      }),
    )
  })

  it('starts a new count, with the same quota, when the window starts after now', async () => {
    await fc.assert(
      fc.property(limit, fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 12 }), back, async (rateLimit, before, after, delta) => {
        const at = (time: number) => ({ at: time, ip: '203.0.113.1', route: '/api/cell' })
        const requests = [...Array.from({ length: before }, () => at(1_000_000)), ...Array.from({ length: after }, () => at(1_000_000 - delta))]
        const quota = (n: number) => Array.from({ length: n }, (_, i) => i < Math.floor(rateLimit))
        expect(await passed(rateLimit, requests)).toEqual([...quota(before), ...quota(after)])
      }),
    )
  })

  it('lets a refused IP pass after retry-after, or on a clock moved back before everything it saw, whatever the clock did before', async () => {
    const moves = fc.array(fc.record({ move: fc.oneof(delay, back.map((d) => -d)), ip: fc.constantFrom('203.0.113.1', '203.0.113.2') }), { maxLength: 30 })
    const atLeastOne = fc.oneof(fc.constantFrom(1, 2.5), fc.double({ min: 1, max: 6, noNaN: true }))
    await fc.assert(
      fc.property(atLeastOne, moves, fc.boolean(), back, async (rateLimit, sent, movesBack, delta) => {
        let clock = 1_000_000
        let earliest = clock
        const send = limiter(rateLimit, () => clock)
        for (const { move, ip } of sent) {
          earliest = Math.min(earliest, (clock += move))
          await send(ip)
        }
        // Fills the quota of the first IP until it is refused.
        let refused = await send()
        while (refused.status !== 429) refused = await send()
        // A clock moved back by less than the age of the window still refuses: only a monotonic clock covers that case.
        clock = movesBack ? earliest - delta : clock + Number(refused.headers['retry-after']) * 1000
        expect((await send()).status).not.toBe(429)
      }),
    )
  })

  it('measures a window on a monotonic clock by default, whatever the wall clock does', async () => {
    let elapsed = 0
    let wall = 0
    const spies = [vi.spyOn(performance, 'now').mockImplementation(() => elapsed), vi.spyOn(Date, 'now').mockImplementation(() => wall)]
    try {
      const wallMove = fc.oneof(fc.constantFrom(-1, -window / 2, -3_600_000, 3_600_000), fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }))
      await fc.assert(
        fc.property(fc.nat({ max: window - 1 }), wallMove, wallMove, async (wait, first, second) => {
          elapsed = 5_000
          wall = 1_800_000_000_000
          const send = limiter(1)
          expect((await send()).status).not.toBe(429)
          elapsed += wait
          wall += first
          expect((await send()).status).toBe(429)
          elapsed += window - wait
          wall += second
          expect((await send()).status).not.toBe(429)
        }),
      )
    } finally {
      spies.forEach((spy) => spy.mockRestore())
    }
  })

  it('prunes on the first request after the clock moved back: expired windows and windows that start after now', async () => {
    let clock = 0
    const send = limiter(1, () => clock)
    const ask = async (seconds: number, ip: string) => {
      clock = 1_000_000 + seconds * 1000
      await send(ip)
    }
    await ask(0, 'first')
    await ask(50, 'expired')
    await ask(61, 'kept')
    await ask(115, 'ahead')
    const deleted = vi.spyOn(Map.prototype, 'delete')
    try {
      await ask(112, 'last')
      expect(deleted.mock.calls.map(([key]) => key)).toEqual(['expired', 'ahead'])
    } finally {
      deleted.mockRestore()
    }
  })

  // Known limit of an injected clock that moves back; the monotonic default never does.
  it('can answer an IP differently because of another IP once the clock moves back', async () => {
    const a = (seconds: number) => ({ at: 1_000_000 + seconds * 1000, ip: '203.0.113.1', route: '/api/cell' })
    const b = { at: 1_000_000 + 70_000, ip: '203.0.113.2', route: '/api/cell' }
    expect(await passed(1, [a(0), b, a(10)])).toEqual([true, true, true])
    expect(await passed(1, [a(0), a(10)])).toEqual([true, false])
  })
})

describe('configFromEnv', () => {
  it('refuses MAX_CONCURRENT below 1 or not a whole number, with a clear message', () => {
    for (const value of ['0', '-1', '1.5', 'deux']) expect(() => configFromEnv({ MAX_CONCURRENT: value }), value).toThrow(/MAX_CONCURRENT doit être un entier d’au moins 1/)
    expect(configFromEnv({}).maxConcurrent).toBe(2)
    expect(configFromEnv({ MAX_CONCURRENT: '3' }).maxConcurrent).toBe(3)
  })

  /** Any string a variable can hold: free text, any double, and decimals or exponents far past every limit. */
  const written = fc.oneof(
    fc.string(),
    fc.double().map(String),
    fc.tuple(fc.nat(), fc.nat(9999), fc.integer({ min: -400, max: 400 })).map(([i, d, e]) => `${i}.${d}e${e}`),
    fc.constantFrom('', ' ', '0', '-0', '2.01', '95.0001', '2147483.647', '2147483.648', '2147484', '1e7', '1e308', '5e-324', 'Infinity', 'NaN'),
  )

  it('gives finite, non-negative numbers whatever the variables hold', async () => {
    const env = fc.record(
      { RATE_LIMIT_PER_MIN: written, MAX_QUEUE: written, CACHE_HOURS: written, CACHE_MAX_MB: written, UPSTREAM_TIMEOUT_S: written },
      { requiredKeys: [] },
    )
    await fc.assert(
      fc.property(env, (vars) => {
        for (const [field, value] of Object.entries(configFromEnv(vars))) {
          if (typeof value === 'number') expect(Number.isFinite(value) && value >= 0, `${field} = ${value}`).toBe(true)
        }
      }),
      { examples: [[{ CACHE_HOURS: '1e308' }], [{ CACHE_MAX_MB: '1e308' }], [{ UPSTREAM_TIMEOUT_S: '1e308' }]] },
    )
  })

  it('gives a timeout AbortSignal.timeout accepts, zero only for a written zero', async () => {
    await fc.assert(
      fc.property(written, (value) => {
        const ms = configFromEnv({ UPSTREAM_TIMEOUT_S: value }).upstreamTimeoutMs
        expect(Number.isInteger(ms) && ms >= 0 && ms <= 2_147_483_647, `${ms}`).toBe(true)
        if (ms === 0) expect(Number(value) === 0).toBe(true)
      }),
      { examples: [['2.01'], ['95.0001'], ['2147484'], ['1e308'], ['5e-324']] },
    )
  })

  it('converts a value within bounds and keeps the defaults', async () => {
    const defaults = { cacheTtlMs: 21_600_000, cacheMaxBytes: 268_435_456, upstreamTimeoutMs: 95_000, rateLimit: 30, maxQueue: 20 }
    expect(configFromEnv({})).toMatchObject(defaults)
    const inBounds = fc.double({ min: 0, max: 2_147_483.647, noNaN: true })
    await fc.assert(
      fc.property(inBounds, (v) => {
        const read = configFromEnv({ CACHE_HOURS: String(v), CACHE_MAX_MB: String(v), UPSTREAM_TIMEOUT_S: String(v) })
        expect(read.cacheTtlMs).toBe(v * 3_600_000)
        expect(read.cacheMaxBytes).toBe(v * 1_048_576)
        // Rounded up, by less than 1 ms. Written without `ms - v * 1000`, which gives 1 for a denormal.
        expect(read.upstreamTimeoutMs).toBeGreaterThanOrEqual(v * 1000)
        expect(read.upstreamTimeoutMs - 1).toBeLessThan(v * 1000)
      }),
      { examples: [[0], [2.01], [95.0001], [2_147_483.647]] },
    )
    expect(configFromEnv({ UPSTREAM_TIMEOUT_S: '2147483.648', CACHE_HOURS: '1e308', CACHE_MAX_MB: '1e308' })).toMatchObject(defaults)
  })

  it('still relays a cell with a huge or fractional UPSTREAM_TIMEOUT_S', async () => {
    // Answers after 50 ms and gives up if the proxy aborts first, as a real fetch does.
    const slow = ((_url: unknown, { signal }: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response(answer)), 50)
        signal!.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(signal!.reason)
        })
      })) as typeof fetch
    for (const value of ['2.01', '95.0001', '2147483', '2147484', '3000000', '1e7', '1e308']) {
      if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()))
      const get = await start(slow, { upstreamTimeoutMs: configFromEnv({ UPSTREAM_TIMEOUT_S: value }).upstreamTimeoutMs })
      expect((await get(cellUrl('rues'))).status, value).toBe(200)
    }
  })

  // The five numbers read by `num()`, with the field they set and the unit factor between variable and field.
  const nombres = [
    ['RATE_LIMIT_PER_MIN', 'rateLimit', 1],
    ['MAX_QUEUE', 'maxQueue', 1],
    ['CACHE_HOURS', 'cacheTtlMs', 3_600_000],
    ['CACHE_MAX_MB', 'cacheMaxBytes', 1_048_576],
    ['UPSTREAM_TIMEOUT_S', 'upstreamTimeoutMs', 1000],
  ] as const
  const negatif = fc.double({ max: -Number.MIN_VALUE, noNaN: true }).map(String)
  const nonNumerique = fc.stringMatching(/^[A-Za-z_]{1,8}$/)
  // Every character that both trim() and Number() skip.
  const blanks = fc.string({ unit: fc.constantFrom(...'\t\n\v\f\r \u00a0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000\ufeff') })
  const number = fc.oneof(fc.constantFrom('0', '-0', '0.0', '0x0', '5'), fc.nat().map(String), fc.double({ min: 0, noNaN: true }).map(String))
  const anything = fc.oneof(fc.string(), fc.string({ unit: 'binary' }), blanks, number, fc.double().map(String))

  it('takes the default for a number that is missing, empty, negative or not numeric', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...nombres), fc.oneof(fc.constant(undefined), fc.constant(''), negatif, nonNumerique), ([nom, champ], valeur) => {
        expect(configFromEnv({ [nom]: valeur })[champ]).toBe(configFromEnv({})[champ])
      }),
    )
  })

  it('gives the default for an empty or blank value', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...nombres), blanks, ([nom, champ], valeur) => {
        expect(configFromEnv({ [nom]: valeur })[champ]).toBe(configFromEnv({})[champ])
      }),
    )
  })

  it('ignores blanks around a number, zero included', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...nombres), blanks, number, blanks, ([nom, champ], before, value, after) => {
        expect(configFromEnv({ [nom]: before + value + after })[champ]).toBe(configFromEnv({ [nom]: value })[champ])
      }),
    )
  })

  it('sets a field to 0 only for a written value that Number() reads as zero', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...nombres), anything, ([nom, champ], value) => {
        if (configFromEnv({ [nom]: value })[champ] !== 0) return
        expect(value.trim()).not.toBe('')
        expect(Number(value) === 0).toBe(true)
      }),
    )
  })

  it('never gives a negative or NaN field', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...nombres), anything, ([nom, champ], value) => {
        expect(configFromEnv({ [nom]: value })[champ]).toBeGreaterThanOrEqual(0)
      }),
    )
  })

  it('accepts 0 and any other number from 0 up', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...nombres), fc.nat({ max: 1_000_000 }), ([nom, champ, facteur], n) => {
        expect(configFromEnv({ [nom]: String(n) })[champ]).toBe(n * facteur)
      }),
    )
  })

  it('gives MAX_CONCURRENT as a whole number of at least 1, or throws', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.constant(undefined), fc.string(), fc.integer({ min: -5, max: 50 }).map(String), fc.double().map(String)), (valeur) => {
        let maxConcurrent: number
        try {
          maxConcurrent = configFromEnv({ MAX_CONCURRENT: valeur }).maxConcurrent
        } catch (erreur) {
          expect((erreur as Error).message).toMatch(/^MAX_CONCURRENT doit être un entier d’au moins 1/)
          return
        }
        expect(Number.isInteger(maxConcurrent) && maxConcurrent >= 1).toBe(true)
      }),
    )
  })
})

describe('cache age properties', () => {
  const cells = [0, 1, 2].map((i) => cellUrl('rues', tileBbox(tileAt(-73.58 + i * 0.02, 45.523))))

  /** One proxy without a socket, on a clock set by the test. Each answer of Overpass carries the number of its call, as an element id and as the data date. */
  function bench(overrides: Partial<ProxyConfig> = {}) {
    /** `hold` delays an answer of Overpass; `down`, `cut` (the body breaks off) and `padding` are read once it lets go. */
    // `reply` replaces an answer of Overpass: it gives one, throws like a broken network, or leaves the usual one.
    const state = { clock: 1_000_000_000, calls: 0, down: false, cut: false, padding: 0, hold: undefined as ((query: string) => Promise<void>) | undefined, reply: undefined as ((query: string) => Response | undefined) | undefined }
    const handle = createProxy(
      { ...config, rateLimit: Infinity, ...overrides },
      {
        now: () => state.clock,
        fetch: async (_, init) => {
          const id = ++state.calls
          const query = new URLSearchParams(String(init?.body)).get('data')!
          await state.hold?.(query)
          const reply = state.reply?.(query)
          if (reply) return reply
          if (state.down) return new Response('', { status: 500 })
          if (state.cut) return new Response(new ReadableStream({ pull: (stream) => stream.error(new Error('cut')) }))
          return new Response(JSON.stringify({ osm3s: { timestamp_osm_base: `date-${id}` }, elements: [{ id }], pad: 'x'.repeat(state.padding) }))
        },
      },
    )
    /** The answer, and whether it took no call to Overpass. */
    const get = async (url: string) => {
      const before = state.calls
      let status = 0
      const chunks: string[] = []
      const req = { url, method: 'GET', headers: {}, socket: {} }
      const res = { on: () => {}, writeHead: (code: number) => (status = code), write: (c: Buffer) => chunks.push(String(c)), end: (c?: string | Buffer) => c && chunks.push(String(c)), destroy: () => {} }
      await handle(req as unknown as IncomingMessage, res as unknown as ServerResponse)
      return { status, text: chunks.join(''), kept: state.calls === before }
    }
    return { state, get }
  }

  /** Clock moves between two reads, backwards too, often right at the edges of a lifetime. */
  const move = (ttl: number) => {
    const edge = Number.isFinite(ttl) && ttl > 0 ? ttl : 1_000
    return fc.oneof(fc.constantFrom(0, 1, -1, edge - 1, edge, edge + 1, -edge, -24 * 3_600_000), fc.integer({ min: -2 * edge, max: 2 * edge }))
  }
  const lifetime = fc.constantFrom(0, 1, 1_000, 3_600_000, Infinity)
  const failed = JSON.stringify({ error: 'Overpass n’a pas répondu.' })
  const busy = JSON.stringify({ error: 'Serveur occupé. Réessayez dans une minute.' })
  const unreachable = JSON.stringify({ error: 'Overpass ne répond pas.' })

  it('never serves an entry written after now: Overpass is asked again, and its complete answer serves the next read', async () => {
    const back = fc.oneof(fc.constantFrom(1, 24 * 3_600_000), fc.integer({ min: 1, max: 1_000_000_000 }))
    const ttl = lifetime.filter((t) => t > 0)
    await fc.assert(
      fc.property(fc.constantFrom(cells[0], '/api/timestamp'), ttl, back, async (url, cacheTtlMs, delta) => {
        const { state, get } = bench({ cacheTtlMs })
        await get(url)
        state.clock -= delta
        const again = await get(url)
        expect(again.kept).toBe(false)
        expect(again.text).toContain('date-2')
        expect(await get(url)).toEqual({ ...again, kept: true })
        expect(state.calls).toBe(2)
      }),
    )
  })

  it('serves a cell exactly while 0 <= age < lifetime, and evicts by the total size of the bodies it holds', async () => {
    const steps = (ttl: number) => fc.array(fc.record({ move: move(ttl), url: fc.constantFrom(...cells), padding: fc.nat({ max: 200 }), down: fc.boolean() }), { maxLength: 30 })
    const maxBytes = fc.oneof(fc.constantFrom(0, 10_000_000, Infinity), fc.integer({ min: 50, max: 700 }))
    await fc.assert(
      fc.property(
        lifetime.chain((ttl) => fc.tuple(fc.constant(ttl), steps(ttl))),
        maxBytes,
        async ([cacheTtlMs, sequence], cacheMaxBytes) => {
          const { state, get } = bench({ cacheTtlMs, cacheMaxBytes })
          /** The entries the proxy should hold, least recently used first. */
          const model = new Map<string, { text: string; savedAt: number }>()
          for (const { move, url, padding, down } of sequence) {
            Object.assign(state, { clock: state.clock + move, padding, down })
            const entry = model.get(url)
            model.delete(url)
            const age = entry ? state.clock - entry.savedAt : NaN
            const fresh = age >= 0 && age < cacheTtlMs
            const read = await get(url)
            expect(read.kept).toBe(fresh)
            if (fresh) {
              expect(read.text).toBe(entry!.text)
              model.set(url, entry!)
            } else if (!down && Buffer.byteLength(read.text) <= cacheMaxBytes) {
              model.set(url, { text: read.text, savedAt: state.clock })
              let bytes = [...model.values()].reduce((sum, e) => sum + Buffer.byteLength(e.text), 0)
              for (const [key, e] of model) {
                if (bytes <= cacheMaxBytes) break
                model.delete(key)
                bytes -= Buffer.byteLength(e.text)
              }
            }
          }
        },
      ),
    )
  })

  it('asks Overpass at most once for a cell requested several times at once, gives every request the same answer, full queue included, and keeps the bodies in order of last use within the size limit', async () => {
    const queries = new Map(cells.map((url) => [url, streetsQuery(new URL(url, 'http://proxy').searchParams.get('bbox')!.split(',').map(Number) as [number, number, number, number])]))
    /** Each batch is sent at once; `answers` says which waiting call Overpass answers next, and how. */
    const batch = fc.record({
      urls: fc.array(fc.constantFrom(...cells), { minLength: 1, maxLength: 8 }),
      answers: fc.array(fc.record({ pick: fc.nat(), padding: fc.nat({ max: 200 }), down: fc.boolean() }), { minLength: cells.length, maxLength: cells.length }),
    })
    const maxBytes = fc.oneof(fc.constantFrom(0, 10_000_000), fc.integer({ min: 50, max: 700 }))
    await fc.assert(
      fc.property(fc.array(batch, { maxLength: 8 }), maxBytes, fc.integer({ min: 1, max: cells.length }), fc.nat({ max: cells.length }), async (batches, cacheMaxBytes, maxConcurrent, maxQueue) => {
        const { state, get } = bench({ cacheMaxBytes, maxConcurrent, maxQueue })
        const held: { query: string; open: () => void }[] = []
        state.hold = (query) => new Promise<void>((open) => held.push({ query, open }))
        /** The bodies the proxy should hold, least recently used first. */
        const model = new Map<string, string>()
        // The last batches read the cells one at a time, to see what the simultaneous ones left in the cache.
        const reads = cells.map((url) => ({ urls: [url], answers: [{ pick: 0, padding: 0, down: false }] }))
        for (const { urls, answers } of [...batches, ...reads]) {
          const hits = new Map<string, string>()
          for (const url of urls) {
            const text = model.get(url)
            if (text === undefined) continue
            hits.set(url, text)
            model.delete(url)
            model.set(url, text)
          }
          const missing = [...new Set(urls.filter((url) => !hits.has(url)))]
          const callsBefore = state.calls
          const sent = urls.map((url) => ({ url, response: get(url) }))
          // The cells beyond the turns and the queue are refused, without a call to Overpass.
          const accepted = missing.slice(0, maxConcurrent + maxQueue)
          const answered = new Map(missing.slice(accepted.length).map((url) => [url, { status: 503, text: busy }]))
          for (let done = 0; done < accepted.length; done++) {
            const running = Math.min(maxConcurrent, accepted.length - done)
            await vi.waitFor(() => expect(held).toHaveLength(running), { interval: 1 })
            const { pick, padding, down } = answers[done]
            const [{ query, open }] = held.splice(pick % held.length, 1)
            const url = missing.find((u) => queries.get(u) === query)!
            Object.assign(state, { padding, down })
            open()
            const { status, text } = await sent.find((r) => r.url === url)!.response
            expect(status).toBe(down ? 502 : 200)
            if (down) expect(text).toBe(failed)
            answered.set(url, { status, text })
            if (down || Buffer.byteLength(text) > cacheMaxBytes) continue
            model.set(url, text)
            let bytes = [...model.values()].reduce((sum, body) => sum + Buffer.byteLength(body), 0)
            for (const [key, body] of model) {
              if (bytes <= cacheMaxBytes) break
              model.delete(key)
              bytes -= Buffer.byteLength(body)
            }
          }
          for (const { url, response } of sent) {
            const { status, text } = await response
            expect({ status, text }).toEqual(hits.has(url) ? { status: 200, text: hits.get(url) } : answered.get(url))
          }
          expect(state.calls - callsBefore).toBe(accepted.length)
        }
      }),
    )
  })

  it('never runs more than maxConcurrent queries nor queues more than maxQueue, and gets every turn back after a success, a failure, a cut answer or a refusal', async () => {
    const urls = [...[0, 1, 2, 3, 4].map((i) => cellUrl('rues', tileBbox(tileAt(-73.58 + i * 0.02, 45.523)))), '/api/timestamp']
    const rounds = fc.array(
      fc.record({
        sent: fc.array(fc.constantFrom(...urls), { minLength: 1, maxLength: 12 }),
        outcomes: fc.array(fc.constantFrom('ok', 'down', 'cut'), { minLength: urls.length, maxLength: urls.length }),
      }),
      { maxLength: 6 },
    )
    await fc.assert(
      fc.property(rounds, fc.integer({ min: 1, max: 3 }), fc.nat({ max: 3 }), async (sequence, maxConcurrent, maxQueue) => {
        const { state, get } = bench({ cacheTtlMs: 0, maxConcurrent, maxQueue })
        const held: (() => void)[] = []
        state.hold = () => new Promise<void>((open) => held.push(open))
        // The last round finds out whether the others gave every turn back.
        for (const { sent, outcomes } of [...sequence, { sent: urls, outcomes: urls.map(() => 'ok') }]) {
          state.clock += STATUS_TTL_MS
          const callsBefore = state.calls
          const accepted = [...new Set(sent)].slice(0, maxConcurrent + maxQueue)
          const responses = sent.map((url) => get(url))
          // Turns are given in order of arrival, and Overpass answers the oldest query first.
          for (let done = 0; done < accepted.length; done++) {
            const running = Math.min(maxConcurrent, accepted.length - done)
            await vi.waitFor(() => expect(held).toHaveLength(running), { interval: 1 })
            const outcome = outcomes[urls.indexOf(accepted[done])]
            Object.assign(state, { down: outcome === 'down', cut: outcome === 'cut' })
            held.shift()!()
            await responses[sent.indexOf(accepted[done])]
          }
          const results = await Promise.all(responses)
          expect(state.calls - callsBefore).toBe(accepted.length)
          sent.forEach((url, i) => {
            const outcome = accepted.includes(url) ? outcomes[urls.indexOf(url)] : 'refused'
            const { status, text } = results[i]
            if (url === '/api/timestamp') {
              expect(status).toBe(outcome === 'ok' ? 200 : 503)
              if (outcome !== 'ok') expect(text).toBe(outcome === 'refused' ? busy : unreachable)
            }
            else if (outcome === 'refused') expect({ status, text }).toEqual({ status: 503, text: busy })
            // A cut answer has already sent its 200 to the first request; the ones waiting for it get 502.
            else if (outcome === 'cut' && sent.indexOf(url) === i) expect(status).toBe(200)
            else if (outcome !== 'ok') expect({ status, text }).toEqual({ status: 502, text: failed })
            else expect({ status, text }).toEqual({ status: 200, text: results[sent.indexOf(url)].text })
          })
        }
      }),
    )
  })

  it('serves the data date exactly while 0 <= age < STATUS_TTL_MS', async () => {
    const steps = fc.array(fc.record({ move: move(STATUS_TTL_MS), down: fc.boolean() }), { maxLength: 30 })
    await fc.assert(
      fc.property(steps, async (sequence) => {
        const { state, get } = bench()
        let entry: { value: string; savedAt: number } | undefined
        for (const { move, down } of sequence) {
          Object.assign(state, { clock: state.clock + move, down })
          const age = entry ? state.clock - entry.savedAt : NaN
          const fresh = age >= 0 && age < STATUS_TTL_MS
          const read = await get('/api/timestamp')
          expect(read.kept).toBe(fresh)
          if (fresh) expect(read.text).toBe(entry!.value)
          else if (down) expect(read.status).toBe(503)
          else entry = { value: read.text, savedAt: state.clock }
        }
      }),
    )
  })

  const dateRoutes = fc.array(fc.constantFrom('/api/status', '/api/timestamp'), { minLength: 1, maxLength: 8 })
  const turns = fc.integer({ min: 1, max: 3 })
  const places = fc.nat({ max: 3 })
  const distinctCells = [0, 1, 2, 3, 4, 5].map((i) => cellUrl('rues', tileBbox(tileAt(-73.58 + i * 0.02, 45.523))))

  /** A bench whose cell queries can be held, to occupy turns and places in the queue; the date query is never held. */
  function crowded(maxConcurrent: number, maxQueue: number) {
    const { state, get } = bench({ cacheTtlMs: 0, maxConcurrent, maxQueue })
    const date = { calls: 0 }
    let held: (() => void)[] | undefined
    state.hold = async (query) => {
      if (query.includes('node(1)')) date.calls++
      else if (held) await new Promise<void>((open) => held!.push(open))
    }
    /** Sends `count` cells that stay unanswered; the function it gives lets them go and checks that none was refused. */
    const occupy = (count: number) => {
      held = []
      const sent = distinctCells.slice(0, count).map((url) => get(url))
      return async () => {
        const open = held!
        held = undefined
        open.forEach((resolve) => resolve())
        for (const response of await Promise.all(sent)) expect(response.status).toBe(200)
      }
    }
    return { state, get, date, occupy }
  }

  it('gives every simultaneous request for the data date the same result, a date, busy or down, after one query at most, and keeps no error', async () => {
    const dated = (value: unknown) => () => new Response(JSON.stringify({ osm3s: { timestamp_osm_base: value } }))
    const failures: Record<string, () => Response> = {
      network: () => {
        throw new Error('refused')
      },
      status: () => new Response('', { status: 504 }),
      garbled: () => new Response('<html>'),
      nullBody: () => new Response('null'),
      noDate: () => new Response('{"elements":[]}'),
      emptyDate: dated(''),
      numberDate: dated(1),
    }
    const round = fc.record({ routes: dateRoutes, outcome: fc.constantFrom('ok', 'busy', ...Object.keys(failures)), waits: fc.boolean() })
    await fc.assert(
      fc.property(fc.array(round, { maxLength: 10 }), turns, places, async (sequence, maxConcurrent, maxQueue) => {
        const { state, get, date, occupy } = crowded(maxConcurrent, maxQueue)
        // The last round asks with a free queue and Overpass back, whatever came before.
        for (const { routes, outcome, waits } of [...sequence, { routes: ['/api/status', '/api/timestamp'], outcome: 'ok', waits: false }]) {
          state.reply = (query) => (query.includes('node(1)') ? failures[outcome]?.() : undefined)
          const letGo = occupy(outcome === 'busy' ? maxConcurrent + maxQueue : waits && maxQueue > 0 ? maxConcurrent : 0)
          const before = date.calls
          const sent = routes.map((url) => get(url))
          // A refusal answers while the queue is still full.
          if (outcome === 'busy') await Promise.all(sent)
          await letGo()
          const results = await Promise.all(sent)
          expect(date.calls - before).toBe(outcome === 'busy' ? 0 : 1)
          const value = outcome === 'ok' ? results[routes.indexOf('/api/timestamp')]?.text ?? JSON.parse(results[0].text).timestamp : undefined
          if (outcome === 'ok') expect(value).toMatch(/^date-\d+$/)
          results.forEach(({ status, text }, i) => {
            if (outcome !== 'ok') expect({ status, text }).toEqual({ status: 503, text: outcome === 'busy' ? busy : unreachable })
            else expect({ status, text }).toEqual({ status: 200, text: routes[i] === '/api/timestamp' ? value : JSON.stringify({ status: 'ok', timestamp: value }) })
          })
          // Only a date is kept: it goes stale here, an error is left as it is.
          if (outcome === 'ok') state.clock += STATUS_TTL_MS
        }
      }),
    )
  })

  it('serves a fresh data date while the queue is full, and refuses a missing or stale one without asking Overpass', async () => {
    const age = fc.option(fc.oneof(fc.constantFrom(-1, 0, STATUS_TTL_MS - 1, STATUS_TTL_MS), fc.integer({ min: -STATUS_TTL_MS, max: 2 * STATUS_TTL_MS })), { nil: undefined })
    await fc.assert(
      fc.property(age, dateRoutes, turns, places, async (elapsed, routes, maxConcurrent, maxQueue) => {
        const { state, get, date, occupy } = crowded(maxConcurrent, maxQueue)
        let value = ''
        if (elapsed !== undefined) {
          value = (await get('/api/timestamp')).text
          state.clock += elapsed
        }
        const kept = elapsed !== undefined && elapsed >= 0 && elapsed < STATUS_TTL_MS
        const letGo = occupy(maxConcurrent + maxQueue)
        const before = date.calls
        const results = await Promise.all(routes.map((url) => get(url)))
        expect(date.calls).toBe(before)
        results.forEach(({ status, text }, i) => {
          const served = routes[i] === '/api/timestamp' ? value : JSON.stringify({ status: 'ok', timestamp: value })
          expect({ status, text }).toEqual(kept ? { status: 200, text: served } : { status: 503, text: busy })
        })
        await letGo()
      }),
    )
  })
})

describe('horaires GTFS', () => {
  const dirs: string[] = []
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  const longueuil = tileBbox(tileAt(-73.52, 45.54))
  const empty = tileBbox(tileAt(-72.5, 47.5))
  const key = (bbox: number[]) => tileKey(tileAt((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2))
  const gtfsUrl = (bbox: number[] = plateau) => `/api/gtfs?bbox=${bbox.join(',')}`
  const line = (id: string, bbox: number[]): GtfsRoute => ({
    id,
    shortName: id,
    longName: `Ligne ${id}`,
    passagesByHour: Array.from({ length: 24 }, (_, h) => (h >= 6 && h < 22 ? 4 : 0)),
    minPerKm: 3,
    stops: [[(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2]],
  })
  const file = (id: string, cells: Record<string, GtfsRoute[]>) =>
    JSON.stringify({ format: 1, agency: { id, name: `Société ${id}`, attribution: 'Licence CC BY 4.0.', fileDate: '2026-11-03', serviceDate: '2026-08-25' }, cells })

  /** A volume as the cutting service leaves it: the STM and the RTL both have a line 44 on the Plateau. */
  async function volume(files: Record<string, string> = {}, state: GtfsState = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'gtfs-proxy-'))
    dirs.push(dir)
    const all = {
      'stm.json': file('stm', { [key(plateau)]: [line('44', plateau), line('24', plateau)] }),
      'rtl.json': file('rtl', { [key(plateau)]: [line('44', plateau)], [key(longueuil)]: [line('8', longueuil)] }),
      'etat.json': JSON.stringify(state),
      ...files,
    }
    for (const [name, text] of Object.entries(all)) await writeFile(join(dir, name), text)
    return dir
  }
  const active = { gtfsActive: true }

  it('répond 404 sans GTFS_ACTIVE=oui, et /api/status reste sans clé gtfs', async () => {
    const date = '2026-12-05T21:21:03Z'
    const get = await start(vi.fn(async () => new Response(JSON.stringify({ osm3s: { timestamp_osm_base: date } }))) as unknown as typeof fetch, {}, undefined, createGtfsVolume(await volume()))
    expect((await get(gtfsUrl())).status).toBe(404)
    expect(JSON.parse((await get('/api/status')).text)).toEqual({ status: 'ok', timestamp: date })
    for (const value of [undefined, '', 'non', 'OUI', '1']) expect(configFromEnv({ GTFS_ACTIVE: value }).gtfsActive, String(value)).toBe(false)
    expect(configFromEnv({ GTFS_ACTIVE: 'oui' })).toMatchObject({ gtfsActive: true, gtfsDir: '/data/gtfs' })
  })

  it('sert une case société par société, sans confondre deux lignes 44, et une case vide en liste vide', async () => {
    const upstream = upstreamOk()
    const get = await start(upstream, active, undefined, createGtfsVolume(await volume()))
    const res = await get(gtfsUrl())
    expect(res.status).toBe(200)
    expect(res.headers['x-gtfs-format']).toBe('1')
    expect(res.headers['cache-control']).toBe('public, max-age=3600')
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8')
    const cell = parseGtfsCell(JSON.parse(res.text))
    if (typeof cell === 'string') throw new Error(cell)
    expect(cell.cell).toBe(key(plateau))
    expect(cell.agencies.map((a) => [a.id, a.name, a.fileDate, a.serviceDate, a.routes.map((r) => r.id)])).toEqual([
      ['stm', 'Société stm', '2026-11-03', '2026-08-25', ['44', '24']],
      ['rtl', 'Société rtl', '2026-11-03', '2026-08-25', ['44']],
    ])
    expect(JSON.parse((await get(gtfsUrl(longueuil))).text).agencies.map((a: { id: string }) => a.id)).toEqual(['rtl'])
    const none = await get(gtfsUrl(empty))
    expect(none.status).toBe(200)
    expect(JSON.parse(none.text)).toEqual({ format: 1, cell: key(empty), agencies: [] })
    expect(upstream).not.toHaveBeenCalled()
  })

  it('ne sert pas le fichier d’une société qui échoue à la validation, ni un fichier d’un autre nom', async () => {
    const twice = file('stm', { [key(plateau)]: [line('44', plateau), line('44', plateau)] })
    const files = { 'stm.json': twice, 'rtl.json': '{"format":1', 'stl.json': file('rtc', { [key(plateau)]: [line('1', plateau)] }), 'autre.json': file('autre', { [key(plateau)]: [line('1', plateau)] }) }
    const get = await start(upstreamOk(), active, undefined, createGtfsVolume(await volume(files)))
    expect(JSON.parse((await get(gtfsUrl())).text).agencies).toEqual([])
  })

  it('refuse comme /api/cell, avec une erreur 400, et suit ALLOWED_ORIGINS pour le CORS', async () => {
    const get = await start(upstreamOk(), active, undefined, createGtfsVolume(await volume()))
    const toronto = tileBbox(tileAt(-79.38, 43.65))
    const shifted = plateau.map((v, i) => (i % 2 === 0 ? v + 0.001 : v))
    const refused = [
      gtfsUrl(shifted),
      gtfsUrl(toronto),
      gtfsUrl([-80, 40, -60, 50]),
      '/api/gtfs?bbox=Infinity,0,1,1',
      '/api/gtfs?bbox=1,2,3',
      '/api/gtfs',
      `${gtfsUrl()}&type=rues`,
      `${gtfsUrl()}&bbox=${plateau.join(',')}`,
      `/api/gtfs?url=${encodeURIComponent('https://example.org/x.zip')}`,
    ]
    for (const path of refused) expect((await get(path)).status, path).toBe(400)
    expect((await get(gtfsUrl(), { method: 'POST', body: 'x' })).status).toBe(400)
    expect((await get(gtfsUrl(), { method: 'GET', body: 'x', headers: { 'content-length': '1' } })).status).toBe(400)
    expect((await get(gtfsUrl(), { method: 'DELETE' })).status).toBe(400)
    for (const origin of ['https://demo.example', 'tauri://localhost', 'http://tauri.localhost']) {
      const res = await get(gtfsUrl(), { headers: { origin } })
      expect(res.headers['access-control-allow-origin'], origin).toBe(origin)
      expect(res.headers['access-control-expose-headers']).toBe('x-query-hash, retry-after, x-gtfs-format')
    }
    expect((await get(gtfsUrl(), { headers: { origin: 'https://evil.example' } })).headers['access-control-allow-origin']).toBeUndefined()
  })

  it('compte dans la limite par IP sans prendre de tour Overpass : l’import complet d’un secteur passe sous 30 demandes par minute', async () => {
    const dir = await volume()
    const ip = { 'cf-connecting-ip': '203.0.113.7' }
    const get = await start(upstreamOk(), { ...active, rateLimit: configFromEnv({ RATE_LIMIT_PER_MIN: '30' }).rateLimit }, undefined, createGtfsVolume(dir))
    const sector = tileAt(-73.58, 45.523)
    const urls = [cellUrl('rues'), cellUrl('contexte'), ...neighborTiles(sector).map((t) => cellUrl('rues', tileBbox(t))), gtfsUrl()]
    expect(urls).toHaveLength(11)
    expect(await Promise.all(urls.map(async (u) => (await get(u, { headers: ip })).status))).toEqual(new Array(11).fill(200))
    await new Promise<void>((resolve) => server!.close(() => resolve()))

    const limited = await start(upstreamOk(), { ...active, rateLimit: 1 }, undefined, createGtfsVolume(dir))
    expect((await limited(gtfsUrl(), { headers: ip })).status).toBe(200)
    expect((await limited(cellUrl('rues'), { headers: ip })).status).toBe(429)
    expect((await limited(gtfsUrl(), { headers: ip })).status).toBe(429)
    await new Promise<void>((resolve) => server!.close(() => resolve()))

    let unblock: () => void = () => {}
    const blocked = new Promise<void>((resolve) => (unblock = resolve))
    const upstream = vi.fn(async () => {
      await blocked
      return new Response(answer)
    }) as unknown as typeof fetch
    const busy = await start(upstream, { ...active, maxConcurrent: 1, maxQueue: 0 }, undefined, createGtfsVolume(dir))
    const first = busy(cellUrl('rues'))
    await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1))
    expect((await busy(cellUrl('contexte'))).status).toBe(503)
    expect((await busy(gtfsUrl())).status).toBe(200)
    unblock()
    await first
  })

  it('donne dans /api/status la date du fichier, du dernier succès, le jour de service et l’état de chaque société, en codes courts', async () => {
    let clock = Date.parse('2026-12-07T12:00:00Z')
    const iso = (hoursAgo: number) => new Date(clock - hoursAgo * 3_600_000).toISOString()
    const state = {
      stm: { fileDate: '2026-11-03', lastSuccess: iso(2), lastAttempt: iso(2), serviceDate: '2026-08-25', sha256: 'x', etag: '"e"' },
      rtl: { fileDate: '2026-11-02', lastSuccess: iso(GTFS_STALE_MS / 3_600_000 + 1), lastAttempt: iso(1), serviceDate: '2027-01-05', error: 'redirection' },
      rtc: { lastAttempt: iso(1), error: 'ECONNRESET 10.0.0.3:443 /srv/secret' },
      stl: { lastSuccess: iso(1), fileDate: '2026-12-07', serviceDate: '2026-11-03' },
    }
    const date = '2026-12-05T21:21:03Z'
    let down = false
    const upstream = vi.fn(async () => (down ? Promise.reject(new Error('refused')) : new Response(JSON.stringify({ osm3s: { timestamp_osm_base: date } })))) as unknown as typeof fetch
    const now = () => clock
    const get = await start(upstream, active, now, createGtfsVolume(await volume({}, state as GtfsState), { now }))
    const status = JSON.parse((await get('/api/status')).text)
    expect(status).toMatchObject({ status: 'ok', timestamp: date })
    expect(Object.keys(status.gtfs)).toEqual(GTFS_SOURCES.map((s) => s.id))
    expect(status.gtfs.stm).toEqual({ fileDate: '2026-11-03', lastSuccess: iso(2), serviceDate: '2026-08-25', state: 'ok' })
    expect(status.gtfs.rtl).toEqual({ fileDate: '2026-11-02', lastSuccess: iso(GTFS_STALE_MS / 3_600_000 + 1), serviceDate: '2027-01-05', state: 'perime', error: 'redirection' })
    expect(status.gtfs.rtc).toEqual({ fileDate: null, lastSuccess: null, serviceDate: null, state: 'jamais' })
    // A success recorded without a file the proxy can serve stays « jamais ».
    expect(status.gtfs.stl.state).toBe('jamais')
    expect(status.gtfs['exo-citla'].state).toBe('jamais')
    expect(JSON.stringify(status)).not.toMatch(/ECONNRESET|10\.0\.0|srv|sha256|etag/)

    down = true
    clock += STATUS_TTL_MS
    const unavailable = await get('/api/status')
    expect(unavailable.status).toBe(503)
    expect(JSON.parse(unavailable.text)).toMatchObject({ error: 'Overpass ne répond pas.', gtfs: { stm: { state: 'ok' } } })
  })

  it('relit le volume au plus une fois par minute, et garde le dernier fichier valide d’une société', async () => {
    let clock = 1_000_000
    const dir = await volume()
    const view = createGtfsVolume(dir, { now: () => clock })
    const ids = async () => (await view.cell(key(plateau))).map((json) => JSON.parse(json).routes.map((r: GtfsRoute) => r.id))
    expect(await ids()).toEqual([['44', '24'], ['44']])
    const rewrite = async (name: string, text: string, at: number) => {
      await writeFile(join(dir, name), text)
      await utimes(join(dir, name), at, at)
    }
    await rewrite('stm.json', file('stm', { [key(plateau)]: [line('51', plateau)] }), 2_000)
    clock += GTFS_RELOAD_MS - 1
    expect(await ids()).toEqual([['44', '24'], ['44']])
    clock += 1
    expect(await ids()).toEqual([['51'], ['44']])
    await rewrite('stm.json', '{"format":1,"agency":', 3_000)
    clock += GTFS_RELOAD_MS
    expect(await ids()).toEqual([['51'], ['44']])
  })
})
