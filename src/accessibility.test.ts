import { AxeBuilder } from '@axe-core/playwright'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type ViteDevServer } from 'vite'
import type * as Client from './sim/client'
import type * as Store from './state/store'
import { gridResponse, LAT0, LON0, STEP } from './engine/engine.fixtures'
import { applyEdits } from './engine/graph'
import { tileAt, tileBbox } from './state/tiles'
import { LIST_ROWS, streetList } from './ui/streetEntries'

// The app in Google Chrome, driven by the keyboard alone: no test here may call `click`, `hover`, `check` or `mouse`,
// except those on the double click, which no key gives.
// Nothing leaves the machine: the map style is empty, OpenStreetMap answers with the test grid, the rest is cut off.

declare global {
  interface Window {
    __trafficity: { useStore: typeof Store.useStore; simulationClient: typeof Client.simulationClient }
    __trafficityMap: { project(at: [number, number]): { x: number; y: number }; unproject(px: [number, number]): { lng: number }; getZoom(): number; jumpTo(to: { center: [number, number]; zoom: number }): void; queryRenderedFeatures(options: { layers: string[] }): { properties: { kind?: string } }[]; isMoving(): boolean; getSource(id: string): { getData(): Promise<GeoJSON.GeoJSON> } }
  }
}

/** The cell under the centre of the map when the app opens (`MONTREAL` in MapView.tsx), and the test grid moved to its middle. */
const [west, south, east, north] = tileBbox(tileAt(-73.5794, 45.5236))
const dLat = (south + north) / 2 - (LAT0 + 3 * STEP)
const dLon = (west + east) / 2 - (LON0 + 3 * STEP)
const move = <T extends { lat?: number; lon?: number }>(p: T) => ({ ...p, ...(p.lat === undefined ? {} : { lat: p.lat + dLat, lon: p.lon! + dLon }) })
const grid = JSON.stringify({ elements: gridResponse().elements.map((el) => ({ ...move(el as { lat?: number; lon?: number }), ...('geometry' in el && el.geometry ? { geometry: el.geometry.map((p) => p && move(p)) } : {}) })) })
const CELL = `[bbox:${south},${west},${north},${east}]`

/** Limit of each test: they take 5 to 20 s alone, three times that beside the rest of the suite. */
const SLOW_MS = 300_000
let server: ViteDevServer
let browser: Browser

beforeAll(async () => {
  server = await createServer({ root: `${import.meta.dirname}/..`, mode: 'development', envDir: false, cacheDir: 'node_modules/.vite-accessibility', logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
  await server.listen()
  // Google Chrome is required, not optional: without it these tests fail and say so.
  browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
}, SLOW_MS)

afterAll(async () => {
  await browser?.close()
  await server?.close()
})

/** The app just opened, on an empty project, once its map is ready (or as soon as it loads, in a browser without WebGL). */
async function openApp({ webgl = true } = {}): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', locale: 'fr-CA' })
  const page = await context.newPage()
  page.setDefaultTimeout(60_000)
  if (!webgl) {
    await page.addInitScript(() => {
      HTMLCanvasElement.prototype.getContext = () => null
    })
  }
  const origin = server.resolvedUrls!.local[0]
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
    if (url.includes('/styles/')) return route.fulfill({ json: { version: 8, glyphs: 'https://glyphs.invalid/{fontstack}/{range}.pbf', sources: {}, layers: [] } })
    if (url.includes('/interpreter')) {
      const inCell = new URLSearchParams(route.request().postData() ?? '').get('data')?.includes(CELL)
      return route.fulfill({ contentType: 'application/json', body: inCell ? grid : '{"elements":[]}' })
    }
    return route.abort()
  })
  await page.goto(origin)
  if (webgl) await page.waitForFunction(() => window.__trafficity?.useStore.getState().mapReady)
  return page
}

const canvas = (page: Page) => page.locator('.map canvas')
const isFocused = (target: Locator) => target.evaluate((el) => el === document.activeElement)
const focused = (target: Locator) => expect.poll(() => isFocused(target), { timeout: 30_000 }).toBe(true)

/** Presses Tab, or Shift + Tab, until the target has the focus. */
async function tabTo(page: Page, target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab') {
  for (let i = 0; i < 300; i++) {
    if (await isFocused(target)) return
    await page.keyboard.press(key)
  }
  throw new Error(`${key} n’atteint pas ${target}`)
}

/** Waits for the import, its context and both simulations. */
const settled = (page: Page, scenario = false) =>
  page.waitForFunction((withScenario) => {
    const s = window.__trafficity.useStore.getState()
    const run = s.runs[s.activeId ?? '']
    return s.job.kind === 'idle' && run && !run.running && run.context === null && run.neighbors === null && run.base && (!withScenario || run.scenario) && [...document.querySelectorAll('.panel-section button')].some((b) => b.textContent === 'Rapport' && !(b as HTMLButtonElement).disabled)
  }, scenario)

/** Picks the cell under the centre of the map and imports it. */
async function importCell(page: Page) {
  await tabTo(page, canvas(page))
  await page.keyboard.press('Enter')
  await focused(page.locator('.picked'))
  await tabTo(page, page.getByRole('button', { name: 'Importer ce secteur' }))
  await page.keyboard.press('Enter')
  await focused(page.locator('.sector-list [aria-current="true"]'))
  await settled(page)
  await page.waitForFunction(() => !window.__trafficityMap.isMoving())
}

/** Opens a tab of the left panel with the arrows. */
async function openTab(page: Page, name: 'Secteur' | 'Scénario' | 'Résultats' | 'Données') {
  const target = page.getByRole('tab', { name, exact: true })
  if ((await target.getAttribute('aria-selected')) === 'true') return
  await tabTo(page, page.locator('.sidebar-tabs [aria-selected="true"]'), 'Shift+Tab')
  for (let i = 0; i < 4 && !(await isFocused(target)); i++) await page.keyboard.press('ArrowRight')
  await focused(target)
}

