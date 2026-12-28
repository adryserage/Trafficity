import * as fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_OSM_PROXY_URL, osmProxyUrl } from '../config'
import { queryHash } from './queryHash'
import { contextQuery, fetchCell, fetchOverpass, holdBackground, OVERPASS_ENDPOINTS, RETRY_DELAYS_MS, retryAfterMs, streetsQuery } from './osm'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('fetchOverpass', () => {
  it('asks one server at a time and falls back only on failure', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 504 }))
      .mockResolvedValueOnce(new Response('{"elements":[]}'))
    vi.stubGlobal('fetch', fetchMock)
    expect(await fetchOverpass('q')).toEqual({ elements: [] })
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(OVERPASS_ENDPOINTS.slice(0, 2))
  })
  it('falls back to the next server when the first one sends a cut-off body', async () => {
    const good = { elements: [{ type: 'node', id: 1 }] }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"elements": [{"type"'))
      .mockResolvedValueOnce(new Response(JSON.stringify(good)))
    vi.stubGlobal('fetch', fetchMock)
    expect(await fetchOverpass('q')).toEqual(good)
  })
  it('keeps the usual message when every server sends a cut-off body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"elements"')))
    await expect(fetchOverpass('q')).rejects.toThrow('Les serveurs OpenStreetMap ne répondent pas')
  })
  it('stops at the first server that answers', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"elements":[]}'))
    vi.stubGlobal('fetch', fetchMock)
    await fetchOverpass('q')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  const hang = (init?: RequestInit) =>
    new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
  it('moves to the next server when one never answers, and aborts the stuck request', async () => {
    const fetchMock = vi.fn()
      .mockImplementationOnce((_url: string, init?: RequestInit) => hang(init))
      .mockResolvedValueOnce(new Response('{"elements":[]}'))
    vi.stubGlobal('fetch', fetchMock)
    expect(await fetchOverpass('q', () => {}, 20)).toEqual({ elements: [] })
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
    expect(fetchMock.mock.calls[1][0]).toBe(OVERPASS_ENDPOINTS[1])
  })
  it('rejects with the usual message when every server times out', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => hang(init)))
    await expect(fetchOverpass('q', () => {}, 10)).rejects.toThrow('Les serveurs OpenStreetMap ne répondent pas')
  })
})

describe('fetchCell', () => {
  const bbox: [number, number, number, number] = [-73.59, 45.52, -73.57, 45.53]
  it('without a proxy, sends the query to the Overpass servers as before', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"elements":[]}'))
    vi.stubGlobal('fetch', fetchMock)
    await fetchCell('streets', bbox, () => {}, { proxyUrl: '' })
    await fetchCell('context', bbox, () => {}, { proxyUrl: '' })
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([OVERPASS_ENDPOINTS[0], OVERPASS_ENDPOINTS[0]])
    expect(fetchMock.mock.calls.map((c) => (c[1].body as URLSearchParams).get('data'))).toEqual([streetsQuery(bbox), contextQuery(bbox)])
  })
  it('with a proxy that answers, asks it for the type and the cell only, never Overpass', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"elements":[]}'))
    vi.stubGlobal('fetch', fetchMock)
    const bytes: number[] = []
    expect(await fetchCell('context', bbox, (b) => bytes.push(b), { proxyUrl: 'https://osm.example' })).toEqual({ elements: [] })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://osm.example/api/cell?type=contexte&bbox=-73.59,45.52,-73.57,45.53')
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined()
    expect(bytes.at(-1)).toBe(15)
  })
  it('in the demo, with a proxy that ran another query than the app, fails with a clear message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"elements":[]}', { headers: { 'x-query-hash': 'ancienne' } })))
    await expect(fetchCell('streets', bbox, () => {}, { proxyUrl: 'https://osm.example', fallback: false })).rejects.toThrow('pas à jour')
  })
  it('with a proxy that ran the same query, or that sends no hash, relays the answer', async () => {
    const same = new Response('{"elements":[]}', { headers: { 'x-query-hash': queryHash(streetsQuery(bbox)) } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(same).mockResolvedValueOnce(new Response('{"elements":[]}')))
    expect(await fetchCell('streets', bbox, () => {}, { proxyUrl: 'https://osm.example' })).toEqual({ elements: [] })
    expect(await fetchCell('streets', bbox, () => {}, { proxyUrl: 'https://osm.example' })).toEqual({ elements: [] })
  })
  it('in the demo, says when the proxy limits the visitor, and when it is down, once the new attempts failed too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    for (const [answer, message] of [[() => Promise.resolve(new Response('', { status: 429 })), 'Trop d’imports'], [() => Promise.reject(new TypeError('network')), 'ne répond pas']] as const) {
      vi.stubGlobal('fetch', vi.fn(answer))
      const done = expect(fetchCell('streets', bbox, () => {}, { proxyUrl: 'https://osm.example', fallback: false })).rejects.toThrow(message)
      await vi.advanceTimersByTimeAsync(100_000)
      await done
    }
  })
})

