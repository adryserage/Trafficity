import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const fetchCell = vi.fn(async () => {
  throw new Error('réseau coupé')
})
/** What the faked calibration answers. */
const calibration = vi.hoisted(() => ({ converged: true }))
const saved = { sectors: [{ id: 's1', name: 'S', tile: { x: 0, y: 0 }, network: { bbox: [0, 0, 1, 1], contextLoaded: false, activityPoints: [] }, edits: [], sites: [] }], activeId: 's1' }

vi.mock('idb-keyval', () => ({ get: vi.fn(async () => structuredClone(saved)), set: vi.fn(async () => {}) }))
// `realFetchCell` is the module's own `fetchCell`, sharing its queue with `holdBackground`.
vi.mock('../engine/osm', async (orig) => {
  const actual = await orig<typeof import('../engine/osm')>()
  return { ...actual, fetchCell, realFetchCell: actual.fetchCell }
})
vi.mock('../engine/modalSplit', async (orig) => ({
  ...(await orig<typeof import('../engine/modalSplit')>()),
  calibrateModeConstants: async (_t: unknown, constants: unknown, run: (c: unknown) => Promise<unknown>) => {
    await run(constants)
    return { converged: calibration.converged, constants, iterations: 3, maxGap: 0.05 }
  },
  simulatedShares: () => ({}),
}))
const simulate = vi.fn(async () => ({ calibrationFactors: null }))
/** What the faked GTFS reader answers. */
const readGtfs = vi.fn(async (): Promise<unknown> => ({}))
vi.mock('../sim/client', () => ({ simulationClient: { simulate, gtfs: readGtfs } }))
vi.mock('./files', () => ({ saveProjectFile: vi.fn(), openProjectFile: vi.fn(), confirmReplace: vi.fn(), confirmReset: vi.fn(async () => true) }))
/** `applyGtfs` leaves the network as it is, unless a test asks for the real one. */
const gtfsApply = vi.hoisted(() => ({ real: false }))
vi.mock('../engine/gtfs', async (orig) => {
  const actual = await orig<typeof import('../engine/gtfs')>()
  return { ...actual, applyGtfs: (...args: Parameters<typeof actual.applyGtfs>) => (gtfsApply.real ? actual.applyGtfs(...args) : args[0]) }
})
vi.mock('../engine/od', async (orig) => ({ ...(await orig<typeof import('../engine/od')>()), parseOdFile: () => ({}), clipOdMatrix: () => ({}) }))

/** One turn of the event loop. Not `setTimeout`: Windows rounds each one up to about 16 ms, and the property tests wait thousands of times. */
const { setImmediate } = globalThis as unknown as { setImmediate: (done: () => void) => void }
const tick = () => new Promise<void>((r) => setImmediate(r))
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick()
}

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

