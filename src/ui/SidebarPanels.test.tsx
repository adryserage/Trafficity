import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HourStats } from '../engine/types'
import stylesheet from '../index.css?raw'
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
// Importing the panel loads the store, which starts the simulation worker: a stub is enough, nothing is simulated here.
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { Sidebar } = await import('./Sidebar')
const { EMPTY_RUN, useStore } = await import('../state/store')

// A server render reads the store's initial state (zustand's getServerSnapshot).
const state = useStore.getInitialState()
const initialState = { ...state }
afterEach(() => {
  Object.assign(state, initialState)
})

type TabId = typeof state.tab
const IDS: TabId[] = ['secteur', 'scenario', 'resultats', 'donnees']

const timetable = { routeId: 'stm:44', passagesByHour: new Array(24).fill(6), minPerKm: null, stops: [] }
const network = {
  bbox: [-73.58, 45.51, -73.57, 45.52],
  nodes: [],
  segments: [],
  buildings: [],
  signals: [],
  stops: [],
  transitLines: [{ id: 44, ref: '44', name: '44', wayIds: [], gtfs: timetable }, { id: 8, ref: '8', name: '8', wayIds: [] }],
  crossings: [],
  parkingLots: [{ id: 1, center: [-73.57, 45.51], kind: 'surface', access: '', capacity: 10, capacityEstimated: false }],
}
const mode = { trips: 10, avgMinutes: 5, vehKm: 20 }
const hour = { modes: { car: mode, bike: mode, transit: mode, truck: mode }, carDelayHours: 1, congestedSlots: 0, unservedTrips: 0, residentTrips: { car: 1, bike: 1, transit: 1 } } as unknown as HourStats
const day = { hours: new Array(24).fill(hour), fits: [{ geh: [1, 9], gehTruck: [2] }] }

/** A computed sector with one change, a picked square, counts and car parks: every block has something to show. */
const full = (tab: TabId = 'secteur') => {
  Object.assign(state, {
    tab,
    sectors: [
      {
        id: 's',
        name: 'Rosemont',
        tile: { x: 0, y: 0 },
        network,
        edits: [{ kind: 'removeBuilding', ref: 1 }],
        sites: [{ id: 'c', source: 'csv', name: 'Rachel', lon: 0, lat: 0, target: 'node', hourly: {}, daily: null, year: 2025 }],
      },
    ],
    activeId: 's',
    pickedTile: { x: 302, y: 366 },
    runs: { s: { ...EMPTY_RUN, base: day, scenario: day } },
  })
  return renderToStaticMarkup(<Sidebar />)
}
/** The markup of each panel, and that of the top. */
const split = (html: string) => {
  const [top, ...panels] = html.split('<div class="sidebar-panel"')
  return { top, panels: Object.fromEntries(panels.map((p) => [p.match(/id="panel-(\w+)"/)![1], p])) as Record<TabId, string> }
}
const count = (html: string, text: string) => html.split(text).length - 1
/** The markup inside a block closed at the start, from its title. */
const folded = (html: string, title: string) => html.match(new RegExp(`<details><summary>${title}</summary>(.*?)</details>`, 's'))?.[1]

/** Everything the single column held: buttons, file fields and sections, by the tab that holds them now. */
const INVENTORY: Record<'top' | TabId, string[]> = {
  top: ['Ouvrir un projet</button>', 'Enregistrer sous…</button>', 'À propos</button>', 'Tout réinitialiser</button>'],
  secteur: ['id="sectors-title"', 'Importer ce secteur</button>', '>Annuler</button>', '<span class="sector-name">Rosemont</span>', 'aria-label="Retirer le secteur Rosemont"'],
  scenario: [
    'id="changes-title"',
    'Ajouter une rue</button>',
    'Ajouter un feu</button>',
    'Ajouter un arrêt</button>',
    'aria-label="Annuler ce changement"',
    'Revenir au réseau actuel</button>',
  ],
  resultats: ['id="report-title"', 'Rapport</button>', 'id="stats-title"', 'scénario comparé au réseau actuel', '<dt>Camions et camions-km</dt>'],
  donnees: [
    'id="data-title"',
    'Ville de Montréal, intersections',
    'Ministère des Transports, DJMA',
    'Communauté, comptages vérifiés',
    ' Fichier CSV ',
    'Importer des plans de feux (CSV)</button>',
    '<summary>Date, source et confiance des comptages</summary>',
    'des comptages horaires ont un GEH sous 5 (1 sur 2)',
    'Camions (codes 15 et 16 comptés à part)',
    'Données ouvertes CC-BY 4.0.',
    'id="gtfs-title"',
    'Fichier GTFS (.zip)',
    'https://www.stm.info/a-propos/documents-donnees/donnees-ouvertes',
    'id="od-title"',
    'Importer une matrice (JSON)</button>',
    '<summary>Stationnement hors rue</summary>',
    '<summary>Hypothèses du modèle</summary>',
    'Caler les préférences vélo et autobus sur l’enquête</button>',
    'Distance des déplacements de travail',
    'Rétablir toutes les hypothèses</button>',
    '<summary>Conduite des véhicules animés</summary>',
    'Accélérer et freiner selon le modèle IDM',
  ],
}