const bbox: [number, number, number, number] = [-73.59, 45.52, -73.57, 45.53]
const PROXY = 'https://osm.example'
const proxyCell = `${PROXY}/api/cell?type=rues&bbox=${bbox.join(',')}`
const ok = () => new Response('{"elements":[]}')
/** Fake `fetch` that answers each address with `answer(url)` and records the addresses called. */
const fakeFetch = (answer: (url: string) => Promise<Response> | Response) => {
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url)
    return answer(url)
  }))
  return urls
}
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

describe('fetchCell : proxy puis Overpass public', () => {
  it.each([
    ['un statut d’erreur', () => new Response('', { status: 500 })],
    ['une erreur réseau', () => Promise.reject(new TypeError('network'))],
    ['un JSON coupé', () => new Response('{"elements": [{"type"')],
    ['un x-query-hash différent', () => new Response('{"elements":[]}', { headers: { 'x-query-hash': 'ancienne' } })],
  ])('hors démo, le proxy en échec par %s passe la même demande à OVERPASS_URLS dans l’ordre', async (_, proxyAnswer) => {
    const good = { elements: [{ type: 'node', id: 7 }] }
    const urls = fakeFetch((url) => (url === proxyCell ? proxyAnswer() : url === OVERPASS_ENDPOINTS[0] ? new Response('', { status: 400 }) : new Response(JSON.stringify(good))))
    expect(await fetchCell('streets', bbox, () => {}, { proxyUrl: PROXY })).toEqual(good)
    expect(urls).toEqual([proxyCell, ...OVERPASS_ENDPOINTS])
  })

  it('passe à Overpass après un proxy qui ne répond pas dans le délai', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      urls.push(url)
      if (url !== proxyCell) return Promise.resolve(ok())
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    }))
    expect(await fetchCell('streets', bbox, () => {}, { proxyUrl: PROXY, timeoutMs: 10 })).toEqual({ elements: [] })
    expect(urls).toEqual([proxyCell, OVERPASS_ENDPOINTS[0]])
  })

  it('en démo (VITE_DEMO=1), n’appelle jamais OVERPASS_URLS, même quand le proxy échoue', async () => {
    vi.stubEnv('VITE_DEMO', '1')
    fakeTimers()
    const urls = fakeFetch(() => new Response('', { status: 503 }))
    const done = expect(fetchCell('streets', bbox, () => {}, { proxyUrl: PROXY })).rejects.toThrow('ne répond pas')
    await vi.advanceTimersByTimeAsync(100_000)
    await done
    expect(urls).toEqual([proxyCell, proxyCell, proxyCell, proxyCell])
  })

  it('dans l’application de bureau, demande d’abord au proxy du projet ; VITE_OSM_PROXY_URL passe avant ; npm run dev n’en a pas', async () => {
    vi.stubEnv('VITE_OSM_PROXY_URL', '')
    expect(osmProxyUrl()).toBe('')
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
    expect(osmProxyUrl()).toBe(DESKTOP_OSM_PROXY_URL)
    const urls = fakeFetch(() => ok())
    await fetchCell('streets', bbox)
    expect(urls).toEqual([`${DESKTOP_OSM_PROXY_URL}/api/cell?type=rues&bbox=${bbox.join(',')}`])
    vi.stubEnv('VITE_OSM_PROXY_URL', 'https://demo-proxy.example/')
    expect(osmProxyUrl()).toBe('https://demo-proxy.example')
  })

  it('sans proxy, n’appelle que les serveurs de OVERPASS_URLS', async () => {
    const urls = fakeFetch(() => new Response('', { status: 400 }))
    await expect(fetchCell('streets', bbox, () => {}, { proxyUrl: '' })).rejects.toThrow('Les serveurs OpenStreetMap ne répondent pas')
    expect(urls).toEqual(OVERPASS_ENDPOINTS)
  })
})

