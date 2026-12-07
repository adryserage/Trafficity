import fc from 'fast-check'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const saved = { sectors: [{ id: 's1', name: 'S', tile: { x: 0, y: 0 }, network: { bbox: [0, 0, 1, 1], contextLoaded: true, activityPoints: [] }, edits: [], sites: [] }], activeId: 's1' }
const idbSet = vi.fn(async () => {})
vi.mock('idb-keyval', () => ({ get: vi.fn(async () => structuredClone(saved)), set: idbSet }))
const confirmReset = vi.fn(async () => true)
vi.mock('./files', async (orig) => ({ ...(await orig<typeof import('./files')>()), confirmReset }))
vi.mock('../sim/client', () => ({ simulationClient: { simulate: vi.fn(async () => ({ calibrationFactors: null })) } }))
vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })

const { resetProject, startApp } = await import('./actions')
const { useStore } = await import('./store')
const { DEFAULT_DEMAND } = await import('../engine/demand')
const { DEFAULT_IDM } = await import('../ui/idm')

const sector = (id: string) => ({ ...structuredClone(saved.sectors[0]), id }) as never

/** A project in any state the user can leave it in before resetting. */
const dirty = fc.record({
  ids: fc.uniqueArray(fc.string({ minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 5 }),
  hour: fc.integer({ min: 0, max: 23 }),
  speed: fc.integer({ min: 1, max: 60 }),
  calibrate: fc.boolean(),
  tool: fc.constantFrom('select', 'addStop', 'addSignal', 'addRoad', 'moveNode'),
  mapReady: fc.boolean(),
  showCrossings: fc.boolean(),
  neighborRing: fc.boolean(),
})

const fill = (p: typeof dirty extends fc.Arbitrary<infer T> ? T : never) =>
  useStore.setState({
    sectors: p.ids.map(sector),
    runs: Object.fromEntries(p.ids.map((id) => [id, { running: false } as never])),
    activeId: p.ids[0],
    pickedTile: { x: 1, y: 2 },
    selection: { kind: 'segment', id: 3 } as never,
    tool: p.tool as never,
    pendingNode: 4,
    hour: p.hour,
    speed: p.speed,
    calibrate: p.calibrate,
    params: { ...DEFAULT_DEMAND, changed: 1 } as never,
    idm: { ...DEFAULT_IDM, enabled: true } as never,
    mapReady: p.mapReady,
    showCrossings: p.showCrossings,
    neighborRing: p.neighborRing,
    reportAt: '2026-12-06',
  })

describe('resetProject', () => {
  beforeEach(() => {
    confirmReset.mockReset()
  })

  it('ne change rien quand la confirmation est refusée', async () => {
    confirmReset.mockResolvedValue(false)
    await fc.assert(
      fc.asyncProperty(dirty, async (p) => {
        fill(p)
        const before = useStore.getState()
        await resetProject()
        expect(useStore.getState()).toBe(before)
      }),
      { numRuns: 30 },
    )
  })

  it('remet l’état d’un premier lancement et garde mapReady quand elle est acceptée, deux fois de suite comme une', async () => {
    confirmReset.mockResolvedValue(true)
    const initial = useStore.getInitialState()
    await fc.assert(
      fc.asyncProperty(dirty, async (p) => {
        fill(p)
        await resetProject()
        const s = useStore.getState()
        expect(s.sectors).toEqual([])
        expect(s.runs).toEqual({})
        expect(s.activeId).toBeNull()
        expect(s.pickedTile).toBeNull()
        expect(s.selection).toBeNull()
        expect(s.pendingNode).toBeNull()
        expect(s.reportAt).toBeNull()
        expect(s.tool).toBe('select')
        expect(s.params).toEqual(DEFAULT_DEMAND)
        expect(s.idm).toEqual(DEFAULT_IDM)
        expect(s.calibrate).toBe(true)
        expect([s.hour, s.speed, s.showCrossings, s.neighborRing]).toEqual([initial.hour, initial.speed, initial.showCrossings, initial.neighborRing])
        expect(s.mapReady).toBe(p.mapReady)
        await resetProject()
        expect(useStore.getState()).toEqual(s)
      }),
      { numRuns: 30 },
    )
  })

  it('enregistre le projet vide, pour qu’un rechargement ne rende pas l’ancien', async () => {
    confirmReset.mockResolvedValue(true)
    startApp()
    await vi.waitFor(() => expect(useStore.getState().sectors).toHaveLength(1))
    idbSet.mockClear()
    await resetProject()
    await vi.waitFor(() => expect(idbSet).toHaveBeenCalled(), { timeout: 2000 })
    expect(idbSet).toHaveBeenLastCalledWith('trafficity:project:v2', expect.objectContaining({ sectors: [], activeId: null }))
  })
})
