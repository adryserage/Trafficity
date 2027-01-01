import * as fc from 'fast-check'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sector, SectorGroup } from './store'

/** Simulations started and not yet ended. */
const pending: { key: string; end: (ok: boolean) => void; progress: (share: number) => void; share: number }[] = []
let calls: string[] = []
let mostAtOnce = 0
/** The unit of each calculation started, the scenario that follows its reference left out. */
let turns: string[] = []
/** Calls that did not take their unit as it was when its turn came. */
let outdated: string[] = []
/** The reference in progress or just done that a scenario follows, with the edits its unit had at the start. */
let followed: { id: string; edits: unknown } | null = null

vi.stubGlobal('window', {
  matchMedia: () => ({ matches: true }),
  setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
  clearTimeout: (id: number) => clearTimeout(id),
})
vi.mock('idb-keyval', () => ({ get: vi.fn(async () => undefined), set: vi.fn() }))
vi.mock('../sim/client', () => ({
  simulationClient: {
    simulate: ({ scenarioKey, edits }: { scenarioKey: string; edits: unknown[] }, onProgress: (share: number) => void) =>
      new Promise((resolve, reject) => {
        calls.push(scenarioKey)
        const [id, kind] = scenarioKey.split(':')
        const unit = [...useStore.getState().sectors, ...useStore.getState().groups].find((u) => u.id === id)
        const follows = kind === 'scenario' && followed?.id === id
        const expected = follows ? followed!.edits : unit && (kind === 'base' ? [] : unit.edits)
        if (JSON.stringify(edits) !== JSON.stringify(expected)) outdated.push(scenarioKey)
        if (!follows) turns.push(id)
        followed = kind === 'base' && unit?.edits.length ? { id, edits: unit.edits } : null
        const call = {
          key: scenarioKey,
          progress: onProgress,
          share: 0,
          end: (ok: boolean) => {
            pending.splice(pending.indexOf(call), 1)
            if (ok) resolve({ scenarioKey, calibrationFactors: null })
            else {
              followed = null
              reject(new Error('échec'))
            }
          },
        }
        pending.push(call)
        mostAtOnce = Math.max(mostAtOnce, pending.length)
      }),
  },
}))
vi.mock('./files', () => ({ openProjectFile: vi.fn(), saveProjectFile: vi.fn(), confirmReplace: vi.fn() }))

const { set: idbSet } = await import('idb-keyval')
const { loadCsvCounts, openProject, removeSector, saveProject, scenarioInputs, baseInputs, simulateAllSectors, startApp } = await import('./actions')
const { confirmReplace, openProjectFile, saveProjectFile } = await import('./files')
const { activeSector, EMPTY_RUN, useStore } = await import('./store')

const sector = (id: string) => ({ id, name: id, network: { importedAt: 1, contextLoaded: true }, edits: [], sites: [] }) as unknown as Sector
const group = { ...sector('g'), members: ['a', 'b'], notices: [] } as SectorGroup
const UNITS = ['a', 'b', 'c', 'g']

const state = () => useStore.getState()
const select = (activeId: string) => state().set({ activeId })
const edit = (id: string, speed: number) => state().updateSector(id, { edits: speed ? [{ type: 'speed', segRef: 1, speed } as unknown as Sector['edits'][number]] : [] })
/** Longer than the 250 ms that separate a change from its calculation. */
const wait = () => vi.advanceTimersByTimeAsync(300)
/** Changes an input of the reference of every unit. */
const toggleCalibrate = () => state().set({ calibrate: !state().calibrate })

/** Opens a file that holds the current project, the replacement confirmed. */
async function reopen() {
  const { sectors, groups, activeId, params, calibrate } = state()
  vi.mocked(openProjectFile).mockResolvedValueOnce(structuredClone({ sectors, groups, activeId, params, calibrate }))
  vi.mocked(confirmReplace).mockResolvedValue(true)
  await openProject()
}

/** Ends the calculation in progress. */
async function end(ok = true) {
  pending[0]?.end(ok)
  await vi.advanceTimersByTimeAsync(0)
}

/** Ends every calculation until nothing is left to run. */
async function settle(ok: () => boolean = () => true) {
  await wait()
  for (let k = 0; pending.length > 0; k++) {
    if (k > 200) throw new Error(`la boucle ne se termine pas : ${calls.slice(-5).join(', ')}`)
    await end(ok())
    await wait()
  }
}

