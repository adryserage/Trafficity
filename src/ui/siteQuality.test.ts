import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DEMAND } from '../engine/demand'
import type { CountSite, SiteFit } from '../engine/types'
import { siteQuality as qualityOf, siteTipHtml } from './siteQuality'

const RULE = DEFAULT_DEMAND.countConfidence
const siteQuality = (site: CountSite, fit: SiteFit | undefined, hour: number, rule = RULE) => qualityOf(site, fit, hour, rule, new Date('2026-05-14T00:00:00Z'))

const site: CountSite = {
  id: 'communaute:saint-denis',
  source: 'communaute',
  name: 'Rue Saint-Denis',
  lon: -73.57,
  lat: 45.52,
  target: 'segment',
  hourly: { car: new Array(24).fill(null) },
  daily: null,
  year: 2025,
  provenance: { reference: 'https://example.org/comptage.pdf', licence: 'CC-BY 4.0', date: '2025-05-14', method: 'tube', author: 'contributrice' },
}

describe('siteQuality', () => {
  it('labels a community count and gives its source, date and method', () => {
    expect(siteQuality(site, undefined, 8).text).toBe(
      'Communauté. Aucune rue du modèle à moins de 60 m. Source : https://example.org/comptage.pdf (CC-BY 4.0), tube pneumatique du 2025-05-14, proposé par contributrice. Date : 2025-05-14. Confiance : élevée (74 %).',
    )
  })

  it('adds no provenance to the other sources', () => {
    const { provenance: _, ...rest } = site
    expect(siteQuality({ ...rest, source: 'mtmd' }, undefined, 8).text).toBe('MTMD. Aucune rue du modèle à moins de 60 m. Date : 2025. Confiance : élevée (79 %).')
  })

  const flat = new Array(24).fill(10)
  const fit: SiteFit = { siteId: site.id, matched: true, distanceM: 1, model: { car: flat, bike: flat, transit: flat, truck: flat }, geh: flat.map(() => 1), gehTruck: null, modelThrough: null, approaches: [] }
  const counted = { car: flat.map((v, h) => (h === 8 ? v : null)) }
  const BRANCHES: [string, SiteFit | undefined, Partial<CountSite>, number, string][] = [
    ['non apparié', undefined, {}, 8, 'Aucune rue du modèle'],
    ['DJMA', fit, { daily: 200 }, 8, 'DJMA 2025 : 200 véh./jour'],
    ['heure sans comptage', fit, { hourly: counted }, 9, 'Pas de comptage à 9 h'],
    ['heure comptée', fit, { hourly: counted }, 8, '8 h : 10 véh. comptés'],
  ]
  const SOURCES: [CountSite['source'], string, string][] = [
    ['montreal', 'Ville de Montréal', 'élevée (78 %)'],
    ['mtmd', 'MTMD', 'élevée (78 %)'],
    ['csv', 'Fichier importé', 'moyenne (54 %)'],
    ['communaute', 'Communauté', 'élevée (74 %)'],
  ]
  it.each([null, 2019])('tire l’année du texte de la date montrée, avec une année %s dans le projet', (year) => {
    const { provenance: _, ...rest } = site
    const dated: CountSite = { ...rest, source: 'csv', date: '2025-05-14', year }
    expect(siteQuality({ ...dated, daily: 200 }, fit, 8).text).toContain('Fichier importé, DJMA 2025 : ')
    expect(siteQuality({ ...dated, hourly: counted }, fit, 8).text).toContain('Fichier importé 2025, 8 h : ')
  })

  describe.each(BRANCHES)('%s', (_name, branchFit, over, hour, proof) => {
    it.each(SOURCES)('dit la source, la date et la confiance d’un comptage %s', (source, label, confidence) => {
      const { provenance, ...rest } = { ...site, ...over, source }
      const dated: CountSite = source === 'communaute' ? { ...rest, provenance } : { ...rest, date: '2025-05-14' }
      const { text } = siteQuality(dated, branchFit, hour)
      expect(text).toContain(proof)
      expect(text.startsWith(label)).toBe(true)
      expect(text.endsWith(` Date : 2025-05-14. Confiance : ${confidence}.`)).toBe(true)
      expect(siteQuality(rest, branchFit, hour).text).toContain(' Date : 2025. Confiance : ')
      expect(siteQuality({ ...rest, year: null }, branchFit, hour).text).toContain('. Date inconnue. Confiance : ')
      // An edited rule changes the level shown.
      expect(siteQuality(dated, branchFit, hour, { ...RULE, high: 1, medium: 1 }).text).toContain('Confiance : faible (')
    })
  })
})

