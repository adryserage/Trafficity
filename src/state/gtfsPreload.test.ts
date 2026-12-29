import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { GTFS_CELL_MAX_BYTES, GTFS_FORMAT_HEADER, type GtfsCell, type GtfsCellAgency } from '../engine/gtfsCell'
import type { GtfsRoute } from '../engine/gtfs'
import type { LngLat } from '../engine/types'

const cache = vi.hoisted(() => new Map<string, unknown>())
const fetchCell = vi.hoisted(() => vi.fn())
const files = vi.hoisted(() => ({ openProjectFile: vi.fn(), confirmReplace: vi.fn(async () => true), saveProjectFile: vi.fn(), confirmReset: vi.fn(async () => true) }))
vi.mock('idb-keyval', () => ({
  get: async (key: string) => structuredClone(cache.get(key)),
  set: async (key: string, value: unknown) => void cache.set(key, structuredClone(value)),
  del: async (key: string) => void cache.delete(key),
}))
vi.mock('../engine/osm', async (orig) => ({ ...(await orig<typeof import('../engine/osm')>()), fetchCell }))
const simulate = vi.hoisted(() => vi.fn(async () => ({ calibrationFactors: null })))
const readGtfs = vi.hoisted(() => vi.fn())
vi.mock('../sim/client', () => ({ simulationClient: { simulate, gtfs: readGtfs } }))
vi.mock('./files', () => files)
vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })

const { useStore } = await import('./store')
const { importTile, loadGtfsFile, openProject, preloadGtfs, removeGtfs, removeSector, SERVICE_TIMEOUT_MS, simulateAllSectors } = await import('./actions')
const { gtfsPreloadEnabled, gtfsSource, mergeCells, setGtfsSource } = await import('./gtfsPreload')
const { parseProject, serializeProject } = await import('./projectFile')
const { tileBbox, tileKey } = await import('./tiles')
const { DESKTOP_OSM_PROXY_URL } = await import('../config')

// A cell of Terrebonne, crossed by one boulevard that bus 44 of the STM and bus 1 of exo run on.
const TILE = { x: -5738, y: 5084 }
const ID = tileKey(TILE)
const [W, S, E] = tileBbox(TILE)
const Y = S + 0.001
const along = (u: number): LngLat => [W + u * (E - W), Y]
const STREET = { type: 'way', id: 1, nodes: [1, 2, 3, 4], geometry: [{ lon: W - 0.001, lat: Y }, { lon: W + 0.001, lat: Y }, { lon: E - 0.001, lat: Y }, { lon: E + 0.001, lat: Y }], tags: { highway: 'trunk', name: 'Boulevard' } }
const LINE_44 = { type: 'relation', id: 44, members: [{ type: 'way', ref: 1, role: '' }], tags: { route: 'bus', ref: '44', network: 'STM', operator: 'STM' } }

const route = (id: string, shortName: string, stops: LngLat[]): GtfsRoute => ({ id, shortName, longName: '', passagesByHour: new Array(24).fill(5), minPerKm: null, stops })
const agency = (id: string, routes: GtfsRoute[], fileDate = '2026-11-03'): GtfsCellAgency => ({ id, name: `Société ${id}`, attribution: `Données ouvertes ${id}, CC BY 4.0.`, fileDate, serviceDate: '2026-11-04', routes })
/** STM 44 on the boulevard, and an exo line OpenStreetMap does not know, which gets created from its stops. */
const CELL: GtfsCell = { format: 1, cell: ID, agencies: [agency('stm', [route('44', '44', [along(0.2), along(0.5)])]), agency('exo-mrclm', [route('9', '9', [along(0.3), along(0.7)])])] }

/** A source that answers `CELL`, counting its calls. */
const fakeSource = (answer: (tile: { x: number; y: number }, signal: AbortSignal) => Promise<GtfsCell> = async () => structuredClone(CELL)) => ({ label: 'source d’essai', cell: vi.fn(answer) })

