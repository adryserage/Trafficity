import fc from 'fast-check'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decayDefaultNote } from '../engine/commute'
import { POLES } from '../engine/types'
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
// Importing the panel loads the store, which starts the simulation worker: a stub is enough, nothing is simulated here.
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { Assumptions, ProjectFiles, Sectors } = await import('./Sidebar')
const { useStore } = await import('../state/store')

const ATTRACTION_KEYS = ['point', ...POLES.map((p) => p.kind)] as const
const weight = fc.double({ min: 0, max: 1e4, noNaN: true })
const attraction = fc.record(Object.fromEntries(ATTRACTION_KEYS.map((k) => [k, weight])) as Record<(typeof ATTRACTION_KEYS)[number], fc.Arbitrary<number>>)

// A server render reads the store's initial state (zustand's getServerSnapshot), so the weights go there.
const state = useStore.getInitialState()
const initial = state.params
afterEach(() => {
  state.params = initial
})

/** Renders the panel with the generated weights and returns its markup and the key warnings React printed. */
const render = (weights: Record<string, number>) => {
  state.params = { ...initial, attraction: { ...initial.attraction, ...weights } }
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const html = renderToStaticMarkup(<Assumptions />)
  const keyWarnings = error.mock.calls.filter((args) => args.some((a) => typeof a === 'string' && a.includes('unique "key"')))
  error.mockRestore()
  return { html, keyWarnings }
}

const attractionBlock = (html: string) => html.match(/<legend>Attraction d’un lieu \(poids relatif\)<\/legend>(.*?)<\/fieldset>/s)?.[1] ?? ''
const inputValues = (html: string) => [...html.matchAll(/<input type="number"[^>]* value="([^"]*)"/g)].map((m) => m[1])

describe('panneau des hypothèses', () => {
  it('montre la même source de la décroissance que le rapport', () => {
    expect(render({}).html).toContain(`Plus haut, les déplacements restent plus courts. ${decayDefaultNote()}.`)
  })

  it('ne signale aucune clé manquante ou en double, quels que soient les poids', () => {
    fc.assert(
      fc.property(attraction, (weights) => {
        expect(render(weights).keyWarnings).toEqual([])
      }),
      { numRuns: 100 },
    )
  })

  it('affiche un champ par lieu, plus celui du commerce, avec son poids', () => {
    fc.assert(
      fc.property(attraction, (weights) => {
        const values = inputValues(attractionBlock(render(weights).html))
        expect(values).toEqual(ATTRACTION_KEYS.map((k) => String(weights[k])))
      }),
      { numRuns: 100 },
    )
  })
})

describe('barre du projet', () => {
  const resetButton = (html: string) => html.match(/<button[^>]*>Tout réinitialiser<\/button>/)?.[0]
  const idle = state.job
  afterEach(() => {
    state.job = idle
    vi.unstubAllEnvs()
  })

  it.each(['1', '0'])('montre « Tout réinitialiser » après « À propos » avec VITE_DEMO=%s', (demo) => {
    vi.stubEnv('VITE_DEMO', demo)
    const html = renderToStaticMarkup(<ProjectFiles />)
    expect(resetButton(html)).toBeDefined()
    expect(html.indexOf('Tout réinitialiser')).toBeGreaterThan(html.indexOf('À propos'))
    expect(resetButton(html)).not.toContain('disabled')
  })

  it('désactive « Tout réinitialiser » pendant un travail en cours', () => {
    state.job = { kind: 'busy', label: 'Import', share: null }
    expect(resetButton(renderToStaticMarkup(<ProjectFiles />))).toContain('disabled')
  })
})

describe('liste des groupes', () => {
  const initialState = { ...state }
  afterEach(() => {
    Object.assign(state, initialState)
    vi.unstubAllEnvs()
  })

  const network = { segments: [], buildings: [], signals: [], stops: [], transitLines: [], crossings: [] }
  const sectors = ['Érablière', 'Autoroute 640'].map((name, i) => ({ id: `s${i}`, name, network, edits: [] }))
  const group = { id: 'g', name: 'Groupe de 2 secteurs', members: ['s0', 's1'], network, edits: [], notices: ['Secteur Érablière : ses horaires GTFS ne suivent pas dans le groupe, importez-les pour le groupe.'] }
  const render = (activeId: string) => {
    Object.assign(state, { sectors, groups: [group], activeId })
    return renderToStaticMarkup(<Sectors />)
  }

  it('liste le groupe actif avec ses secteurs, de quoi le rendre actif et le défaire, et ses avis', () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    const html = render('g')
    expect(html).toContain('Groupes</h3>')
    expect(html).toMatch(/<button class="sector" aria-current="true"><span class="sector-name">Groupe de 2 secteurs<\/span><span class="muted">Érablière · Autoroute 640<\/span>/)
    expect(html).toContain('aria-label="Défaire le groupe Groupe de 2 secteurs"')
    expect(html).toContain('ses horaires GTFS ne suivent pas dans le groupe')
  })

  it('garde le groupe inactif dans la liste, sans ses avis', () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    const html = render('s0')
    expect(html).toContain('<button class="sector" aria-current="false"><span class="sector-name">Groupe de 2 secteurs')
    expect(html).not.toContain('GTFS')
  })

  it('réglage à 0 : ne montre aucun groupe', () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '0')
    expect(render('s0')).not.toContain('Groupe')
  })
})