/** Empties the project, then opens these sectors and the group of `a` and `b` with `a` active, its calculation started. */
async function open() {
  state().set({ sectors: [], groups: [], activeId: null, runs: {}, calibrate: useStore.getInitialState().calibrate })
  await settle()
  calls = []
  mostAtOnce = 0
  turns = []
  outdated = []
  followed = null
  state().set({ sectors: ['a', 'b', 'c'].map(sector), groups: [group], activeId: 'a' })
  await wait()
}

/** The id of the unit of the calculation in progress. */
const calculated = () => pending[0]?.key.split(':')[0]

/** The ids of the units that have results. */
const computed = () => Object.keys(state().runs).filter((id) => state().runs[id].base)

beforeAll(() => {
  vi.useFakeTimers()
  vi.stubEnv('VITE_SECTOR_GROUPS', '1')
  startApp()
})
afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('refreshActive', () => {
  beforeEach(open)
  afterEach(() => settle())

  it.each([
    ['another sector', 'b', () => select('b'), true],
    ['a group', 'g', () => select('g'), true],
    ['another sector, the first one removed', 'b', () => removeSector('a'), true],
    ['another sector, the first calculation failing', 'b', () => select('b'), false],
  ])('computes %s selected during a calculation', async (_name, next, change, ok) => {
    change()
    await wait()
    await end(ok)
    expect(calls).toEqual(['a:base', `${next}:base`])
    await end()
    expect(state().runs[next].base).toEqual({ scenarioKey: `${next}:base`, calibrationFactors: null })
  })

  it.each([
    ['the scenario alone', true],
    ['the reference', false],
  ])('gives both results to the project reopened during the calculation of %s', async (_name, referenceDone) => {
    if (referenceDone) await end()
    edit('a', 30)
    await wait()
    expect(pending.map((c) => c.key)).toEqual([referenceDone ? 'a:scenario' : 'a:base'])
    await reopen()
    await settle()
    const run = state().runs.a
    expect(run).toMatchObject({ base: { scenarioKey: 'a:base' }, scenario: { scenarioKey: 'a:scenario' }, running: false, error: null })
    expect(run.baseInputs).toBe(baseInputs(activeSector(state())!, state()))
    expect(run.scenarioInputs).toBe(scenarioInputs(activeSector(state())!, state()))
  })

  it.each([
    ['the reference', false],
    ['the scenario alone', true],
  ])('shows the calculation of %s in progress as soon as the project is reopened', async (_name, referenceDone) => {
    if (referenceDone) await end()
    edit('a', 30)
    await wait()
    expect(pending.map((c) => c.key)).toEqual([referenceDone ? 'a:scenario' : 'a:base'])
    pending[0].progress(0.5)
    const { progress } = state().runs.a
    await reopen()
    expect(state().runs.a).toEqual({ ...EMPTY_RUN, running: true, progress })
    await settle()
    expect(state().runs.a.running).toBe(false)
  })

  it('ends with the results of the inputs of the project opened during a calculation, whatever they are', async () => {
    const change = fc.record({ speed: fc.constantFrom(0, 30, 50), calibrate: fc.boolean(), importedAt: fc.constantFrom(1, 2), activeId: fc.constantFrom(...UNITS) })
    const before = fc.record({ speed: fc.constantFrom(0, 30), ended: fc.nat(2) })
    await fc.assert(
      fc.property(before, change, async ({ speed, ended }, opened) => {
        await open()
        edit('a', speed)
        await wait()
        for (let k = 0; k < ended; k++) await end()
        const { params } = state()
        const withInputs = (u: Sector) => ({ ...u, network: { ...u.network, importedAt: opened.importedAt }, edits: opened.speed ? [{ type: 'speed', segRef: 1, speed: opened.speed }] : [] })
        const project = structuredClone({ sectors: state().sectors.map(withInputs), groups: state().groups.map(withInputs), activeId: opened.activeId, params, calibrate: opened.calibrate })
        vi.mocked(openProjectFile).mockResolvedValueOnce(project as never)
        vi.mocked(confirmReplace).mockResolvedValue(true)
        await openProject()
        await settle()
        const unit = activeSector(state())!
        const run = state().runs[unit.id]
        expect(unit.id).toBe(opened.activeId)
        expect(run).toMatchObject({ running: false, error: null })
        expect(run.baseInputs).toBe(baseInputs(unit, state()))
        expect(run.scenarioInputs).toBe(scenarioInputs(unit, state()))
        expect(run.scenario === null).toBe(opened.speed === 0)
      }),
      { numRuns: 60 },
    )
  })

  it('shows the calculation in progress of a sector removed then brought back', async () => {
    pending[0].progress(0.4)
    removeSector('a')
    expect(state().runs.a).toBeUndefined()
    pending[0].progress(0.6)
    state().set({ sectors: [...state().sectors, sector('a')] })
    expect(state().runs.a).toMatchObject({ running: true, progress: 0.6 })
  })

  it('starts nothing when the confidence rule changes, and calculates again for another parameter', async () => {
    edit('a', 30)
    await settle()
    const { params, runs } = state()
    calls = []
    const { countConfidence } = params
    for (const patch of [{ halfLifeYears: 1 }, { undatedFactor: 0.1 }, { high: 0.9 }, { medium: 0.1 }, { source: { ...countConfidence.source, csv: 0 } }, { method: { ...countConfidence.method, tube: 0 } }]) {
      state().set({ params: { ...params, countConfidence: { ...countConfidence, ...patch } } })
      await wait()
    }
    expect(calls).toEqual([])
    expect(state().runs).toEqual(runs)
    state().set({ params: { ...params, outlierRatio: params.outlierRatio + 1 } })
    await settle()
    expect(calls).toEqual(['a:base', 'a:scenario'])
    state().set({ params })
  })

  it.each([
    ['the reference', 0, ['a:base']],
    ['the scenario', 1, ['a:base', 'a:scenario']],
  ])('does not run the failed calculation of %s again when the confidence rule changes, but saves the rule', async (_name, ended, expected) => {
    edit('a', 30)
    // The reference started by `open` ignores the edit, so the unit is calculated from the start.
    await settle()
    state().set({ runs: {}, calibrate: !state().calibrate })
    calls = []
    await wait()
    for (let k = 0; k < ended; k++) await end()
    await end(false)
    await wait()
    expect(calls).toEqual(expected)
    const { params, runs } = state()
    expect(runs.a.error).toBe('échec')
    const countConfidence = { ...params.countConfidence, halfLifeYears: 1 }
    vi.mocked(idbSet).mockClear()
    state().set({ params: { ...params, countConfidence } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toEqual(expected)
    expect(state().runs).toEqual(runs)
    expect(vi.mocked(idbSet).mock.calls.map(([, saved]) => (saved as { params: unknown }).params)).toEqual([{ ...params, countConfidence }])
    state().set({ params: { ...params, countConfidence, outlierRatio: params.outlierRatio + 1 } })
    await settle()
    expect(calls).toEqual([...expected, 'a:base', 'a:scenario'])
    state().set({ params })
  })

  it('keeps the calculation due for another change when the confidence rule changes right after', async () => {
    await settle()
    const { params } = state()
    calls = []
    const changed = { ...params, outlierRatio: params.outlierRatio + 1 }
    state().set({ params: changed })
    await vi.advanceTimersByTimeAsync(100)
    state().set({ params: { ...changed, countConfidence: { ...params.countConfidence, high: 0.9 } } })
    await settle()
    expect(calls).toEqual(['a:base'])
    state().set({ params })
  })

  it('calculates again for corrected counts at the same places, and for curb parking set by hand', async () => {
    const count = (vehicles: number) => new File([`lat,lon,heure,vehicules\n45.5,-73.5,8,${vehicles}`], 'comptages.csv')
    const parking = (left: string) => ({ ...sector('a').network, segments: [{ id: 0, parking: { left, right: 'none', source: 'edited' } }] }) as unknown as Sector['network']
    await loadCsvCounts(count(100))
    await settle()
    for (const correct of [() => loadCsvCounts(count(900)), async () => state().updateSector('a', { network: parking('parallel') }), async () => state().updateSector('a', { network: parking('none') })]) {
      calls = []
      await correct()
      await settle()
      expect(calls).toEqual(['a:base'])
    }
  })

  it('does not run a failed calculation again on its own', async () => {
    await end(false)
    await wait()
    expect(calls).toEqual(['a:base'])
    expect(state().runs.a.error).toBe('échec')
  })

  it('starts nothing for a unit that is up to date or that failed during this calculation', async () => {
    await end()
    select('b')
    await wait()
    select('a')
    await wait()
    await end(false)
    expect(calls).toEqual(['a:base', 'b:base'])
    edit('a', 30)
    await wait()
    select('b')
    select('a')
    await wait()
    await end(false)
    expect(calls).toEqual(['a:base', 'b:base', 'a:scenario'])
    expect(computed()).toEqual(['a'])
  })

  it('does not calculate a second time the unit in progress when all sectors are simulated', async () => {
    const all = simulateAllSectors()
    await vi.advanceTimersByTimeAsync(0)
    expect(pending.map((c) => c.key)).toEqual(['a:base'])
    await end()
    expect(pending.map((c) => c.key)).toEqual(['b:base'])
    expect(state().runs.b.running).toBe(true)
    await settle()
    await all
    expect(calls).toEqual(['a:base', 'b:base', 'c:base'])
    expect(state().job).toEqual({ kind: 'idle' })
  })

  it('simulates all sectors as they are at their turn, without bringing back a removed change', async () => {
    edit('b', 30)
    select('b')
    await settle()
    // `a` has no result left.
    state().set({ runs: { b: state().runs.b } })
    calls = []
    const all = simulateAllSectors()
    await vi.advanceTimersByTimeAsync(0)
    edit('b', 0)
    await wait()
    await settle()
    await all
    expect(calls).toEqual(['a:base', 'c:base'])
    expect(state().runs.b.scenario).toBeNull()
    expect(state().runs.b.scenarioInputs).toBe(scenarioInputs(activeSector(state())!, state()))
  })

  it('skips a sector removed before its turn when all sectors are simulated', async () => {
    const all = simulateAllSectors()
    removeSector('b')
    await settle()
    await all
    expect(calls).toEqual(['a:base', 'c:base'])
  })

  it.each([
    ['in calculation', 'a', 0],
    ['to come', 'b', 0],
    ['already calculated', 'a', 1],
  ])('keeps the notice of a group removed with its sector %s while all sectors are simulated', async (_name, removed, ended) => {
    const all = simulateAllSectors()
    await vi.advanceTimersByTimeAsync(0)
    for (let k = 0; k < ended; k++) await end()
    removeSector(removed)
    expect(state().job.kind).toBe('busy')
    for (let k = 0; pending.length > 0 && k < 20; k++) {
      await end()
      await wait()
      if (pending.length > 0) expect(state().job.kind).toBe('busy')
    }
    await all
    expect(state().job).toEqual({ kind: 'failed', message: `Groupe « g » retiré avec son secteur « ${removed} ».` })
  })

  it('shows the notices of two groups removed one after the other while all sectors are simulated', async () => {
    state().set({ sectors: [...state().sectors, sector('d')], groups: [group, { ...group, id: 'h', name: 'h', members: ['c', 'd'] }] })
    const all = simulateAllSectors()
    await vi.advanceTimersByTimeAsync(0)
    removeSector('a')
    removeSector('c')
    await settle()
    await all
    expect(state().job).toEqual({ kind: 'failed', message: 'Groupe « g » retiré avec son secteur « a ». Groupe « h » retiré avec son secteur « c ».' })
  })

  it.each([
    ['saveProject', 'écriture', saveProject, saveProjectFile],
    ['openProject', 'lecture', openProject, openProjectFile],
  ])('shows the failure of %s at the end of the simulation of all sectors, which stays busy until then', async (_name, message, action, file) => {
    let reject!: (error: Error) => void
    vi.mocked(file as () => Promise<unknown>).mockReturnValueOnce(new Promise((_, ko) => (reject = ko)))
    // An opening is asked before the job: during it, it is refused.
    const early = action === openProject ? action() : null
    const all = simulateAllSectors()
    await vi.advanceTimersByTimeAsync(0)
    const asked = early ?? action()
    reject(new Error(message))
    await asked
    expect(state().job.kind).toBe('busy')
    await settle()
    await all
    expect(state().job).toEqual({ kind: 'failed', message })
  })

  it('shows the failure of a save right away without a job in progress', async () => {
    state().set({ job: { kind: 'idle' } })
    vi.mocked(saveProjectFile).mockRejectedValueOnce(new Error('écriture'))
    await saveProject()
    expect(state().job).toEqual({ kind: 'failed', message: 'écriture' })
  })

  it.each([
    ['without a job in progress', false],
    ['while all sectors are simulated', true],
  ])('updates the store once for a grouped sector removed %s', async (_name, simulating) => {
    state().set({ job: { kind: 'idle' } })
    const all = simulating ? simulateAllSectors() : null
    await vi.advanceTimersByTimeAsync(0)
    const listener = vi.fn()
    const unsubscribe = useStore.subscribe(listener)
    removeSector('b')
    unsubscribe()
    expect(listener).toHaveBeenCalledTimes(1)
    await settle()
    await all
  })

  it('stays busy when counts are asked for while all sectors are simulated', async () => {
    const all = simulateAllSectors()
    await vi.advanceTimersByTimeAsync(0)
    const { job } = state()
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0))
    await loadCsvCounts({ arrayBuffer } as unknown as File)
    expect(state().job).toBe(job)
    expect(job.kind).toBe('busy')
    expect(arrayBuffer).not.toHaveBeenCalled()
    await settle()
    await all
    expect(state().job).toEqual({ kind: 'idle' })
  })

  it('has no notice for a sector outside every group removed while all sectors are simulated', async () => {
    const all = simulateAllSectors()
    await vi.advanceTimersByTimeAsync(0)
    removeSector('c')
    await settle()
    await all
    expect(state().job).toEqual({ kind: 'idle' })
  })

  it.each([
    ['drops the former scenario when the new reference is followed by a failed scenario', true],
    ['keeps the former reference and its scenario when the new reference fails', false],
  ])('%s', async (_name, referenceOk) => {
    await end()
    edit('a', 30)
    await wait()
    await end()
    const former = state().runs.a
    expect(former.scenario).not.toBeNull()
    toggleCalibrate()
    await wait()
    await end(referenceOk)
    if (referenceOk) {
      expect(state().runs.a).toMatchObject({ scenario: null, scenarioInputs: '', running: true })
      await end(false)
      expect(state().runs.a).toMatchObject({ scenario: null, scenarioInputs: '', running: false, error: 'échec' })
      expect(state().runs.a.baseInputs).toBe(baseInputs(activeSector(state())!, state()))
    } else {
      expect(state().runs.a).toMatchObject({ running: false, error: 'échec' })
      expect(state().runs.a.base).toBe(former.base)
      expect(state().runs.a.scenario).toBe(former.scenario)
      expect(state().runs.a.baseInputs).toBe(former.baseInputs)
      expect(state().runs.a.scenarioInputs).toBe(former.scenarioInputs)
    }
  })

  /** `a` with its reference and the scenario of a first change. */
  async function withScenario() {
    await end()
    edit('a', 30)
    await wait()
    await end()
    expect(state().runs.a.scenario).not.toBeNull()
    calls = []
  }

  it('drops the scenario of the former changes when the new one fails, and its error when they come back', async () => {
    await withScenario()
    const { base } = state().runs.a
    edit('a', 50)
    await wait()
    await end(false)
    expect(state().runs.a).toMatchObject({ base, scenario: null, scenarioInputs: '', running: false, error: 'échec' })
    edit('a', 30)
    await settle()
    expect(calls).toEqual(['a:scenario', 'a:scenario'])
    expect(state().runs.a).toMatchObject({ base, scenario: { scenarioKey: 'a:scenario' }, error: null })
    expect(state().runs.a.scenarioInputs).toBe(scenarioInputs(activeSector(state())!, state()))
  })

  it('keeps the scenario of changes brought back while the next one fails', async () => {
    await withScenario()
    const { scenario } = state().runs.a
    edit('a', 50)
    await wait()
    edit('a', 30)
    await wait()
    await end(false)
    expect(calls).toEqual(['a:scenario'])
    expect(state().runs.a).toMatchObject({ scenario, running: false, error: null })
  })

  it('keeps the former pair when the changes and the reference both changed and the reference fails', async () => {
    await withScenario()
    const former = state().runs.a
    toggleCalibrate()
    edit('a', 50)
    await wait()
    await end(false)
    expect(state().runs.a).toEqual({ ...former, error: 'échec' })
  })

  it('drops the error of a failed reference when its former inputs come back, without a new calculation', async () => {
    await withScenario()
    const former = state().runs.a
    toggleCalibrate()
    await wait()
    await end(false)
    toggleCalibrate()
    await wait()
    expect(calls).toEqual(['a:base'])
    expect(state().runs.a).toEqual({ ...former, error: null })
  })

  it('keeps the error of the buildings and bus lines on a unit that is up to date', async () => {
    await withScenario()
    const error = 'Immeubles et lignes d’autobus non chargés : échec'
    state().set({ runs: { a: { ...state().runs.a, error } } })
    select('b')
    select('a')
    await wait()
    expect(state().runs.a.error).toBe(error)
  })
})

