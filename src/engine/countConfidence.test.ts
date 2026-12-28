import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { CONFIDENCE_LABELS, countConfidence } from './countConfidence'
import { DEFAULT_DEMAND } from './demand'
import type { CountConfidenceParams, CountMethod, CountSite } from './types'

const RULE = DEFAULT_DEMAND.countConfidence
const NOW = new Date('2026-12-06T12:00:00Z')
const DAY_MS = 24 * 3600 * 1000
const dayBefore = (days: number) => new Date(Date.parse('2026-12-06') - days * DAY_MS).toISOString().slice(0, 10)

const site = (over: Partial<CountSite> = {}): CountSite => ({ id: 's', source: 'montreal', name: 's', lon: 0, lat: 0, target: 'node', hourly: {}, daily: null, year: null, ...over })
const taken = (date: string, method: CountMethod = 'camera') => ({ reference: 'r', licence: 'l', date, method, author: 'a' })
const ONE: CountConfidenceParams = { ...RULE, source: { montreal: 1, mtmd: 1, communaute: 1, csv: 1 }, method: { camera: 1, tube: 1, manuel: 1, inconnue: 1 } }

const share = fc.double({ min: 0, max: 1, noNaN: true })
const rule: fc.Arbitrary<CountConfidenceParams> = fc.record({
  halfLifeYears: fc.double({ min: 0.1, max: 100, noNaN: true }),
  undatedFactor: share,
  source: fc.record({ montreal: share, mtmd: share, communaute: share, csv: share }),
  method: fc.record({ camera: share, tube: share, manuel: share, inconnue: share }),
  high: share,
  medium: share,
})
const source = fc.constantFrom<CountSite['source']>('montreal', 'mtmd', 'csv', 'communaute')
const method = fc.constantFrom<CountMethod>('camera', 'tube', 'manuel')
const anySite = fc
  .record({
    source,
    year: fc.oneof(fc.constant(null), fc.integer({ min: 1900, max: 2100 }), fc.double({ noNaN: true, noDefaultInfinity: true })),
    date: fc.oneof(fc.constant(undefined), fc.constantFrom('2025-02-30', '', '0000-01-01', '9999-12-31'), fc.string(), fc.integer({ min: 0, max: 9000 }).map(dayBefore)),
    provenance: fc.option(fc.tuple(fc.oneof(fc.string(), fc.integer({ min: 0, max: 9000 }).map(dayBefore)), method).map(([d, m]) => taken(d, m)), { nil: undefined }),
  })
  .map(site)