describe('notices written during a job: groups removed, saves and openings that fail', () => {
  const NOT_APPLIED = 'Calage non appliqué : après 3 essais, l’écart restant est de 5,0 points. Les préférences actuelles sont conservées.'
  const NO_MTMD = 'Aucune route du Ministère avec un débit publié dans ce secteur. Le MTMD couvre les autoroutes et routes numérotées.'
  const MEMBER_GONE = 'Un secteur du groupe a été retiré pendant sa formation : le groupe n’est pas formé.'
  const ids = ['a', 'b', 'c', 'd']
  /** Each job, each way it ends, with the message of its own. */
  const ENDS = {
    'calibration converged': [],
    'calibration unconverged': [NOT_APPLIED],
    'calibration failed': ['panne'],
    'counts read': [],
    'counts unreadable': ['panne'],
    'montreal failed': ['Le service Données Montréal est injoignable. Vérifiez votre connexion.'],
    'mtmd empty': [NO_MTMD],
    'mtmd failed': ['Le service du Ministère est injoignable. Vérifiez votre connexion.'],
    'gtfs read': [],
    'gtfs failed': ['panne'],
    'od read': [],
    'od failed': ['panne'],
    'import done': [],
    'import failed': ['panne'],
    'group formed': [],
    'group failed': ['panne'],
  }
  type End = keyof typeof ENDS
  /** Actions refused while a job runs: the other jobs, and the actions that start none but write `job`. */
  const REFUSED = ['community', 'plans', 'reset', 'open', 'outside', 'import', 'counts', 'montreal', 'mtmd', 'gtfs', 'od', 'calibration', 'all', 'group'] as const
  type Refused = (typeof REFUSED)[number]
  /** What happens while a job runs: a sector removed, a save or an opening asked before the job that fails, or an action refused. */
  type Event = 'a' | 'b' | 'c' | 'd' | 'save' | 'late open' | Refused
  const events = fc.array(fc.constantFrom<Event>('a', 'b', 'c', 'd', 'save', 'late open', ...REFUSED), { maxLength: 6 })

  async function setup() {
    vi.resetModules()
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    const actions = await import('./actions')
    const files = await import('./files')
    const { useStore } = await import('./store')
    const { tileAt, tileBbox } = await import('./tiles')
    const first = tileAt(-73.6, 45.5)
    const away = { x: first.x + 10, y: first.y }
    const street = (kind: string, [w, s, e]: number[]) => ({
      elements: kind === 'streets' ? [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lon: w, lat: s + 0.001 }, { lon: e, lat: s + 0.001 }], tags: { highway: 'primary', name: 'Boulevard' } }] : [],
    })

    /** Runs one job on the sectors a to d, in the groups g and h, with these events while it runs. */
    async function job(end: End, happening: Event[]) {
      const sectors = ids.map((id, i) => {
        const tile = { x: first.x + i, y: first.y }
        const network = { bbox: tileBbox(tile), nodes: [], segments: [], signals: [], buildings: [], transitLines: [], activityPoints: [], contextLoaded: true }
        return { id, name: id, tile, network, edits: [], sites: [] }
      })
      const groups = [['g', 'a', 'b'], ['h', 'c', 'd']].map(([id, ...members]) => ({ ...sectors[0], id, name: id, members, notices: [] }))
      useStore.setState({ sectors, groups, activeId: 'a', groupSelection: [], runs: {}, params: { modeConstants: {} }, neighborRing: false, job: { kind: 'idle' } } as never)
      const notices: string[] = []
      const kinds: string[] = []
      let ran = false
      let count = 0
      let memberGone = false
      const unread = vi.fn(async () => {
        throw new Error('fichier lu par une action refusée')
      })
      const refused = { size: 1, text: unread, arrayBuffer: unread } as unknown as File
      const attempt: Record<Refused, () => unknown> = {
        community: () => actions.loadCommunityCounts(),
        plans: () => actions.loadSignalPlans(refused),
        reset: () => actions.resetProject(),
        open: () => actions.openProject(),
        outside: () => actions.importTile({ x: 0, y: 0 }),
        import: () => actions.importTile({ x: away.x + 1, y: away.y }),
        counts: () => actions.loadCsvCounts(refused),
        montreal: () => actions.loadMontrealCounts(),
        mtmd: () => actions.loadMtmdVolumes(),
        gtfs: () => actions.loadGtfsFile(refused),
        od: () => actions.loadOdFile(refused),
        calibration: () => actions.calibrateModalSplit(),
        all: () => actions.simulateAllSectors(),
        group: () => actions.toggleGroupTile(useStore.getState().sectors[0]?.id ?? 'a'),
      }
      /** The openings asked before the job, each waiting at the file picker until its event makes it fail. */
      const openings = happening.filter((event) => event === 'late open').map(() => {
        let reject!: (error: Error) => void
        vi.mocked(files.openProjectFile).mockReturnValueOnce(new Promise((_, ko) => (reject = ko)))
        const done = actions.openProject()
        return (message: string) => {
          reject(new Error(message))
          return done
        }
      })
      /** The events, once, then the failure of the job if it is to fail. */
      const during = async () => {
        if (ran) return
        ran = true
        for (const event of happening) {
          if (event in attempt) {
            const before = useStore.getState()
            const made = () => [simulate, fetchCell, vi.mocked(fetch), vi.mocked(files.openProjectFile)].map((f) => f.mock.calls.length)
            const calls = made()
            await attempt[event as Refused]()
            expect(useStore.getState()).toBe(before)
            expect(made()).toEqual(calls)
            expect(unread).not.toHaveBeenCalled()
          } else if (event === 'save' || event === 'late open') {
            const message = `${event} ${++count}`
            if (event === 'save') {
              vi.mocked(files.saveProjectFile).mockRejectedValueOnce(new Error(message))
              await actions.saveProject()
            } else await openings.shift()!(message)
            notices.push(message)
          } else {
            const group = useStore.getState().groups.find((g) => g.members.includes(event))
            if (group) notices.push(`Groupe « ${group.name} » retiré avec son secteur « ${event} ».`)
            if (event === 'a' || event === 'b') memberGone = true
            actions.removeSector(event)
          }
          kinds.push(useStore.getState().job.kind)
        }
        if (end.endsWith('failed') || end === 'counts unreadable') throw new Error('panne')
      }
      const file = (read: unknown) => {
        const answer = async () => {
          await during()
          return read
        }
        return { size: 1, text: answer, arrayBuffer: async () => new Response((await answer()) as BodyInit).arrayBuffer() } as unknown as File
      }
      vi.stubGlobal('fetch', vi.fn(async () => {
        if (end.startsWith('montreal') || end.startsWith('mtmd')) await during()
        return { ok: true, status: 200, json: async () => ({ features: [] }) }
      }))
      fetchCell.mockImplementation((async (kind: string, bbox: number[]) => {
        if (end.startsWith('import') || end.startsWith('group')) await during()
        return street(kind, bbox)
      }) as never)

      if (end.startsWith('calibration')) {
        calibration.converged = end !== 'calibration unconverged'
        simulate.mockImplementationOnce(async () => {
          await during()
          return { calibrationFactors: null }
        })
        await actions.calibrateModalSplit()
      } else if (end.startsWith('counts')) await actions.loadCsvCounts(file('lat,lon,heure,vehicules\n45.5,-73.6,8,10'))
      else if (end.startsWith('montreal')) await actions.loadMontrealCounts()
      else if (end.startsWith('mtmd')) await actions.loadMtmdVolumes()
      else if (end.startsWith('gtfs')) await actions.loadGtfsFile(file(new ArrayBuffer(0)))
      else if (end.startsWith('od')) await actions.loadOdFile(file(''))
      else if (end.startsWith('import')) await actions.importTile(away)
      else await actions.toggleGroupTile('b')

      expect(ran).toBe(true)
      const own = end === 'group formed' && memberGone ? [MEMBER_GONE] : ENDS[end]
      const message = [...own, ...notices].join(' ')
      expect(kinds).toEqual(happening.map(() => 'busy'))
      expect(useStore.getState().job).toEqual(message ? { kind: 'failed', message } : { kind: 'idle' })
    }
    return job
  }

  afterEach(() => {
    calibration.converged = true
    fetchCell.mockReset()
    simulate.mockClear()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('shows the notice with the message of a calibration that does not converge, and only then', async () => {
    const job = await setup()
    await job('calibration unconverged', ['a'])
    await job('calibration converged', [])
  })

  it.each(Object.keys(ENDS) as End[])('stays busy through every event, then shows them in order: %s', async (end) => {
    const job = await setup()
    await job(end, ['save', 'c', 'late open', 'a'])
    await job(end, [])
  })

  it.each(REFUSED)('refused during a job, keeps the job and its held notice: %s', async (action) => {
    const job = await setup()
    await job('counts read', ['save', action])
  })

  it('stays busy, then shows every notice of this job and none of an earlier one, however each job ends', async () => {
    const job = await setup()
    const one = fc.record({ end: fc.constantFrom(...(Object.keys(ENDS) as End[])), happening: events })
    await fc.assert(
      fc.property(fc.array(one, { minLength: 1, maxLength: 4 }), async (jobs) => {
        for (const { end, happening } of jobs) await job(end, happening)
      }),
      { numRuns: 100 },
    )
  })
})

