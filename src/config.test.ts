import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** `src/config.ts` read again with the given build variables. */
async function charger(variables: Record<string, string>) {
  vi.resetModules()
  for (const [nom, valeur] of Object.entries(variables)) vi.stubEnv(nom, valeur)
  return import('./config')
}

afterEach(() => vi.unstubAllEnvs())

describe('config', () => {
  it('never leaves the list of Overpass servers empty, and never keeps an empty address', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.string(), fc.array(fc.string()).map((a) => a.join(','))), async (valeur) => {
        const { OVERPASS_URLS } = await charger({ VITE_OVERPASS_URLS: valeur })
        expect(OVERPASS_URLS.length).toBeGreaterThan(0)
        for (const adresse of OVERPASS_URLS) expect(adresse).not.toBe('')
      }),
      { numRuns: 50 },
    )
  })

  it('keeps the Overpass cache duration positive for any value of the variable', async () => {
    const valeur = fc.oneof(fc.string(), fc.double().map(String))
    await fc.assert(
      fc.asyncProperty(valeur, async (texte) => {
        const { OVERPASS_CACHE_DAYS } = await charger({ VITE_OVERPASS_CACHE_DAYS: texte })
        expect(OVERPASS_CACHE_DAYS).toBeGreaterThan(0)
      }),
      { numRuns: 50 },
    )
  })

  it('gives 30 days for a negative Overpass cache duration', async () => {
    const negatif = fc.double({ max: -Number.MIN_VALUE, noNaN: true })
    await fc.assert(
      fc.asyncProperty(negatif, async (jours) => {
        const { OVERPASS_CACHE_DAYS } = await charger({ VITE_OVERPASS_CACHE_DAYS: String(jours) })
        expect(OVERPASS_CACHE_DAYS).toBe(30)
      }),
      { numRuns: 50, examples: [[-Infinity], [-1], [-0.5]] },
    )
  })

  it('keeps a strictly positive Overpass cache duration as it is', async () => {
    const positif = fc.double({ min: Number.MIN_VALUE, noNaN: true })
    await fc.assert(
      fc.asyncProperty(positif, async (jours) => {
        const { OVERPASS_CACHE_DAYS } = await charger({ VITE_OVERPASS_CACHE_DAYS: String(jours) })
        expect(OVERPASS_CACHE_DAYS).toBe(jours)
      }),
      { numRuns: 50, examples: [[0.5], [Infinity]] },
    )
  })
})