describe('countConfidence', () => {
  it('propriété : la confiance est finie, de 0 à 1, avec un texte sans NaN, pour toute règle permise et tout site lisible', async () => {
    await fc.assert(
      fc.property(anySite, rule, (s, r) => {
        const c = countConfidence(s, r, NOW)
        expect(c.score).toBeGreaterThanOrEqual(0)
        expect(c.score).toBeLessThanOrEqual(1)
        expect(c.text).toMatch(/^(élevée|moyenne|faible) \(\d{1,3} %\)$/)
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : elle ne monte jamais avec l’âge, d’un jour comme d’une année', async () => {
    const age = fc.integer({ min: 0, max: 40000 })
    const year = fc.integer({ min: 1900, max: 2100 })
    await fc.assert(
      fc.property(rule, age, age, year, year, (r, a, b, y, z) => {
        const byDay = (days: number) => countConfidence(site({ date: dayBefore(days) }), r, NOW).score
        const byYear = (value: number) => countConfidence(site({ year: value }), r, NOW).score
        expect(byDay(Math.max(a, b))).toBeLessThanOrEqual(byDay(Math.min(a, b)))
        expect(byYear(Math.min(y, z))).toBeLessThanOrEqual(byYear(Math.max(y, z)))
      }),
    )
  })

  it('propriété : elle est divisée par deux après une demi-vie', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 5000 }), fc.integer({ min: 40, max: 5000 }), (age, halfLifeDays) => {
        const r = { ...RULE, halfLifeYears: halfLifeDays / 365.2425 }
        const at = (days: number) => countConfidence(site({ date: dayBefore(days) }), r, NOW).score
        expect(at(age + halfLifeDays) / at(age)).toBeCloseTo(0.5, 6)
      }),
    )
  })

  it('propriété : elle est le produit des poids de la source et de la méthode quand le comptage est du jour', async () => {
    await fc.assert(
      fc.property(rule, source, method, (r, src, m) => {
        const midnight = new Date('2026-12-06T00:00:00Z')
        expect(countConfidence(site({ source: src, provenance: taken('2026-12-06', m) }), r, midnight).score).toBeCloseTo(r.source[src] * r.method[m], 12)
        expect(countConfidence(site({ source: src, date: '2026-12-06' }), r, midnight).score).toBeCloseTo(r.source[src] * r.method.inconnue, 12)
      }),
    )
  })

  it('donne l’âge 0 à une date future et à une année immense', () => {
    for (const s of [site({ date: '2030-01-01' }), site({ year: 2027 }), site({ year: 1e300 })]) expect(countConfidence(s, ONE, NOW).score).toBe(1)
    expect(countConfidence(site({ year: -1e308 }), { ...ONE, halfLifeYears: 0.1 }, NOW).score).toBe(0)
  })

  it('compte l’âge d’une année seule depuis son milieu', () => {
    const middle = countConfidence(site({ date: '2024-07-02' }), ONE, NOW).score
    expect(countConfidence(site({ year: 2024 }), ONE, NOW).score).toBeCloseTo(middle, 2)
  })

  it('prend la date de la provenance, sinon celle du site, sinon l’année, sinon « date inconnue »', () => {
    const dateOf = (over: Partial<CountSite>) => countConfidence(site(over), RULE, NOW).date
    expect(dateOf({ provenance: taken('2025-05-14'), date: '2024-01-02', year: 2023 })).toBe('2025-05-14')
    expect(dateOf({ provenance: taken('mai 2025'), date: '2024-01-02', year: 2023 })).toBe('2024-01-02')
    expect(dateOf({ date: '2025-02-30', year: 2023 })).toBe('2023')
    expect(dateOf({ date: '2025-02-30' })).toBe('date inconnue')
    expect(countConfidence(site({ date: '2025-02-30' }), ONE, NOW).score).toBe(ONE.undatedFactor)
  })

  it('nomme la source et la méthode', () => {
    expect((['montreal', 'mtmd', 'csv', 'communaute'] as const).map((s) => countConfidence(site({ source: s }), RULE, NOW).source)).toEqual(['Ville de Montréal', 'MTMD', 'Fichier importé', 'Communauté'])
    expect(countConfidence(site(), RULE, NOW).method).toBe('inconnue')
    expect(countConfidence(site({ provenance: taken('2025-05-14', 'tube') }), RULE, NOW).method).toBe('tube pneumatique')
  })

  it('atteint un niveau dès que son seuil est égalé, et montre un pour cent qui ne le contredit pas', () => {
    const text = (score: number, r = ONE) => countConfidence(site(), { ...r, undatedFactor: score }, NOW).text
    expect(text(0.7)).toBe('élevée (70 %)')
    expect(text(0.699)).toBe('moyenne (69 %)')
    expect(text(0.4)).toBe('moyenne (40 %)')
    expect(text(0.399)).toBe('faible (39 %)')
    expect(text(0.57)).toBe('moyenne (57 %)')
  })

  it('atteint chaque seuil malgré l’arrondi du produit, 0,6 × 0,75 pour 0,45', () => {
    const csv = site({ source: 'csv' })
    const r = { ...RULE, source: { ...RULE.source, csv: 0.6 }, method: { ...RULE.method, inconnue: 0.75 }, undatedFactor: 1 }
    expect(countConfidence(csv, r, NOW).score).toBeLessThan(0.45)
    expect(countConfidence(csv, { ...r, high: 0.45 }, NOW).text).toBe('élevée (45 %)')
    expect(countConfidence(csv, { ...r, high: 0.9, medium: 0.45 }, NOW).text).toBe('moyenne (45 %)')
  })

  it('laisse sous le seuil un score réellement inférieur, même de très peu', () => {
    const text = (score: number, over: Partial<CountConfidenceParams>) => countConfidence(site({ source: 'csv' }), { ...ONE, ...over, undatedFactor: score }, NOW).text
    expect(text(0.4499999995, { high: 0.45, medium: 0.4 })).toBe('moyenne (44 %)')
    expect(text(0.45 * (1 - 1e-12), { high: 0.45, medium: 0.4 })).toBe('moyenne (44 %)')
    expect(text(0.3999999995, { high: 0.45, medium: 0.4 })).toBe('faible (39 %)')
    expect(text(0.4 * (1 - 1e-12), { high: 0.45, medium: 0.4 })).toBe('faible (39 %)')
    expect(text(0, { high: 1e-10, medium: 1e-10 })).toBe('faible (0 %)')
    expect(text(1e-12, { high: 1e-10, medium: 1e-11 })).toBe('faible (0 %)')
    expect(text(1e-10, { high: 1e-10 })).toBe('élevée (0 %)')
  })

  it('propriété : un score sous le seuil d’au moins un milliardième en proportion ne l’atteint pas', async () => {
    const threshold = fc.double({ min: 1e-6, max: 1, noNaN: true })
    await fc.assert(
      fc.property(threshold, fc.double({ min: 1e-12, max: 1, noNaN: true }), (high, gap) => {
        const r = { ...ONE, high, medium: 0, undatedFactor: high * (1 - gap) }
        expect(countConfidence(site(), r, NOW).level).toBe('moyenne')
        expect(countConfidence(site(), { ...r, undatedFactor: high }, NOW).level).toBe('élevée')
      }),
      { numRuns: 2000 },
    )
  })

  it('propriété : le pour cent affiché et le niveau s’accordent, pour des poids et des seuils en centièmes', async () => {
    const cent = fc.integer({ min: 0, max: 100 })
    await fc.assert(
      fc.property(cent, cent, cent, cent, fc.boolean(), (a, b, other, medium, equal) => {
        // Half of the time, the threshold nearest to the score: often equal to it.
        const high = equal ? Math.round((a * b) / 100) : other
        const r = { ...RULE, source: { ...RULE.source, csv: a / 100 }, method: { ...RULE.method, inconnue: b / 100 }, undatedFactor: 1, high: high / 100, medium: medium / 100 }
        // Whole numbers: the exact product, without rounding.
        const level = a * b >= high * 100 ? 'élevée' : a * b >= medium * 100 ? 'moyenne' : 'faible'
        expect(countConfidence(site({ source: 'csv' }), r, NOW).text).toBe(`${level} (${Math.floor((a * b) / 100)} %)`)
      }),
      { numRuns: 5000 },
    )
  })

  it('teste le seuil élevé en premier quand les deux sont inversés', () => {
    const level = (score: number) => countConfidence(site(), { ...ONE, high: 0.3, medium: 0.6, undatedFactor: score }, NOW).level
    expect([level(0.2), level(0.4), level(0.8)]).toEqual(['faible', 'élevée', 'élevée'])
  })

  it('a un libellé pour chaque nombre de la règle, et aucun autre', () => {
    const paths = Object.entries(RULE).flatMap(([k, v]) => (typeof v === 'number' ? [k] : Object.keys(v).map((sub) => `${k}.${sub}`)))
    expect(Object.keys(CONFIDENCE_LABELS).sort()).toEqual(paths.sort())
  })
})