describe('loadEdgeSections', () => {
  it('keeps the import going with the class volumes and a warning when the MTMD service fails', async () => {
    const { loadEdgeSections } = await import('./actions')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })))
    expect(await loadEdgeSections([-73.6, 45.7, -73.59, 45.71])).toEqual({ sections: null, warning: expect.stringContaining('Débits du MTMD non chargés') })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    expect((await loadEdgeSections([-73.6, 45.7, -73.59, 45.71])).warning).toMatch(/ : Le service du Ministère est injoignable\. Vérifiez votre connexion\.$/)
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

  it('names a sector after its longest streets in metres, whatever the number of points that draw them', async () => {
    const realFetch = globalThis.fetch
    const { importTile } = await import('./actions')
    const { useStore } = await import('./store')
    const { tileBbox } = await import('./tiles')
    const tile = { x: -5738, y: 5084 }
    const [w, s] = tileBbox(tile)
    let node = 1
    /** A street going east through `points` points, `lon` degrees long. */
    const street = (id: number, name: string, lon: number, points: number) => {
      const geometry = Array.from({ length: points }, (_, k) => ({ lon: w + 0.001 + (lon * k) / (points - 1), lat: s + id * 0.001 }))
      return { type: 'way', id, nodes: geometry.map(() => node++), geometry, tags: { highway: 'residential', name } }
    }
    fetchCell.mockImplementation((async (kind: string) => ({ elements: kind === 'streets' ? [street(1, 'Rue Courbe', 0.001, 30), street(2, 'Rue Moyenne', 0.006, 2), street(3, 'Rue Longue', 0.01, 2)] : [] })) as never)
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })))
    useStore.setState({ sectors: [], activeId: null, runs: {} } as never)
    await importTile(tile)
    expect(useStore.getState().sectors[0].name).toBe('Rue Longue et Rue Moyenne')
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
      fc.property(behaviours, fc.constantFrom(0, 1), async (behaviour, which) => {
        const { load, body, loaded } = loaders[which]
        vi.stubGlobal('fetch', vi.fn(fetchFor(behaviour, body)))
        const start = performance.now()
        const result = await load()
        expect(performance.now() - start).toBeLessThan(timeoutMs + marginMs)
        expect(result.warning === null).toBe(loaded(result as never))
        expect(result.warning === null).toBe(behaviour === 'ok')
        if (behaviour === 'silent' || behaviour === 'stalledBody') expect(result.warning).toContain('pas de réponse en')
        // The browser's own texts are in English, and two notices in a row need the period between them.
        if (behaviour === 'reject') expect(result.warning).toMatch(/ est injoignable\. Vérifiez votre connexion\.$/)
        if (behaviour === 'badBody') expect(result.warning).toMatch(/ a envoyé une réponse illisible\. Réessayez plus tard\.$/)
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
      fc.property(fc.constantFrom<Loader>('montreal', 'mtmd'), fc.array(behaviours, { minLength: 1, maxLength: 4 }), async (loader, steps) => {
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
            if (effective === 'reject') expect(job.message).toContain('est injoignable')
            if (effective === 'badBody') expect(job.message).toContain('réponse illisible')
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

describe('fichier de comptages sans rien à lire', () => {
  const montreal = 'Id_Reference,Id_Intersection,Nom_Intersection,Date,Heure,Minute,Code_Banque,Longitude,Latitude,NBLT,NBT,NBRT,SBLT,SBT,SBRT,EBLT,EBT,EBRT,WBLT,WBT,WBRT'
  it.each([
    ['aucune ligne lisible', 'lat,lon,heure,vehicules\nx,y,7,412', /Aucune ligne lisible/],
    ['titres seuls', 'lat,lon,heure,vehicules', /Aucune ligne lisible/],
    ['format de Montréal, rien dans le secteur', montreal, /aucune intersection dans ce secteur/],
  ])('%s : refusé avec un message, et les comptages en place restent', async (_, text, message) => {
    vi.resetModules()
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
    onTestFinished(() => void vi.unstubAllGlobals())
    const { loadCsvCounts } = await import('./actions')
    const { useStore } = await import('./store')
    const sites = [{ id: 'csv:1', source: 'csv' }, { id: 'montreal:1', source: 'montreal' }]
    const network = { bbox: [-73.61, 45.49, -73.59, 45.51], nodes: [], segments: [], signals: [], buildings: [], contextLoaded: true, activityPoints: [] }
    useStore.setState({ sectors: [{ id: 's1', name: 'S', tile: { x: 0, y: 0 }, network, edits: [], sites }], activeId: 's1', neighborRing: false, job: { kind: 'idle' } } as never)
    await loadCsvCounts(new File([text], 'comptages.csv'))
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: expect.stringMatching(message) })
    expect(useStore.getState().sectors[0].sites).toEqual(sites)
  })
})

describe('comptages enregistrés par Excel', () => {
  const CSV = 'lat;lon;heure;véhicules;nom\r\n45,5;-73,6;7;412;Côte-Sainte-Catherine, près de l’école\r\n'
  /** One byte per character, as Excel in French saves a CSV: only the curly apostrophe differs from Latin-1. */
  const windows1252 = Uint8Array.from(CSV, (c) => (c === '’' ? 0x92 : c.charCodeAt(0)))

  it.each([
    ['Windows-1252', windows1252],
    ['UTF-8', new TextEncoder().encode(CSV)],
    ['UTF-8 avec BOM', new TextEncoder().encode(`\uFEFF${CSV}`)],
    ['UTF-8 avec un octet abîmé', Uint8Array.from([...new TextEncoder().encode(CSV), 0xe9])],
  ])('%s : garde les accents des colonnes et des noms', async (_, bytes) => {
    vi.resetModules()
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
    onTestFinished(() => void vi.unstubAllGlobals())
    const { loadCsvCounts } = await import('./actions')
    const { useStore } = await import('./store')
    const network = { bbox: [-73.61, 45.49, -73.59, 45.51], nodes: [], segments: [], signals: [], buildings: [], contextLoaded: true, activityPoints: [] }
    useStore.setState({ sectors: [{ id: 's1', name: 'S', tile: { x: 0, y: 0 }, network, edits: [], sites: [] }], activeId: 's1', neighborRing: false, job: { kind: 'idle' } } as never)
    await loadCsvCounts(new File([bytes], 'comptages.csv'))
    expect(useStore.getState().job).toEqual({ kind: 'idle' })
    expect(useStore.getState().sectors[0].sites.map((s) => s.name)).toEqual(['Côte-Sainte-Catherine, près de l’école'])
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

describe('file des requêtes OSM et attente des serveurs occupés', () => {
  const t1 = { x: -5738, y: 5084 }
  const t2 = { x: -5730, y: 5084 }
  /** One street across the tile, so its import makes a sector. */
  const streetIn = ([w, s, e]: number[]) => {
    const y = s + 0.001
    return { type: 'way', id: 1, nodes: [1, 2, 3, 4], geometry: [{ lon: w - 0.001, lat: y }, { lon: w + 0.001, lat: y }, { lon: e - 0.001, lat: y }, { lon: e + 0.001, lat: y }], tags: { highway: 'trunk', name: 'Boulevard' } }
  }
  const realFetch = globalThis.fetch

  beforeEach(async () => {
    const osm = (await import('../engine/osm')) as unknown as { realFetchCell: never }
    fetchCell.mockImplementation(osm.realFetchCell)
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
  })
  afterEach(() => {
    fetchCell.mockReset()
    vi.useRealTimers()
    vi.stubGlobal('fetch', realFetch)
  })

  /** Names each Overpass request ("t1 rues", "t2 contexte", "voisine") from its query; other services fail at once. */
  const namer = async () => {
    const { tileBbox } = await import('./tiles')
    const { contextQuery, OVERPASS_ENDPOINTS, streetsQuery } = await import('../engine/osm')
    const names = new Map<string, string>()
    for (const [name, tile] of [['t1', t1], ['t2', t2]] as const) {
      names.set(streetsQuery(tileBbox(tile)), `${name} rues`)
      names.set(contextQuery(tileBbox(tile)), `${name} contexte`)
    }
    const nameOf = (init?: RequestInit) => names.get((init!.body as URLSearchParams).get('data')!) ?? 'voisine'
    const answerFor = (name: string) => {
      const tile = name === 't1 rues' ? t1 : name === 't2 rues' ? t2 : null
      return new Response(JSON.stringify({ elements: tile ? [streetIn(tileBbox(tile))] : [] }))
    }
    return { overpass: (url: string) => OVERPASS_ENDPOINTS.includes(url), nameOf, answerFor }
  }

  it('une case voisine en attente passe après l’étape 1 et le contexte d’un import demandé ensuite ; celle déjà partie va jusqu’au bout', async () => {
    const { importTile } = await import('./actions')
    const { useStore } = await import('./store')
    const { overpass, nameOf, answerFor } = await namer()
    const pending: { name: string; signal?: AbortSignal | null; release: () => void }[] = []
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (!overpass(url)) return Promise.resolve({ ok: false, status: 500 })
      const name = nameOf(init)
      return new Promise((resolve) => pending.push({ name, signal: init?.signal, release: () => resolve(answerFor(name)) }))
    }))
    useStore.setState({ sectors: [], groups: [], activeId: null, runs: {}, neighborRing: true, job: { kind: 'idle' } } as never)
    const releaseNext = async (n: number) => {
      await vi.waitFor(() => expect(pending).toHaveLength(n))
      pending[n - 1].release()
    }

    const first = importTile(t1)
    await releaseNext(1)
    await first
    await releaseNext(2)
    await vi.waitFor(() => expect(pending).toHaveLength(3))
    const second = importTile(t2)
    await new Promise((r) => setTimeout(r, 20))
    expect(pending).toHaveLength(3)
    expect(pending[2].signal?.aborted).toBe(false)
    await releaseNext(3)
    await releaseNext(4)
    await second
    await releaseNext(5)
    await vi.waitFor(() => expect(pending).toHaveLength(6))
    expect(pending.map((p) => p.name)).toEqual(['t1 rues', 't1 contexte', 'voisine', 't2 rues', 't2 contexte', 'voisine'])

    useStore.setState({ neighborRing: false } as never)
    for (let i = 6; pending.length >= i; i++) {
      pending[i - 1].release()
      await new Promise((r) => setTimeout(r, 5))
    }
  })

  it('pendant une attente, l’étape 1 puis la ligne du contexte disent quand vient le nouvel essai, sans échec', async () => {
    const { importTile } = await import('./actions')
    const { useStore } = await import('./store')
    const { waitMessage } = await import('../engine/osm')
    const { overpass, nameOf, answerFor } = await namer()
    const { OVERPASS_ENDPOINTS } = await import('../engine/osm')
    // Attempts answered 503 by every server: two for the streets, one for the context.
    const busyAttempts = new Map([['t1 rues', 2], ['t1 contexte', 1]])
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!overpass(url)) return { ok: false, status: 500 }
      const name = nameOf(init)
      const left = busyAttempts.get(name) ?? 0
      if (left === 0) return answerFor(name)
      if (url === OVERPASS_ENDPOINTS.at(-1)) busyAttempts.set(name, left - 1)
      return new Response('', { status: 503 })
    }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    useStore.setState({ sectors: [], groups: [], activeId: null, runs: {}, neighborRing: false, job: { kind: 'idle' } } as never)

    const done = importTile(t1)
    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().job).toEqual({ kind: 'busy', label: waitMessage(10), share: null })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(useStore.getState().job).toEqual({ kind: 'busy', label: waitMessage(30), share: null })
    await vi.advanceTimersByTimeAsync(30_000)
    await done
    const id = useStore.getState().sectors[0].id
    expect(useStore.getState().job.kind).toBe('idle')

    await vi.advanceTimersByTimeAsync(0)
    expect(useStore.getState().runs[id]).toMatchObject({ contextWait: waitMessage(10), error: null })
    expect(useStore.getState().runs[id].context).not.toBeNull()
    expect(useStore.getState().sectors[0].contextFailed).toBeUndefined()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(useStore.getState().runs[id]).toMatchObject({ context: null, contextWait: null, error: null })
    expect(useStore.getState().sectors[0].contextFailed).toBe(false)
  })
})