describe('siteQuality (DJMA)', () => {
  it('propriété : aucun DJMA accepté ne met Infinity ni NaN dans le texte', async () => {
    const daily = fc.oneof(fc.constantFrom(Number.MIN_VALUE, 1, Number.MAX_SAFE_INTEGER), fc.double({ min: Number.MIN_VALUE, max: Number.MAX_SAFE_INTEGER, noNaN: true }))
    const car = fc.array(fc.double({ min: 0, max: 1e9, noNaN: true }), { minLength: 24, maxLength: 24 })
    await fc.assert(
      fc.property(daily, car, (d, model) => {
        const { provenance: _, ...rest } = site
        const fit: SiteFit = { siteId: site.id, matched: true, distanceM: 1, model: { car: model, bike: model, transit: model, truck: model }, geh: null, gehTruck: null, modelThrough: null, approaches: [] }
        expect(siteQuality({ ...rest, source: 'mtmd', daily: d }, fit, 8).text).not.toMatch(/Infinity|NaN|∞/)
      }),
      { numRuns: 300 },
    )
  })

  it('omet l’écart en pour cent quand il n’est pas calculable', () => {
    const model = new Array(24).fill(10)
    const fit: SiteFit = { siteId: site.id, matched: true, distanceM: 1, model: { car: model, bike: model, transit: model, truck: model }, geh: null, gehTruck: null, modelThrough: null, approaches: [] }
    expect(siteQuality({ ...site, daily: Number.MIN_VALUE }, fit, 8)).toMatchObject({ color: '#dc3c3d', text: expect.stringContaining('Communauté, DJMA 2025 : 0 véh./jour. Modèle : 240. Source') })
    expect(siteQuality({ ...site, daily: 200 }, fit, 8).text).toContain('Communauté, DJMA 2025 : 200 véh./jour. Modèle : 240 (+20 %). Source')
  })
})

const SPECIAL = ['<', '>', '&', '"', "'"]
// Contributor text with at least one HTML special character somewhere.
const hostile = fc
  .tuple(fc.string({ maxLength: 12 }), fc.constantFrom(...SPECIAL), fc.string({ maxLength: 12 }))
  .map(([a, c, b]) => `${a}${c}${b}`)
const decode = (html: string) => html.replace(/&(lt|gt|quot|#39|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[e] ?? '')

describe('siteTipHtml (échappement)', () => {
  it('lets no raw special character from the provenance reach the popup HTML, and decodes back to the text', async () => {
    await fc.assert(
      fc.property(hostile, hostile, hostile, hostile, hostile, (reference, licence, author, name, date) => {
        const s: CountSite = { ...site, name, provenance: { ...site.provenance!, reference, licence, author, date } }
        const quality = siteQuality(s, undefined, 8)
        const html = siteTipHtml(s, quality)
        const match = /^<strong>(.*)<\/strong><div>(.*)<\/div>$/s.exec(html)
        expect(match).not.toBeNull()
        const [, nameHtml, textHtml] = match!
        for (const part of [nameHtml, textHtml]) {
          expect(part).not.toMatch(/[<>"']/)
          expect(part).not.toMatch(/&(?!(lt|gt|quot|#39|amp);)/)
        }
        expect(decode(nameHtml)).toBe(name)
        expect(decode(textHtml)).toBe(quality.text)
        for (const field of [reference, licence, author, date]) expect(decode(textHtml)).toContain(field)
      }),
      { numRuns: 300 },
    )
  })
})
