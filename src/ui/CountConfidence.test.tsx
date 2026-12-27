import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONFIDENCE_FORMULA, CONFIDENCE_LABELS } from '../engine/countConfidence'
import { decimalComma } from '../engine/decimal'
import { DEFAULT_DEMAND } from '../engine/demand'
import type { CountConfidenceParams as Rule, CountSite } from '../engine/types'
import type { Sector } from '../state/store'
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { Assumptions } = await import('./AssumptionsPanel')
const { RealData } = await import('./RealData')
const { confidenceValue, withConfidenceValue } = await import('./assumptions')
const { useStore } = await import('../state/store')

// A server render reads the store's initial state (zustand's getServerSnapshot).
const state = useStore.getInitialState()
const { params, sectors, activeId } = state
afterEach(() => {
  Object.assign(state, { params, sectors, activeId })
  vi.useRealTimers()
})

const RULE = DEFAULT_DEMAND.countConfidence
const PATHS = Object.keys(CONFIDENCE_LABELS)
const site = (over: Partial<CountSite>): CountSite => ({ id: over.name!, source: 'csv', name: '', lon: 0, lat: 0, target: 'node', hourly: {}, daily: null, year: null, ...over })
const SITES = [
  site({ name: 'Rachel', source: 'montreal', year: 2025, date: '2025-05-14' }),
  site({ name: 'Route 344', source: 'mtmd', year: 2019 }),
  site({ name: 'Mon <point>' }),
  site({ name: 'Saint-Denis', source: 'communaute', year: 2025, provenance: { reference: 'r', licence: 'l', date: '2025-06-01', method: 'tube', author: 'a' } }),
]
const list = (sites: CountSite[], rule: Rule = RULE) => {
  vi.useFakeTimers({ now: new Date('2026-05-14T00:00:00Z') })
  Object.assign(state, { params: { ...params, countConfidence: rule }, sectors: [{ id: 'a', name: 'a', edits: [], sites } as unknown as Sector], activeId: 'a' })
  return [...renderToStaticMarkup(<RealData />).matchAll(/<li><strong>(.*?)<\/strong><span>(.*?)<\/span><\/li>/g)].map((m) => [m[1], m[2]])
}

describe('liste du panneau « Comptages réels »', () => {
  it('montre chaque site avec sa source, sa date, sa méthode et sa confiance', () => {
    expect(list(SITES)).toEqual([
      ['Rachel', 'Ville de Montréal, 2025-05-14. Méthode : inconnue. Confiance : élevée (78 %).'],
      ['Route 344', 'MTMD, 2019. Méthode : inconnue. Confiance : faible (34 %).'],
      ['Mon &lt;point&gt;', 'Fichier importé, date inconnue. Méthode : inconnue. Confiance : faible (31 %).'],
      ['Saint-Denis', 'Communauté, 2025-06-01. Méthode : tube pneumatique. Confiance : élevée (74 %).'],
    ])
  })

  it('n’en laisse aucun de côté dans un grand fichier, et disparaît sans comptage', () => {
    expect(list(Array.from({ length: 500 }, (_, i) => site({ name: `P${i}` })))).toHaveLength(500)
    list([])
    expect(renderToStaticMarkup(<RealData />)).not.toContain('Date, source et confiance')
  })

  it('suit la règle modifiée', () => {
    expect(list(SITES.slice(0, 1), withConfidenceValue(RULE, 'halfLifeYears', 1))[0][1]).toContain('Confiance : moyenne (45 %).')
  })
})

describe('règle de confiance dans les hypothèses', () => {
  const panel = (rule: Rule) => {
    state.params = { ...params, countConfidence: rule }
    return renderToStaticMarkup(<Assumptions />).match(/<legend>Confiance des comptages<\/legend>(.*?)<\/fieldset>/s)![1]
  }
  const fields = (html: string) =>
    [...html.matchAll(/<label class="field">(.*?)<input[^>]* value="([^"]*)"\/><span class="note">Par défaut : ([\d,]+) (<button.*?>Rétablir<\/button>)?/g)].map((m) => [m[1], m[2], m[3], Boolean(m[4])])

  it('montre la formule et chaque valeur avec son défaut', () => {
    const html = panel(RULE)
    expect(html).toContain(CONFIDENCE_FORMULA)
    expect(html).toContain('sans source publiée')
    expect(fields(html)).toEqual(PATHS.map((p) => [CONFIDENCE_LABELS[p], String(confidenceValue(RULE, p)), decimalComma(confidenceValue(RULE, p)), false]))
  })

  it.each(PATHS)('modifie %s seul, le montre, puis le rétablit', (path) => {
    const before = structuredClone(RULE)
    const changed = withConfidenceValue(RULE, path, 0.33)
    expect(RULE).toEqual(before)
    expect(PATHS.filter((p) => confidenceValue(changed, p) !== confidenceValue(RULE, p))).toEqual([path])
    expect(fields(panel(changed)).filter((f) => f[3])).toEqual([[CONFIDENCE_LABELS[path], '0.33', decimalComma(confidenceValue(RULE, path)), true]])
    expect(withConfidenceValue(changed, path, confidenceValue(RULE, path))).toEqual(RULE)
  })

  it('garde chaque valeur dans ses bornes', () => {
    expect([-1, 0, 1000].map((v) => withConfidenceValue(RULE, 'halfLifeYears', v).halfLifeYears)).toEqual([0.1, 0.1, 100])
    for (const path of PATHS.filter((p) => p !== 'halfLifeYears')) expect([-1, 2].map((v) => confidenceValue(withConfidenceValue(RULE, path, v), path))).toEqual([0, 1])
  })
})
