import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetchCell = vi.fn(async () => {
  throw new Error('réseau coupé')
})
const saved = { sectors: [{ id: 's1', name: 'S', tile: { x: 0, y: 0 }, network: { bbox: [0, 0, 1, 1], contextLoaded: false, activityPoints: [] }, edits: [], sites: [] }], activeId: 's1' }

vi.mock('idb-keyval', () => ({ get: vi.fn(async () => structuredClone(saved)), set: vi.fn(async () => {}) }))
vi.mock('../engine/osm', async (orig) => ({ ...(await orig<typeof import('../engine/osm')>()), fetchCell }))
vi.mock('../engine/modalSplit', async (orig) => ({
  ...(await orig<typeof import('../engine/modalSplit')>()),
  calibrateModeConstants: async (_t: unknown, constants: unknown, run: (c: unknown) => Promise<unknown>) => {
    await run(constants)
    return { converged: true, constants, iterations: 1, maxGap: 0 }
  },
  simulatedShares: () => ({}),
}))
const simulate = vi.fn(async () => ({ calibrationFactors: null }))
vi.mock('../sim/client', () => ({ simulationClient: { simulate } }))

describe('startApp', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    fetchCell.mockClear()
  })

  it('tries the buildings download once at startup, and not again after a failure was recorded', async () => {
    const { startApp } = await import('./actions')
    const { useStore } = await import('./store')
    startApp()
    await vi.waitFor(() => expect(useStore.getState().sectors[0]?.contextFailed).toBe(true))
    expect(fetchCell).toHaveBeenCalledTimes(1)

    saved.sectors[0] = { ...saved.sectors[0], contextFailed: true } as never
    startApp()
    await new Promise((r) => setTimeout(r, 20))
    expect(fetchCell).toHaveBeenCalledTimes(1)
  })

  it('keeps the sector flagged as failed once the automatic recompute has finished', async () => {
    const { startApp } = await import('./actions')
    const { useStore } = await import('./store')
    useStore.setState({ runs: {} })
    saved.sectors[0] = { ...saved.sectors[0], contextFailed: true } as never
    fetchCell.mockClear()
    simulate.mockClear()
    startApp()
    await vi.waitFor(() => expect(simulate).toHaveBeenCalled())
    await vi.waitFor(() => expect(useStore.getState().runs.s1?.running).toBe(false))
    expect(useStore.getState().sectors[0].contextFailed).toBe(true)
    expect(fetchCell).not.toHaveBeenCalled()
  })
})

describe('calibrateModalSplit', () => {
  it('passes the sector OD matrix to the calibration simulations, or null without one', async () => {
    const { calibrateModalSplit } = await import('./actions')
    const { useStore } = await import('./store')
    const od = { zones: [], flows: [] } as never
    const sector = { ...saved.sectors[0], od }
    useStore.setState({ sectors: [sector], activeId: 's1', params: { modeConstants: {} } } as never)
    simulate.mockClear()
    await calibrateModalSplit()
    expect(simulate).toHaveBeenCalled()
    expect((simulate.mock.calls as unknown as [{ od: unknown; scenarioKey: string }][])[0][0]).toMatchObject({ scenarioKey: 'calage', od })

    useStore.setState({ sectors: [{ ...saved.sectors[0], od: undefined }], activeId: 's1', params: { modeConstants: {} } } as never)
    simulate.mockClear()
    await calibrateModalSplit()
    expect((simulate.mock.calls as unknown as [{ od: unknown }][])[0][0].od).toBeNull()
  })
})