const sector = () => useStore.getState().sectors.find((s) => s.id === ID)!

beforeEach(() => {
  cache.clear()
  fetchCell.mockReset()
  fetchCell.mockImplementation(async (kind: string) => ({ elements: kind === 'streets' ? [STREET] : [LINE_44] }))
  // The MTMD and city services answer nothing: their notices are not the subject here.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })))
  useStore.setState({ sectors: [], groups: [], activeId: null, runs: {}, job: { kind: 'idle' }, neighborRing: false })
})

afterEach(() => {
  setGtfsSource(null)
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

/** Imports the cell and waits for its context, then for the preload if one runs. */
async function imported() {
  await importTile(TILE)
  await vi.waitFor(() => expect(sector().network.contextLoaded).toBe(true))
  await new Promise((r) => setTimeout(r, 0))
}

describe('préchargement coupé par défaut', () => {
  it('sans VITE_GTFS_PRELOAD, aucune demande d’horaires ne part et le secteur garde la fréquence par défaut', async () => {
    vi.stubEnv('VITE_OSM_PROXY_URL', 'https://proxy.example')
    expect(gtfsPreloadEnabled()).toBe(false)
    expect(gtfsSource()).toBeNull()
    const source = fakeSource()
    setGtfsSource(source)
    expect(gtfsSource()).toBeNull()
    await imported()
    expect(source.cell).not.toHaveBeenCalled()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/api/gtfs'))).toBe(false)
    expect(sector().network.gtfs).toBeUndefined()
    expect(sector().network.transitLines.map((l) => l.gtfs)).toEqual([undefined])
  })

  it('une autre valeur que 1 ne l’active pas', () => {
    for (const value of ['0', 'oui', 'true', ' 1', '']) {
      vi.stubEnv('VITE_GTFS_PRELOAD', value)
      expect(gtfsPreloadEnabled(), value).toBe(false)
    }
  })
})

describe('source du proxy', () => {
  beforeEach(() => vi.stubEnv('VITE_GTFS_PRELOAD', '1'))

  const answer = (body: unknown, headers: Record<string, string> = { [GTFS_FORMAT_HEADER]: '1' }, status = 200) =>
    vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }))

  it('prend l’adresse de osmProxyUrl() : démo web, application de bureau, rien sans adresse', async () => {
    vi.stubGlobal('fetch', answer(CELL))
    const bbox = tileBbox(TILE).join(',')
    vi.stubEnv('VITE_OSM_PROXY_URL', 'https://demo.example/')
    await gtfsSource()!.cell(TILE, new AbortController().signal)
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(`https://demo.example/api/gtfs?bbox=${bbox}`)

    vi.stubEnv('VITE_OSM_PROXY_URL', '')
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }), __TAURI_INTERNALS__: {} })
    await gtfsSource()!.cell(TILE, new AbortController().signal)
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe(`${DESKTOP_OSM_PROXY_URL}/api/gtfs?bbox=${bbox}`)

    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    expect(gtfsSource()).toBeNull()
    await imported()
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/gtfs'))).toHaveLength(2)
    expect(sector().network.gtfs).toBeUndefined()
  })

  it.each([
    ['404', answer({ error: 'Introuvable.' }, {}, 404), /répondu 404/],
    ['429', answer({ error: 'Trop de demandes.' }, { [GTFS_FORMAT_HEADER]: '1' }, 429), /répondu 429/],
    ['en-tête absent', answer(CELL, {}), /format des horaires inconnu/],
    ['version plus récente', answer({ ...CELL, format: 2 }, { [GTFS_FORMAT_HEADER]: '2' }), /version plus récente/],
    ['plus de 2 Mo', answer(' '.repeat(GTFS_CELL_MAX_BYTES + 1)), /plus de 2 Mo/],
    ['réponse illisible', answer('{"format":1,'), /illisible/],
    ['parseGtfsCell en erreur', answer({ ...CELL, agencies: [{ ...CELL.agencies[0], fileDate: 'hier' }] }), /date invalide pour stm/],
    ['autre case', answer({ ...CELL, cell: '1:1' }), /autre case/],
    ['réseau coupé', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))), / : serveur injoignable\.$/],
    ['corps coupé', vi.fn(async () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('network error')) }), { headers: { [GTFS_FORMAT_HEADER]: '1' } })), / : réponse illisible\.$/],
  ])('échec : %s laisse la fréquence par défaut avec une note, et l’import réussit', async (_, fetcher, message) => {
    vi.stubEnv('VITE_OSM_PROXY_URL', 'https://proxy.example')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/api/gtfs') ? fetcher() : { ok: false, status: 503 })))
    await imported()
    await vi.waitFor(() => expect(useStore.getState().runs[ID]?.warning).toContain('Horaires d’autobus non préchargés (serveur OpenStreetMap du projet)'))
    expect(useStore.getState().runs[ID].warning).toMatch(message)
    expect(useStore.getState().job).toEqual({ kind: 'idle' })
    expect(sector().network.gtfs).toBeUndefined()
    expect(sector().network.transitLines.map((l) => l.gtfs)).toEqual([undefined])
    // One try only.
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/gtfs'))).toHaveLength(1)
  })
})