describe('one job at a time', () => {
  const JOBS = ['counts', 'montreal', 'mtmd', 'gtfs', 'od', 'import', 'group', 'calibration', 'unconverged', 'all'] as const
  type Name = (typeof JOBS)[number]

  /** A fresh app on two neighbouring sectors, where every file read, download and simulation waits to be released. */
  async function setup() {
    vi.resetModules()
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    const actions = await import('./actions')
    const files = await import('./files')
    const { useStore } = await import('./store')
    const { tileAt, tileBbox } = await import('./tiles')
    const first = tileAt(-73.6, 45.5)
    const sectors = ['a', 'b'].map((id, i) => {
      const tile = { x: first.x + i, y: first.y }
      const network = { bbox: tileBbox(tile), nodes: [], segments: [], signals: [], buildings: [], transitLines: [], activityPoints: [], contextLoaded: true }
      return { id, name: id, tile, network, edits: [], sites: [] }
    })
    useStore.setState({ sectors, groups: [], activeId: 'a', groupSelection: [], runs: {}, params: { modeConstants: {} }, neighborRing: false, job: { kind: 'idle' } } as never)

    /** The external calls not yet answered, and how many were made. */
    const waiting: ((ok: boolean) => void)[] = []
    let made = 0
    const gate = <T>(value: T) =>
      new Promise<T>((resolve, reject) => {
        made++
        waiting.push((ok) => (ok ? resolve(value) : reject(new Error('panne'))))
      })
    const file = { size: 1, text: () => gate('lat,lon,heure,vehicules\n45.5,-73.6,8,10'), arrayBuffer: () => gate(new TextEncoder().encode('lat,lon,heure,vehicules\n45.5,-73.6,8,10').buffer) } as unknown as File
    vi.stubGlobal('fetch', vi.fn(() => gate({ ok: true, status: 200, json: async () => ({ features: [] }), text: async () => 'Id_Intersection' })))
    fetchCell.mockImplementation((async (kind: string, [w, s, e]: number[]) =>
      gate({ elements: kind === 'streets' ? [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lon: w, lat: s + 0.001 }, { lon: e, lat: s + 0.001 }], tags: { highway: 'primary', name: 'Boulevard' } }] : [] })) as never)
    simulate.mockImplementation((() => gate({ calibrationFactors: null })) as never)

    const run: Record<Name, () => Promise<unknown>> = {
      counts: () => actions.loadCsvCounts(file),
      montreal: () => actions.loadMontrealCounts(),
      mtmd: () => actions.loadMtmdVolumes(),
      gtfs: () => actions.loadGtfsFile(file),
      od: () => actions.loadOdFile(file),
      import: () => actions.importTile({ x: first.x + 10, y: first.y }),
      group: () => actions.toggleGroupTile('b'),
      calibration: () => actions.calibrateModalSplit(),
      unconverged: () => actions.calibrateModalSplit(),
      all: () => actions.simulateAllSectors(),
    }
    /** Starts a job and tells whether it ended. */
    const start = (name: Name) => {
      calibration.converged = name !== 'unconverged'
      const started = { done: false }
      void run[name]().then(() => (started.done = true))
      return started
    }
    return { actions, files, useStore, file, start, waiting, made: () => made }
  }

  afterEach(() => {
    calibration.converged = true
    fetchCell.mockReset()
    simulate.mockReset()
    simulate.mockImplementation(async () => ({ calibrationFactors: null }))
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('refuses a second job without any effect, stays busy until the first ends, then accepts a new one', async () => {
    const answers = fc.array(fc.record({ newest: fc.boolean(), ok: fc.boolean() }), { maxLength: 8 })
    await fc.assert(
      fc.property(fc.constantFrom(...JOBS), fc.constantFrom(...JOBS), fc.constantFrom(...JOBS), answers, async (first, second, next, order) => {
        const { useStore, start, waiting, made } = await setup()
        const one = start(first)
        await settle()
        const before = useStore.getState()
        const calls = made()
        expect(before.job.kind).toBe('busy')
        const two = start(second)
        await settle()
        expect(two.done).toBe(true)
        expect(made()).toBe(calls)
        expect(useStore.getState()).toBe(before)
        // `start` set the outcome of the second calibration: put back that of the first.
        calibration.converged = first !== 'unconverged'

        for (let k = 0; !one.done; k++) {
          expect(k).toBeLessThan(50)
          expect(useStore.getState().job.kind).toBe('busy')
          const { newest, ok } = order[k] ?? { newest: false, ok: true }
          const answer = newest ? waiting.pop() : waiting.shift()
          answer?.(ok)
          await settle()
        }
        expect(useStore.getState().job.kind).not.toBe('busy')

        const ready = made()
        useStore.setState({ activeId: 'a', groups: [], groupSelection: [], sectors: useStore.getState().sectors.filter((s) => s.id === 'a' || s.id === 'b'), runs: {} })
        // A cached Montréal file or OSM answer starts no call: the busy job tells as well that it started.
        let ran = false
        const unsubscribe = useStore.subscribe((s) => (ran ||= s.job.kind === 'busy'))
        start(next)
        await settle()
        unsubscribe()
        expect(ran || made() > ready).toBe(true)
      }),
      { numRuns: 150 },
    )
  }, 30_000)

  it('holds the failure of a signal plan read before a job until the job ends', async () => {
    const { actions, useStore, start, waiting } = await setup()
    let reject!: (error: Error) => void
    const plans = actions.loadSignalPlans({ text: () => new Promise((_, ko) => (reject = ko)) } as unknown as File)
    start('counts')
    await settle()
    const busy = useStore.getState().job
    reject(new Error('plans illisibles'))
    await plans
    expect(useStore.getState().job).toBe(busy)
    waiting.shift()!(true)
    await settle()
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: 'plans illisibles' })
  })

  it('shows the failure of a signal plan right away without a job', async () => {
    const { actions, useStore } = await setup()
    await actions.loadSignalPlans({ text: async () => { throw new Error('plans illisibles') } } as unknown as File)
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: 'plans illisibles' })
  })

  it('does nothing when the reset is confirmed after a job started', async () => {
    const { actions, files, useStore, start } = await setup()
    let confirm!: (yes: boolean) => void
    vi.mocked(files.confirmReset).mockReturnValueOnce(new Promise((ok) => (confirm = ok)))
    const reset = actions.resetProject()
    start('counts')
    await settle()
    const before = useStore.getState()
    confirm(true)
    await reset
    expect(useStore.getState()).toBe(before)
  })

  it('keeps the busy job when the demo limit would refuse an import', async () => {
    const { actions, useStore, start, made } = await setup()
    const { DEMO_MAX_SECTORS } = await import('./demo')
    vi.stubEnv('VITE_DEMO', '1')
    const { sectors } = useStore.getState()
    useStore.setState({ sectors: Array.from({ length: DEMO_MAX_SECTORS }, (_, i) => ({ ...sectors[0], id: i ? `s${i}` : 'a' })) })
    start('counts')
    await settle()
    const before = useStore.getState()
    const calls = made()
    await actions.importTile({ x: 1, y: 1 })
    expect(useStore.getState()).toBe(before)
    expect(made()).toBe(calls)
  })

  it('still switches to a sector already imported during a job', async () => {
    const { actions, useStore, start } = await setup()
    const { tileKey } = await import('./tiles')
    const [a, b] = useStore.getState().sectors
    useStore.setState({ sectors: [a, { ...b, id: tileKey(b.tile) }] })
    start('counts')
    await settle()
    const { job } = useStore.getState()
    await actions.importTile(b.tile)
    expect(useStore.getState().activeId).toBe(tileKey(b.tile))
    expect(useStore.getState().job).toBe(job)
  })
})

