import { describe, expect, it, vi } from 'vitest'
import type { OverpassResponse } from '../engine/osm'
import { cachedOverpass, type CacheStore } from './overpassCache'

const memory = (): CacheStore & { data: Map<string, unknown> } => {
  const data = new Map<string, any>()
  return { data, get: async (k) => data.get(k), set: async (k, v) => void data.set(k, v), del: async (k) => void data.delete(k) }
}
const answer: OverpassResponse = { elements: [] }
const box: [number, number, number, number] = [0, 0, 1, 1]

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
})
