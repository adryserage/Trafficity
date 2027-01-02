import * as fc from 'fast-check'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import capabilityFile from '../../src-tauri/capabilities/default.json?raw'
import { decayDefaultNote } from '../engine/commute'
import { POLES } from '../engine/types'
import stylesheet from '../index.css?raw'
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
// Importing the panel loads the store, which starts the simulation worker: a stub is enough, nothing is simulated here.
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { JobStatus, ProjectFiles, Sidebar } = await import('./Sidebar')
const { Assumptions } = await import('./AssumptionsPanel')
const { Sectors } = await import('./Sectors')
const { Timetables } = await import('./Timetables')
const { EMPTY_RUN, useStore } = await import('../state/store')
const { waitMessage } = await import('../engine/osm')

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

  it('ne signale aucune clé manquante ou en double, quels que soient les poids', async () => {
    await fc.assert(
      fc.property(attraction, (weights) => {
        expect(render(weights).keyWarnings).toEqual([])
      }),
      { numRuns: 100 },
    )
  })

  it('affiche un champ par lieu, plus celui du commerce, avec son poids', async () => {
    await fc.assert(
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

  it('montre « Recalculer tous les secteurs » dans la barre du projet dès deux secteurs, désactivé pendant un travail', () => {
    const network = { segments: [], buildings: [], signals: [], stops: [], transitLines: [], crossings: [] }
    const sector = (id: string) => ({ id, name: id, network, edits: [] })
    const recompute = (html: string) => html.match(/<button[^>]*>Recalculer tous les secteurs<\/button>/)?.[0]
    const before = state.sectors
    try {
      Object.assign(state, { sectors: [sector('a')] })
      expect(recompute(renderToStaticMarkup(<ProjectFiles />))).toBeUndefined()
      Object.assign(state, { sectors: [sector('a'), sector('b')] })
      const html = renderToStaticMarkup(<ProjectFiles />)
      expect(recompute(html)).not.toContain('disabled')
      expect(html.indexOf('Recalculer tous les secteurs')).toBeGreaterThan(html.indexOf('Tout réinitialiser'))
      expect(renderToStaticMarkup(<Sectors />)).not.toContain('Recalculer tous les secteurs')
      state.job = { kind: 'busy', label: 'Import', share: null }
      expect(recompute(renderToStaticMarkup(<ProjectFiles />))).toContain('disabled')
    } finally {
      state.sectors = before
    }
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

describe('attente des serveurs OpenStreetMap occupés', () => {
  const initialState = { ...state }
  afterEach(() => {
    Object.assign(state, initialState)
  })

  it('montre l’attente à la place du libellé de l’étape 1, sans erreur', () => {
    Object.assign(state, { job: { kind: 'busy', label: waitMessage(10), share: null } })
    const html = renderToStaticMarkup(<JobStatus />)
    expect(html).toContain('Serveur OpenStreetMap occupé, nouvel essai dans 10 s')
    expect(html).not.toContain('role="alert"')
  })

  it('montre l’attente dans la ligne du contexte du secteur, au lieu d’une erreur', () => {
    const network = { segments: [], buildings: [], signals: [], stops: [], transitLines: [], crossings: [] }
    Object.assign(state, {
      sectors: [{ id: 's0', name: 'S', network, edits: [] }],
      activeId: 's0',
      runs: { s0: { ...EMPTY_RUN, context: 0.4, contextWait: waitMessage(30) } },
    })
    const html = renderToStaticMarkup(<JobStatus />)
    expect(html).toContain('<span>Serveur OpenStreetMap occupé, nouvel essai dans 30 s</span>')
    expect(html).not.toContain('Étape 2 sur 2')
    expect(html).not.toContain('role="alert"')
  })
})

describe('section des horaires d’autobus', () => {
  const initialState = { ...state }
  afterEach(() => {
    Object.assign(state, initialState)
  })

  const timetable = { routeId: 'stm:44', passagesByHour: new Array(24).fill(6), minPerKm: null, stops: [] }
  const lines = [
    { id: 44, ref: '44', name: '44', wayIds: [1], network: 'STM', gtfs: timetable },
    { id: 8, ref: '8', name: '8', wayIds: [2] },
    { id: -1_000_002, ref: '9', name: '9', wayIds: [3], gtfs: { ...timetable, routeId: 'exo-mrclm:9' } },
  ]
  const preload = {
    source: 'Préchargé : STM, fichier du 2026-11-03 ; exo, fichier du 2026-10-27',
    importedAt: '2026-12-07T15:00:00.000Z',
    serviceDate: '2026-08-25, 2026-10-27',
    matched: 1,
    created: 1,
    unmatched: ['12 Saint-Laurent', '30'],
    origin: 'preload',
    agencies: [
      { id: 'stm', name: 'Société de transport de Montréal (STM)', attribution: 'Données ouvertes de la STM, licence CC BY 4.0.', fileDate: '2026-11-03', serviceDate: '2026-08-25', matched: 1, created: 0 },
      { id: 'exo-mrclm', name: 'exo Terrebonne-Mascouche', attribution: '<a href="https://example.org">exo</a>', fileDate: '2026-10-27', serviceDate: '2026-10-27', matched: 0, created: 1 },
    ],
  }
  const render = (gtfs: object | undefined, extra: object = {}) => {
    Object.assign(state, { sectors: [{ id: 's', name: 'Secteur', tile: { x: 0, y: 0 }, network: { transitLines: lines, gtfs }, edits: [], sites: [], ...extra }], groups: [], activeId: 's' })
    return renderToStaticMarkup(<Timetables />)
  }

  it('dit que les horaires sont chargés automatiquement et cite chaque société avec ses dates, puis les lignes, avec le bouton de retrait', () => {
    const html = render(preload)
    expect(html).toContain('Horaires chargés automatiquement le')
    expect(html).toContain('Société de transport de Montréal (STM), fichier du 2026-11-03, journée décrite : 2026-08-25. 1 ligne reliée à OpenStreetMap, 0 créée depuis les arrêts.')
    expect(html).toContain('exo Terrebonne-Mascouche, fichier du 2026-10-27, journée décrite : 2026-10-27. 0 ligne reliée à OpenStreetMap, 1 créée depuis les arrêts.')
    expect(html).toContain('Données ouvertes de la STM, licence CC BY 4.0.')
    // A notice from the server is text, never a link.
    expect(html).toContain('&lt;a href=&quot;https://example.org&quot;&gt;exo&lt;/a&gt;')
    expect(html).not.toContain('href="https://example.org"')
    expect(html).toContain('2 lignes du GTFS sans rue dans ce secteur')
    expect(html).toContain('12 Saint-Laurent, 30')
    expect(html).toContain('<li>44 : 6 passages par heure en pointe (GTFS)</li>')
    expect(html).toContain('<li>8 : fréquence par défaut du modèle</li>')
    expect(html).toContain('>Retirer les horaires préchargés</button>')
    expect(html).not.toContain('Source :')
  })

  it('montre un zip comme avant, sans bouton de retrait, et un retrait sans horaires', () => {
    const html = render({ ...preload, source: 'stm.zip', origin: undefined, agencies: undefined })
    expect(html).toContain('Source : stm.zip, importé le')
    expect(html).toContain('Journée décrite : 2026-08-25, 2026-10-27.')
    expect(html).not.toContain('Retirer les horaires préchargés')
    expect(html).not.toContain('chargés automatiquement')
    expect(render(undefined, { gtfsRemoved: true })).toContain('Horaires préchargés retirés : ils ne reviennent pas seuls.')
    expect(render(undefined)).not.toContain('Horaires préchargés retirés')
  })

  it('la portée opener de l’application de bureau permet chaque lien du panneau, et rien de plus large', () => {
    const links = [...render(undefined).matchAll(/<a\b[^>]*>/g)]
      .filter(([tag]) => tag.includes('target="_blank"'))
      .map(([tag]) => tag.match(/href="([^"]*)"/)![1].replaceAll('&amp;', '&'))
    expect(links).toHaveLength(4)
    const capability = JSON.parse(capabilityFile) as { permissions: (string | { identifier: string; allow: { url: string }[] })[] }
    const scope = capability.permissions.flatMap((p) => (typeof p !== 'string' && p.identifier === 'opener:allow-open-url' ? p.allow.map((a) => a.url) : []))
    // The scope is a list of globs: a special character of an address goes in brackets, to match only itself.
    const exact = links.map((url) => url.replace(/[?*[]/g, '[$&]'))
    expect(scope.toSorted()).toEqual([...exact, 'https://github.com/adryserage/Trafficity/releases/*', 'https://adryserage.github.io/Trafficity/', 'https://adryserage.github.io/Trafficity/guide/', 'https://www.openstreetmap.org/note/new?*'].toSorted())
  })
})

describe('boutons d’import', () => {
  const css = stylesheet.replace(/\/\*.*?\*\//gs, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((s) => s.trim()), body: m[2] }))

  // Without a badge, `space-between` would push the label away from its icon.
  it('ne pose aucun justify-content sur les boutons de .source-list', () => {
    const spread = rules.filter((r) => r.selectors.some((s) => /\.source-list\b.*\bbutton\b/.test(s)) && r.body.includes('justify-content'))
    expect(spread).toEqual([])
  })

  it('garde la pastille de compte à droite', () => {
    expect(rules.find((r) => r.selectors.includes('.count'))?.body).toContain('margin-left: auto')
  })
})

describe('action principale du panneau', () => {
  const before = { ...state }
  afterEach(() => {
    Object.assign(state, before)
  })
  const network = { bbox: [-73.6, 45.5, -73.58, 45.51], segments: [], nodes: [], nodeRefs: [], buildings: [], signals: [], stops: [], transitLines: [], crossings: [], parkingLots: [] }
  const sector = { id: '1:2', name: 'S', tile: { x: 1, y: 2 }, network, sites: [] }
  const close = { kind: 'close', segId: 0 }
  const quebec = { x: -5739, y: 5067 }
  const elsewhere = { x: 0, y: 0 }
  const primaries = () => [...renderToStaticMarkup(<Sidebar />).matchAll(/<button class="primary"[^>]*>([^<]*)</g)].map((m) => m[1])

  it.each([
    ['rien', [], null, 'select', []],
    ['case choisie', [], quebec, 'select', ['Importer ce secteur']],
    ['case hors du Québec', [], elsewhere, 'select', []],
    ['secteur importé', [{ ...sector, edits: [] }], null, 'select', ['Ajouter une rue']],
    ['case choisie à côté d’un secteur', [{ ...sector, edits: [close] }], quebec, 'select', ['Importer ce secteur']],
    ['secteur modifié', [{ ...sector, edits: [close] }], null, 'select', ['Rapport']],
    ['rue en cours de tracé', [{ ...sector, edits: [] }], null, 'addRoad', []],
  ] as const)('%s', (_, sectors, pickedTile, tool, expected) => {
    Object.assign(state, { sectors, activeId: sectors.length ? sector.id : null, pickedTile, tool })
    expect(primaries()).toEqual(expected)
  })
})

describe('avis du projet enregistré illisible', () => {
  const initialState = { ...state }
  afterEach(() => {
    Object.assign(state, initialState)
  })

  it('propose d’enregistrer une copie ou de fermer, aussi pendant un travail', () => {
    for (const job of [{ kind: 'idle' }, { kind: 'busy', label: 'Import', share: null }]) {
      Object.assign(state, { unreadable: true, job })
      const html = renderToStaticMarkup(<JobStatus />)
      expect(html).toMatch(/<div class="status error" role="alert"><span>Le projet enregistré dans ce navigateur n’a pas pu être lu\.<\/span>/)
      expect(html).toContain('>Enregistrer une copie</button>')
      expect(html).toContain('>Fermer</button>')
    }
  })

  it('n’apparaît pas quand le projet enregistré a été lu', () => {
    expect(renderToStaticMarkup(<JobStatus />)).not.toContain('Enregistrer une copie')
  })
})

describe('avis de l’animation indisponible', () => {
  const initialState = { ...state }
  afterEach(() => {
    Object.assign(state, initialState)
  })

  it('apparaît seulement quand les trajets des véhicules sont illisibles', () => {
    const alert = /<div class="status error" role="alert">L’animation des véhicules n’est pas disponible pour ce résultat\. Les autres résultats restent affichés\. Rechargez la page pour retrouver l’animation\.<\/div>/
    Object.assign(state, { animationFailed: true })
    expect(renderToStaticMarkup(<JobStatus />)).toMatch(alert)
    Object.assign(state, { animationFailed: false })
    expect(renderToStaticMarkup(<JobStatus />)).not.toMatch(alert)
  })
})
