import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchCell, type OverpassResponse } from '../engine/osm'
import { cachedOverpass, type CacheStore } from './overpassCache'

const memory = (): CacheStore & { data: Map<string, unknown> } => {
  const data = new Map<string, any>()
  return { data, get: async (k) => data.get(k), set: async (k, v) => void data.set(k, v), del: async (k) => void data.delete(k) }
}
const answer: OverpassResponse = { elements: [] }
const box: [number, number, number, number] = [0, 0, 1, 1]
const dayMs = 86_400_000
const validity = fc.oneof(fc.double({ min: Number.MIN_VALUE, max: 1e5, noNaN: true }), fc.constant(Infinity))
const anyAge = fc.oneof(fc.integer({ min: -2, max: 2 }), fc.maxSafeInteger())

describe('cachedOverpass', () => {
  it('two imports of the same tile make one network call', async () => {
    const store = memory()
    const fetcher = vi.fn(async () => answer)
    await cachedOverpass('t', 'streets', box, undefined, { store, fetcher })
    await cachedOverpass('t', 'streets', box, undefined, { store, fetcher })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('stores nothing when the fetcher rejects an answer built from another query', async () => {
    const store = memory()
    const fetcher = vi.fn(async () => {
      throw new Error('pas à jour')
    })
    await expect(cachedOverpass('t', 'streets', box, undefined, { store, fetcher })).rejects.toThrow('pas à jour')
    expect(store.data.size).toBe(0)
  })
  it('keeps streets and context apart', async () => {
    const store = memory()
    const fetcher = vi.fn(async () => answer)
    await cachedOverpass('t', 'streets', box, undefined, { store, fetcher })
    await cachedOverpass('t', 'context', box, undefined, { store, fetcher })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('asks again once the entry has expired', async () => {
    const store = memory()
    const fetcher = vi.fn(async () => answer)
    let t = 0
    const opts = { store, fetcher, now: () => t, days: 30 }
    await cachedOverpass('t', 'streets', box, undefined, opts)
    t = 29 * 86_400_000
    await cachedOverpass('t', 'streets', box, undefined, opts)
    expect(fetcher).toHaveBeenCalledTimes(1)
    t = 31 * 86_400_000
    await cachedOverpass('t', 'streets', box, undefined, opts)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('serves a stored answer if and only if its age is zero or more and below the validity period', async () => {
    // Ages around both limits, where an off-by-one would show, and anywhere else, negative (clock set back) included.
    const input = validity.chain((d) => {
      const limit = Number.isFinite(d) ? Math.floor(d * dayMs) : 0
      const nearLimit = fc.integer({ min: -2, max: 2 }).map((delta) => limit + delta)
      return fc.record({ days: fc.constant(d), age: fc.oneof(nearLimit, anyAge) })
    })
    await fc.assert(
      fc.asyncProperty(input, async ({ days, age }) => {
        const store = memory()
        const fetcher = vi.fn(async () => answer)
        let t = 0
        const opts = { store, fetcher, now: () => t, days }
        await cachedOverpass('t', 'streets', box, undefined, opts)
        t = age
        await cachedOverpass('t', 'streets', box, undefined, opts)
        expect(fetcher).toHaveBeenCalledTimes(age >= 0 && age < days * dayMs ? 1 : 2)
      }),
      { examples: [[{ days: 30, age: -1 }], [{ days: Infinity, age: -1 }], [{ days: 30, age: 0 }], [{ days: 30, age: 30 * dayMs - 1 }], [{ days: 30, age: 30 * dayMs }]] },
    )
  })
  it('replaces an entry dated in the future and serves the new one at the same instant', async () => {
    await fc.assert(
      fc.asyncProperty(validity, fc.maxSafeNat(), fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), async (days, readAt, ahead) => {
        const store = memory()
        let t = readAt + ahead
        const opts = { store, now: () => t, days }
        await cachedOverpass('t', 'streets', box, undefined, { ...opts, fetcher: async () => answer })
        t = readAt
        const fresh: OverpassResponse = { elements: [] }
        const fetcher = vi.fn(async () => fresh)
        expect(await cachedOverpass('t', 'streets', box, undefined, { ...opts, fetcher })).toBe(fresh)
        const [entry] = store.data.values()
        expect(entry).toEqual({ savedAt: readAt, response: fresh })
        expect((entry as { response: unknown }).response).toBe(fresh)
        expect(await cachedOverpass('t', 'streets', box, undefined, { ...opts, fetcher })).toBe(fresh)
        expect(fetcher).toHaveBeenCalledTimes(1)
        expect(store.data.size).toBe(1)
      }),
    )
  })
  it('leaves the stored entry unchanged when a fetch fails or is partial, whatever its age', async () => {
    const failing = fc.constantFrom<() => Promise<OverpassResponse>>(
      async () => {
        throw new Error('down')
      },
      async () => ({ elements: [], remark: 'runtime error: Query timed out' }),
      async () => null as unknown as OverpassResponse,
    )
    await fc.assert(
      fc.asyncProperty(validity, anyAge, failing, async (days, age, fetcher) => {
        const store = memory()
        let t = 0
        const opts = { store, now: () => t, days }
        await cachedOverpass('t', 'streets', box, undefined, { ...opts, fetcher: async () => answer })
        const before = structuredClone([...store.data])
        t = age
        await cachedOverpass('t', 'streets', box, undefined, { ...opts, fetcher }).catch(() => {})
        expect([...store.data]).toEqual(before)
      }),
    )
  })
  it('writes nothing when the network fails', async () => {
    const store = memory()
    const fetcher = vi.fn(async () => {
      throw new Error('down')
    })
    await expect(cachedOverpass('t', 'streets', box, undefined, { store, fetcher })).rejects.toThrow('down')
    expect(store.data.size).toBe(0)
  })
  it('does not store a partial answer (remark) or a body without elements', async () => {
    const store = memory()
    const partial = { elements: [], remark: 'runtime error: Query timed out' }
    await cachedOverpass('t', 'streets', box, undefined, { store, fetcher: async () => partial })
    await cachedOverpass('t', 'context', box, undefined, { store, fetcher: async () => null as unknown as OverpassResponse })
    expect(store.data.size).toBe(0)
  })
  it('ignores a corrupted entry and fetches again', async () => {
    const store = memory()
    store.data.set('trafficity:overpass:v1:t:streets', { savedAt: 0, response: { foo: 1 } })
    const fetcher = vi.fn(async () => answer)
    const got = await cachedOverpass('t', 'streets', box, undefined, { store, fetcher, now: () => 1 })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(got).toBe(answer)
  })
  it('does not serve a tile cached for another query', async () => {
    const store = memory()
    const old: OverpassResponse = { elements: [{ type: 'node', id: 1, lat: 0, lon: 0 }] }
    await cachedOverpass('t', 'streets', box, undefined, { store, fetcher: async () => old, now: () => 0 })
    const fresh: OverpassResponse = { elements: [] }
    const fetcher = vi.fn(async () => fresh)
    const got = await cachedOverpass('t', 'streets', [box[0] + 0.01, box[1], box[2] + 0.01, box[3]], undefined, { store, fetcher, now: () => 1000 })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(got).toBe(fresh)
  })
  it('does not serve a tile stored under the earlier query-independent key', async () => {
    const store = memory()
    await store.set('trafficity:overpass:v1:t:streets', { savedAt: 0, response: { elements: [{ type: 'node', id: 1, lat: 0, lon: 0 }] } })
    const fetcher = vi.fn(async () => ({ elements: [] }))
    await cachedOverpass('t', 'streets', box, undefined, { store, fetcher, now: () => 1000 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('passes the priority and the wait callback to the fetcher', async () => {
    const fetcher = vi.fn(async () => answer)
    const onWait = () => {}
    await cachedOverpass('t', 'streets', box, undefined, { store: memory(), fetcher, background: true, onWait })
    expect(fetcher).toHaveBeenCalledWith('streets', box, undefined, { background: true, onWait })
  })
})

describe('cachedOverpass et la file des requêtes OSM', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('une réponse servie par le cache ne fait pas la queue derrière une requête en cours', async () => {
    let release: () => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (release = () => resolve(new Response('{"elements":[]}'))))))
    const running = fetchCell('streets', [-73.6, 45.5, -73.59, 45.51], () => {}, { proxyUrl: '' })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const store = memory()
    const fetcher = vi.fn(async () => answer)
    await cachedOverpass('t', 'streets', box, undefined, { store, fetcher })
    const queued = cachedOverpass('u', 'streets', box, undefined, { store })
    // Would hang until `release()` if the cached answer waited in the queue.
    expect(await cachedOverpass('t', 'streets', box, undefined, { store })).toBe(answer)
    expect(fetch).toHaveBeenCalledTimes(1)
    release()
    await running
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    release()
    await queued
  })
})