const unit = fc.constantFrom(...UNITS)
const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('select' as const), id: unit }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('edit' as const), id: unit, speed: fc.constantFrom(0, 30, 50) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('remove' as const), id: fc.constantFrom('a', 'b', 'c') }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('add' as const), id: fc.constantFrom('a', 'b', 'c') }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('progress' as const), share: fc.double({ min: 0, max: 1, noNaN: true }) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('end' as const), ok: fc.boolean() }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'reopen' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'wait' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'all' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'calibrate' as const }) },
)

type Step = typeof step extends fc.Arbitrary<infer T> ? T : never

/** The project reopened while the scenario alone is calculated. */
const reopenedDuringScenario: Step[] = [{ kind: 'end', ok: true }, { kind: 'wait' }, { kind: 'edit', id: 'a', speed: 30 }, { kind: 'wait' }, { kind: 'reopen' }, { kind: 'end', ok: true }]

/** All sectors simulated while the active one is calculated. */
const allDuringCalculation: Step[] = [{ kind: 'all' }, { kind: 'end', ok: true }]

/** A change of `b` removed while all sectors are simulated, before the turn of `b`. */
const removedBeforeTurn: Step[] = [
  { kind: 'edit', id: 'b', speed: 30 },
  { kind: 'select', id: 'b' },
  { kind: 'wait' },
  { kind: 'end', ok: true },
  { kind: 'end', ok: true },
  { kind: 'end', ok: true },
  { kind: 'reopen' },
  { kind: 'all' },
  { kind: 'edit', id: 'b', speed: 0 },
  { kind: 'wait' },
  { kind: 'end', ok: true },
]

