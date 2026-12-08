import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readGtfsZip } from '../../src/engine/gtfs'
import type { GtfsAgencySource } from '../../src/engine/gtfsSources'
import { zipOf } from '../../src/engine/odSurvey/essai/zipOf'
import type { LngLat } from '../../src/engine/types'
import { tileAt, tileBbox, tileKey, type Tile } from '../../src/state/tiles'
import { createGtfsVolume, GTFS_ERRORS, readState } from './gtfs-volume'
import { DAY_MS, main, MAX_REDIRECTS, readInThread, runOnce } from './gtfs-worker'

const source: GtfsAgencySource = {
  id: 'aaa',
  name: 'Société A',
  attribution: 'Données de la société A, licence CC BY 4.0.',
  url: 'https://a.example/gtfs.zip',
  hosts: ['a.example', 'cdn.a.example'],
  maxBytes: 200_000,
}

/** Centre of a cell, nudged by `k` hundredths of the cell so several stops fit in one. */
const inCell = (tile: Tile, k = 0): LngLat => {
  const [w, s, e, n] = tileBbox(tile)
  return [w + (e - w) * (0.3 + k / 100), s + (n - s) * 0.5]
}
const plateau = tileAt(-73.58, 45.523)
const mileEnd = tileAt(-73.6, 45.525)
const toronto = tileAt(-79.38, 43.65)

interface Line {
  id: string
  type?: string
  stops: LngLat[]
  trips?: number
}

/** A GTFS of one weekday service: each line runs `trips` trips from 7 h over its stops. */
function gtfs(lines: Line[], drop?: string): Record<string, string> {
  const files: Record<string, string> = {
    'routes.txt': ['route_id,route_short_name,route_long_name,route_type', ...lines.map((l) => `${l.id},${l.id},Ligne ${l.id},${l.type ?? '3'}`)].join('\n'),
    'stops.txt': ['stop_id,stop_lat,stop_lon', ...lines.flatMap((l) => l.stops.map(([lon, lat], k) => `${l.id}-${k},${lat},${lon}`))].join('\n'),
    'calendar.txt': ['service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date', 'WK,1,1,1,1,1,0,0,20260105,20260227'].join('\n'),
    'trips.txt': ['route_id,service_id,trip_id,direction_id', ...lines.flatMap((l) => Array.from({ length: l.trips ?? 2 }, (_, t) => `${l.id},WK,${l.id}-${t},0`))].join('\n'),
    'stop_times.txt': [
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
      ...lines.flatMap((l) => Array.from({ length: l.trips ?? 2 }, (_, t) => l.stops.map((_, k) => `${l.id}-${t},07:${String(10 * t + k).padStart(2, '0')}:00,07:${String(10 * t + k).padStart(2, '0')}:00,${l.id}-${k},${k + 1}`)).flat()),
    ].join('\n'),
  }
  if (drop) delete files[drop]
  return files
}

const bus24: Line = { id: '24', stops: [inCell(plateau), inCell(plateau, 5), inCell(mileEnd)] }
const metro: Line = { id: 'M1', type: '1', stops: [inCell(plateau, 10), inCell(mileEnd, 10)] }
const far: Line = { id: '90', stops: [inCell(toronto), inCell(plateau, 20)] }
const zip = (lines: Line[], drop?: string) => zipOf(gtfs(lines, drop))

/** Simulated agency server: `answer` gives the response to each request; every request is recorded. */
function agencyServer(answer: (url: string, headers: Record<string, string>) => Response | Promise<Response>) {
  const calls: { url: string; headers: Record<string, string> }[] = []
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const headers = { ...(init.headers as Record<string, string>) }
    calls.push({ url, headers })
    expect(init.redirect).toBe('manual')
    return answer(url, headers)
  }) as unknown as typeof globalThis.fetch
  return { calls, fetch }
}
const zipResponse = (bytes: ArrayBuffer, headers: Record<string, string> = {}) =>
  new Response(bytes.slice(0), { headers: { 'content-type': 'application/zip', 'last-modified': 'Tue, 03 Nov 2026 15:39:02 GMT', etag: '"v1"', ...headers } })
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } })

const dirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})
const tempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gtfs-'))
  dirs.push(dir)
  return dir
}

/** Runs the cutting service on `dir` with the simulated server, the zip read in this thread, on a clock set by the test. */
const bench = (dir: string, fetch: typeof globalThis.fetch, clock: { t: number }, read = (z: ArrayBuffer) => readGtfsZip(z), sources = [source]) =>
  () => runOnce({ dir, fetch, now: () => clock.t, sources, read })
/** Lines of the agency served in a cell, read through a fresh view of the volume. */
const served = async (dir: string, tile: Tile, now = Date.now()) =>
  (await createGtfsVolume(dir, { sources: [source], now: () => now }).cell(tileKey(tile))).map((json) => JSON.parse(json))

const T0 = Date.parse('2026-12-07T06:00:00Z')

/** A second agency, processed after `source` in the same pass. */
const other: GtfsAgencySource = { ...source, id: 'bbb', name: 'Société B', url: 'https://b.example/gtfs.zip', hosts: ['b.example'] }
const unreadable = ['http://[', '//[', 'http://', 'https://%', 'https://a.example:99999/']
/** A body whose stream is already in error as far as `cancel()` goes: it rejects. */
const uncancellable = () => new ReadableStream<Uint8Array>({ cancel: () => Promise.reject(new TypeError('flux en erreur')) })
/** Response made by hand: the `Response` constructor refuses a body with a 304. */
const raw = (status: number, headers: Record<string, string>, body: ReadableStream<Uint8Array> | null) => ({ status, headers: new Headers(headers), body }) as Response

