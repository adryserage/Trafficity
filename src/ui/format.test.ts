import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { escapeHtml, showCell } from './format'

describe('escapeHtml', () => {
  it('neutralise le HTML et les guillemets', () => {
    const out = escapeHtml(`<img src=x onerror="alert('1')">`)
    expect(out).not.toMatch(/[<>"']/)
    expect(out).toBe('&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;')
  })
  it('échappe l’esperluette une seule fois', () => {
    expect(escapeHtml('a & b &amp; c')).toBe('a &amp; b &amp;amp; c')
  })
  it('garde un nom normal lisible', () => {
    expect(escapeHtml('Rue de l’Église')).toBe('Rue de l’Église')
  })
})

describe('showCell', () => {
  const finite = fc.double({ noNaN: true, noDefaultInfinity: true })

  it('écrit un nombre d’une colonne texte avec la virgule décimale', async () => {
    await fc.assert(fc.property(finite, (n) => !/\d\.\d/.test(showCell(n, 'text'))))
    expect(showCell(0.05, 'text')).toBe('0,05')
  })

  it('garde chaque décimale : la valeur affichée relue redonne le nombre (−0 s’affiche 0)', async () => {
    await fc.assert(
      fc.property(finite, (n) => {
        const back = Number(showCell(n, 'text').replace(/\s/g, '').replace(',', '.'))
        expect(back === n).toBe(true)
      }),
    )
  })

  it('laisse les textes tels quels et vide les cellules sans valeur', () => {
    expect(showCell('ODbL 1.0', 'text')).toBe('ODbL 1.0')
    expect(showCell(null, 'text')).toBe('')
    expect(showCell(NaN, 'dec1')).toBe('')
  })
})