/** An opening asked after the active group failed, while all sectors are still simulated: refused. */
const reopenedAfterFailure: Step[] = [{ kind: 'select', id: 'g' }, { kind: 'all' }, { kind: 'end', ok: true }, { kind: 'end', ok: false }, { kind: 'reopen' }]

/** The reference changed, then its scenario failed. */
const failedScenarioOfNewReference: Step[] = [
  { kind: 'end', ok: true },
  { kind: 'edit', id: 'a', speed: 30 },
  { kind: 'wait' },
  { kind: 'end', ok: true },
  { kind: 'calibrate' },
  { kind: 'wait' },
  { kind: 'end', ok: true },
  { kind: 'end', ok: false },
]

/** The changes of the active sector changed, then their scenario failed. */
const failedScenarioOfNewChanges: Step[] = [
  { kind: 'end', ok: true },
  { kind: 'edit', id: 'a', speed: 30 },
  { kind: 'wait' },
  { kind: 'end', ok: true },
  { kind: 'edit', id: 'a', speed: 50 },
  { kind: 'wait' },
  { kind: 'end', ok: false },
]

/** The reference changed and failed, then its former inputs came back. */
const failedReferenceThenFormerInputs: Step[] = [{ kind: 'end', ok: true }, { kind: 'calibrate' }, { kind: 'wait' }, { kind: 'end', ok: false }, { kind: 'calibrate' }, { kind: 'wait' }]

