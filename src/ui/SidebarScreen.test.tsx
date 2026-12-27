// Measures the panel in a real browser: a server render gives no position. Skipped where Chrome or Chromium is not installed.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { HourStats } from '../engine/types'
import stylesheet from '../index.css?raw'
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { Sidebar } = await import('./Sidebar')
const { EMPTY_RUN, useStore } = await import('../state/store')

const browser = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find((name) => spawnSync(name, ['--version']).status === 0)

// A server render reads the store's initial state (zustand's getServerSnapshot).
const state = useStore.getInitialState()
const initialState = { ...state }
const folder = mkdtempSync(join(tmpdir(), 'trafficity-'))
afterAll(() => {
  Object.assign(state, initialState)
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
})

const network = { bbox: [-73.58, 45.51, -73.57, 45.52], nodes: [], segments: [], buildings: [], signals: [], stops: [], transitLines: [], crossings: [], parkingLots: [] }
const mode = { trips: 3954, avgMinutes: 3.8, vehKm: 3968 }
const hour = { modes: { car: mode, bike: mode, transit: mode, truck: mode }, carDelayHours: 119, congestedSlots: 7, unservedTrips: 3, residentTrips: { car: 1, bike: 1, transit: 1 } } as unknown as HourStats
const day = { hours: new Array(24).fill(hour), fits: [] }
const sector = (id: string) => ({ id, name: 'Boulevard Saint-Joseph Est et Avenue Laurier Est', tile: { x: 0, y: 0 }, network, edits: [{ kind: 'removeBuilding', ref: 1 }], sites: [] })
const run = { ...EMPTY_RUN, base: day, scenario: day }
const studied = { sectors: [sector('a')], activeId: 'a', pickedTile: { x: 302, y: 366 }, runs: { a: run } }

/** The four main buttons, by tab. */
const MAIN = { secteur: 'Importer ce secteur', scenario: 'Ajouter une rue', resultats: 'Rapport', donnees: 'Ville de Montréal, intersections' } as const
type TabId = keyof typeof MAIN
const IDS = Object.keys(MAIN) as TabId[]
const SITUATIONS: Record<string, object> = {
  'un secteur comparé': studied,
  'deux secteurs et toutes les barres d’avancement': {
    ...studied,
    sectors: [sector('a'), sector('b')],
    job: { kind: 'busy', label: 'Étape 1 sur 2 : rues, feux et panneaux d’arrêt', share: 0.5 },
    runs: { a: { ...run, running: true, context: 0.5, neighbors: { done: 3, total: 8 }, warning: 'Feux de la Ville non chargés' } },
  },
}
const WIDTH = 1280
const HEIGHT = 800

interface Measure {
  top: number
  bottom: number
  /** Edges of the open panel, which cuts off what sticks out. */
  panelTop: number
  panelBottom: number
  scrolled: number
  /** Whether a click in the middle of the button reaches it. */
  reachable: boolean
}

/** Lays out each page in a frame of 1280 × 800, so that the window decoration does not count, and measures the main button of the open tab. */
function measure(pages: { html: string; label: string }[]): (Measure | null)[] {
  const font = readFileSync('node_modules/@fontsource-variable/public-sans/files/public-sans-latin-wght-normal.woff2', 'base64')
  const css = `@font-face{font-family:'Public Sans Variable';font-weight:100 900;src:url(data:font/woff2;base64,${font}) format('woff2')}${stylesheet}`
  const script = `onload = async () => {
    const out = []
    for (const { html, label } of ${JSON.stringify(pages).replaceAll('<', '\\u003c')}) {
      const frame = document.createElement('iframe')
      frame.style.cssText = 'width:${WIDTH}px;height:${HEIGHT}px;border:0'
      document.body.append(frame)
      const doc = frame.contentDocument
      doc.documentElement.lang = 'fr'
      doc.head.append(Object.assign(doc.createElement('style'), { textContent: document.getElementById('css').textContent }))
      doc.body.innerHTML = '<div class="app">' + html + '<main class="stage"></main></div>'
      await doc.fonts.load('16px "Public Sans Variable"')
      const panel = doc.querySelector('.sidebar-panel:not([hidden])')
      const button = [...panel?.querySelectorAll('button') ?? []].find((b) => b.textContent.trim() === label)
      if (!button) { out.push(null); continue }
      const r = button.getBoundingClientRect(), p = panel.getBoundingClientRect()
      const hit = doc.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)
      out.push({ top: r.top, bottom: r.bottom, panelTop: p.top, panelBottom: p.bottom, scrolled: panel.scrollTop, reachable: button.contains(hit) })
    }
    document.body.innerHTML = '<pre id="measures">' + JSON.stringify(out) + '</pre>'
  }`
  const file = join(folder, 'panel.html')
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><style id="css">${css}</style><body><script>${script}</script></body>`)
  // No sandbox: containers often refuse it, and the page is only the file written above.
  const args = ['--headless=new', '--no-sandbox', '--disable-gpu', `--user-data-dir=${join(folder, 'profile')}`, '--virtual-time-budget=10000', '--dump-dom', pathToFileURL(file).href]
  const dom = execFileSync(browser!, args, { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] })
  return JSON.parse(dom.match(/<pre id="measures">(.*?)<\/pre>/s)![1])
}

describe.skipIf(!browser)(`action principale de chaque onglet à ${WIDTH} × ${HEIGHT}`, () => {
  it('est visible sans défiler, même quand tout l’avancement est affiché', { timeout: 90_000 }, () => {
    const cases = Object.entries(SITUATIONS).flatMap(([situation, over]) => IDS.map((tab) => ({ situation, over, tab })))
    const measures = measure(
      cases.map(({ over, tab }) => {
        Object.assign(state, initialState, { tab }, over)
        return { html: renderToStaticMarkup(<Sidebar />), label: MAIN[tab] }
      }),
    )
    cases.forEach(({ situation, tab }, i) => {
      const name = `${situation}, ${tab}, « ${MAIN[tab]} »`
      const m = measures[i]!
      expect(m, name).not.toBeNull()
      // Written out, so that the run of the tests carries the figures.
      writeSync(1, `${WIDTH} × ${HEIGHT}, ${name} : de ${Math.round(m.top)} à ${Math.round(m.bottom)} px, sans défiler\n`)
      expect(m.bottom, name).toBeGreaterThan(m.top)
      expect(m.top, name).toBeGreaterThanOrEqual(m.panelTop)
      expect(m.bottom, name).toBeLessThanOrEqual(Math.min(m.panelBottom, HEIGHT))
      expect(m.scrolled, name).toBe(0)
      expect(m.reachable, name).toBe(true)
    })
  })
})