/** Opens the list, filters it and opens the card of the first entry of one of its two parts, among those that say `detail`. Returns that entry. */
async function openFromList(page: Page, part: 'Rues' | 'Intersections', query: string, detail = '') {
  await openTab(page, 'Secteur')
  const filter = page.getByLabel('Filtrer par nom de rue')
  if (!(await filter.isVisible())) {
    await tabTo(page, page.locator('summary', { hasText: 'Rues et intersections' }))
    await page.keyboard.press('Enter')
  }
  await tabTo(page, filter, (await isFocused(page.locator('summary', { hasText: 'Rues et intersections' }))) ? 'Tab' : 'Shift+Tab')
  await page.keyboard.press('Control+A')
  await page.keyboard.type(query)
  const entry = page.getByRole('list', { name: part }).getByRole('button').filter({ hasText: detail }).first()
  await tabTo(page, entry)
  await page.keyboard.press('Enter')
  await focused(page.locator('.inspector'))
  return entry
}

/** Brings a place under the centre of the map with the arrows, in big then small steps. */
async function aim(page: Page, at: [number, number]) {
  await tabTo(page, canvas(page), 'Shift+Tab')
  const offset = () =>
    page.evaluate((to) => {
      const { clientWidth, clientHeight } = document.querySelector<HTMLElement>('.map canvas')!
      const p = window.__trafficityMap.project(to)
      return [p.x - clientWidth / 2, p.y - clientHeight / 2]
    }, at)
  for (const [prefix, step] of [['', 100], ['Shift+', 10]] as const) {
    const [dx, dy] = await offset()
    for (const [d, more, less] of [[dx, 'ArrowRight', 'ArrowLeft'], [dy, 'ArrowDown', 'ArrowUp']] as const) {
      for (let i = 0; i < Math.round(Math.abs(d) / step); i++) {
        await page.keyboard.press(prefix + (d > 0 ? more : less))
        await page.waitForFunction(() => !window.__trafficityMap.isMoving())
      }
    }
  }
  const [dx, dy] = await offset()
  expect(Math.hypot(dx, dy)).toBeLessThan(8)
}

/** Double clicks a place of the map with the mouse. */
async function doubleClick(page: Page, point: [number, number]) {
  const px = await page.evaluate((to) => {
    const { left, top } = document.querySelector('.map canvas')!.getBoundingClientRect()
    const p = window.__trafficityMap.project(to)
    return [p.x + left, p.y + top]
  }, point)
  await page.mouse.dblclick(px[0], px[1])
}

/** Vehicles on the map. */
const vehicles = (page: Page) =>
  page.evaluate(async () => {
    const data = await window.__trafficityMap.getSource('vehicles').getData()
    return data.type === 'FeatureCollection' ? data.features.length : 1
  })

/** Signal lights and signs drawn on the map. */
const drawnControls = (page: Page) =>
  page.evaluate(() => {
    const kinds = window.__trafficityMap.queryRenderedFeatures({ layers: ['controls'] }).map((f) => f.properties.kind)
    return { lights: kinds.filter((k) => k === 'light').length, signs: kinds.filter((k) => k !== 'light').length }
  })
/** Beside other work, the page, whose map the processor draws, can take seconds to show a change or to answer. */
const DRAWN = { timeout: 30_000 }
const clock = (page: Page) => page.locator('.sim-clock')

/** The signal at the centre of the grid, close enough for its lights to show. */
async function showSignal(page: Page) {
  await page.evaluate((center) => {
    window.__trafficityMap.jumpTo({ center, zoom: 16.5 })
  }, [LON0 + dLon + 3 * STEP, LAT0 + dLat + 3 * STEP] as [number, number])
  await expect.poll(async () => (await drawnControls(page)).lights, DRAWN).toBeGreaterThan(0)
}

