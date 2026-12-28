import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { readLegendOpen, writeLegendOpen } from './legendPref'

function memoryStorage(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    getItem: (k: string) => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
  }
}

describe('legend preference', () => {
  it('reads back the last state chosen, after any sequence of toggles', async () => {
    await fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 1 }), (choices) => {
        const storage = memoryStorage()
        for (const open of choices) writeLegendOpen(open, storage)
        expect(readLegendOpen(storage)).toBe(choices[choices.length - 1])
      }),
    )
  })

  it('always returns a boolean without throwing, whatever is stored', async () => {
    await fc.assert(
      fc.property(fc.anything(), (stored) => {
        const result = readLegendOpen(memoryStorage({ 'trafficity.legendOpen': stored }))
        expect(typeof result).toBe('boolean')
      }),
    )
  })

  it('falls back to closed when storage is missing or throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }
    expect(readLegendOpen(undefined)).toBe(false)
    expect(readLegendOpen(broken)).toBe(false)
    expect(() => writeLegendOpen(true, broken)).not.toThrow()
    expect(readLegendOpen(memoryStorage())).toBe(false)
  })
})
