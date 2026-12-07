import { beforeEach, describe, expect, it, vi } from 'vitest'

const idb = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }))
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), setTimeout: vi.fn(), clearTimeout: vi.fn() })
vi.mock('idb-keyval', () => idb)
vi.mock('../sim/client', () => ({ simulationClient: {} }))
vi.mock('./files', () => ({ openProjectFile: vi.fn(), saveProjectFile: vi.fn(), confirmReplace: vi.fn() }))

const { startApp } = await import('./actions')
const { useStore } = await import('./store')
const { DEFAULT_DEMAND } = await import('../engine/demand')

describe('startApp', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useStore.setState({ sectors: [], activeId: null })
  })

  it('opens the project saved in the browser before the value of time existed, with the default values', async () => {
    const { valueOfTime: _omit, ...old } = DEFAULT_DEMAND
    const sector = { id: 'a', network: { contextLoaded: true, activityPoints: [] } }
    idb.get.mockResolvedValue({ sectors: [sector], activeId: 'a', params: old, calibrate: false })
    startApp()
    await vi.waitFor(() => expect(useStore.getState().sectors).toHaveLength(1))
    expect(useStore.getState().params.valueOfTime).toEqual(DEFAULT_DEMAND.valueOfTime)
  })
})