describe('fetchCell : nouveaux essais', () => {
  const sources = 1 + OVERPASS_ENDPOINTS.length

  it.each([429, 502, 503, 504, 'réseau'] as const)('après %s partout, refait la demande après 10, 30 puis 60 s, puis lance l’erreur actuelle', async (failure) => {
    fakeTimers()
    const urls = fakeFetch(() => (failure === 'réseau' ? Promise.reject(new TypeError('network')) : new Response('', { status: failure })))
    const waits: (number | null)[] = []
    const result = fetchCell('streets', bbox, () => {}, { proxyUrl: PROXY, onWait: (s) => waits.push(s) })
    const settled = result.catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(0)
    expect(urls).toHaveLength(sources)
    for (const [i, wait] of [10_000, 30_000, 60_000].entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(urls).toHaveLength(sources * (i + 1))
      await vi.advanceTimersByTimeAsync(1)
      expect(urls).toHaveLength(sources * (i + 2))
    }
    expect(((await settled) as Error).message).toBe('Les serveurs OpenStreetMap ne répondent pas pour le moment. Réessayez dans une minute.')
    expect(waits).toEqual([10, null, 30, null, 60, null])
  })

  it('après un délai dépassé partout, refait la demande', async () => {
    fakeTimers()
    let calls = 0
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      calls++
      if (calls > sources) return Promise.resolve(ok())
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    }))
    const result = fetchCell('streets', bbox, () => {}, { proxyUrl: PROXY, timeoutMs: 1000 })
    await vi.advanceTimersByTimeAsync(sources * 1000 + 10_000)
    expect(await result).toEqual({ elements: [] })
    expect(calls).toBe(sources + 1)
  })

  it('rend la réponse d’un nouvel essai réussi', async () => {
    fakeTimers()
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => (++calls > sources ? ok() : new Response('', { status: 502 }))))
    const result = fetchCell('streets', bbox, () => {}, { proxyUrl: PROXY })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await result).toEqual({ elements: [] })
  })

  it('respecte un Retry-After plus long que l’attente prévue', async () => {
    fakeTimers()
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => (++calls > sources ? ok() : new Response('', { status: 429, headers: { 'retry-after': '45' } }))))
    const waits: (number | null)[] = []
    const result = fetchCell('streets', bbox, () => {}, { proxyUrl: PROXY, onWait: (s) => waits.push(s) })
    await vi.advanceTimersByTimeAsync(44_999)
    expect(calls).toBe(sources)
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toEqual({ elements: [] })
    expect(waits).toEqual([45, null])
  })

  it('sans statut réessayable (400 partout), lance l’erreur sans attendre', async () => {
    const urls = fakeFetch(() => new Response('', { status: 400 }))
    const onWait = vi.fn()
    await expect(fetchCell('streets', bbox, () => {}, { proxyUrl: PROXY, onWait })).rejects.toThrow('Les serveurs OpenStreetMap ne répondent pas')
    expect(urls).toHaveLength(sources)
    expect(onWait).not.toHaveBeenCalled()
  })
  it('pour toute suite d’échecs, fait au plus 4 tours de sources et attend entre le délai prévu et 5 minutes', async () => {
    const echec = fc.oneof(
      fc.constantFrom(400, 429, 500, 502, 503, 504).map((status) => ({ status, retryAfter: null as string | null })),
      fc.record({ status: fc.constantFrom(429, 503), retryAfter: fc.oneof(fc.nat({ max: 10_000 }).map(String), fc.constant('bientôt')) }),
      fc.constant({ status: 0, retryAfter: null }),
    )
    await fc.assert(
      fc.property(fc.array(fc.array(echec, { minLength: sources, maxLength: sources }), { minLength: 1, maxLength: 6 }), async (tours) => {
        fakeTimers()
        let calls = 0
        vi.stubGlobal('fetch', vi.fn(async () => {
          const tour = tours[Math.floor(calls / sources)]
          const f = tour?.[calls++ % sources]
          if (!f) return ok()
          if (f.status === 0) throw new TypeError('network')
          return new Response('', { status: f.status, headers: f.retryAfter ? { 'retry-after': f.retryAfter } : {} })
        }))
        const waits: number[] = []
        const settled = fetchCell('streets', bbox, () => {}, { proxyUrl: PROXY, onWait: (s) => s !== null && waits.push(s) }).catch((e: Error) => e)
        await vi.advanceTimersByTimeAsync(20 * 300_000)
        await settled
        expect(calls).toBeLessThanOrEqual(4 * sources)
        expect(waits.length).toBeLessThanOrEqual(RETRY_DELAYS_MS.length)
        waits.forEach((s, i) => {
          expect(s * 1000).toBeGreaterThanOrEqual(RETRY_DELAYS_MS[i])
          expect(s).toBeLessThanOrEqual(300)
        })
        vi.useRealTimers()
      }),
      { numRuns: 60 },
    )
  })
})