describe('préchargement à l’import', () => {
  beforeEach(() => vi.stubEnv('VITE_GTFS_PRELOAD', '1'))

  it('pose les horaires de la case sur ses lignes après le contexte, par une source qui suit l’interface', async () => {
    const source = fakeSource()
    setGtfsSource(source)
    await importTile(TILE)
    // The map and the job are there before the timetables, which wait for the bus lines of the context.
    expect(useStore.getState().job).toEqual({ kind: 'idle' })
    expect(sector().network.gtfs).toBeUndefined()
    await vi.waitFor(() => expect(sector().network.gtfs?.origin).toBe('preload'))
    expect(source.cell).toHaveBeenCalledTimes(1)
    expect(source.cell.mock.calls[0][0]).toEqual(TILE)
    expect(fetchCell.mock.invocationCallOrder.at(-1)).toBeLessThan(source.cell.mock.invocationCallOrder[0])
    const { gtfs, transitLines } = sector().network
    expect(transitLines.find((l) => l.id === 44)?.gtfs?.routeId).toBe('stm:44')
    expect(transitLines.filter((l) => l.id < 0).map((l) => l.gtfs?.routeId)).toEqual(['exo-mrclm:9'])
    expect(gtfs!.agencies!.map((a) => [a.id, a.fileDate, a.serviceDate, a.matched, a.created])).toEqual([
      ['stm', '2026-11-03', '2026-11-04', 1, 0],
      ['exo-mrclm', '2026-11-03', '2026-11-04', 0, 1],
    ])
    expect(gtfs!.source).toBe('Préchargé : Société stm, fichier du 2026-11-03 ; Société exo-mrclm, fichier du 2026-11-03')
  })

  it('ne précharge pas quand le contexte a échoué, et la note le dit', async () => {
    const source = fakeSource()
    setGtfsSource(source)
    fetchCell.mockImplementation(async (kind: string) => {
      if (kind === 'streets') return { elements: [STREET] }
      throw new Error('Le serveur OpenStreetMap ne répond pas pour le moment.')
    })
    await importTile(TILE)
    await vi.waitFor(() => expect(sector().contextFailed).toBe(true))
    await vi.waitFor(() => expect(useStore.getState().runs[ID]?.warning).toContain('Horaires d’autobus non préchargés : les lignes d’autobus d’OpenStreetMap n’ont pas été chargées.'))
    expect(source.cell).not.toHaveBeenCalled()
  })

  it('une source qui ne répond pas est abandonnée après 15 s, sans nouvel essai', async () => {
    // Imported without a source, then asked of one that never answers.
    await imported()
    const source = fakeSource(() => new Promise(() => {}))
    setGtfsSource(source)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const done = preloadGtfs(ID)
    await vi.advanceTimersByTimeAsync(SERVICE_TIMEOUT_MS)
    await done
    expect(useStore.getState().runs[ID].warning).toContain(`pas de réponse en ${SERVICE_TIMEOUT_MS / 1000} s.`)
    expect(sector().network.gtfs).toBeUndefined()
    expect(source.cell).toHaveBeenCalledTimes(1)
  })

  it('un zip importé pendant la demande l’emporte sur les horaires préchargés', async () => {
    let answer!: (cell: GtfsCell) => void
    const source = fakeSource(() => new Promise((ok) => (answer = ok)))
    setGtfsSource(source)
    await importTile(TILE)
    await vi.waitFor(() => expect(source.cell).toHaveBeenCalled())
    readGtfs.mockResolvedValueOnce({ serviceDate: '2026-11-04', routes: [route('44', '44', [along(0.2), along(0.5)])] })
    useStore.setState({ activeId: ID })
    await loadGtfsFile({ name: 'stm.zip', arrayBuffer: async () => new ArrayBuffer(0) } as File)
    answer(structuredClone(CELL))
    await new Promise((r) => setTimeout(r, 0))
    expect(sector().network.gtfs).toMatchObject({ source: 'stm.zip', matched: 1 })
    expect(sector().network.gtfs?.origin).toBeUndefined()
  })

  it.each([
    ['avant', true],
    ['après', false],
  ])('un secteur retiré puis réimporté pendant la demande reçoit ses horaires une fois son contexte là, l’ancienne réponse arrivant %s lui', async (_when, beforeContext) => {
    const answers: (() => void)[] = []
    const source = fakeSource(() => new Promise((ok) => answers.push(() => ok(structuredClone(CELL)))))
    let releaseContext = () => {}
    const gate = new Promise<void>((resolve) => (releaseContext = resolve))
    // No request outlives the test, even a failed one: the next would find the sector still asking.
    onTestFinished(async () => {
      releaseContext()
      for (const answer of answers.splice(0)) answer()
      await new Promise((r) => setTimeout(r, 0))
    })
    setGtfsSource(source)
    await importTile(TILE)
    await vi.waitFor(() => expect(source.cell).toHaveBeenCalledTimes(1))
    removeSector(ID)
    // The context of the new import is read from OpenStreetMap again, and waits until let through.
    cache.clear()
    fetchCell.mockImplementation(async (kind: string) => {
      if (kind !== 'streets') await gate
      return { elements: kind === 'streets' ? [STREET] : [LINE_44] }
    })
    await importTile(TILE)
    expect(sector().network.contextLoaded).toBeFalsy()
    if (beforeContext) {
      answers.shift()!()
      await new Promise((r) => setTimeout(r, 0))
      expect(sector().network.gtfs).toBeUndefined()
    }
    releaseContext()
    await vi.waitFor(() => expect(sector().network.contextLoaded).toBe(true))
    // The new import asks again only when the former answer left the sector without timetables.
    await vi.waitFor(() => expect(source.cell).toHaveBeenCalledTimes(beforeContext ? 2 : 1))
    for (const answer of answers.splice(0)) answer()
    await vi.waitFor(() => expect(sector().network.gtfs?.origin).toBe('preload'))
    const { gtfs, transitLines } = sector().network
    expect(gtfs!.agencies!.map((a) => a.id)).toEqual(['stm', 'exo-mrclm'])
    expect(transitLines.find((l) => l.id === 44)?.gtfs?.routeId).toBe('stm:44')
    expect(source.cell).toHaveBeenCalledTimes(beforeContext ? 2 : 1)
  })
})