describe('service de découpage des GTFS', () => {
  it('télécharge, garde les autobus, découpe par case et écrit ce que le proxy sert', async () => {
    const dir = await tempDir()
    const bytes = await zip([bus24, metro, far])
    const { fetch } = agencyServer(() => zipResponse(bytes))
    await bench(dir, fetch, { t: T0 })()
    const [agency] = await served(dir, plateau)
    expect(agency).toMatchObject({ id: 'aaa', name: 'Société A', attribution: source.attribution, fileDate: '2026-11-03', serviceDate: '2026-01-06' })
    expect(agency.routes.map((r: { id: string }) => r.id)).toEqual(['24', '90'])
    expect(agency.routes[0].stops).toEqual([inCell(plateau), inCell(plateau, 5)])
    expect((await served(dir, mileEnd))[0].routes.map((r: { id: string }) => r.id)).toEqual(['24'])
    expect(await served(dir, toronto)).toEqual([])
    expect((await readState(dir, [source])).aaa).toMatchObject({ fileDate: '2026-11-03', serviceDate: '2026-01-06', lastSuccess: new Date(T0).toISOString(), etag: '"v1"' })
  })

  it('suit une redirection seulement vers un hôte de la liste de la société, en HTTPS, trois au plus', async () => {
    const bytes = await zip([bus24])
    const cases: [string, Record<string, Response | (() => Response)>, string | undefined][] = [
      ['hôte de la liste', { 'https://a.example/gtfs.zip': redirect('https://cdn.a.example/v2/gtfs.zip', 301), 'https://cdn.a.example/v2/gtfs.zip': () => zipResponse(bytes) }, undefined],
      ['adresse relative', { 'https://a.example/gtfs.zip': redirect('/v3/gtfs.zip', 307), 'https://a.example/v3/gtfs.zip': () => zipResponse(bytes) }, undefined],
      ['hôte inconnu', { 'https://a.example/gtfs.zip': redirect('https://autre.example/gtfs.zip') }, 'redirection'],
      ['HTTP en clair', { 'https://a.example/gtfs.zip': redirect('http://cdn.a.example/gtfs.zip') }, 'redirection'],
      ['autre port', { 'https://a.example/gtfs.zip': redirect('https://cdn.a.example:8443/gtfs.zip') }, 'redirection'],
      ['sans Location', { 'https://a.example/gtfs.zip': new Response(null, { status: 302 }) }, 'redirection'],
      [
        'quatre redirections',
        {
          'https://a.example/gtfs.zip': redirect('https://a.example/1'),
          'https://a.example/1': redirect('https://a.example/2'),
          'https://a.example/2': redirect('https://a.example/3'),
          'https://a.example/3': redirect('https://a.example/4'),
          'https://a.example/4': () => zipResponse(bytes),
        },
        'redirection',
      ],
    ]
    for (const [name, answers, error] of cases) {
      const dir = await tempDir()
      const { calls, fetch } = agencyServer((url) => {
        const a = answers[url]
        return typeof a === 'function' ? a() : (a ?? new Response('', { status: 404 }))
      })
      await bench(dir, fetch, { t: T0 })()
      const state = (await readState(dir, [source])).aaa
      expect(state.error, name).toBe(error)
      expect(calls.every((c) => source.hosts.includes(new URL(c.url).hostname) && c.url.startsWith('https://')), name).toBe(true)
      expect((await served(dir, plateau)).length, name).toBe(error ? 0 : 1)
    }
  })

  it('rejette un Location illisible pour sa société et traite la suivante dans le même passage', async () => {
    const bytes = await zip([bus24])
    for (const location of unreadable) {
      const dir = await tempDir()
      const { fetch } = agencyServer((url) => (url === source.url ? redirect(location) : zipResponse(bytes)))
      await bench(dir, fetch, { t: T0 }, undefined, [source, other])()
      const state = await readState(dir, [source, other])
      expect(state.aaa.error, location).toBe('redirection')
      expect(state.bbb, location).toMatchObject({ lastSuccess: new Date(T0).toISOString() })
    }
  })

  it('un body.cancel() qui rejette ne change pas l’issue décidée par le statut et les en-têtes', async () => {
    const bytes = await zip([bus24])
    const cdn = 'https://cdn.a.example/gtfs.zip'
    const cases: [string, () => Response, string | undefined][] = [
      ['redirection suivie', () => raw(302, { location: cdn }, uncancellable()), undefined],
      ['304 inchangé', () => raw(304, {}, uncancellable()), undefined],
      ['statut 503', () => raw(503, {}, uncancellable()), 'telechargement'],
      ['Content-Length trop grand', () => raw(200, { 'content-length': String(source.maxBytes + 1) }, uncancellable()), 'taille'],
    ]
    for (const [name, answer, error] of cases) {
      const dir = await tempDir()
      const clock = { t: T0 }
      let first = true
      const { calls, fetch } = agencyServer((url) => (url === source.url && !first ? answer() : zipResponse(bytes)))
      const run = bench(dir, fetch, clock, undefined, [source, other])
      // A first valid pass, so that a 304 has a file to keep.
      await run()
      first = false
      calls.length = 0
      clock.t += DAY_MS
      await run()
      const state = await readState(dir, [source, other])
      expect(state.aaa.error, name).toBe(error)
      expect(calls.map((c) => c.url), name).toEqual(name === 'redirection suivie' ? [source.url, cdn, other.url] : [source.url, other.url])
      expect(state.bbb.lastSuccess, name).toBe(new Date(clock.t).toISOString())
    }
  })

  const headerText = fc.string({ unit: fc.integer({ min: 32, max: 255 }).map((c) => String.fromCharCode(c)), maxLength: 40 })
  const location = fc.oneof(
    fc.constantFrom(...unreadable),
    fc.constantFrom('/v2', '', 'https://a.example/1', 'https://cdn.a.example/2', '//cdn.a.example/3', 'https://b.example/x', 'http://a.example/', 'https://u:p@a.example/', 'https://a.example:8443/', 'file:///etc/passwd'),
    fc.tuple(fc.constantFrom('', 'http://', 'https://', '//', 'https://a.example', 'https://a.example:'), headerText).map(([a, b]) => a + b),
  )

  it('aucune réponse d’une société n’arrête le passage des autres', async () => {
    const bytes = await zip([bus24])
    const whole = new Uint8Array(bytes)
    const stream = (...parts: Uint8Array[]) => new ReadableStream<Uint8Array>({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) })
    const bodies = {
      valide: () => stream(whole.slice()),
      tronqué: () => stream(whole.slice(0, whole.length >> 1)),
      coupé: () => {
        let sent = false
        return new ReadableStream<Uint8Array>({ pull: (c) => (sent ? c.error(new TypeError('coupé')) : ((sent = true), c.enqueue(whole.slice(0, 10)))) })
      },
      'cancel rejette': uncancellable,
      aucun: () => null,
    }
    const headers = fc.record(
      {
        location,
        'content-length': fc.oneof(fc.nat({ max: 2 * source.maxBytes }).map(String), headerText),
        etag: headerText,
        'last-modified': fc.oneof(fc.date({ noInvalidDate: true }).map((d) => d.toUTCString()), headerText),
      },
      { requiredKeys: [] },
    )
    const answer = fc.record({
      status: fc.oneof(fc.constantFrom(200, 301, 302, 303, 304, 307, 308), fc.integer({ min: 200, max: 599 })),
      headers,
      // `uncancellable` never ends: a 200 that reads it would hang, so it only keeps that body when the size rejects first.
      body: fc.constantFrom(...(Object.keys(bodies) as (keyof typeof bodies)[])),
    })
    await fc.assert(
      fc.asyncProperty(answer, fc.boolean(), async (a, withPrevious) => {
        const dir = await tempDir()
        const clock = { t: T0 }
        let hostile = false
        const body = a.status === 200 && a.body === 'cancel rejette' && !(Number(a.headers['content-length']) > source.maxBytes) ? 'coupé' : a.body
        const { fetch } = agencyServer((url) => (hostile && url !== other.url ? raw(a.status, a.headers as Record<string, string>, bodies[body]()) : zipResponse(bytes)))
        const run = bench(dir, fetch, clock, undefined, [source, other])
        if (withPrevious) {
          await run()
          clock.t += DAY_MS
        }
        const file = () => readFile(join(dir, 'aaa.json'), 'utf8').catch(() => null)
        const before = await file()
        hostile = true
        await run()
        const state = await readState(dir, [source, other])
        expect(state.bbb.lastSuccess).toBe(new Date(clock.t).toISOString())
        if (state.aaa.error) {
          expect(GTFS_ERRORS).toContain(state.aaa.error)
          expect(await file()).toBe(before)
        } else expect(state.aaa.lastSuccess).toBe(new Date(clock.t).toISOString())
      }),
      { numRuns: 150 },
    )
  })

  it('ne demande que des adresses permises, MAX_REDIRECTS + 1 au plus par société et par passage', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(location, { minLength: 1, maxLength: 8 }), async (locations) => {
        const dir = await tempDir()
        let hop = 0
        const { calls, fetch } = agencyServer((url) => (url === other.url ? new Response('', { status: 404 }) : redirect(locations[hop++ % locations.length])))
        await bench(dir, fetch, { t: T0 }, undefined, [source, other])()
        const mine = calls.slice(0, -1)
        expect(calls.at(-1)!.url).toBe(other.url)
        expect(mine.length).toBeLessThanOrEqual(MAX_REDIRECTS + 1)
        for (const { url } of mine) {
          const u = new URL(url)
          expect([u.protocol, u.port, u.username, u.password, source.hosts.includes(u.hostname)]).toEqual(['https:', '', '', '', true])
        }
        expect(GTFS_ERRORS).toContain((await readState(dir, [source, other])).aaa.error)
      }),
      { numRuns: 100 },
    )
  })

  it('rejette une page HTML en 200, un zip sans fichier requis, un fichier trop gros ou coupé, et garde le dernier découpage valide', async () => {
    const dir = await tempDir()
    const clock = { t: T0 }
    const good = await zip([bus24])
    const big = new Uint8Array(source.maxBytes + 1)
    big.set([0x50, 0x4b, 0x03, 0x04])
    let answer: () => Response = () => zipResponse(good)
    const { fetch } = agencyServer(() => answer())
    const run = bench(dir, fetch, clock)
    await run()
    const before = await served(dir, plateau)
    expect(before).toHaveLength(1)
    const rejects: [string, () => Response | Promise<Response>, string][] = [
      ['page HTML', () => new Response('<!doctype html><title>Données ouvertes</title>', { headers: { 'content-type': 'text/html' } }), 'format'],
      ...['routes.txt', 'trips.txt', 'stops.txt', 'stop_times.txt'].map((f): [string, () => Promise<Response>, string] => [`sans ${f}`, async () => zipResponse(await zip([bus24, far], f), { etag: `"${f}"` }), 'format']),
      ['Content-Length trop grand', () => new Response(big.slice(0, 10), { headers: { 'content-length': String(source.maxBytes + 1) } }), 'taille'],
      ['flux trop long sans Content-Length', () => new Response(new Blob([big]).stream()), 'taille'],
      ['zip illisible', () => zipResponse(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]).buffer), 'format'],
      ['erreur du serveur', () => new Response('', { status: 503 }), 'telechargement'],
      ['réseau coupé', () => Promise.reject(new TypeError('fetch failed')), 'telechargement'],
    ]
    for (const [name, response, code] of rejects) {
      answer = response as () => Response
      clock.t += DAY_MS
      await run()
      expect((await readState(dir, [source])).aaa.error, name).toBe(code)
      expect(await served(dir, plateau), name).toEqual(before)
    }
    answer = () => zipResponse(good, { etag: '"v2"' })
    clock.t += DAY_MS
    await run()
    expect((await readState(dir, [source])).aaa.error).toBeUndefined()
  })

  it('retélécharge une fois par jour au plus, par une demande conditionnelle, et ne relit pas un fichier inchangé', async () => {
    const dir = await tempDir()
    const clock = { t: T0 }
    const first = await zip([bus24])
    const second = await zip([bus24, far])
    let answer = (_headers: Record<string, string>) => zipResponse(first)
    const { calls, fetch } = agencyServer((_, headers) => answer(headers))
    const read = vi.fn((z: ArrayBuffer) => readGtfsZip(z))
    const run = bench(dir, fetch, clock, read)

    expect(await run()).toBe(T0 + DAY_MS)
    expect(calls).toHaveLength(1)
    expect(calls[0].headers).toEqual({})
    await run()
    clock.t += DAY_MS - 1
    await run()
    expect(calls).toHaveLength(1)

    clock.t += 1
    answer = (headers) => (headers['if-none-match'] === '"v1"' ? new Response(null, { status: 304 }) : zipResponse(first))
    await run()
    expect(calls).toHaveLength(2)
    expect(calls[1].headers).toEqual({ 'if-none-match': '"v1"', 'if-modified-since': 'Tue, 03 Nov 2026 15:39:02 GMT' })
    expect(read).toHaveBeenCalledTimes(1)
    expect((await readState(dir, [source])).aaa.lastSuccess).toBe(new Date(clock.t).toISOString())

    // Same bytes under a new ETag: downloaded, not read again.
    clock.t += DAY_MS
    answer = () => zipResponse(first, { etag: '"v1bis"' })
    await run()
    expect(read).toHaveBeenCalledTimes(1)
    expect((await readState(dir, [source])).aaa.etag).toBe('"v1bis"')

    clock.t += DAY_MS
    answer = () => zipResponse(second, { etag: '"v2"' })
    await run()
    expect(read).toHaveBeenCalledTimes(2)
    expect((await served(dir, plateau))[0].routes.map((r: { id: string }) => r.id)).toEqual(['24', '90'])
  })

  it('attend un jour avant de retenter une société dont la lecture a arrêté le service', async () => {
    const dir = await tempDir()
    const clock = { t: T0 }
    const bytes = await zip([bus24])
    const { calls, fetch } = agencyServer(() => zipResponse(bytes))
    // A read that never ends stands for a service stopped during the read (out of memory): a new one starts on the same volume.
    void bench(dir, fetch, clock, () => new Promise(() => {}))()
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    clock.t += DAY_MS - 1
    await bench(dir, fetch, clock)()
    expect(calls).toHaveLength(1)
    clock.t += 1
    await bench(dir, fetch, clock)()
    expect(calls).toHaveLength(2)
    expect(await served(dir, plateau)).toHaveLength(1)
  })

  it('sert toujours le découpage du dernier fichier valide, et relire un fichier donne le même découpage', async () => {
    const feeds = await Promise.all([[bus24], [bus24, far], [far, { ...bus24, trips: 5 }]].map((lines) => zip(lines)))
    const step = fc.oneof(
      fc.nat({ max: feeds.length - 1 }).map((k) => ({ kind: 'valide' as const, k })),
      fc.constantFrom('html', 'sans-stop_times', 'trop-gros', 'redirection', 'location-illisible', 'inchange', 'reseau').map((kind) => ({ kind, k: -1 })),
    )
    const broken = await zip([bus24], 'stop_times.txt')
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 8 }), async (steps) => {
        const dir = await tempDir()
        const clock = { t: T0 }
        let current = steps[0]
        const { fetch } = agencyServer((url, headers) => {
          if (url !== source.url) return new Response('', { status: 404 })
          switch (current.kind) {
            case 'valide':
              return zipResponse(feeds[current.k], { etag: `"f${current.k}"`, 'last-modified': `Tue, 0${current.k + 1} Dec 2026 10:00:00 GMT` })
            case 'html':
              return new Response('<html></html>')
            case 'sans-stop_times':
              return zipResponse(broken, { etag: '"cassé"' })
            case 'trop-gros':
              return new Response(new Uint8Array(source.maxBytes + 1))
            case 'redirection':
              return redirect('https://ailleurs.example/gtfs.zip')
            case 'location-illisible':
              return redirect('http://[')
            case 'inchange':
              return headers['if-none-match'] ? new Response(null, { status: 304 }) : new Response('', { status: 500 })
            default:
              return Promise.reject(new TypeError('fetch failed'))
          }
        })
        const run = bench(dir, fetch, clock)
        const file = () => readFile(join(dir, 'aaa.json'), 'utf8').catch(() => null)
        const cutOf = new Map<number, string>()
        let expected: string | null = null
        for (const s of steps) {
          current = s
          await run()
          clock.t += DAY_MS
          if (s.kind === 'valide') {
            const text = (await file())!
            if (cutOf.has(s.k)) expect(text).toBe(cutOf.get(s.k))
            cutOf.set(s.k, text)
            expected = text
          }
          expect(await file()).toBe(expected)
          const { error } = (await readState(dir, [source])).aaa
          expect(error === undefined).toBe(s.kind === 'valide' || (s.kind === 'inchange' && expected !== null))
          if (error) expect(GTFS_ERRORS).toContain(error)
        }
      }),
      { numRuns: 40 },
    )
  })

  it('sans GTFS_ACTIVE=oui, ne télécharge rien et attend sans sortir', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const log = vi.fn()
    for (const env of [{}, { GTFS_ACTIVE: '' }, { GTFS_ACTIVE: 'non' }, { GTFS_ACTIVE: 'OUI' }]) await main(env, log)
    await vi.advanceTimersByTimeAsync(3 * DAY_MS)
    expect(fetch).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('GTFS_ACTIVE ne vaut pas « oui » : aucun téléchargement.')
    expect(vi.getTimerCount()).toBeGreaterThan(0)
  })
})

describe('lecture dans un fil', () => {
  it('donne la même lecture que readGtfsZip, sous Node sans build', async () => {
    const bytes = await zip([bus24, metro])
    expect(await readInThread(bytes.slice(0))).toEqual(await readGtfsZip(bytes))
  })

  it('rejette un zip illisible et une lecture trop longue', async () => {
    await expect(readInThread(new Uint8Array([0x50, 0x4b, 3, 4]).buffer)).rejects.toThrow()
    await expect(readInThread(await zip([bus24]), 1)).rejects.toThrow('Lecture trop longue.')
  })
})