describe('loadEdgeSections', () => {
  it('keeps the import going with the class volumes and a warning when the MTMD service fails', async () => {
    const { loadEdgeSections } = await import('./actions')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })))
    expect(await loadEdgeSections([-73.6, 45.7, -73.59, 45.71])).toEqual({ sections: null, warning: expect.stringContaining('Débits du MTMD non chargés') })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    expect((await loadEdgeSections([-73.6, 45.7, -73.59, 45.71])).warning).toContain('Failed to fetch')
    vi.unstubAllGlobals()
  })

  it('imports a sector with its MTMD sections, or without them and with a warning when the service fails', async () => {
    const realFetch = globalThis.fetch
    const { importTile } = await import('./actions')
    const { useStore } = await import('./store')
    const { tileBbox } = await import('./tiles')
    const tile = { x: -5738, y: 5084 }
    const [w, s, e] = tileBbox(tile)
    const y = s + 0.001
    const street = { type: 'way', id: 1, nodes: [1, 2, 3, 4], geometry: [{ lon: w - 0.001, lat: y }, { lon: w + 0.001, lat: y }, { lon: e - 0.001, lat: y }, { lon: e + 0.001, lat: y }], tags: { highway: 'trunk', name: 'Boulevard' } }
    fetchCell.mockImplementation((async (kind: string) => (kind === 'streets' ? { elements: [street] } : { elements: [] })) as never)
    const section = { type: 'Feature', properties: { ide_sectn_trafc: 7, val_djma_annee_1: '26000.0', djma_annee_1: 2025 }, geometry: { type: 'LineString', coordinates: [[w - 0.01, y], [e + 0.01, y]] } }
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    for (const [mtmd, expected] of [
      [async () => ({ ok: true, json: async () => ({ features: [section] }) }), 1],
      [async () => ({ ok: false, status: 500 }), undefined],
    ] as const) {
      useStore.setState({ sectors: [], activeId: null, runs: {} } as never)
      vi.stubGlobal('fetch', vi.fn(mtmd))
      await importTile(tile)
      const imported = useStore.getState().sectors[0]
      expect(imported.network.segments.length).toBeGreaterThan(0)
      expect(imported.network.edgeSections?.length).toBe(expected)
      if (expected === undefined) expect(useStore.getState().runs[imported.id]?.warning).toContain('Débits du MTMD non chargés')
    }
    vi.stubGlobal('fetch', realFetch)
  })

  it('finishes the import without the MTMD sections when the service never answers', async () => {
    const realFetch = globalThis.fetch
    const { importTile, SERVICE_TIMEOUT_MS } = await import('./actions')
    const { useStore } = await import('./store')
    const { tileBbox } = await import('./tiles')
    const tile = { x: -5738, y: 5084 }
    const [w, s, e] = tileBbox(tile)
    const y = s + 0.001
    const street = { type: 'way', id: 1, nodes: [1, 2, 3, 4], geometry: [{ lon: w - 0.001, lat: y }, { lon: w + 0.001, lat: y }, { lon: e - 0.001, lat: y }, { lon: e + 0.001, lat: y }], tags: { highway: 'trunk', name: 'Boulevard' } }
    fetchCell.mockImplementation((async (kind: string) => (kind === 'streets' ? { elements: [street] } : { elements: [] })) as never)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
      vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
      useStore.setState({ sectors: [], activeId: null, runs: {} } as never)
      const done = importTile(tile)
      await vi.advanceTimersByTimeAsync(SERVICE_TIMEOUT_MS)
      await done
      const imported = useStore.getState().sectors[0]
      expect(imported.network.segments.length).toBeGreaterThan(0)
      expect(imported.network.edgeSections).toBeUndefined()
      const warning = useStore.getState().runs[imported.id]?.warning
      expect(warning).toContain('Débits du MTMD non chargés')
      expect(warning).toContain('pas de réponse en 15 s')
    } finally {
      vi.useRealTimers()
      vi.stubGlobal('fetch', realFetch)
    }
  })
})