describe('retryAfterMs', () => {
  it('lit des secondes ou une date HTTP', () => {
    expect(retryAfterMs('60')).toBe(60_000)
    expect(retryAfterMs(new Date(Date.UTC(2026, 11, 7, 12, 1)).toUTCString(), Date.UTC(2026, 11, 7, 12))).toBe(60_000)
    expect(retryAfterMs(null)).toBe(0)
    expect(retryAfterMs('bientôt')).toBe(0)
  })
  it('reste entre 0 et 5 minutes, quelle que soit la valeur', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), fc.nat().map(String), fc.date({ noInvalidDate: true }).map((d) => d.toUTCString())), (header) => {
        const ms = retryAfterMs(header, Date.UTC(2026, 11, 7))
        expect(ms).toBeGreaterThanOrEqual(0)
        expect(ms).toBeLessThanOrEqual(300_000)
      }),
    )
  })
})

describe('fetchCell : une requête à la fois', () => {
  /** Fake `fetch` whose answers come out only when the test releases them, one per call. */
  const gatedFetch = () => {
    const pending: { url: string; release: () => void }[] = []
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>((resolve) => pending.push({ url, release: () => resolve(ok()) }))))
    return pending
  }
  const cell = (x: number): [number, number, number, number] => [x, 45.52, x + 0.01, 45.53]

  it('deux demandes lancées ensemble partent l’une après l’autre', async () => {
    const pending = gatedFetch()
    const first = fetchCell('streets', cell(-73.6), () => {}, { proxyUrl: PROXY })
    const second = fetchCell('streets', cell(-73.5), () => {}, { proxyUrl: PROXY })
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 10))
    expect(pending).toHaveLength(1)
    pending[0].release()
    await first
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    expect(pending[1].url).toContain('-73.5')
    pending[1].release()
    await second
  })

  it('une demande d’import passe avant les cases voisines en attente, sans couper celle déjà partie', async () => {
    const pending = gatedFetch()
    const started = (x: number) => pending.some((p) => p.url.includes(`bbox=${x},`))
    const all = [
      fetchCell('streets', cell(-73.1), () => {}, { proxyUrl: PROXY, background: true }),
      fetchCell('streets', cell(-73.2), () => {}, { proxyUrl: PROXY, background: true }),
      fetchCell('streets', cell(-73.3), () => {}, { proxyUrl: PROXY }),
    ]
    await vi.waitFor(() => expect(started(-73.1)).toBe(true))
    for (let i = 0; i < 3; i++) {
      await vi.waitFor(() => expect(pending).toHaveLength(i + 1))
      pending[i].release()
    }
    await Promise.all(all)
    expect(pending.map((p) => /bbox=(-?[\d.]+),/.exec(p.url)![1])).toEqual(['-73.1', '-73.3', '-73.2'])
  })

  it('garde une seule requête en vol et sert les imports avant les voisines, dans leur ordre d’arrivée', async () => {
    await fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), async (backgrounds) => {
        let inFlight = 0
        let most = 0
        const order: number[] = []
        const pending: (() => void)[] = []
        vi.stubGlobal('fetch', vi.fn((url: string) => {
          inFlight++
          most = Math.max(most, inFlight)
          order.push(Number(/bbox=(\d+),/.exec(url)![1]))
          return new Promise<Response>((resolve) => pending.push(() => {
            inFlight--
            resolve(ok())
          }))
        }))
        const first = fetchCell('streets', [100, 45, 100.01, 45.01], () => {}, { proxyUrl: PROXY })
        const rest = backgrounds.map((background, i) => fetchCell('streets', [i, 45, i + 0.01, 45.01], () => {}, { proxyUrl: PROXY, background }))
        for (let i = 0; i <= backgrounds.length; i++) {
          await vi.waitFor(() => expect(pending).toHaveLength(i + 1), { interval: 1 })
          pending[i]()
        }
        await Promise.all([first, ...rest])
        const ids = backgrounds.map((_, i) => i)
        expect(most).toBe(1)
        expect(order).toEqual([100, ...ids.filter((i) => !backgrounds[i]), ...ids.filter((i) => backgrounds[i])])
      }),
      { numRuns: 30 },
    )
  })
})

