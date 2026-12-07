import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

describe('rapport d’un groupe', () => {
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
  const render = (activeId: string) => {
    const base = { hours, fits: [], calibrationFactors: { through: Array(24).fill(1), local: Array(24).fill(1) }, workDistance: null }
    Object.assign(state, { sectors, groups: [group], activeId, reportAt: '2026-12-06T12:00:00Z', runs: { [activeId]: { ...EMPTY_RUN, base } } })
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
})
