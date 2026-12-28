import * as fc from 'fast-check'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { provenanceLabel } from '../engine/communityCounts'
import type { CountSite } from '../engine/types'
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
vi.mock('../sim/client', () => ({ simulationClient: {} }))

const { Report, ReportActions } = await import('./Report')
const { EMPTY_RUN, useStore } = await import('../state/store')
const { tileBbox, tileKey } = await import('../state/tiles')

const report = { header: { sectorName: 'S', reportDate: '2026-01-01' }, csvTables: [{ id: 'volumes' }] } as never

describe('barre du rapport', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('masque impression et CSV en démo', () => {
    vi.stubEnv('VITE_DEMO', '1')
    const html = renderToStaticMarkup(<ReportActions report={report} onClose={() => {}} />)
    expect(html).toContain('Fermer')
    expect(html).not.toContain('CSV :')
    expect(html).not.toContain('Imprimer')
  })

  it('garde impression et CSV hors démo', () => {
    const html = renderToStaticMarkup(<ReportActions report={report} onClose={() => {}} />)
    expect(html).toContain('Imprimer')
    expect(html).toContain('CSV : volumes')
  })
})

describe('en-tête du rapport', () => {
  // A server render reads the store's initial state (zustand's getServerSnapshot).
  const state = useStore.getInitialState()
  const initial = { ...state }
  afterEach(() => {
    Object.assign(state, initial)
    vi.unstubAllEnvs()
  })

  const tiles = [{ x: -5738, y: 5086 }, { x: -5737, y: 5086 }]
  const network = { nodes: [], segments: [], signals: [], stops: [], turnBans: [], buildings: [], activityPoints: [], transitLines: [], bbox: [0, 0, 1, 1], importedAt: '2026-11-02T10:00:00.000Z', contextLoaded: true }
  const mode = { trips: 0, avgMinutes: 0, vehKm: 0 }
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, modes: { car: mode, bike: mode, transit: mode, truck: mode }, residentTrips: { car: 0, bike: 0, transit: 0 }, unservedTrips: 0, carDelayHours: 0, congestedSlots: 0, buses: 0 }))
  const sectors = tiles.map((tile, i) => ({ id: tileKey(tile), name: `Secteur ${i + 1}`, tile, network, edits: [], sites: [] }))
  const group = { id: 'g', name: 'Groupe de 2 secteurs', tile: tiles[0], network: { ...network, cells: tiles.map(tileBbox) }, edits: [], sites: [], members: tiles.map(tileKey), notices: [] }
  const render = (activeId: string, sites: CountSite[] = []) => {
    const base = { hours, fits: [], calibrationFactors: { through: Array(24).fill(1), local: Array(24).fill(1) }, workDistance: null }
    Object.assign(state, { sectors: sectors.map((x) => ({ ...x, sites })), groups: [group], activeId, reportAt: '2026-12-06T12:00:00Z', runs: { [activeId]: { ...EMPTY_RUN, base } } })
    return renderToStaticMarkup(<Report />)
  }

  it('porte sur le groupe actif et nomme les cases du groupe', () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    const html = render('g')
    expect(html).toContain('<dt>Groupe</dt><dd>Groupe de 2 secteurs</dd>')
    expect(html).toContain('<dt>Cases du groupe</dt><dd><div>-5738:5086, Secteur 1</div><div>-5737:5086, Secteur 2</div></dd>')
  })

  it('garde la case de la grille pour un secteur seul, même avec un groupe dans le projet', () => {
    const html = render(sectors[1].id)
    expect(html).toContain('<dt>Case de la grille</dt><dd>-5737:5086</dd>')
    expect(html).not.toContain('Cases du groupe')
  })

  const provenance = fc.record({ reference: fc.string(), licence: fc.string(), date: fc.constant('2025-05-14'), method: fc.constantFrom('manuel' as const, 'tube' as const, 'camera' as const), author: fc.string() })
  const countSites = fc
    .array(fc.record({ name: fc.string(), provenance: fc.option(provenance, { nil: undefined }) }), { maxLength: 6 })
    .map((list) => list.map((x, i): CountSite => ({ ...x, id: `site:${i}`, source: x.provenance ? 'communaute' : 'csv', lon: 0, lat: 0, target: 'segment', hourly: {}, daily: null, year: null })))
  const metadata = (html: string) => html.match(/<dl class="report-meta">(.*?)<\/dl>/)![1]
  /** Tag names of the direct children, in order. Text is escaped by React, so every `<` opens or closes a tag. */
  const children = (inner: string) => {
    const names: string[] = []
    let depth = 0
    for (const [, closing, name] of inner.matchAll(/<(\/?)([a-z]+)[^>]*>/g)) {
      if (closing) depth--
      else if (depth++ === 0) names.push(name)
    }
    return names
  }

  it('propriété : les enfants de la liste alternent libellé et valeur, quel que soit le nombre de comptages de la communauté', async () => {
    await fc.assert(
      fc.property(countSites, (sites) => {
        const names = children(metadata(render(sectors[0].id, sites)))
        expect(names).toEqual(Array.from({ length: names.length / 2 }, () => ['dt', 'dd']).flat())
      }),
    )
  })

  it('propriété : une ligne par site avec provenance, dans l’ordre, et rien quand aucun n’en a', async () => {
    await fc.assert(
      fc.property(countSites, (sites) => {
        const inner = metadata(render(sectors[0].id, sites))
        const lines = sites.flatMap((s) => (s.provenance ? [`${s.name}, ${provenanceLabel(s.provenance)}`] : []))
        if (lines.length === 0) {
          expect(inner).not.toContain('Comptages de la communauté')
          return
        }
        const value = renderToStaticMarkup(
          <dd>
            {lines.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </dd>,
        )
        expect(inner.split('<dt>Comptages de la communauté</dt>')).toEqual([expect.any(String), value])
      }),
    )
  })

  const counts = (...years: (number | null)[]) => years.map((year, i): CountSite => ({ id: `site:${i}`, name: `S${i}`, source: 'csv', lon: 0, lat: 0, target: 'segment', hourly: {}, daily: null, year }))
  const yearsShown = (sites: CountSite[]) => metadata(render(sectors[0].id, sites)).match(/<dt>Année des comptages<\/dt><dd>(.*?)<\/dd>/)![1]

  it('dit « Aucun comptage » pour un secteur sans comptage', () => {
    expect(yearsShown([])).toBe('Aucun comptage')
  })

  it('dit « date inconnue », une seule fois, quand aucun comptage n’a d’année', () => {
    expect(yearsShown(counts(null))).toBe('date inconnue')
    expect(yearsShown(counts(null, null, null))).toBe('date inconnue')
  })

  it('donne les années seules quand tous les comptages sont datés', () => {
    expect(yearsShown(counts(2025, 2019, 2025))).toBe('2019, 2025')
  })

  it('donne les années puis « date inconnue » pour un mélange', () => {
    expect(yearsShown(counts(2025, null, 2019, null))).toBe('2019, 2025, date inconnue')
  })

  it('propriété : « Aucun comptage » seulement sans comptage, « date inconnue » seulement si un comptage n’a pas d’année', async () => {
    await fc.assert(
      fc.property(fc.array(fc.option(fc.integer({ min: 1900, max: 2100 }), { nil: null }), { maxLength: 6 }), (years) => {
        const shown = yearsShown(counts(...years))
        expect(shown === 'Aucun comptage').toBe(years.length === 0)
        expect(shown.includes('date inconnue')).toBe(years.includes(null))
      }),
    )
  })
})
