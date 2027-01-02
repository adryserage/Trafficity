import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HourStats } from '../engine/types'
import stylesheet from '../index.css?raw'
const browserWindow: Record<string, unknown> = { matchMedia: () => ({ matches: true }) }
vi.stubGlobal('window', browserWindow)
// A server render has no click. The local states a click would set are given here, in the order of the calls to `useState`.
const local = vi.hoisted(() => ({ values: [] as unknown[] }))
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  return { ...react, useState: (initial: unknown) => (local.values.length ? [local.values.shift(), () => {}] : react.useState(initial)) }
})
// Importing the panel loads the store, which starts the simulation worker: a stub is enough, nothing is simulated here.
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { Sidebar } = await import('./Sidebar')
const { EMPTY_RUN, useStore } = await import('../state/store')

// A server render reads the store's initial state (zustand's getServerSnapshot).
const state = useStore.getInitialState()
const initialState = { ...state }
afterEach(() => {
  Object.assign(state, initialState)
  vi.unstubAllEnvs()
  delete browserWindow.__TAURI_INTERNALS__
  local.values = []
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

const sector = {
  id: 's',
  name: 'Rosemont',
  tile: { x: 0, y: 0 },
  network,
  edits: [{ kind: 'removeBuilding', ref: 1 }],
  sites: [{ id: 'c', source: 'csv', name: 'Rachel', lon: 0, lat: 0, target: 'node', hourly: {}, daily: null, year: 2025 }],
}
const run = { ...EMPTY_RUN, base: day, scenario: day }

/** A computed sector with one change, a picked square, counts and car parks: every block has something to show. `over` replaces parts of that state. */
const full = (tab: TabId = 'secteur', over: object = {}) => {
  Object.assign(state, initialState, { tab, sectors: [sector], activeId: 's', pickedTile: { x: 302, y: 366 }, runs: { s: run }, ...over })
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

const occurrences = (html: string, re: RegExp) => [...html.matchAll(re)]
/** Every title (`#`), button and link of the markup in order, then its file fields, its boxes, and the number of its number, text and list fields. */
const controls = (html: string) => {
  const text = (inner: string) => inner.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
  const named = occurrences(html, /<(button|h2|h3|summary|a)\b([^>]*)>(.*?)<\/\1>/gs).map(([, tag, attributes, inner]) => {
    const label = attributes.match(/aria-label="([^"]*)"/)?.[1] ?? inner.match(/class="sector-name">([^<]*)/)?.[1] ?? text(inner)
    return tag === 'button' ? label : tag === 'a' ? `lien ${label}` : `# ${label}`
  })
  const files = occurrences(html, /<input type="file" accept="([^",]*)/g).map((m) => `fichier ${m[1]}`)
  const boxes = occurrences(html, /<input type="checkbox"[^>]*>([^<]*)/g).map((m) => `case ${text(m[1])}`)
  return [...named, ...files, ...boxes, `champs ${count(html, '<input type="number"')} ${count(html, '<input type="text"')} ${count(html, '<select')}`]
}
const NO_FIELD = 'champs 0 0 0'

/** The buttons of the two blocks of settings, shown with or without a sector. */
const SETTINGS = [
  'Valeurs de la source',
  ...new Array<string>(4).fill('Retirer'),
  'Ajouter une ligne',
  'Rétablir toutes les hypothèses',
  '# Conduite des véhicules animés',
  'Valeurs de la source',
]
const BOXES = [
  'case Recaler la demande sur les comptages importés',
  'case Charger les 8 cases voisines et lire leurs comptages',
  'case Appliquer la largeur des voies, le stationnement sur rue et un créneau par mouvement aux arrêts',
  'case Accélérer et freiner selon le modèle IDM',
]
/** Everything the single column held for the sector of `full`, by the place that holds it now. The titles of the folded formats are new. */
const INVENTORY: Record<'top' | TabId, string[]> = {
  top: ['Ouvrir un projet', 'Enregistrer sous…', 'À propos', 'Tout réinitialiser', NO_FIELD],
  secteur: ['# Secteurs', 'Importer ce secteur', 'Annuler', 'Rosemont', 'Retirer le secteur Rosemont', '# Rues et intersections', NO_FIELD],
  scenario: ['# Scénario', 'Ajouter une rue', 'Ajouter un feu', 'Ajouter un arrêt', 'Annuler ce changement', 'Revenir au réseau actuel', NO_FIELD],
  resultats: ['# Rapport', 'Rapport', '# À 8 h scénario comparé au réseau actuel', NO_FIELD],
  donnees: [
    '# Comptages réels',
    'Ville de Montréal, intersections',
    'Ministère des Transports, DJMA',
    'Communauté, comptages vérifiés',
    'Fichier CSV 1',
    '# Format du fichier CSV de comptages',
    '# Date, source et confiance des comptages',
    'Importer des plans de feux (CSV)',
    '# Format des plans de feux',
    '# Horaires d’autobus (GTFS)',
    'Fichier GTFS (.zip)',
    'lien STM',
    'lien RTC',
    'lien exo et RTL',
    'lien STL',
    '# 2 lignes d’autobus dans ce secteur',
    '# Matrice Origine-Destination',
    'Importer une matrice (JSON)',
    '# Format de la matrice',
    '# Comment la matrice entre dans le calcul',
    '# Stationnement hors rue',
    '# Hypothèses du modèle',
    'Caler les préférences vélo et autobus sur l’enquête',
    ...SETTINGS,
    'fichier .csv',
    'fichier .csv',
    'fichier .zip',
    'fichier .json',
    ...BOXES,
    'champs 258 4 4',
  ],
}
/** The inventory with some lines replaced, each by the lines given. */
const swap = (list: string[], changes: Record<string, string[]>) => {
  for (const line of Object.keys(changes)) expect(list).toContain(line)
  return list.flatMap((line) => changes[line] ?? [line])
}