/** Every scenario has its reference, computed on the same inputs, and every result is under the unit that asked for it. */
function checkRuns() {
  for (const [id, run] of Object.entries(state().runs)) {
    if (run.scenario) {
      expect(run.base).not.toBeNull()
      expect(run.scenarioInputs.startsWith(run.baseInputs)).toBe(true)
    }
    if (run.base) expect(run.base.scenarioKey).toBe(`${id}:base`)
    if (run.scenario) expect(run.scenario.scenarioKey).toBe(`${id}:scenario`)
  }
}

/** The unit of the calculation in progress, if it exists, and no other, is marked as running. */
function checkRunning() {
  const { sectors, groups, runs } = state()
  const exists = [...sectors, ...groups].some((u) => u.id === calculated())
  expect(Object.keys(runs).filter((id) => runs[id].running)).toEqual(exists ? [calculated()] : [])
}

describe('refreshActive, whatever happens during the calculations', () => {
  it('ends with the active unit computed or in error, one calculation at a time, each result under its own unit', async () => {
    await fc.assert(
      fc.property(fc.array(step, { maxLength: 25, size: 'max' }), fc.array(fc.boolean(), { maxLength: 6 }), async (steps, outcomes) => {
        await open()
        // The furthest the calculation in progress of each unit went. The next calculation starts over.
        const reached = new Map<string, number>()
        // For each unit changed, removed, added, reopened or recalibrated: how many calculations had started by then, and when.
        const touched = new Map<string, { turns: number; step: number }>()
        let now = 0
        const touch = (...ids: string[]) => ids.forEach((id) => touched.set(id, { turns: turns.length, step: now }))
        let clicks = 0
        let finished = 0
        const unfinished: string[] = []
        /** Simulates all sectors. At the end, `job` is not busy and each sector not changed since its turn is up to date or in error. */
        const simulateAll = () => {
          // Refused while a job runs: nothing to follow.
          if (state().job.kind === 'busy') return void simulateAllSectors()
          clicks++
          const clicked = now
          const ids = state().sectors.map((u) => u.id)
          void simulateAllSectors().then(() => {
            finished++
            if (state().job.kind === 'busy') unfinished.push('job')
            for (const u of state().sectors.filter((u) => ids.includes(u.id))) {
              const last = touched.get(u.id)
              if (last && last.step > clicked && !turns.slice(last.turns).includes(u.id)) continue
              const run = state().runs[u.id]
              // The retry of a failed one may have started already.
              if (!run?.error && calculated() !== u.id && run?.scenarioInputs !== scenarioInputs(u, state())) unfinished.push(u.id)
            }
          })
        }
        const unsubscribe = useStore.subscribe(({ runs }) => {
          for (const [id, run] of Object.entries(runs)) if (!run.running) reached.delete(id)
        })
        for (const s of steps) {
          now++
          // An opening is refused while all sectors are simulated.
          const refused = s.kind === 'reopen' && state().job.kind === 'busy'
          if (s.kind === 'edit' || s.kind === 'remove' || s.kind === 'add') touch(s.id)
          else if ((s.kind === 'reopen' && !refused) || s.kind === 'calibrate') touch(...UNITS)
          if (s.kind === 'select') select(s.id)
          else if (s.kind === 'edit') edit(s.id, s.speed)
          else if (s.kind === 'calibrate') toggleCalibrate()
          else if (s.kind === 'remove') removeSector(s.id)
          else if (s.kind === 'add') {
            if (!state().sectors.some((u) => u.id === s.id)) state().set({ sectors: [...state().sectors, sector(s.id)] })
          } else if (s.kind === 'progress') {
            // One simulation reports shares that never go down.
            const call = pending[0]
            if (call) {
              call.share = Math.max(call.share, s.share)
              call.progress(call.share)
            }
          } else if (s.kind === 'end') await end(s.ok)
          else if (s.kind === 'reopen' && refused) {
            const before = state()
            await openProject()
            expect(state()).toBe(before)
          } else if (s.kind === 'reopen') {
            await reopen()
            for (const run of Object.values(state().runs)) expect(run).toMatchObject({ base: null, scenario: null, error: null, warning: null })
          } else if (s.kind === 'all') {
            simulateAll()
            await vi.advanceTimersByTimeAsync(0)
          } else await wait()
          expect(outdated).toEqual([])
          expect(unfinished).toEqual([])
          expect(mostAtOnce).toBeLessThanOrEqual(1)
          checkRuns()
          checkRunning()
          // A calculation over while its unit was gone published nothing.
          for (const id of reached.keys()) if (id !== calculated()) reached.delete(id)
          for (const [id, run] of Object.entries(state().runs)) {
            if (!run.running) continue
            expect(run.progress).toBeGreaterThanOrEqual(reached.get(id) ?? 0)
            expect(run.progress).toBeLessThanOrEqual(1)
            reached.set(id, run.progress)
          }
        }
        unsubscribe()
        const before = calls.length
        await settle(() => outcomes.shift() ?? false)

        // At most: the scenario of the calculation in progress, the active unit, its retry by the pending timer, and both calculations of each sector for each simulation of all.
        expect(calls.length - before).toBeLessThanOrEqual(5 + 6 * clicks)
        expect(finished).toBe(clicks)
        expect(outdated).toEqual([])
        expect(unfinished).toEqual([])
        expect(mostAtOnce).toBeLessThanOrEqual(1)
        checkRuns()
        const active = activeSector(state())
        if (!active) return
        const run = state().runs[active.id]
        expect(run?.running).toBe(false)
        // Even after a failure, the scenario beside an up-to-date reference is the one of the current changes. A failed reference keeps its former pair.
        if (run.scenario && run.baseInputs === baseInputs(active, state())) expect(run.scenarioInputs).toBe(scenarioInputs(active, state()))
        // An error is never left on results that are up to date.
        if (run.error) {
          expect([run.baseInputs, run.scenarioInputs]).not.toEqual([baseInputs(active, state()), scenarioInputs(active, state())])
          return
        }
        expect(run.baseInputs).toBe(baseInputs(active, state()))
        expect(run.scenarioInputs).toBe(scenarioInputs(active, state()))
        expect(run.scenario !== null).toBe(active.edits.length > 0)
      }),
      { numRuns: 300, examples: [[reopenedDuringScenario, []], [failedScenarioOfNewReference, []], [allDuringCalculation, []], [removedBeforeTurn, []], [reopenedAfterFailure, []], [failedScenarioOfNewChanges, []], [failedReferenceThenFormerInputs, []]] },
    )
  }, 30_000)
})