async function expectNoSeriousViolation(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  expect(serious.map((v) => `${state}, ${v.id} : ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

/** Controls on screen smaller than 24 px. A radio inside a tab covers it, so its own box is the target. */
async function expectLargeTargets(page: Page, state: string) {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('input:not([type=file]), button, summary, select, .hours, a.button')].flatMap((el) => {
      const { width, height } = el.getBoundingClientRect()
      return (width === 0 && height === 0) || (width >= 24 && height >= 24) ? [] : [`${el.tagName} ${el.getAttribute('type') ?? el.className} « ${el.textContent} » : ${width} × ${height}`]
    }),
  )
  expect(small, state).toEqual([])
}

const openAllSections = (page: Page) => page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)))

describe('accessibilité dans le navigateur', () => {
  it('importe un secteur, ferme une rue et lit l’écart au clavier', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)

    // The disabled view stays out of reach of the arrows: they go from the last enabled one to the first.
    const view = (name: string) => page.getByRole('radio', { name, exact: true })
    expect(await view('Écart').isDisabled()).toBe(true)
    await tabTo(page, view('Voitures'))
    for (const name of ['Vélos', 'Autobus', 'Niveau de service', 'Voitures', 'Vélos']) {
      await page.keyboard.press('ArrowRight')
      expect(await isFocused(view(name)), name).toBe(true)
      expect(await view(name).isChecked(), name).toBe(true)
    }

    // The list finds the street without its accent or capital; its card takes the focus.
    const entry = await openFromList(page, 'Rues', 'RANGEE 1', 'entre Colonne 3 et Colonne 4')
    const card = page.getByRole('complementary', { name: 'Rangée 1' })
    await focused(card)

    // Closing the street leaves the focus on its button.
    await tabTo(page, page.getByRole('button', { name: 'Fermer la rue' }))
    await page.keyboard.press('Enter')
    await focused(page.getByRole('button', { name: 'Rouvrir la rue' }))
    await settled(page, true)
    await focused(page.getByRole('button', { name: 'Rouvrir la rue' }))
    expect(await card.textContent()).toContain('Fermée dans ce scénario')

    // Escape and the cross both give the focus back to the entry of the list.
    await page.keyboard.press('Escape')
    await focused(entry)
    expect(await card.count()).toBe(0)
    await page.keyboard.press('Enter')
    await focused(card)
    await page.keyboard.press('Tab')
    await focused(page.getByRole('button', { name: 'Fermer la fiche' }))
    await page.keyboard.press('Enter')
    await focused(entry)

    // The difference: on the map by the arrows, in the panel and on the timeline.
    await tabTo(page, view('Vélos'))
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
    expect(await view('Écart').isChecked()).toBe(true)
    expect(await page.evaluate(() => window.__trafficity.useStore.getState().view)).toBe('delta')
    await openTab(page, 'Résultats')
    const stats = page.getByRole('region', { name: 'scénario comparé au réseau actuel' })
    expect(await stats.locator('.delta').count()).toBeGreaterThan(5)
    expect(await stats.locator('.delta', { hasText: /[+−]\d/ }).count()).toBeGreaterThan(0)

    const timeline = page.getByRole('slider', { name: 'Heure affichée' })
    await tabTo(page, timeline)
    for (const [key, hour] of [['ArrowRight', 9], ['ArrowLeft', 8], ['ArrowUp', 9], ['ArrowDown', 8], ['End', 23], ['ArrowRight', 0], ['ArrowLeft', 23], ['Home', 0]] as const) {
      await page.keyboard.press(key)
      expect(await timeline.getAttribute('aria-valuenow'), key).toBe(String(hour))
    }
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight')
    expect(await timeline.getAttribute('aria-valuetext')).toMatch(/^8 h, retard des voitures : [\d\s]+,\d véh\.-h actuel, [\d\s]+,\d avec le scénario$/)
    expect(await timeline.locator('button, a, input, [tabindex], [role]').count()).toBe(0)

    // Without a filter, each list shows 50 entries at a time and the total says there are more.
    await openFromList(page, 'Rues', ' ')
    expect(await page.getByRole('list', { name: 'Rues' }).getByRole('button').count()).toBe(50)
    const total = await page.evaluate(() => window.__trafficity.useStore.getState().sectors[0].network.segments.length)
    expect(total).toBeGreaterThan(50)
    expect(await page.locator('details', { hasText: 'Filtrer par nom de rue' }).getByRole('status').first().textContent()).toContain(`${total} tronçons`)

    // Escape works from a view, a radio button, as from the map.
    await openFromList(page, 'Rues', 'rangee 1')
    await tabTo(page, view('Écart'))
    await page.keyboard.press('Escape')
    await expect.poll(() => page.locator('.inspector').count(), DRAWN).toBe(0)
    await focused(view('Écart'))
    await page.context().close()
  })

  it('choisit une rue et une intersection au centre de la carte, trace une rue et déplace une intersection au clavier', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    const at = (r: number, c: number): [number, number] => [LON0 + dLon + c * STEP, LAT0 + dLat + r * STEP]
    const state = () => page.evaluate(() => {
      const { selection, tool, draft, sectors } = window.__trafficity.useStore.getState()
      return { selection, tool, via: draft?.via.length ?? null, edits: sectors[0].edits.map((e) => e.kind) }
    })

    await aim(page, at(3, 3))
    expect(await page.locator('.map-target').isVisible()).toBe(true)
    await page.keyboard.press('Enter')
    await focused(page.getByRole('complementary', { name: 'Rangée 3 / Colonne 3' }))
    expect((await state()).selection?.kind).toBe('node')
    expect(await page.locator('.map-target').isVisible()).toBe(false)
    await page.keyboard.press('Escape')
    await focused(canvas(page))

    await aim(page, at(2.5, 3))
    await page.keyboard.press('Space')
    await focused(page.getByRole('complementary', { name: 'Colonne 3' }))
    expect((await state()).selection?.kind).toBe('segment')

    // A tool sends the focus to the map; there Space adds a point and Enter ends the line.
    await tabTo(page, page.locator('summary', { hasText: 'Nom et tracé' }))
    await page.keyboard.press('Enter')
    await tabTo(page, page.getByRole('button', { name: 'Modifier le tracé' }))
    await page.keyboard.press('Enter')
    await focused(canvas(page))
    expect(await state()).toMatchObject({ tool: 'reshape', via: 0 })
    await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Space')
    expect((await state()).via).toBe(1)
    await page.keyboard.press('Enter')
    expect(await state()).toMatchObject({ tool: 'select', via: null, edits: ['reshape'] })

    /** Points and lines of the provisional line drawn on the map. */
    const pending = () => page.evaluate(async () => {
      const data = await window.__trafficityMap.getSource('pending').getData()
      return data.type === 'FeatureCollection' ? data.features.length : 1
    })
    await expect.poll(pending, DRAWN).toBe(0)

    // With a line in progress, Enter on a button is that button's, not the end of the line. The line leaves the map with it.
    await tabTo(page, page.getByRole('button', { name: 'Ajouter une rue' }), 'Shift+Tab')
    await page.keyboard.press('Enter')
    await focused(canvas(page))
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowUp')
    await page.waitForFunction(() => !window.__trafficityMap.isMoving())
    await page.keyboard.press('Shift+ArrowRight')
    await expect.poll(pending, DRAWN).toBe(2)
    await tabTo(page, page.getByRole('button', { name: 'Annuler la rue' }), 'Shift+Tab')
    await page.keyboard.press('Enter')
    expect(await state()).toMatchObject({ tool: 'select', via: null, edits: ['reshape'] })
    await expect.poll(pending, DRAWN).toBe(0)

    // So it does when an entry of the list is chosen instead.
    await page.keyboard.press('Enter')
    await focused(canvas(page))
    await page.keyboard.press('Enter')
    await page.keyboard.press('Shift+ArrowRight')
    await expect.poll(pending, DRAWN).toBe(2)
    await openFromList(page, 'Rues', 'rangee 1')
    expect(await state()).toMatchObject({ tool: 'select', via: null, edits: ['reshape'] })
    await expect.poll(pending, DRAWN).toBe(0)
    await page.keyboard.press('Escape')

    await openFromList(page, 'Intersections', 'colonne 2')
    await tabTo(page, page.getByRole('button', { name: 'Déplacer l’intersection' }))
    await page.keyboard.press('Enter')
    await focused(canvas(page))
    await aim(page, at(2.6, 2.4))
    await page.keyboard.press('Enter')
    await focused(page.locator('.inspector'))
    expect(await state()).toMatchObject({ tool: 'select', edits: ['reshape', 'moveNode'] })

    // The street deleted took its entry of the list with it: the map gets the focus.
    await page.keyboard.press('Escape')
    await openFromList(page, 'Rues', 'rangee 1')
    await tabTo(page, page.getByRole('button', { name: 'Supprimer la rue' }))
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await focused(canvas(page))
    expect((await state()).edits).toContain('delete')
    await page.context().close()
  })

  it('ne trace aucune rue sans longueur quand son départ est choisi deux fois, et la finit sans crochet par un double-clic', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    const at = (r: number, c: number): [number, number] => [LON0 + dLon + c * STEP, LAT0 + dLat + r * STEP]
    const state = () => page.evaluate(() => {
      const { draft, sectors } = window.__trafficity.useStore.getState()
      return { via: draft?.via.length ?? null, edits: sectors[0].edits }
    })
    const startRoad = async () => {
      await openTab(page, 'Scénario')
      await tabTo(page, page.getByRole('button', { name: 'Ajouter une rue' }))
      await page.keyboard.press('Enter')
      await focused(canvas(page))
    }
    await startRoad()
    // In the middle of a street, then on an intersection.
    for (const start of [at(2.5, 3), at(2, 3)]) {
      await aim(page, start)
      await page.keyboard.press('Space')
      await page.keyboard.press('Space')
      expect(await state()).toEqual({ via: 0, edits: [] })
      await page.keyboard.press('Escape')
      await startRoad()
    }

    await aim(page, at(2, 3))
    await page.keyboard.press('Space')
    const outside: [number, number] = [east + (east - west) / 10, (south + north) / 2]
    // Outside the sector, with the start alone: nothing ends.
    await aim(page, at(2, 3))
    await aim(page, outside)
    await doubleClick(page, outside)
    expect(await state()).toEqual({ via: 0, edits: [] })
    // Two points, then a double click on the start or outside the sector: nothing ends, and the points stay.
    await aim(page, at(2.4, 3.5))
    await page.keyboard.press('Space')
    await aim(page, at(2.6, 3.5))
    await page.keyboard.press('Space')
    await doubleClick(page, at(2, 3))
    expect(await state()).toEqual({ via: 2, edits: [] })
    await aim(page, outside)
    await doubleClick(page, outside)
    expect(await state()).toEqual({ via: 2, edits: [] })
    await page.keyboard.press('Escape')

    await startRoad()
    await aim(page, at(2, 3))
    await page.keyboard.press('Space')
    await doubleClick(page, at(2.4, 3.5))
    await expect.poll(async () => (await state()).via, DRAWN).toBe(null)
    expect((await state()).edits).toMatchObject([{ kind: 'node', onSeg: null }, { kind: 'add', via: [] }])
    await page.context().close()
  })

  it('garde les points d’un nouveau tracé quand le double-clic tombe hors du secteur, et le finit sans point en double dans le secteur', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    const at = (r: number, c: number): [number, number] => [LON0 + dLon + c * STEP, LAT0 + dLat + r * STEP]
    const state = () => page.evaluate(() => {
      const { tool, draft, sectors } = window.__trafficity.useStore.getState()
      return { tool, via: draft?.via ?? null, edits: sectors[0].edits }
    })
    await aim(page, at(2.5, 3))
    await page.keyboard.press('Space')
    await focused(page.getByRole('complementary', { name: 'Colonne 3' }))
    await tabTo(page, page.locator('summary', { hasText: 'Nom et tracé' }))
    await page.keyboard.press('Enter')
    await tabTo(page, page.getByRole('button', { name: 'Modifier le tracé' }))
    await page.keyboard.press('Enter')
    await focused(canvas(page))
    // The last two points are 3 px inside the sector: a double click 3 px outside lands within reach of both.
    const px = await page.evaluate(() => {
      const map = window.__trafficityMap
      return map.unproject([1, 0]).lng - map.unproject([0, 0]).lng
    })
    const edge: [number, number] = [east - 3 * px, (south + north) / 2]
    for (const point of [at(2.4, 3.3), at(2.6, 3.3), edge, edge]) {
      await aim(page, point)
      await page.keyboard.press('Space')
    }
    const drawn = await state()
    expect(drawn).toMatchObject({ tool: 'reshape', edits: [] })
    expect(drawn.via).toHaveLength(4)

    const zoom = await page.evaluate(() => window.__trafficityMap.getZoom())
    for (const outside of [[east + 3 * px, edge[1]], [east + (east - west) / 10, edge[1]]] as [number, number][]) {
      await aim(page, outside)
      await doubleClick(page, outside)
      expect(await state()).toEqual(drawn)
      expect(await page.evaluate(() => window.__trafficityMap.getZoom())).toBe(zoom)
    }

    await aim(page, at(2.8, 3.3))
    await doubleClick(page, at(2.8, 3.3))
    await expect.poll(async () => (await state()).tool, DRAWN).toBe('select')
    const { via, edits } = await state()
    expect(via).toBeNull()
    expect(edits).toMatchObject([{ kind: 'reshape' }])
    const shape = (edits[0] as { via: [number, number][] }).via
    expect(shape).toHaveLength(5)
    for (const point of drawn.via!) expect(shape).toContainEqual(point)
    await page.context().close()
  })

  it('garde l’animation en marche quand une rue ajoutée est annulée pendant le calcul', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    const at = (r: number, c: number): [number, number] => [LON0 + dLon + c * STEP, LAT0 + dLat + r * STEP]
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await importCell(page)
    const change = (action: 'limit' | 'add' | 'undo') => page.evaluate(([what, ...ends]) => {
      const s = window.__trafficity.useStore.getState()
      const { nodes } = s.sectors[0].network
      if (what === 'limit') s.addEdit({ kind: 'speed', segId: 0, speedKmh: 30 })
      else if (what === 'undo') s.removeEdit(1)
      else {
        const [from, to] = ends.map(([lon, lat]) => nodes.findIndex((n) => Math.hypot(n.lon - lon, n.lat - lat) < 1e-6))
        s.addEdit({ kind: 'add', segId: 1_000_000, from, to, via: [], roadClass: 'primary', lanes: 2, speedKmh: 90 })
      }
      // The street added crosses the grid, from the homes to the shops: vehicles take it.
    }, [action, at(5, 1), at(1, 5)] as const)
    await change('limit')
    await settled(page, true)
    await page.evaluate(() => {
      const { simulationClient, useStore } = window.__trafficity
      useStore.setState({ playing: true, speed: 20 })
      // Whether the worker answered with a trip on the added street, numbered after the others.
      const trips = simulationClient.trips.bind(simulationClient)
      const count = useStore.getState().sectors[0].network.segments.length
      simulationClient.trips = async (...request) => {
        const sample = await trips(...request)
        if (sample?.trips.some((trip) => trip.slots.some((slot) => slot >> 1 >= count))) Object.assign(window, { __gone: true })
        return sample
      }
      // The calculation with the added street ends in the worker, and the app waits for it still: the change is undone in between.
      const simulate = simulationClient.simulate.bind(simulationClient)
      simulationClient.simulate = async (input, onProgress) => {
        const result = await simulate(input, onProgress)
        if (input.edits.some((edit) => edit.kind === 'add')) await new Promise<void>((done) => Object.assign(window, { __finish: done }))
        return result
      }
    })
    await change('add')
    await page.waitForFunction(() => '__finish' in window)
    await change('undo')
    // The case under test: the worker did answer with the street that is gone.
    await page.waitForFunction(() => '__gone' in window)
    expect(await vehicles(page)).toBe(0)
    await page.evaluate(() => (window as unknown as { __finish: () => void }).__finish())
    await settled(page, true)
    await expect.poll(() => vehicles(page), DRAWN).toBeGreaterThan(0)
    const shown = await clock(page).textContent()
    await expect.poll(() => clock(page).textContent(), DRAWN).not.toBe(shown)
    // Long enough for the vehicles to drive their whole trip.
    await page.waitForTimeout(5_000)
    const later = await clock(page).textContent()
    await expect.poll(() => clock(page).textContent(), DRAWN).not.toBe(later)
    expect(errors).toEqual([])
    await page.context().close()
  })

  it('attend le résultat des rues affichées sans feux ni heure simulée, et le dit si son calcul échoue', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    await page.evaluate(() => window.__trafficity.useStore.setState({ playing: true }))
    await showSignal(page)
    await expect.poll(() => clock(page).isVisible(), DRAWN).toBe(true)
    const alert = page.getByRole('alert').filter({ hasText: 'L’animation des véhicules n’est pas disponible' })
    await page.evaluate(() => {
      const { simulationClient, useStore } = window.__trafficity
      const { simulate } = simulationClient
      simulationClient.simulate = () => new Promise((_, reject) => Object.assign(window, { __fail: () => {
        simulationClient.simulate = simulate
        reject(new Error('essai'))
      } }))
      useStore.getState().addEdit({ kind: 'speed', segId: 0, speedKmh: 30 })
    })
    await page.waitForFunction(() => '__fail' in window)
    await expect.poll(async () => (await drawnControls(page)).lights, DRAWN).toBe(0)
    expect(await clock(page).isVisible()).toBe(false)
    expect(await vehicles(page)).toBe(0)
    expect(await alert.count()).toBe(0)
    await page.evaluate(() => (window as unknown as { __fail: () => void }).__fail())
    await alert.waitFor({ timeout: 10_000 })

    // Another change is calculated: everything comes back.
    await page.evaluate(() => window.__trafficity.useStore.getState().addEdit({ kind: 'speed', segId: 0, speedKmh: 40 }))
    await settled(page, true)
    await expect.poll(() => vehicles(page), DRAWN).toBeGreaterThan(0)
    await expect.poll(async () => (await drawnControls(page)).lights, DRAWN).toBeGreaterThan(0)
    await expect.poll(() => clock(page).textContent(), DRAWN).toMatch(/^8 h/)
    expect(await clock(page).isVisible()).toBe(true)
    expect(await alert.count()).toBe(0)
    await page.context().close()
  })

  it('garde le focus dans la fiche après le retrait d’un feu, puis du dernier arrêt', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    await aim(page, [LON0 + dLon + 3 * STEP, LAT0 + dLat + 3 * STEP])
    await page.keyboard.press('Enter')
    const card = page.getByRole('complementary', { name: 'Rangée 3 / Colonne 3' })
    await focused(card)
    const none = card.getByRole('radio', { name: 'Aucun panneau' })

    // The signal leaves with its button: the focus goes to the control now chosen.
    await tabTo(page, card.getByRole('button', { name: 'Retirer le feu' }))
    await page.keyboard.press('Enter')
    await focused(none)
    expect(await none.isChecked()).toBe(true)

    // One stop sign, removed by its button.
    await page.keyboard.press('ArrowDown')
    await focused(card.getByRole('radio', { name: 'Arrêt sur certaines approches' }))
    await tabTo(page, card.getByRole('button', { name: /^Retirer/ }), 'Shift+Tab')
    await page.keyboard.press('Enter')
    await focused(none)

    // The same sign, removed by its box, which leaves with the list of approaches.
    await page.keyboard.press('ArrowDown')
    await tabTo(page, card.getByRole('group', { name: 'Approches avec arrêt obligatoire' }).getByRole('checkbox', { checked: true }))
    await page.keyboard.press('Space')
    await focused(none)

    // Not chosen again by an unrelated change: the focus the person moved stays where it is.
    await tabTo(page, card.getByRole('button', { name: 'Déplacer l’intersection' }))
    await settled(page, true)
    expect(await isFocused(card.getByRole('button', { name: 'Déplacer l’intersection' }))).toBe(true)
    await page.context().close()
  })

  it('atteint au clavier le dernier de plus de 50 homonymes, dans les deux listes', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    // The grid twice, without a name: the filter cannot tell one street or intersection from another.
    const network = await page.evaluate(() => {
      const { sectors, updateSector } = window.__trafficity.useStore.getState()
      const { nodes, segments, ...rest } = sectors[0].network
      const copies = segments.map((sg) => ({ ...sg, id: sg.id + segments.length, from: sg.from + nodes.length, to: sg.to + nodes.length }))
      const doubled = { ...rest, nodes: [...nodes, ...nodes], segments: [...segments, ...copies].map((sg) => ({ ...sg, name: '' })) }
      updateSector(sectors[0].id, { network: doubled })
      return doubled
    })
    const expected = streetList(applyEdits(network, []))
    for (const [part, entries, query] of [['Rues', expected.streets, 'sans nom'], ['Intersections', expected.crossings, 'intersection']] as const) {
      expect(entries.length).toBeGreaterThan(LIST_ROWS)
      expect(new Set(entries.map((e) => e.name)).size).toBe(1)
      await openFromList(page, part, query)
      await page.keyboard.press('Escape')
      const pages = page.getByRole('group', { name: `Pages de la liste ${part}` })
      await expectNoSeriousViolation(page, `pages, ${part}`)
      await expectLargeTargets(page, `pages, ${part}`)
      const next = pages.getByRole('button', { name: 'Suivants' })
      await tabTo(page, next, 'Shift+Tab')
      // One press more than there are pages: the last one stays, and the button keeps the focus.
      for (let i = 0; i < Math.ceil(entries.length / LIST_ROWS); i++) await page.keyboard.press('Enter')
      expect(await isFocused(next)).toBe(true)
      expect(await pages.getByRole('status').textContent()).toMatch(new RegExp(`à ${entries.length} sur ${entries.length}$`))
      await tabTo(page, page.getByRole('list', { name: part }).getByRole('button').last())
      await page.keyboard.press('Enter')
      await focused(page.locator('.inspector'))
      expect(await page.evaluate(() => window.__trafficity.useStore.getState().selection?.id)).toBe(entries.at(-1)!.id)
      await page.keyboard.press('Escape')
      // Another filter starts again from the first page.
      await openFromList(page, part, query.slice(1))
      expect(await pages.getByRole('status').textContent()).toMatch(/^1 à 50 sur/)
      await page.keyboard.press('Escape')
    }
    await page.context().close()
  })

  it('garde la valeur tapée chiffre par chiffre dans un champ borné, et la ramène à sa borne en quittant le champ', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    const params = () => page.evaluate(() => window.__trafficity.useStore.getState().params)
    await openTab(page, 'Données')
    await page.locator('summary', { hasText: 'Hypothèses du modèle' }).focus()
    await page.keyboard.press('Enter')
    const type = async (label: string, text: string) => {
      await page.getByLabel(label).first().focus()
      await page.keyboard.press('Control+A')
      await page.keyboard.type(text)
      return page.getByLabel(label).first().inputValue()
    }
    // Each first digit is under the minimum of its field: 10 m, 100 pcu/h, 5 km/h and 0.1 year.
    expect(await type('Taille d’une zone de demande (m)', '200')).toBe('200')
    expect(await type('Débit de saturation de base aux feux', '1900')).toBe('1900')
    expect(await type('Dos d’âne', '35')).toBe('35')
    expect(await type('Demi-vie', '0.5')).toBe('0.5')
    const typed = await params()
    expect([typed.zoneSizeM, typed.hcm.baseSaturation, typed.calmingSpeedKmh.bump, typed.countConfidence.halfLifeYears]).toEqual([200, 1900, 35, 0.5])
    // A value outside the limits waits for the end of the typing, then takes the limit.
    expect(await type('Taille d’une zone de demande (m)', '2')).toBe('2')
    expect((await params()).zoneSizeM).toBe(200)
    await page.keyboard.press('Tab')
    expect((await params()).zoneSizeM).toBe(10)
    expect(await page.getByLabel('Taille d’une zone de demande (m)').inputValue()).toBe('10')
    // An emptied field takes back the value in use.
    await type('Taille d’une zone de demande (m)', '300')
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Tab')
    expect(await page.getByLabel('Taille d’une zone de demande (m)').inputValue()).toBe('300')
    await page.context().close()
  })

  it('montre de nouveau le nom d’origine dans la fiche quand le changement de nom est annulé', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    await page.evaluate(() => window.__trafficity.useStore.setState({ selection: { kind: 'segment', id: 0 } }))
    await page.locator('.inspector summary', { hasText: 'Nom et tracé' }).focus()
    await page.keyboard.press('Enter')
    const name = page.getByLabel('Nom de la rue', { exact: true })
    const before = await name.inputValue()
    await name.focus()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('Rue Neuve')
    await page.keyboard.press('Enter')
    expect(await page.evaluate(() => window.__trafficity.useStore.getState().sectors[0].edits)).toEqual([{ kind: 'rename', segId: 0, name: 'Rue Neuve' }])
    await page.evaluate(() => window.__trafficity.useStore.getState().removeEdit(0))
    await expect.poll(() => name.inputValue(), DRAWN).toBe(before)
    await name.focus()
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => window.__trafficity.useStore.getState().sectors[0].edits)).toEqual([])
    await page.context().close()
  })

  it('reste affichée quand le changement qui a créé l’élément de la fiche est annulé', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    // A signal in the middle of a street, as the tool sets it: the street is cut, and the card shows the new intersection.
    await page.evaluate(() => {
      const s = window.__trafficity.useStore.getState()
      const { nodes, segments } = s.sectors[0].network
      const [a, b] = segments[0].coords
      s.addEdits(s.activeId, [
        { kind: 'node', ref: 1_000_000, onSeg: 0, lon: (a[0] + b[0]) / 2, lat: (a[1] + b[1]) / 2 },
        { kind: 'signal', node: 1_000_000, cycleS: 90, mainGreenShare: 0.5 },
      ])
      s.set({ selection: { kind: 'node', id: nodes.length } })
    })
    await focused(page.locator('.inspector'))
    await openTab(page, 'Scénario')
    await tabTo(page, page.getByRole('button', { name: 'Annuler ce changement' }).first())
    await page.keyboard.press('Enter')
    await expect.poll(() => page.locator('.inspector').count(), DRAWN).toBe(0)
    expect(await page.locator('.app').count()).toBe(1)
    await page.context().close()
  })

  it('garde sous les doigts la capacité et les voies de virage tapées chiffre par chiffre', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    await page.evaluate(() => {
      const s = window.__trafficity.useStore.getState()
      const { network } = s.sectors[0]
      // More car parks than the list shows, the smallest shown larger than a first digit.
      const parkingLots = Array.from({ length: 60 }, (_, id) => ({ id, center: network.segments[0].coords[0], kind: 'surface' as const, capacity: 100 + id, capacityEstimated: false, access: '' }))
      s.updateSector(s.activeId!, { network: { ...network, parkingLots } })
    })
    const edits = () => page.evaluate(() => window.__trafficity.useStore.getState().sectors[0].edits)
    const capacity = (id: number) => page.evaluate((lot) => window.__trafficity.useStore.getState().sectors[0].network.parkingLots![lot].capacity, id)
    await openTab(page, 'Données')
    await openAllSections(page)
    const field = page.locator('details', { hasText: 'Stationnement hors rue' }).getByRole('spinbutton').first()
    await field.focus()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('200')
    expect(await field.inputValue()).toBe('200')
    expect(await capacity(59)).toBe(200)

    await page.evaluate(() => window.__trafficity.useStore.setState({ selection: { kind: 'segment', id: 0 } }))
    await focused(page.locator('.inspector'))
    await openAllSections(page)
    await page.locator('.inspector').getByLabel('Gauche', { exact: true }).first().focus()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('9')
    await page.keyboard.press('Tab')
    // The street has one lane: nine left-turn lanes would be written in the report, and one counted.
    expect(await edits()).toMatchObject([{ kind: 'turnLanes', left: 1 }])
    await page.context().close()
  })

  it('rend le focus à la carte quand la case choisie est annulée', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await tabTo(page, canvas(page))
    await page.keyboard.press('Space')
    await focused(page.locator('.picked'))
    await page.keyboard.press('Escape')
    await focused(canvas(page))
    await page.keyboard.press('Enter')
    await tabTo(page, page.getByRole('button', { name: 'Annuler' }))
    await page.keyboard.press('Enter')
    await focused(canvas(page))
    expect(await page.locator('.picked').count()).toBe(0)
    await page.context().close()
  })

  it('ferme le rapport avec Échap, garde la fiche ouverte et rend le focus au bouton', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    await importCell(page)
    await openFromList(page, 'Rues', 'rangee 3')
    await openTab(page, 'Résultats')
    const button = page.getByRole('button', { name: 'Rapport', exact: true })
    await tabTo(page, button, 'Shift+Tab')
    await page.keyboard.press('Enter')
    const report = page.getByRole('dialog', { name: 'Rapport d’étude de circulation' })
    await focused(report)
    // Tab never reaches what the report covers.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement!.closest('.sidebar, .stage, .inspector'))).toBeNull()
    }
    await page.keyboard.press('Escape')
    await focused(button)
    expect(await report.count()).toBe(0)
    expect(await page.locator('.inspector').count()).toBe(1)
    expect(await page.locator('[inert]').count()).toBe(0)
    await page.context().close()
  })

  it.each([
    ['répond null', false],
    ['échoue, animation en marche', true],
  ])('retire les anciens véhicules et le dit quand la lecture des trajets %s', { timeout: SLOW_MS }, async (_, rejected) => {
    const page = await openApp()
    await importCell(page)
    await expect.poll(() => vehicles(page), DRAWN).toBeGreaterThan(0)
    // A stop sign beside the signal: it stays when the lights go.
    await page.evaluate(([lon, lat]) => {
      const s = window.__trafficity.useStore.getState()
      const { nodes, segments } = s.sectors[0].network
      const node = nodes.findIndex((n) => Math.hypot(n.lon - lon, n.lat - lat) < 1e-6)
      s.addEdit({ kind: 'stops', node, segIds: [segments.findIndex((sg) => sg.from === node || sg.to === node)] })
    }, [LON0 + dLon + 4 * STEP, LAT0 + dLat + 3 * STEP])
    await settled(page, true)
    await showSignal(page)
    const { signs } = await drawnControls(page)
    expect(signs).toBeGreaterThan(0)
    await page.evaluate((fails) => {
      const { simulationClient, useStore } = window.__trafficity
      const { trips } = simulationClient
      Object.assign(window, { __trips: trips })
      simulationClient.trips = () => (fails ? Promise.reject(new Error('arrêt')) : Promise.resolve(null))
      useStore.setState({ playing: fails })
    }, rejected)
    const timeline = page.getByRole('slider', { name: 'Heure affichée' })
    await openTab(page, 'Résultats')
    await tabTo(page, timeline)
    await page.keyboard.press('ArrowRight')
    // Two frames, so that a running animation had its chance to draw the old vehicles again.
    const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    await expect.poll(() => vehicles(page), { timeout: 10_000 }).toBe(0)
    await frames()
    expect(await vehicles(page)).toBe(0)
    const alert = page.getByRole('alert').filter({ hasText: 'L’animation des véhicules n’est pas disponible' })
    await alert.waitFor({ timeout: 10_000 })
    // Nothing that would pass for a result: no signal light, no simulated time. The signs stay.
    await expect.poll(() => drawnControls(page), DRAWN).toEqual({ lights: 0, signs })
    expect(await clock(page).isVisible()).toBe(false)
    expect(await page.evaluate(() => {
      const { runs, activeId } = window.__trafficity.useStore.getState()
      return Boolean(runs[activeId!].base)
    })).toBe(true)

    // The trips can be read again: the vehicles come back and the message leaves.
    await page.evaluate(() => {
      window.__trafficity.simulationClient.trips = (window as unknown as { __trips: typeof Client.simulationClient.trips }).__trips
    })
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => vehicles(page), DRAWN).toBeGreaterThan(0)
    await expect.poll(() => alert.count(), DRAWN).toBe(0)
    await expect.poll(async () => (await drawnControls(page)).lights, DRAWN).toBeGreaterThan(0)
    // Paused, no frame writes the time: it comes back with the trips.
    await expect.poll(() => clock(page).isVisible(), DRAWN).toBe(true)
    await expect.poll(() => clock(page).textContent(), DRAWN).toMatch(rejected ? /^10 h/ : /^10 h 00 min 00 s$/)
    await page.context().close()
  })

  it('reste affichée sans WebGL, comme chez Googlebot, et mène au site de présentation', { timeout: SLOW_MS }, async () => {
    const page = await openApp({ webgl: false })
    const alert = page.getByRole('alert')
    await alert.getByText('WebGL2').waitFor()
    expect(await alert.getByRole('link').getAttribute('href')).toBe('https://adryserage.github.io/Trafficity/')
    expect(await page.locator('h1').innerText()).toContain('Trafficity')
    await expectNoSeriousViolation(page, 'sans WebGL')
    await page.context().close()
  })

  it('passe le contrôle axe et a des cibles de 24 px sur la page vide, les fiches et le rapport', { timeout: SLOW_MS }, async () => {
    const page = await openApp()
    const check = async (state: string) => {
      await openAllSections(page)
      await expectNoSeriousViolation(page, state)
      await expectLargeTargets(page, state)
    }
    // A visible outline on the map, a view and a button, inside what would clip it.
    for (const target of [canvas(page), page.getByRole('radio', { name: 'Voitures' }), page.getByRole('button', { name: 'À propos' })]) {
      await page.evaluate(() => (document.activeElement as HTMLElement).blur())
      await tabTo(page, target)
      expect(await target.evaluate((el) => getComputedStyle(el).outline)).toContain('3px solid')
    }

    await check('page vide')

    // The labels MapLibre writes in English by default.
    expect(await page.getByRole('button', { name: 'Zoom avant' }).count()).toBe(1)
    expect(await page.getByRole('button', { name: 'Zoom arrière' }).count()).toBe(1)
    expect(await page.content()).not.toMatch(/Zoom (in|out)|Toggle attribution|aria-label="Map"/)
    expect(await page.locator('html').getAttribute('lang')).toBe('fr-CA')

    await importCell(page)
    await openFromList(page, 'Rues', 'rangee 3')
    // The left panel shows one tab at a time, and axe skips what is hidden.
    for (const tab of ['Scénario', 'Résultats', 'Données', 'Secteur'] as const) {
      await openTab(page, tab)
      await check(`fiche de rue, onglet ${tab}`)
    }
    await page.keyboard.press('Escape')
    await openFromList(page, 'Intersections', 'rangee 3 / colonne 3')
    await check('fiche d’intersection')
    await openTab(page, 'Résultats')
    await tabTo(page, page.getByRole('button', { name: 'Rapport', exact: true }))
    await page.keyboard.press('Enter')
    await focused(page.getByRole('dialog'))
    await check('rapport')

    // Reduced motion: no loading indicator moves.
    expect(
      await page.evaluate(() => {
        const bar = Object.assign(document.createElement('div'), { className: 'progress', innerHTML: '<span class="indeterminate"></span>' })
        document.body.append(bar)
        const { animationName } = getComputedStyle(bar.firstElementChild!)
        bar.remove()
        return animationName
      }),
    ).toBe('none')
    await page.context().close()
  })
})