describe('retrait des horaires préchargés', () => {
  beforeEach(() => vi.stubEnv('VITE_GTFS_PRELOAD', '1'))

  it('remet les lignes d’OpenStreetMap d’avant, et ni la réouverture ni le recalcul ne les ramènent ; un zip les remplace', async () => {
    const source = fakeSource()
    setGtfsSource(source)
    useStore.setState({ neighborRing: false })
    await importTile(TILE)
    await vi.waitFor(() => expect(sector().network.gtfs).toBeDefined())
    expect(sector().network.transitLines).toHaveLength(2)
    const importedAt = sector().network.gtfs!.importedAt
    expect(importedAt).toBeTruthy()

    removeGtfs(ID)
    expect(sector().gtfsRemoved).toBe(true)
    expect(sector().network.gtfs).toBeUndefined()
    // The line of OpenStreetMap as the context gave it; the one created from exo's stops is gone.
    expect(sector().network.transitLines).toStrictEqual([{ id: 44, ref: '44', name: '44', wayIds: [1], network: 'STM', operator: 'STM' }])

    // Neither a calculation nor the project read back from its file asks again.
    await simulateAllSectors()
    await preloadGtfs(ID)
    const { sectors, groups, activeId, params, calibrate } = useStore.getState()
    files.openProjectFile.mockResolvedValueOnce(parseProject(serializeProject({ sectors, groups, activeId, params, calibrate })))
    await openProject()
    expect(sector().gtfsRemoved).toBe(true)
    expect(sector().network.gtfs).toBeUndefined()
    await new Promise((r) => setTimeout(r, 0))
    expect(source.cell).toHaveBeenCalledTimes(1)

    // A zip brings timetables back and clears the removal.
    readGtfs.mockResolvedValueOnce({ serviceDate: '2026-11-04', routes: [route('44', '44', [along(0.2), along(0.5)])] })
    useStore.setState({ activeId: ID })
    await loadGtfsFile({ name: 'stm.zip', arrayBuffer: async () => new ArrayBuffer(0) } as File)
    expect(sector().gtfsRemoved).toBeUndefined()
    expect(sector().network.gtfs).toMatchObject({ source: 'stm.zip', matched: 1, created: 0 })
  })

  it('propriété : appliquer puis retirer redonne les lignes d’avant, sans horaire ni ligne créée', async () => {
    useStore.setState({ neighborRing: false })
    await importTile(TILE)
    await vi.waitFor(() => expect(sector().network.contextLoaded).toBe(true))
    const base = sector()
    const point = fc.double({ min: 0.05, max: 0.95, noNaN: true }).map(along)
    const routes = fc.uniqueArray(fc.record({ id: fc.constantFrom('44', '9', '1', '2'), ref: fc.constantFrom('', '44', '9'), stops: fc.array(point, { maxLength: 3 }) }), { selector: (r) => r.id, maxLength: 3 })
    const agencies = fc.uniqueArray(fc.record({ id: fc.constantFrom('stm', 'rtl', 'exo-mrclm'), routes }), { selector: (a) => a.id, maxLength: 3 })
    await fc.assert(
      fc.property(agencies, async (list) => {
        const cell: GtfsCell = { format: 1, cell: ID, agencies: list.map((a) => agency(a.id, a.routes.map((r) => route(r.id, r.ref, r.stops)))) }
        setGtfsSource(fakeSource(async () => structuredClone(cell)))
        useStore.setState({ sectors: [structuredClone(base)], runs: {} })
        await preloadGtfs(ID)
        removeGtfs(ID)
        expect(sector().network.transitLines).toStrictEqual(base.network.transitLines)
        expect(sector().network.gtfs).toBeUndefined()
      }),
      { numRuns: 50 },
    )
  })
})