describe('removals and failed file actions around the simulation of all sectors', () => {
  const four = ['a', 'b', 'c', 'd']
  const groupsOf = (ids: string[]) => [{ ...group, id: 'g', name: 'g', members: ids.slice(0, 2) }, { ...group, id: 'h', name: 'h', members: ids.slice(2) }]
  /** The notice `removeSector` writes for the groups that a sector takes with it. */
  const noticeOf = (id: string, dropped: SectorGroup[]) =>
    dropped.length === 1 ? `Groupe « ${dropped[0].name} » retiré avec son secteur « ${id} ».` : `${dropped.length} groupes retirés avec leur secteur « ${id} ».`

  /** A save, a file that cannot be read, or a replacement that cannot be confirmed: started by one step, failing at a later one. The two openings are refused during a job. */
  const started = fc.constantFrom('save' as const, 'read' as const, 'confirm' as const)
  const step = fc.oneof(
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('end' as const), ok: fc.boolean() }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('remove' as const), id: fc.constantFrom(...four) }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('start' as const), action: started }) },
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('reject' as const), which: fc.nat(5) }) },
  )

  it('stays busy until the last calculation, then shows every message written during it, in order, and leaves the project as it was', async () => {
    await fc.assert(
      fc.property(fc.array(started, { maxLength: 3 }), fc.array(step, { maxLength: 16 }), async (before, steps) => {
        await open()
        state().set({ sectors: four.map(sector), groups: groupsOf(four), activeId: 'a', runs: {}, job: { kind: 'idle' } })
        await settle()
        /** The file actions started and not yet failed. */
        const waiting: (() => Promise<void>)[] = []
        let count = 0
        let finished = false
        // The messages that `job` must show.
        let expected: string[] = []
        const write = (message: string) => (expected = finished ? [message] : [...expected, message])
        const start = (action: 'save' | 'read' | 'confirm') => {
          if (action !== 'save' && state().job.kind === 'busy') {
            const before = state()
            void openProject()
            expect(state()).toBe(before)
            return
          }
          const message = `${action} ${++count}`
          let reject!: (error: Error) => void
          let resolve!: (project: never) => void
          const file = new Promise<never>((ok, ko) => ([resolve, reject] = [ok, ko]))
          if (action === 'save') vi.mocked(saveProjectFile).mockReturnValueOnce(file)
          else vi.mocked(openProjectFile).mockReturnValueOnce(file)
          const done = action === 'save' ? saveProject() : openProject()
          waiting.push(async () => {
            const { sectors, groups, params, activeId } = state()
            // Without a sector there is nothing to confirm: the file is then the one that fails.
            if (action === 'confirm' && sectors.length > 0) {
              vi.mocked(confirmReplace).mockRejectedValueOnce(new Error(message))
              resolve({ sectors: [], groups: [], activeId: null } as never)
            } else reject(new Error(message))
            await done
            expect(state().sectors).toBe(sectors)
            expect(state().groups).toBe(groups)
            expect(state().params).toBe(params)
            expect(state().activeId).toBe(activeId)
            write(message)
            // Without a job in progress, the message shows right away.
            if (finished) expect(state().job).toEqual({ kind: 'failed', message })
          })
        }
        before.forEach(start)
        const all = simulateAllSectors().then(() => (finished = true))
        await vi.advanceTimersByTimeAsync(0)
        for (const s of steps) {
          if (s.kind === 'end') await end(s.ok)
          else if (s.kind === 'start') start(s.action)
          else if (s.kind === 'reject') await waiting.splice(s.which % (waiting.length || 1), 1)[0]?.()
          else if (state().sectors.some((u) => u.id === s.id)) {
            const dropped = state().groups.filter((g) => g.members.includes(s.id))
            removeSector(s.id)
            if (dropped.length) write(noticeOf(s.id, dropped))
          }
          if (!finished) expect(state().job.kind).toBe('busy')
        }
        await settle()
        await all
        expect(pending).toEqual([])
        expect(state().job).toEqual(expected.length ? { kind: 'failed', message: expected.join(' ') } : { kind: 'idle' })
        // Those still waiting fail after the simulation of all sectors.
        for (const reject of waiting) await reject()
      }),
      { numRuns: 150 },
    )
  })
})