describe('GTFS read while the project changes', () => {
  const SECTORS = ['a', 'b', 'c'] as const
  const UNITS = [...SECTORS, 'g'] as const
  type Id = (typeof UNITS)[number]
  /** Moments of an import: before the call, while the file is read, while the timetables are parsed. */
  const MOMENTS = [0, 1, 2] as const

  /** Sectors a to c, still without their context, and the group g of a and b, all on the same street. */
  async function setup() {
    vi.resetModules()
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    gtfsApply.real = true
    const actions = await import('./actions')
    const { useStore } = await import('./store')
    const { buildNetwork } = await import('../engine/osm')
    const { tileAt, tileBbox } = await import('./tiles')
    const tile = tileAt(-73.6, 45.5)
    const [w, s, e, n] = tileBbox(tile)
    const at = (share: number) => ({ lon: w + (e - w) * share, lat: (s + n) / 2 })
    const geometry = [at(0.1), at(0.5), at(0.9)]
    const street = { type: 'way' as const, id: 1, nodes: [1, 2, 3], geometry, tags: { highway: 'residential' } }
    const network = buildNetwork({ elements: [street] }, [w, s, e, n])
    /** What the context of a cell adds: a building and the OSM bus line 24. */
    const context = {
      elements: [
        { type: 'way', id: 2, nodes: [4, 5, 6, 4], geometry: [at(0.2), at(0.3), { ...at(0.3), lat: at(0.3).lat + 0.0002 }, at(0.2)], tags: { building: 'house' } },
        { type: 'relation', id: 77, members: [{ type: 'way', ref: 1, role: '' }], tags: { route: 'bus', ref: '24' } },
      ],
    }
    const feed = {
      serviceDate: '2026-01-06',
      routes: [{ id: 'R24', shortName: '24', longName: 'Avenue', passagesByHour: new Array(24).fill(2), minPerKm: 3, stops: geometry.map((p) => [p.lon, p.lat]) }],
    }
    const unit = (id: string) => ({ id, name: id, tile, network: { ...network }, edits: [], sites: [] })
    const reset = (start: Id) =>
      useStore.setState({ sectors: SECTORS.map(unit), groups: [{ ...unit('g'), members: ['a', 'b'], notices: [] }], activeId: start, groupSelection: [], runs: {}, job: { kind: 'idle' } } as never)
    const units = () => [...useStore.getState().sectors, ...useStore.getState().groups]
    const find = (id: string) => units().find((u) => u.id === id)!

    /** Starts the context download of a sector. The function returned ends it, with its answer or a failure. */
    const download = async (id: string) => {
      let answer!: (ok: boolean) => void
      fetchCell.mockImplementationOnce((() => new Promise((resolve, reject) => (answer = (ok) => (ok ? resolve(context as never) : reject(new Error('panne')))))) as never)
      const done = actions.loadContext(id)
      await tick()
      return (ok: boolean) => {
        answer(ok)
        return done
      }
    }
    /** Starts an import. `parse` ends the read of the file, `end` the parsing of the timetables. */
    const read = () => {
      let buffer!: () => void
      let parsed!: () => void
      readGtfs.mockImplementationOnce(() => new Promise((ok) => (parsed = () => ok(feed))))
      const done = actions.loadGtfsFile({ name: 'f.zip', arrayBuffer: () => new Promise((ok) => (buffer = () => ok(new ArrayBuffer(0)))) } as unknown as File)
      return {
        parse: async () => {
          buffer()
          await tick()
        },
        end: () => {
          parsed()
          return done
        },
      }
    }
    return { actions, useStore, reset, units, find, download, read, feed }
  }

  afterEach(() => {
    gtfsApply.real = false
    fetchCell.mockReset()
    readGtfs.mockReset()
    readGtfs.mockImplementation(async () => ({}))
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('keeps a context that arrived during the read and puts the timetables on its lines', async () => {
    const { useStore, reset, find, download, read } = await setup()
    reset('a')
    const context = await download('a')
    const gtfs = read()
    await gtfs.parse()
    await context(true)
    await gtfs.end()
    const { network } = find('a')
    expect(network.contextLoaded).toBe(true)
    expect(network.buildings).toHaveLength(1)
    expect(network.transitLines.map((l) => [l.id, l.gtfs?.routeId])).toEqual([[77, 'R24']])
    expect(network.gtfs).toMatchObject({ source: 'f.zip', matched: 1, created: 0 })
    expect(useStore.getState().job).toEqual({ kind: 'idle' })
  })

  it.each([
    ['a context still loading at the import', false],
    ['a retry after a failed context', true],
  ])('puts the timetables on the OSM lines of %s', async (_name, failed) => {
    const { reset, find, download, read, feed } = await setup()
    feed.routes.push({ ...feed.routes[0], id: 'R25', shortName: '25' })
    reset('a')
    let context = await download('a')
    if (failed) await context(false)
    const gtfs = read()
    await gtfs.parse()
    await gtfs.end()
    const { gtfs: imported } = find('a').network
    expect(imported).toMatchObject({ matched: 0, created: 2 })
    if (failed) context = await download('a')
    await context(true)
    const { network } = find('a')
    expect(network.transitLines.map((l) => [l.ref, l.id === 77, l.gtfs?.routeId])).toEqual([
      ['24', true, 'R24'],
      ['25', false, 'R25'],
    ])
    expect(network.gtfs).toEqual({ ...imported, matched: 1, created: 1 })
  })

  it.each([
    ['sector', 'c', (actions: typeof import('./actions')) => actions.removeSector('c')],
    ['group', 'g', (actions: typeof import('./actions')) => actions.removeGroup('g')],
  ] as const)('modifies no unit and ends the job when the %s is removed during the read', async (_name, start, remove) => {
    const { actions, useStore, reset, units, read } = await setup()
    reset(start)
    const gtfs = read()
    await gtfs.parse()
    remove(actions)
    const before = units()
    await gtfs.end()
    expect(units()).toHaveLength(before.length)
    units().forEach((u, i) => expect(u).toBe(before[i]))
    expect(useStore.getState().job).toEqual({ kind: 'idle' })
  })

  it('changes only the lines and the import notice of the unit it started from, as that unit is when the read ends', async () => {
    const { useStore, reset, units, find, download, read, feed } = await setup()
    const { applyGtfs } = await vi.importActual<typeof import('../engine/gtfs')>('../engine/gtfs')
    const moment = fc.constantFrom(...MOMENTS)
    const load = fc.record({ id: fc.constantFrom(...SECTORS), from: moment, to: moment, ok: fc.boolean() }).filter((l) => l.from <= l.to)
    const switches = fc.array(fc.record({ at: fc.constantFrom(1, 2), id: fc.constantFrom(...UNITS) }), { maxLength: 4 })
    await fc.assert(
      fc.property(fc.constantFrom(...UNITS), fc.uniqueArray(load, { selector: (l) => l.id }), switches, async (start, loads, changes) => {
        reset(start)
        const ends: { to: number; end: () => Promise<void> }[] = []
        let gtfs: ReturnType<typeof read> | undefined
        for (const now of MOMENTS) {
          if (now === 1) gtfs = read()
          if (now === 2) await gtfs!.parse()
          for (const c of changes) if (c.at === now) useStore.setState({ activeId: c.id })
          for (const l of loads) {
            if (l.from !== now) continue
            const end = await download(l.id)
            ends.push({ to: l.to, end: () => end(l.ok) })
          }
          for (const l of ends) if (l.to === now) await l.end()
        }
        const before = units()
        const target = find(start)
        await gtfs!.end()

        for (const u of before) if (u.id !== start) expect(find(u.id)).toBe(u)
        const after = find(start)
        const { network, ...rest } = after
        const { network: was, ...restWas } = target
        expect(rest).toEqual(restWas)
        const { transitLines, gtfs: info, ...others } = network
        const { transitLines: _lines, gtfs: _info, ...othersWas } = was
        expect(Object.keys(others).sort()).toEqual(Object.keys(othersWas).sort())
        for (const [key, value] of Object.entries(others)) expect(value).toBe(othersWas[key as keyof typeof othersWas])
        const expected = applyGtfs(was, feed as never, 'f.zip')
        expect(transitLines).toEqual(expected.transitLines)
        expect(info).toEqual({ ...expected.gtfs, importedAt: expect.any(String) })
      }),
    )
  })
})

describe('a project opened while something started before it still runs', () => {
  const REFUSAL = 'Projet non ouvert : un traitement a commencé entre-temps. Ouvrez-le de nouveau.'
  const JOBS = ['calibration', 'unconverged', 'import', 'group', 'gtfs', 'od', 'counts', 'montreal', 'mtmd', 'all'] as const
  type Name = (typeof JOBS)[number]

  /** Two neighbouring sectors, and a project to open on the same cells with other contents. Every external call of a job waits to be released. */
  async function setup() {
    vi.resetModules()
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    const actions = await import('./actions')
    const files = await import('./files')
    const { useStore } = await import('./store')
    const { tileAt, tileBbox, tileKey } = await import('./tiles')
    const first = tileAt(-73.6, 45.5)
    const tiles = [first, { x: first.x + 1, y: first.y }]
    const sectorsNamed = (name: string) =>
      tiles.map((tile) => {
        const [w, s, e, n] = tileBbox(tile)
        const signals = [{ node: 0, cycle: 90, source: 'osm' }]
        const network = { bbox: [w, s, e, n], nodes: [{ lon: (w + e) / 2, lat: (s + n) / 2 }], nodeRefs: [1], segments: [], signals, stops: [], turnBans: [], buildings: [], transitLines: [], activityPoints: [], contextLoaded: true, importedAt: name }
        return { id: tileKey(tile), name, tile, network, edits: [], sites: [] }
      })
    const [a, b] = sectorsNamed('ancien')
    const project = { sectors: sectorsNamed('ouvert'), groups: [], activeId: a.id, params: { modeConstants: { bike: 7 } }, calibrate: false }
    useStore.setState({ sectors: [a, b], groups: [], activeId: a.id, groupSelection: [], runs: {}, params: { modeConstants: {} }, neighborRing: false, job: { kind: 'idle' } } as never)
    vi.mocked(files.openProjectFile).mockReset().mockResolvedValue(project as never)
    vi.mocked(files.confirmReplace).mockReset().mockResolvedValue(true)

    const waiting: ((ok: boolean) => void)[] = []
    const gate = <T>(value: T) => new Promise<T>((resolve, reject) => waiting.push((ok) => (ok ? resolve(value) : reject(new Error('panne')))))
    const file = { size: 1, name: 'f', text: () => gate('lat,lon,heure,vehicules\n45.5,-73.6,8,10'), arrayBuffer: () => gate(new TextEncoder().encode('lat,lon,heure,vehicules\n45.5,-73.6,8,10').buffer) } as unknown as File
    vi.stubGlobal('fetch', vi.fn(() => gate({ ok: true, status: 200, json: async () => ({ features: [] }), text: async () => 'Id_Intersection' })))
    fetchCell.mockImplementation((async (kind: string, [w, s, e]: number[]) =>
      gate({ elements: kind === 'streets' ? [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lon: w, lat: s + 0.001 }, { lon: e, lat: s + 0.001 }], tags: { highway: 'primary', name: 'Boulevard' } }] : [] })) as never)
    simulate.mockImplementation((() => gate({ calibrationFactors: null })) as never)

    const run: Record<Name, () => Promise<unknown>> = {
      calibration: () => actions.calibrateModalSplit(),
      unconverged: () => actions.calibrateModalSplit(),
      import: () => actions.importTile({ x: first.x + 10, y: first.y }),
      group: () => actions.toggleGroupTile(b.id),
      gtfs: () => actions.loadGtfsFile(file),
      od: () => actions.loadOdFile(file),
      counts: () => actions.loadCsvCounts(file),
      montreal: () => actions.loadMontrealCounts(),
      mtmd: () => actions.loadMtmdVolumes(),
      all: () => actions.simulateAllSectors(),
    }
    const start = (name: Name) => {
      calibration.converged = name !== 'unconverged'
      const started = { done: false }
      void run[name]().then(() => (started.done = true))
      return started
    }
    /** Answers the next waiting call. */
    const release = async (ok = true) => {
      waiting.shift()?.(ok)
      await settle()
    }
    const finish = async (job: { done: boolean }, ok: () => boolean = () => true) => {
      for (let k = 0; !job.done; k++) {
        expect(k).toBeLessThan(50)
        await release(ok())
      }
    }
    /** What a refused opening must leave as it was. */
    const kept = () => {
      const { sectors, groups, params, calibrate, activeId, runs, selection } = useStore.getState()
      return [sectors, groups, params, calibrate, activeId, runs, selection]
    }
    const expectOpened = () => {
      const { sectors, groups, params, calibrate, activeId } = useStore.getState()
      expect(sectors).toBe(project.sectors)
      expect(groups).toBe(project.groups)
      expect(params).toBe(project.params)
      expect([calibrate, activeId]).toEqual([false, a.id])
    }
    return { actions, files, useStore, project, first, file, start, release, finish, waiting, kept, expectOpened }
  }

  afterEach(() => {
    calibration.converged = true
    fetchCell.mockReset()
    simulate.mockReset()
    simulate.mockImplementation(async () => ({ calibrationFactors: null }))
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it.each(['calibration', 'import', 'gtfs'] as const)('is refused during a job, which writes in the project it started from: %s', async (name) => {
    const { actions, files, useStore, project, start, finish, kept } = await setup()
    const job = start(name)
    await settle()
    const before = useStore.getState()
    await actions.openProject()
    expect(useStore.getState()).toBe(before)
    expect(files.openProjectFile).not.toHaveBeenCalled()
    await finish(job)
    expect(kept()[0]).not.toBe(project.sectors)
    expect(useStore.getState().sectors[0].name).toBe('ancien')
  })

  it.each(['openProjectFile', 'confirmReplace'] as const)('is dropped with a reason when a job starts while %s waits', async (dialog) => {
    const { actions, files, useStore, project, start, finish, kept } = await setup()
    let answer!: () => void
    vi.mocked(files[dialog] as () => Promise<unknown>).mockReturnValueOnce(new Promise((ok) => (answer = () => ok(dialog === 'confirmReplace' ? true : project))))
    const opening = actions.openProject()
    await settle()
    const job = start('counts')
    await settle()
    const before = kept()
    const busy = useStore.getState().job
    answer()
    await opening
    expect(kept()).toEqual(before)
    expect(useStore.getState().job).toBe(busy)
    await finish(job)
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: REFUSAL })
    expect(useStore.getState().sectors[0].name).toBe('ancien')
  })

  it('never lets a job write in the project opened, however the opening falls around it', async () => {
    const answers = fc.array(fc.boolean(), { maxLength: 8 })
    await fc.assert(
      fc.property(fc.constantFrom(...JOBS), fc.constantFrom('click', 'picker', 'confirm'), fc.nat(8), answers, async (name, moment, steps, oks) => {
        const { actions, files, useStore, project, start, release, finish, kept, expectOpened } = await setup()
        let k = 0
        const ok = () => oks[k++] ?? true
        let answer = () => {}
        let opening: Promise<void> | null = null
        // The opening is asked before the job and waits at one of its dialogs.
        if (moment !== 'click') {
          const dialog = moment === 'picker' ? files.openProjectFile : files.confirmReplace
          vi.mocked(dialog as () => Promise<unknown>).mockReturnValueOnce(new Promise((done) => (answer = () => done(moment === 'picker' ? project : true))))
          opening = actions.openProject()
          await settle()
        }
        const job = start(name)
        await settle()
        for (let i = 0; i < steps && !job.done; i++) await release(ok())

        const running = !job.done
        const before = kept()
        const state = useStore.getState()
        const asked = vi.mocked(files.openProjectFile).mock.calls.length
        answer()
        await (opening ?? actions.openProject())
        if (running) {
          expect(kept()).toEqual(before)
          expect(useStore.getState().job).toBe(state.job)
          if (moment === 'click') {
            expect(useStore.getState()).toBe(state)
            expect(files.openProjectFile).toHaveBeenCalledTimes(asked)
          }
          await finish(job, ok)
          const after = useStore.getState().job
          const message = after.kind === 'failed' ? after.message : ''
          expect(message.split(REFUSAL).length - 1).toBe(moment === 'click' ? 0 : 1)
          // Once the job has ended, whatever its end, the project opens.
          await actions.openProject()
        }
        expectOpened()
        await settle()
        expectOpened()
      }),
      { numRuns: 200 },
    )
  }, 30_000)

  const plans = ({ lon, lat }: { lon: number; lat: number }) => `longitude,latitude,cycle_s,vert_principal_pct\n${lon},${lat},60,50`

  it('applies a signal plan read without an opening', async () => {
    const { actions, useStore } = await setup()
    await actions.loadSignalPlans({ text: async () => plans(useStore.getState().sectors[0].network.nodes[0] as never) } as unknown as File)
    expect(useStore.getState().sectors[0].edits).toHaveLength(1)
  })

  it('does not apply to the project opened a signal plan whose read ends after it, even on the same cell', async () => {
    const { actions, useStore, project, kept } = await setup()
    let answer!: (text: string) => void
    const reading = actions.loadSignalPlans({ text: () => new Promise((ok) => (answer = ok)) } as unknown as File)
    await actions.openProject()
    const before = kept()
    answer(plans(project.sectors[0].network.nodes[0]))
    await reading
    expect(kept()).toEqual(before)
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: 'Plans de feux non appliqués : un autre projet a été ouvert pendant la lecture du fichier.' })
  })

  it.each([
    ['succeeds', true],
    ['fails', false],
  ])('keeps the network of an opened sector that has its context when an earlier context download %s', async (_name, ok) => {
    const { actions, useStore, project, release, kept } = await setup()
    const [a] = useStore.getState().sectors
    useStore.setState({ sectors: [{ ...a, network: { ...a.network, contextLoaded: false } }] })
    const loading = actions.loadContext(a.id)
    await settle()
    await actions.openProject()
    const [sectors] = kept()
    await release(ok)
    await loading
    expect(useStore.getState().sectors).toBe(sectors)
    expect(sectors).toBe(project.sectors)
    expect(useStore.getState().runs[a.id]?.context ?? null).toBeNull()
    expect(useStore.getState().runs[a.id]?.error ?? null).toBeNull()
  })

  it.each([
    ['succeeds', true],
    ['fails', false],
  ])('gives its context or its failure to an opened sector without it when an earlier download %s', async (_name, ok) => {
    const { actions, useStore, project, release } = await setup()
    const [a] = useStore.getState().sectors
    useStore.setState({ sectors: [{ ...a, network: { ...a.network, contextLoaded: false } }] })
    project.sectors[0].network.contextLoaded = false
    const loading = actions.loadContext(a.id)
    await settle()
    await actions.openProject()
    await release(ok)
    await loading
    const [opened] = useStore.getState().sectors
    expect(opened.name).toBe('ouvert')
    expect([opened.network.contextLoaded, opened.contextFailed]).toEqual([ok, !ok])
  })
})