describe('mergeCells', () => {
  const point = fc.tuple(fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 3 })).map(([a, b]): LngLat => [-73.6 + a * 0.004, 45.5 + b * 0.004])
  const routes = fc.uniqueArray(
    fc.record({ id: fc.constantFrom('10', '44', '45'), shortName: fc.constantFrom('', '44'), perHour: fc.integer({ min: 0, max: 9 }), stops: fc.array(point, { minLength: 1, maxLength: 4 }) }),
    { selector: (r) => r.id, maxLength: 3 },
  )
  // The same agency comes with two file dates, so that cells from two downloads meet.
  const agencies = fc.uniqueArray(fc.record({ id: fc.constantFrom('stm', 'rtl'), fileDate: fc.constantFrom('2026-11-01', '2026-11-03'), routes }), { selector: (a) => a.id, maxLength: 2 })
  const cells = fc.array(
    fc.record({ cell: fc.constantFrom('1:1', '1:2', '2:1'), agencies }).map(
      ({ cell, agencies: list }): GtfsCell => ({
        format: 1,
        cell,
        agencies: list.map((a) => ({ ...agency(a.id, a.routes.map((r) => ({ ...route(r.id, r.shortName, r.stops), passagesByHour: new Array(24).fill(r.perHour) }))), fileDate: a.fileDate })),
      }),
    ),
    { maxLength: 4 },
  )
  const keyOf = (p: LngLat) => `${p[0]},${p[1]}`

  it('propriété : une ligne par (société, ligne), aucun arrêt perdu ni répété, la date la plus récente nomme la société', async () => {
    await fc.assert(
      fc.property(cells, (list) => {
        const merged = mergeCells(list)
        expect(new Set(merged.map((a) => a.id)).size).toBe(merged.length)
        for (const a of merged) {
          const copies = list.flatMap((c) => c.agencies.filter((x) => x.id === a.id))
          expect(a.fileDate).toBe(copies.map((x) => x.fileDate).sort().at(-1))
          expect(new Set(a.routes.map((r) => r.id)).size).toBe(a.routes.length)
          expect(a.routes.map((r) => r.id).sort()).toEqual([...new Set(copies.flatMap((x) => x.routes.map((r) => r.id)))].sort())
          for (const r of a.routes) {
            const sent = new Set(copies.flatMap((x) => x.routes.filter((y) => y.id === r.id).flatMap((y) => y.stops.map(keyOf))))
            expect(r.stops.map(keyOf).sort()).toEqual([...sent].sort())
          }
        }
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : l’ordre des cases ne change rien, une case donnée deux fois non plus', async () => {
    await fc.assert(
      fc.property(
        cells.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length, maxLength: list.length }))),
        ([list, shuffled]) => {
          const merged = mergeCells(list)
          expect(mergeCells(shuffled)).toStrictEqual(merged)
          expect(mergeCells([...list, ...list])).toStrictEqual(merged)
          expect(mergeCells(merged.length ? [...list, list[0]] : list)).toStrictEqual(merged)
        },
      ),
      { numRuns: 500 },
    )
  })

  it('deux cases dont la même société a des fichiers de dates différentes : le plus récent donne l’horaire, les arrêts des deux restent', () => {
    const older: GtfsCell = { format: 1, cell: '1:1', agencies: [{ ...agency('stm', [route('44', '44', [[-73.6, 45.5]])]), fileDate: '2026-11-01' }] }
    const newer: GtfsCell = { format: 1, cell: '1:2', agencies: [{ ...agency('stm', [{ ...route('44', '44 ', [[-73.59, 45.5]]), passagesByHour: new Array(24).fill(8) }]), fileDate: '2026-11-03' }] }
    for (const order of [[older, newer], [newer, older]]) {
      const [stm] = mergeCells(order)
      expect(stm.fileDate).toBe('2026-11-03')
      expect(stm.routes).toEqual([{ ...route('44', '44 ', [[-73.6, 45.5], [-73.59, 45.5]]), passagesByHour: new Array(24).fill(8) }])
    }
  })
})
