import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { CountSite } from '../engine/types'
import { siteQuality, siteTipHtml } from './siteQuality'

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
      'Communauté. Aucune rue du modèle à moins de 60 m. Source : https://example.org/comptage.pdf (CC-BY 4.0), tube pneumatique du 2025-05-14, proposé par contributrice.',
    )
  })

  it('adds nothing to the other sources', () => {
    const { provenance: _, ...rest } = site
    expect(siteQuality({ ...rest, source: 'mtmd' }, undefined, 8).text).toBe('MTMD. Aucune rue du modèle à moins de 60 m.')
  })
})

const SPECIAL = ['<', '>', '&', '"', "'"]
// Contributor text with at least one HTML special character somewhere.
const hostile = fc
  .tuple(fc.string({ maxLength: 12 }), fc.constantFrom(...SPECIAL), fc.string({ maxLength: 12 }))
  .map(([a, c, b]) => `${a}${c}${b}`)
const decode = (html: string) => html.replace(/&(lt|gt|quot|#39|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[e] ?? '')

describe('siteTipHtml (échappement)', () => {
  it('lets no raw special character from the provenance reach the popup HTML, and decodes back to the text', () => {
    fc.assert(
      fc.property(hostile, hostile, hostile, hostile, (reference, licence, author, name) => {
        const s: CountSite = { ...site, name, provenance: { ...site.provenance!, reference, licence, author } }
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
        for (const field of [reference, licence, author]) expect(decode(textHtml)).toContain(field)
      }),
      { numRuns: 300 },
    )
  })
})