describe('signal plans read while the project changes', () => {
  const UNITS = ['a', 'b', 'c', 'g'] as const
  type Id = (typeof UNITS)[number]
  const NODES = [0, 1] as const
  const REMOVED = 'Plans de feux non appliqués : le secteur ou le groupe visé a été retiré pendant la lecture du fichier.'
  const lonOf = (node: number) => -73.6 + node * 0.005
  const csv = (nodes: readonly number[]) => ['longitude,latitude,cycle_s,vert_principal_pct', ...nodes.map((n) => `${lonOf(n)},45.5,60,40`)].join('\n')
  const planned = (node: number, leftPhaseShare: number) => ({ kind: 'signal' as const, node, cycleS: 60, mainGreenShare: 0.4, leftPhaseShare })

  /** Sectors a to c and the group g of a and b, all with the same two signals: plans written to the wrong one would take. */
  async function setup() {
    vi.resetModules()
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })
    const actions = await import('./actions')
    const { useStore } = await import('./store')
    const unit = (id: string) => {
      const nodes = NODES.map((n) => ({ lon: lonOf(n), lat: 45.5 }))
      const signals = NODES.map((node) => ({ node, cycleS: 90, mainGreenShare: 0.5, leftPhaseShare: 0, source: 'osm' }))
      const network = { bbox: [-73.61, 45.49, -73.59, 45.51], nodes, segments: [], signals, stops: [], turnBans: [], buildings: [], transitLines: [], activityPoints: [], contextLoaded: true }
      return { id, name: id, tile: { x: 0, y: 0 }, network, edits: [], sites: [] }
    }
    const reset = (start: Id) =>
      useStore.setState({ sectors: ['a', 'b', 'c'].map(unit), groups: [{ ...unit('g'), members: ['a', 'b'], notices: [] }], activeId: start, groupSelection: [], runs: {}, job: { kind: 'idle' } } as never)
    const units = () => [...useStore.getState().sectors, ...useStore.getState().groups]
    const editsOf = () => Object.fromEntries(units().map((u) => [u.id, u.edits]))
    /** Starts an import whose read ends when `end` is called. */
    const read = (text: string) => {
      let answer!: (text: string) => void
      const done = actions.loadSignalPlans({ text: () => new Promise((ok) => (answer = ok)) } as unknown as File)
      return () => {
        answer(text)
        return done
      }
    }
    return { actions, useStore, reset, units, editsOf, read }
  }

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it.each([
    ['sector', 'a', 'b'],
    ['group', 'g', 'c'],
  ] as const)('writes to the %s active when the read started, with its notice', async (_name, start, other) => {
    const { useStore, reset, editsOf, read } = await setup()
    reset(start)
    const end = read(csv([0]))
    useStore.setState({ activeId: other })
    await end()
    expect(editsOf()).toEqual({ a: [], b: [], c: [], g: [], [start]: [planned(0, 0)] })
    expect(Object.keys(useStore.getState().runs)).toEqual([start])
    expect(useStore.getState().runs[start].warning).toBe('Plans de feux : 1 feu mis à jour, 0 ligne ignorée.')
  })

  it.each([
    ['sector', 'c', (actions: typeof import('./actions')) => actions.removeSector('c')],
    ['group', 'g', (actions: typeof import('./actions')) => actions.removeGroup('g')],
  ] as const)('writes nothing and says so when the %s is removed during the read', async (_name, start, remove) => {
    const { actions, useStore, reset, editsOf, read } = await setup()
    reset(start)
    const end = read(csv(NODES))
    remove(actions)
    const before = editsOf()
    await end()
    expect(editsOf()).toEqual(before)
    expect(useStore.getState().runs).toEqual({})
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: REMOVED })
  })

  it('writes to the unit it started from, as that unit is when the read ends, whatever happens meanwhile', async () => {
    const { actions, useStore, reset, units, editsOf, read } = await setup()
    const { sameTarget } = await import('./sameTarget')
    const unit = fc.constantFrom(...UNITS)
    const node = fc.constantFrom(...NODES)
    const change = fc.oneof(
      { weight: 3, arbitrary: unit.map((id) => ({ kind: 'activate' as const, id })) },
      { weight: 2, arbitrary: fc.record({ kind: fc.constant('signal' as const), node, left: fc.constantFrom(0, 0.1, 0.2, 0.3) }) },
      { weight: 1, arbitrary: node.map((n) => ({ kind: 'removeSignal' as const, node: n })) },
      { weight: 1, arbitrary: fc.nat(3).map((segId) => ({ kind: 'speed' as const, segId })) },
      { weight: 1, arbitrary: unit.map((id) => ({ kind: 'remove' as const, id })) },
    )
    await fc.assert(
      fc.property(unit, fc.array(change, { maxLength: 8 }), fc.subarray([...NODES], { minLength: 1 }), async (start, changes, nodes) => {
        reset(start)
        const end = read(csv(nodes))
        const find = (id: string) => units().find((u) => u.id === id)
        for (const c of changes) {
          if (c.kind === 'activate') {
            if (find(c.id)) useStore.setState({ activeId: c.id })
          } else if (c.kind === 'remove') {
            if (c.id === 'g') actions.removeGroup(c.id)
            else actions.removeSector(c.id)
          } else {
            // Made on the starting unit, as the user would after coming back to it.
            if (!find(start)) continue
            const current = useStore.getState().activeId
            useStore.setState({ activeId: start })
            const edit =
              c.kind === 'signal' ? { kind: c.kind, node: c.node, cycleS: 120, mainGreenShare: 0.7, leftPhaseShare: c.left }
              : c.kind === 'removeSignal' ? { kind: c.kind, node: c.node }
              : { kind: c.kind, segId: c.segId, speedKmh: 30 }
            useStore.getState().addEdit(edit)
            useStore.setState({ activeId: current })
          }
        }
        const before = editsOf()
        const runs = useStore.getState().runs
        await end()

        if (!before[start]) {
          expect(editsOf()).toEqual(before)
          expect(useStore.getState().runs).toEqual(runs)
          expect(useStore.getState().job).toEqual({ kind: 'failed', message: REMOVED })
          return
        }
        const at = (n: number) => before[start].find((e) => (e.kind === 'signal' || e.kind === 'removeSignal') && e.node === n)
        const plans = nodes.flatMap((n) => {
          const edit = at(n)
          return edit?.kind === 'removeSignal' ? [] : [planned(n, edit?.kind === 'signal' ? edit.leftPhaseShare! : 0)]
        })
        const after = editsOf()
        expect(after).toEqual({ ...before, [start]: [...before[start].filter((e) => !plans.some((p) => sameTarget(e, p))), ...plans] })
        expect(Object.keys(useStore.getState().runs)).toEqual([start])
        for (const n of NODES) expect(after[start].filter((e) => e.kind === 'signal' && e.node === n).length).toBeLessThanOrEqual(1)

        // The same file again, from the same unit, leaves the same list.
        useStore.setState({ activeId: start })
        await read(csv(nodes))()
        expect(editsOf()).toEqual(after)
      }),
      { numRuns: 300 },
    )
  }, 30_000)
})