const second = { ...sector, id: 's2', name: 'Ahuntsic' }
const od = { source: 'EOD', year: 2023, importedAt: '2026-12-07T15:00:00.000Z', zones: [], rows: [] }
const gtfs = { source: 'Préchargé', importedAt: '2026-12-07T15:00:00.000Z', serviceDate: '2026-08-25', matched: 1, created: 0, unmatched: ['12'], origin: 'preload' }
const { params } = initialState
const newer = { kind: 'newer', version: '0.3.0', url: 'https://github.com/adryserage/Trafficity/releases/tag/v0.3.0' }
/** The local states of the project bar and of the About section, in order: section open, version, update, browser that did not open. */
const about = (update: unknown = null, openFailed = false) => [true, '0.2.0', update, openFailed]
const ABOUT_OPEN = { 'Tout réinitialiser': ['Tout réinitialiser', '# À propos', 'Fermer', 'lien Voir la présentation de Trafficity', 'lien Lire le guide'] }
/**
 * States that show other controls: what they put in the store, then the lines of the inventory they change.
 * Last, for the two things the store does not hold: `desktop` marks the window as the desktop app, `local` gives the local states.
 */
const STATES: [string, object, Partial<Record<'top' | TabId, Record<string, string[]>>>, { desktop?: boolean; local?: unknown[] }?][] = [
  ['secteur complet', {}, {}],
  ['rue en cours', { tool: 'addRoad' }, { scenario: { 'Ajouter une rue': ['Annuler la rue'] } }],
  ['feu en cours', { tool: 'addSignal' }, { scenario: { 'Ajouter un feu': ['Annuler le feu'] } }],
  ['arrêt en cours', { tool: 'addStop' }, { scenario: { 'Ajouter un arrêt': ['Annuler l’arrêt'] } }],
  ['tracé en cours', { tool: 'reshape' }, { scenario: { 'Ajouter un arrêt': ['Ajouter un arrêt', 'Annuler'] } }],
  ['intersection déplacée', { tool: 'moveNode' }, {}],
  ['sans changement', { sectors: [{ ...sector, edits: [] }] }, { scenario: { 'Annuler ce changement': [], 'Revenir au réseau actuel': [] } }],
  [
    'matrice chargée',
    { sectors: [{ ...sector, od }] },
    { donnees: { 'Importer une matrice (JSON)': ['Remplacer la matrice (JSON)'], '# Comment la matrice entre dans le calcul': ['# Comment la matrice entre dans le calcul', 'Retirer la matrice'] } },
  ],
  [
    'horaires préchargés',
    { sectors: [{ ...sector, network: { ...network, gtfs } }] },
    { donnees: { 'Fichier GTFS (.zip)': ['Fichier GTFS (.zip) 1'], 'lien STL': ['lien STL', 'Retirer les horaires préchargés', '# 1 ligne du GTFS sans rue dans ce secteur'] } },
  ],
  [
    'hypothèse modifiée',
    { params: { ...params, truckPce: params.truckPce + 1 } },
    { donnees: { 'Caler les préférences vélo et autobus sur l’enquête': ['Caler les préférences vélo et autobus sur l’enquête', 'Rétablir'] } },
  ],
  [
    'deux secteurs et leur groupe',
    { sectors: [sector, second], groups: [{ ...sector, id: 'g', name: 'Groupe', members: ['s', 's2'], notices: [] }] },
    {
      top: { 'Tout réinitialiser': ['Tout réinitialiser', 'Recalculer tous les secteurs'] },
      secteur: { 'Retirer le secteur Rosemont': ['Retirer le secteur Rosemont', 'Ahuntsic', 'Retirer le secteur Ahuntsic', '# Groupes', 'Groupe', 'Défaire le groupe Groupe'] },
    },
  ],
  [
    'travail et immeubles en échec',
    { job: { kind: 'failed', message: 'Échec' }, sectors: [{ ...sector, contextFailed: true }] },
    { top: { 'Tout réinitialiser': ['Tout réinitialiser', 'Fermer', 'Réessayer'] } },
  ],
  ['version de bureau', {}, { top: { 'Enregistrer sous…': ['Enregistrer sous…', 'Rechercher une mise à jour'] } }, { desktop: true }],
  ['À propos ouvert', {}, { top: ABOUT_OPEN }, { local: about() }],
  [
    'À propos ouvert, version plus récente publiée',
    {},
    { top: { 'Enregistrer sous…': ['Enregistrer sous…', 'Rechercher une mise à jour'], 'Tout réinitialiser': [...ABOUT_OPEN['Tout réinitialiser'], 'Télécharger la version 0.3.0'] } },
    { desktop: true, local: about(newer) },
  ],
  [
    'aucun secteur',
    { sectors: [], activeId: null, pickedTile: null, runs: {} },
    {
      secteur: { 'Importer ce secteur': [], Annuler: [], Rosemont: [], 'Retirer le secteur Rosemont': [], '# Rues et intersections': [] },
      scenario: Object.fromEntries(INVENTORY.scenario.slice(0, -1).map((line) => [line, []])),
      resultats: Object.fromEntries(INVENTORY.resultats.slice(0, -1).map((line) => [line, []])),
      donnees: {
        ...Object.fromEntries(INVENTORY.donnees.slice(0, INVENTORY.donnees.indexOf('# Hypothèses du modèle')).map((line) => [line, []])),
        'Caler les préférences vélo et autobus sur l’enquête': [],
        ...Object.fromEntries(['.csv', '.zip', '.json'].map((type) => [`fichier ${type}`, []])),
        'champs 258 4 4': ['champs 257 4 4'],
      },
    },
  ],
]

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

  it.each(STATES)('garde chaque commande de l’ancienne colonne, une seule fois, dans son onglet : %s', (_, over, changes, outside = {}) => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    if (outside.desktop) browserWindow.__TAURI_INTERNALS__ = {}
    local.values = [...(outside.local ?? [])]
    const { top, panels } = split(full('secteur', over))
    expect(local.values).toEqual([])
    const [head] = top.split('<div class="segmented-buttons sidebar-tabs"')
    expect(controls(head)).toEqual(swap(INVENTORY.top, changes.top ?? {}))
    for (const id of IDS) expect(controls(panels[id]), id).toEqual(swap(INVENTORY[id], changes[id] ?? {}))
  })

  it('garde les chiffres et les textes qui n’ont pas de commande', () => {
    const { panels } = split(full())
    expect(panels.resultats).toContain('<dt>Camions et camions-km</dt>')
    for (const text of ['des comptages horaires ont un GEH sous 5 (1 sur 2)', 'Camions (codes 15 et 16 comptés à part)', 'Données ouvertes CC-BY 4.0.', 'Distance des déplacements de travail'])
      expect(count(panels.donnees, text), text).toBe(1)
  })

  it('ouvre la section À propos dans la barre du projet, avec sa version', () => {
    local.values = about()
    const { top } = split(full())
    const [head] = top.split('<div class="segmented-buttons sidebar-tabs"')
    expect(head).toContain('<button class="quiet" aria-expanded="true">À propos</button>')
    expect(count(head, '<section class="panel-section about" aria-labelledby="about-title">')).toBe(1)
    expect(head).toContain('<strong>Trafficity</strong>, version 0.2.0')
    expect(split(full()).top).toContain('<button class="quiet" aria-expanded="false">À propos</button>')
    expect(split(full()).top).not.toContain('about-title')
  })

  it.each([
    ['checking', 'Vérification des mises à jour…'],
    [{ kind: 'latest' }, 'À jour'],
    [{ kind: 'unknown' }, 'Impossible de vérifier les mises à jour'],
    [newer, 'La version 0.3.0 est disponible.'],
  ])('dit dans la section À propos où en est la recherche de mise à jour : %j', (update, text) => {
    local.values = about(update)
    const status = full().match(/<div role="status" class="about-update">(.*?)<\/div>/s)![1]
    expect(status.replace(/<button.*?<\/button>/s, '').replace(/<[^>]*>/g, '')).toBe(text)
  })

  it('donne l’adresse de la version quand le navigateur ne s’est pas ouvert', () => {
    local.values = about(newer, true)
    expect(count(full(), `Le navigateur ne s’est pas ouvert. Adresse : ${newer.url}`)).toBe(1)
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
