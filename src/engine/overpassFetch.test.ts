import { afterEach, describe, expect, it, vi } from 'vitest'
import { queryHash } from './queryHash'
import { contextQuery, fetchCell, fetchOverpass, OVERPASS_ENDPOINTS, streetsQuery } from './osm'

afterEach(() => vi.unstubAllGlobals())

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
  it('with a proxy, asks it for the type and the cell only, never Overpass', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"elements":[]}'))
    vi.stubGlobal('fetch', fetchMock)
    const bytes: number[] = []
    expect(await fetchCell('context', bbox, (b) => bytes.push(b), { proxyUrl: 'https://osm.example' })).toEqual({ elements: [] })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://osm.example/api/cell?type=contexte&bbox=-73.59,45.52,-73.57,45.53')
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined()
    expect(bytes.at(-1)).toBe(15)
  })
  it('with a proxy that ran another query than the app, fails with a clear message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"elements":[]}', { headers: { 'x-query-hash': 'ancienne' } })))
    await expect(fetchCell('streets', bbox, () => {}, { proxyUrl: 'https://osm.example' })).rejects.toThrow('pas à jour')
  })
  it('with a proxy that ran the same query, or that sends no hash, relays the answer', async () => {
    const same = new Response('{"elements":[]}', { headers: { 'x-query-hash': queryHash(streetsQuery(bbox)) } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(same).mockResolvedValueOnce(new Response('{"elements":[]}')))
    expect(await fetchCell('streets', bbox, () => {}, { proxyUrl: 'https://osm.example' })).toEqual({ elements: [] })
    expect(await fetchCell('streets', bbox, () => {}, { proxyUrl: 'https://osm.example' })).toEqual({ elements: [] })
  })
  it('says when the proxy limits the visitor, and when it is down', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 429 })))
    await expect(fetchCell('streets', bbox, () => {}, { proxyUrl: 'https://osm.example' })).rejects.toThrow('Trop d’imports')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network')))
    await expect(fetchCell('streets', bbox, () => {}, { proxyUrl: 'https://osm.example' })).rejects.toThrow('ne répond pas')
  })
})