describe('onglets du panneau de gauche', () => {
  it('montre quatre onglets, dans l’ordre du travail, reliés à leur panneau', () => {
    const html = full()
    const tabs = [...html.matchAll(/<button id="tab-(\w+)" role="tab" aria-selected="(\w+)" aria-controls="panel-(\w+)" tabindex="(-?\d)">(.*?)<\/button>/g)].map((m) => m.slice(1))
    expect(tabs).toEqual([
      ['secteur', 'true', 'secteur', '0', 'Secteur'],
      ['scenario', 'false', 'scenario', '-1', 'Scénario'],
      ['resultats', 'false', 'resultats', '-1', 'Résultats'],
      ['donnees', 'false', 'donnees', '-1', 'Données'],
    ])
    expect(count(html, 'role="tablist"')).toBe(1)
    for (const id of IDS) expect(html).toContain(`id="panel-${id}" role="tabpanel" aria-labelledby="tab-${id}"`)
  })

  it.each(IDS)('ne montre que le panneau %s quand son onglet est ouvert', (tab) => {
    const { panels } = split(full(tab))
    expect(Object.keys(panels)).toEqual(IDS)
    for (const id of IDS) expect(/^[^>]* hidden=""/.test(panels[id]), id).toBe(id !== tab)
  })

  it('aucune règle de style n’affiche un panneau caché', () => {
    const rules = [...stylesheet.replace(/\/\*.*?\*\//gs, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].includes('.sidebar-panel'))
    expect(rules.length).toBeGreaterThan(0)
    for (const [, selector, body] of rules) expect(body, selector).not.toMatch(/(^|[\s;])display\s*:/)
  })

  it('garde chaque fonction de l’ancienne colonne, une seule fois, dans son onglet', () => {
    const html = full()
    const { top, panels } = split(html)
    for (const [place, texts] of Object.entries(INVENTORY)) {
      for (const text of texts) {
        expect(count(html, text), text).toBe(1)
        expect(place === 'top' ? top : panels[place as TabId], text).toContain(text)
      }
    }
    // The four imports from a file: counts, signal plans, timetables, matrix.
    expect(count(html, '<input type="file"')).toBe(4)
    expect(count(panels.donnees, '<input type="file"')).toBe(4)
    // Nothing else than the blocks listed here.
    const blocks = (id: TabId) => count(panels[id], '<section class="panel-section"') + count(panels[id], '<details class="panel-section"')
    expect(IDS.map(blocks)).toEqual([1, 1, 2, 6])
    expect(html).not.toContain('Importez d’abord un secteur')
  })

  it('met le rapport avant les chiffres, que la comparaison allonge', () => {
    const { resultats } = split(full()).panels
    expect(resultats.indexOf('id="report-title"')).toBeLessThan(resultats.indexOf('id="stats-title"'))
  })

  it('sans secteur, dit quoi faire et laisse les hypothèses et la conduite des véhicules', () => {
    const { panels } = split(renderToStaticMarkup(<Sidebar />))
    const message = 'Importez d’abord un secteur dans l’onglet Secteur.'
    expect(IDS.filter((id) => panels[id].includes(message))).toEqual(['scenario', 'resultats', 'donnees'])
    expect(panels.donnees.indexOf(message)).toBeLessThan(panels.donnees.indexOf('Hypothèses du modèle'))
    expect(panels.donnees).toContain('<summary>Conduite des véhicules animés</summary>')
  })

  it('plie au départ les formats, près de leur bouton, et la liste des lignes d’autobus', () => {
    const { donnees } = split(full('donnees')).panels
    const near = (button: string, title: string) => expect(donnees).toMatch(new RegExp(`${button}((?!<button|<section).)*<details><summary>${title}</summary>`, 's'))
    near(' Fichier CSV ', 'Format du fichier CSV de comptages')
    expect(folded(donnees, 'Format du fichier CSV de comptages')).toContain('lat, lon, heure, vehicules')
    near('Importer des plans de feux', 'Format des plans de feux')
    expect(folded(donnees, 'Format des plans de feux')).toContain('vert_principal_pct (20 à 80)')
    near('Importer une matrice', 'Format de la matrice')
    expect(folded(donnees, 'Format de la matrice')).toContain('format trafficity-od, 20 Mo au plus')
    expect(folded(donnees, 'Comment la matrice entre dans le calcul')).toContain('la matrice remplace le modèle heure par heure')
    expect(folded(donnees, '2 lignes d’autobus dans ce secteur')).toContain('<li>44 : 6 passages par heure en pointe (GTFS)</li><li>8 : fréquence par défaut du modèle</li>')
    for (const text of ['lat, lon, heure, vehicules', 'vert_principal_pct', 'format trafficity-od', '<li>44 : ']) expect(count(donnees, text), text).toBe(1)
    expect(donnees).not.toContain(' open=""')
  })
})