describe('services read at import (Montréal signals, MTMD sections)', () => {
  const montreal: [number, number, number, number] = [-73.6, 45.5, -73.59, 45.51]
  const never = () => new Promise<never>(() => {})
  type Behaviour = 'ok' | 'http' | 'reject' | 'silent' | 'stalledBody' | 'badBody'
  const fetchFor = (behaviour: Behaviour, body: unknown) => async () => {
    if (behaviour === 'silent') return never()
    if (behaviour === 'reject') throw new TypeError('Failed to fetch')
    if (behaviour === 'http') return { ok: false, status: 503 }
    if (behaviour === 'stalledBody') return { ok: true, status: 200, json: never }
    if (behaviour === 'badBody') return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input') } }
    return { ok: true, status: 200, json: async () => body }
  }
  const behaviours = fc.constantFrom<Behaviour>('ok', 'http', 'reject', 'silent', 'stalledBody', 'badBody')

  beforeEach(() => {
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('gives up after 15 s by default, and says so in the warning', async () => {
    const { loadCitySignals, loadEdgeSections, SERVICE_TIMEOUT_MS } = await import('./actions')
    expect(SERVICE_TIMEOUT_MS).toBe(15_000)
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(never))
    const edge = loadEdgeSections(montreal)
    const city = loadCitySignals(montreal)
    await vi.advanceTimersByTimeAsync(SERVICE_TIMEOUT_MS)
    expect(await edge).toEqual({ sections: null, warning: expect.stringContaining('pas de réponse en 15 s') })
    expect(await city).toEqual({ points: [], warning: expect.stringContaining('pas de réponse en 15 s') })
  })

  it('also gives up when the headers arrive but the body never ends', async () => {
    const { loadEdgeSections } = await import('./actions')
    vi.stubGlobal('fetch', vi.fn(fetchFor('stalledBody', null)))
    expect(await loadEdgeSections(montreal, 20)).toEqual({ sections: null, warning: expect.stringContaining('pas de réponse en 0.02 s') })
  })

  it('never rejects, resolves within the delay, and warns exactly when the data was not loaded', async () => {
    const { loadCitySignals, loadEdgeSections } = await import('./actions')
    const timeoutMs = 20
    const marginMs = 500
    const loaders = [
      { load: () => loadCitySignals(montreal, timeoutMs), body: { result: { records: [{ Longitude: '-73.595', Latitude: '45.505' }] } }, loaded: (r: { points?: unknown[] }) => r.points?.length === 1 },
      { load: () => loadEdgeSections(montreal, timeoutMs), body: { features: [] }, loaded: (r: { sections?: unknown }) => Array.isArray(r.sections) },
    ]
    await fc.assert(
      fc.asyncProperty(behaviours, fc.constantFrom(0, 1), async (behaviour, which) => {
        const { load, body, loaded } = loaders[which]
        vi.stubGlobal('fetch', vi.fn(fetchFor(behaviour, body)))
        const start = performance.now()
        const result = await load()
        expect(performance.now() - start).toBeLessThan(timeoutMs + marginMs)
        expect(result.warning === null).toBe(loaded(result as never))
        expect(result.warning === null).toBe(behaviour === 'ok')
        if (behaviour === 'silent' || behaviour === 'stalledBody') expect(result.warning).toContain('pas de réponse en')
      }),
      { numRuns: 60 },
    )
  })
})

describe('counts downloaded on request (Montréal counts, MTMD volumes)', () => {
  const bbox: [number, number, number, number] = [-73.61, 45.49, -73.59, 45.51]
  const never = () => new Promise<never>(() => {})
  type Behaviour = 'ok' | 'empty' | 'http' | 'reject' | 'silent' | 'stalledBody' | 'badBody'
  const header = 'Id_Reference,Id_Intersection,Nom_Intersection,Date,Heure,Minute,Code_Banque,Longitude,Latitude,NBLT,NBT,NBRT,SBLT,SBT,SBRT,EBLT,EBT,EBRT,WBLT,WBT,WBRT'
  const csv = [header, ...[0, 15, 30, 45].map((m) => `1,10,Test,2026-05-12,7,${m},0,-73.6,45.5,10,0,0,0,0,0,0,0,0,0,0,0`)].join('\n')
  const section = { type: 'Feature', properties: { ide_sectn_trafc: 7, val_djma_annee_1: '26000.0', djma_annee_1: 2025 }, geometry: { type: 'LineString', coordinates: [[-73.605, 45.5], [-73.595, 45.5]] } }
  const loaders = {
    montreal: { ok: csv, empty: header, read: 'text' as const },
    mtmd: { ok: { features: [section] }, empty: { features: [] }, read: 'json' as const },
  }
  type Loader = keyof typeof loaders
  const fetchFor = (behaviour: Behaviour, loader: Loader) => async () => {
    const { read } = loaders[loader]
    if (behaviour === 'silent') return never()
    if (behaviour === 'reject') throw new TypeError('Failed to fetch')
    if (behaviour === 'http') return { ok: false, status: 503 }
    if (behaviour === 'stalledBody') return { ok: true, status: 200, [read]: never }
    if (behaviour === 'badBody') return { ok: true, status: 200, [read]: async () => { throw new SyntaxError('Unexpected end of input') } }
    const body = loaders[loader][behaviour]
    return { ok: true, status: 200, [read]: async () => body }
  }
  const behaviours = fc.constantFrom<Behaviour>('ok', 'empty', 'http', 'reject', 'silent', 'stalledBody', 'badBody')
  const network = { bbox, nodes: [], segments: [], signals: [], buildings: [], contextLoaded: true, activityPoints: [] }

  /** A fresh module each time, so the Montréal cache starts empty. */
  async function fresh() {
    vi.resetModules()
    const actions = await import('./actions')
    const { useStore } = await import('./store')
    useStore.setState({ sectors: [{ id: 's1', name: 'S', tile: { x: 0, y: 0 }, network, edits: [], sites: [] }], activeId: 's1', neighborRing: false, job: { kind: 'idle' } } as never)
    const load = (loader: Loader, timeoutMs?: number) => (loader === 'montreal' ? actions.loadMontrealCounts(timeoutMs) : actions.loadMtmdVolumes(timeoutMs))
    return { actions, load, state: () => useStore.getState() as unknown as { job: { kind: string; message?: string }; sectors: { sites: { source: string }[] }[] } }
  }

  beforeEach(() => {
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('gives up after 15 s by default, and says so in the error', async () => {
    for (const loader of ['montreal', 'mtmd'] as const) {
      const { load, state, actions } = await fresh()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      vi.stubGlobal('fetch', vi.fn(never))
      const done = load(loader)
      expect(state().job.kind).toBe('busy')
      await vi.advanceTimersByTimeAsync(actions.SERVICE_TIMEOUT_MS)
      await done
      expect(state().job).toEqual({ kind: 'failed', message: expect.stringContaining('pas de réponse en 15 s') })
      vi.useRealTimers()
    }
  })

  it('also gives up when the headers arrive but the body never ends', async () => {
    for (const loader of ['montreal', 'mtmd'] as const) {
      const { load, state } = await fresh()
      vi.stubGlobal('fetch', vi.fn(fetchFor('stalledBody', loader)))
      await load(loader, 20)
      expect(state().job).toEqual({ kind: 'failed', message: expect.stringContaining('pas de réponse en 0.02 s') })
    }
  })

  it('downloads the Montréal counts again after a timeout', async () => {
    const { load, state } = await fresh()
    const fetchMock = vi.fn(fetchFor('silent', 'montreal'))
    vi.stubGlobal('fetch', fetchMock)
    await load('montreal', 20)
    expect(state().job.kind).toBe('failed')
    fetchMock.mockImplementation(fetchFor('ok', 'montreal'))
    await load('montreal', 20)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(state().job.kind).toBe('idle')
  })

  it('never leaves the job busy, keeps fast answers as before, and empties the Montréal cache after any error', async () => {
    const timeoutMs = 20
    const marginMs = 500
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<Loader>('montreal', 'mtmd'), fc.array(behaviours, { minLength: 1, maxLength: 4 }), async (loader, steps) => {
        const { load, state } = await fresh()
        const fetchMock = vi.fn()
        vi.stubGlobal('fetch', fetchMock)
        let cached: Behaviour | null = null
        let calls = 0
        for (const behaviour of steps) {
          fetchMock.mockImplementation(fetchFor(behaviour, loader))
          const outcome = await Promise.race([load(loader, timeoutMs).then(() => 'done'), new Promise((r) => setTimeout(() => r('stuck'), timeoutMs + marginMs))])
          expect(outcome).toBe('done')
          const { job, sectors } = state()
          expect(job.kind).not.toBe('busy')
          if (!cached) calls++
          expect(fetchMock).toHaveBeenCalledTimes(calls)
          // A cached Montréal file answers like the download it came from.
          const effective: Behaviour = cached ?? behaviour
          if (effective === 'ok') {
            expect(job).toEqual({ kind: 'idle' })
            expect(sectors[0].sites.map((s) => s.source)).toEqual([loader])
          } else {
            expect(job.kind).toBe('failed')
            if (effective === 'empty') expect(job.message).toMatch(loader === 'montreal' ? /aucune intersection/ : /Aucune route du Ministère/)
            if (effective === 'http') expect(job.message).toContain('503')
            if (effective === 'silent' || effective === 'stalledBody') expect(job.message).toContain('pas de réponse en 0.02 s')
          }
          // Only a file that parsed stays in the Montréal cache; an empty answer is a valid file.
          if (loader === 'montreal' && (effective === 'ok' || effective === 'empty')) cached = effective
        }
      }),
      { numRuns: 40 },
    )
  })
})

describe('groupe de secteurs actif', () => {
  type Box = [number, number, number, number]
  const networkIn = (bbox: Box, cells?: Box[]) => ({ bbox, ...(cells ? { cells } : {}), nodes: [], segments: [], signals: [], stops: [], turnBans: [], buildings: [], activityPoints: [], transitLines: [], contextLoaded: true, importedAt: '2026-12-07' })

  async function setup() {
    vi.resetModules()
    const actions = await import('./actions')
    const { useStore } = await import('./store')
    const { groupId } = await import('./group')
    const { tileAt, tileBbox, tileKey } = await import('./tiles')
    const left = tileAt(-73.6, 45.5)
    const right = { x: left.x + 1, y: left.y }
    const sectors = [left, right].map((tile, i) => ({ id: tileKey(tile), name: `Secteur ${i}`, tile, network: networkIn(tileBbox(tile)), edits: [], sites: [] }))
    const members = sectors.map((s) => s.id).sort()
    const cells = [tileBbox(left), tileBbox(right)]
    const group = { ...sectors[0], id: groupId(members), name: 'Groupe', members, notices: [], network: networkIn([cells[0][0], cells[0][1], cells[1][2], cells[1][3]], cells), sites: [{ id: 'csv:1' }] }
    useStore.setState({ sectors, groups: [group], activeId: group.id, runs: {}, job: { kind: 'idle' }, neighborRing: false } as never)
    return { actions, useStore, sectors, group }
  }

  beforeEach(() => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    simulate.mockClear()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('groupe : une seule simulation tourne, sur le réseau fusionné et ses comptages', async () => {
    const idb = await import('idb-keyval')
    vi.mocked(idb.get).mockResolvedValueOnce(undefined)
    const { actions, useStore, group } = await setup()
    actions.startApp()
    useStore.setState({ calibrate: false })
    await vi.waitFor(() => expect(useStore.getState().runs[group.id]?.baseInputs).toBeTruthy())
    expect(simulate).toHaveBeenCalledOnce()
    expect((simulate.mock.calls as unknown as [Record<string, unknown>][])[0][0]).toMatchObject({ scenarioKey: `${group.id}:base`, network: group.network, sites: group.sites })
  })

  it('groupe : comptages, modifications et calage modal visent le groupe actif, ses secteurs restent tels quels', async () => {
    const { actions, useStore, sectors, group } = await setup()
    const [w, s, e, n] = group.network.bbox
    const section = { type: 'Feature', properties: { ide_sectn_trafc: 7, val_djma_annee_1: '26000.0', djma_annee_1: 2025 }, geometry: { type: 'LineString', coordinates: [[w + 0.001, (s + n) / 2], [e - 0.001, (s + n) / 2]] } }
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ features: [section] }) })))
    await actions.loadMtmdVolumes(1000)
    useStore.getState().addEdit({ kind: 'close', segId: 0 })
    const state = useStore.getState()
    expect(state.groups[0].sites.map((s) => s.id)).toEqual(['csv:1', 'mtmd:7'])
    expect(state.groups[0].edits).toEqual([{ kind: 'close', segId: 0 }])
    expect(state.sectors).toEqual(sectors)

    useStore.setState({ params: { ...useStore.getState().params, modeConstants: {} } as never })
    await actions.calibrateModalSplit()
    expect((simulate.mock.calls as unknown as [Record<string, unknown>][])[0][0]).toMatchObject({ scenarioKey: 'calage', network: group.network })
  })

  it('groupe : gardé dans le navigateur, puis relu au démarrage, toujours actif', async () => {
    const idb = await import('idb-keyval')
    vi.mocked(idb.get).mockResolvedValueOnce(undefined)
    const { actions, useStore, sectors, group } = await setup()
    vi.mocked(idb.set).mockClear()
    actions.startApp()
    useStore.setState({ calibrate: false })
    await vi.waitFor(() => expect(idb.set).toHaveBeenCalled(), { timeout: 3000 })
    const written = vi.mocked(idb.set).mock.calls.at(-1)![1]
    expect(written).toMatchObject({ sectors, groups: [group], activeId: group.id })

    vi.resetModules()
    const reopened = await import('./actions')
    const { useStore: store } = await import('./store')
    vi.mocked(idb.get).mockResolvedValueOnce(structuredClone(written))
    reopened.startApp()
    await vi.waitFor(() => expect(store.getState().groups).toHaveLength(1))
    expect(store.getState()).toMatchObject({ sectors, groups: [group], activeId: group.id })
  })

  it('groupe : coupé par le réglage, le groupe enregistré n’est pas le secteur actif', async () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '0')
    const { actions, useStore } = await setup()
    await actions.calibrateModalSplit()
    expect(simulate).not.toHaveBeenCalled()
    const { activeSector } = await import('./store')
    expect(activeSector(useStore.getState())).toBeNull()
  })
})
