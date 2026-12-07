import fc from 'fast-check'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sector, SectorGroup } from './store'

/** Simulations started and not yet ended. */
const pending: { key: string; end: (ok: boolean) => void }[] = []
let calls: string[] = []
let mostAtOnce = 0

vi.stubGlobal('window', {
  matchMedia: () => ({ matches: true }),
  setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
  clearTimeout: (id: number) => clearTimeout(id),
})
vi.mock('idb-keyval', () => ({ get: vi.fn(async () => undefined), set: vi.fn() }))
vi.mock('../sim/client', () => ({
  simulationClient: {
    simulate: ({ scenarioKey }: { scenarioKey: string }) =>
      new Promise((resolve, reject) => {
        calls.push(scenarioKey)
        const call = {
          key: scenarioKey,
          end: (ok: boolean) => {
            pending.splice(pending.indexOf(call), 1)
            if (ok) resolve({ scenarioKey, calibrationFactors: null })
            else reject(new Error('échec'))
          },
        }
        pending.push(call)
        mostAtOnce = Math.max(mostAtOnce, pending.length)
      }),
  },
}))
vi.mock('./files', () => ({ openProjectFile: vi.fn(), saveProjectFile: vi.fn(), confirmReplace: vi.fn() }))

const { removeSector, scenarioInputs, baseInputs, startApp } = await import('./actions')
const { activeSector, useStore } = await import('./store')

const sector = (id: string) => ({ id, name: id, network: { importedAt: 1 }, edits: [], sites: [] }) as unknown as Sector
const group = { ...sector('g'), members: ['a', 'b'], notices: [] } as SectorGroup
const UNITS = ['a', 'b', 'c', 'g']

const state = () => useStore.getState()
const select = (activeId: string) => state().set({ activeId })
const edit = (id: string, speed: number) => state().updateSector(id, { edits: speed ? [{ type: 'speed', segRef: 1, speed } as unknown as Sector['edits'][number]] : [] })
/** Longer than the 250 ms that separate a change from its calculation. */
const wait = () => vi.advanceTimersByTimeAsync(300)

/** Ends the calculation in progress. */
async function end(ok = true) {
  pending[0]?.end(ok)
  await vi.advanceTimersByTimeAsync(0)
}

/** Ends every calculation until nothing is left to run. */
async function settle(ok: () => boolean = () => true) {
  await wait()
  for (let k = 0; pending.length > 0; k++) {
    if (k > 20) throw new Error(`la boucle ne se termine pas : ${calls.slice(-5).join(', ')}`)
    await end(ok())
    await wait()
  }
}

/** Empties the project, then opens these sectors and the group of `a` and `b` with `a` active, its calculation started. */
async function open() {
  state().set({ sectors: [], groups: [], activeId: null, runs: {} })
  await settle()
  calls = []
  mostAtOnce = 0
  state().set({ sectors: ['a', 'b', 'c'].map(sector), groups: [group], activeId: 'a' })
  await wait()
}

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
})

const unit = fc.constantFrom(...UNITS)
const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('select' as const), id: unit }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('edit' as const), id: unit, speed: fc.constantFrom(0, 30, 50) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('remove' as const), id: fc.constantFrom('a', 'b', 'c') }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('end' as const), ok: fc.boolean() }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'wait' as const }) },
)

describe('refreshActive, whatever happens during the calculations', () => {
  it('ends with the active unit computed or in error, one calculation at a time, each result under its own unit', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 25 }), fc.array(fc.boolean(), { maxLength: 6 }), async (steps, outcomes) => {
        await open()
        for (const s of steps) {
          if (s.kind === 'select') select(s.id)
          else if (s.kind === 'edit') edit(s.id, s.speed)
          else if (s.kind === 'remove') removeSector(s.id)
          else if (s.kind === 'end') await end(s.ok)
          else await wait()
        }
        const before = calls.length
        await settle(() => outcomes.shift() ?? false)

        // At most: the scenario of the calculation in progress, the active unit, and its retry by the pending timer.
        expect(calls.length - before).toBeLessThanOrEqual(5)
        expect(mostAtOnce).toBeLessThanOrEqual(1)
        for (const [id, run] of Object.entries(state().runs)) {
          if (run.base) expect(run.base.scenarioKey).toBe(`${id}:base`)
          if (run.scenario) expect(run.scenario.scenarioKey).toBe(`${id}:scenario`)
        }
        const active = activeSector(state())
        if (!active) return
        const run = state().runs[active.id]
        expect(run?.running).toBe(false)
        if (run.error) return
        expect(run.baseInputs).toBe(baseInputs(active, state()))
        expect(run.scenarioInputs).toBe(scenarioInputs(active, state()))
      }),
      { numRuns: 300 },
    )
  }, 30_000)
})