describe('holdBackground', () => {
  it('une fois chaque retenue relâchée (succès, échec ou double appel), toutes les cases voisines en attente partent', async () => {
    await fc.assert(
      fc.property(fc.array(fc.nat({ max: 2 }), { minLength: 1, maxLength: 4 }), fc.integer({ min: 1, max: 4 }), async (relaches, voisines) => {
        let calls = 0
        vi.stubGlobal('fetch', vi.fn(async () => {
          calls++
          return ok()
        }))
        const retenues = relaches.map(() => holdBackground())
        const parties = Array.from({ length: voisines }, (_, i) => fetchCell('streets', [i, 45, i + 0.01, 45.01], () => {}, { proxyUrl: PROXY, background: true }))
        await new Promise((r) => setTimeout(r, 0))
        expect(calls).toBe(0)
        // 0 : relâchée une fois ; 1 : relâchée deux fois ; 2 : relâchée dans un finally après un échec.
        for (const [i, mode] of relaches.entries()) {
          if (mode === 1) {
            retenues[i]()
            retenues[i]()
          } else if (mode === 2) {
            await Promise.reject(new Error('échec')).catch(() => {}).finally(retenues[i])
          } else retenues[i]()
        }
        await Promise.all(parties)
        expect(calls).toBe(voisines)
        // Aucune retenue ne reste : une nouvelle voisine part seule.
        await fetchCell('streets', [9, 45, 9.01, 45.01], () => {}, { proxyUrl: PROXY, background: true })
        expect(calls).toBe(voisines + 1)
        vi.unstubAllGlobals()
      }),
      { numRuns: 50 },
    )
  })
})
