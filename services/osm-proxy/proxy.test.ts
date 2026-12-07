import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { contextQuery, streetsQuery } from '../../src/engine/osm'
import { queryHash } from '../../src/engine/queryHash'
import { tileAt, tileBbox } from '../../src/state/tiles'
import { configFromEnv, createProxy, STATUS_TTL_MS, type ProxyConfig } from './proxy'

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
}

/** The Plateau-Mont-Royal cell measured for `EXPECTED_BYTES`. */
const plateau = tileBbox(tileAt(-73.58, 45.523))
const cellUrl = (type: string, bbox: number[] = plateau) => `/api/cell?type=${type}&bbox=${bbox.join(',')}`
const answer = JSON.stringify({ elements: [{ type: 'way', id: 1, nodes: [], tags: { highway: 'residential' } }] })

let server: Server | undefined
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())))

async function start(upstream: typeof fetch, overrides: Partial<ProxyConfig> = {}, now?: () => number) {
  const handle = createProxy({ ...config, ...overrides }, { fetch: upstream, now })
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
    expect(miss.headers['access-control-expose-headers']).toBe('x-query-hash')
  })

  it('lets only the demo origin read the answers', async () => {
    const get = await start(upstreamOk())
    expect((await get(cellUrl('rues'), { headers: { origin: 'https://demo.example' } })).headers['access-control-allow-origin']).toBe('https://demo.example')
    expect((await get(cellUrl('rues'), { headers: { origin: 'https://evil.example' } })).headers['access-control-allow-origin']).toBeUndefined()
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
    expect((await down('/api/status')).status).toBe(503)
    expect((await down('/api/timestamp')).status).toBe(503)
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
    expect((await get('/api/status')).status).toBe(503)
    expect(upstream).toHaveBeenCalledTimes(1)
    unblock()
    await first
  })
})

describe('configFromEnv', () => {
  it('refuses MAX_CONCURRENT below 1 or not a whole number, with a clear message', () => {
    for (const value of ['0', '-1', '1.5', 'deux']) expect(() => configFromEnv({ MAX_CONCURRENT: value }), value).toThrow(/MAX_CONCURRENT doit être un entier d’au moins 1/)
    expect(configFromEnv({}).maxConcurrent).toBe(2)
    expect(configFromEnv({ MAX_CONCURRENT: '3' }).maxConcurrent).toBe(3)
  })
})
