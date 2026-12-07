import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
vi.mock('../sim/client', () => ({ simulationClient: {} }))
vi.mock('idb-keyval', () => {
  const kept = new Map<string, unknown>()
  return { get: async (k: string) => kept.get(k), set: async (k: string, v: unknown) => void kept.set(k, v), del: async (k: string) => void kept.delete(k) }
})
vi.mock('../engine/osm', async (orig) => ({ ...(await orig<typeof import('../engine/osm')>()), fetchCell: async () => ({ elements: [] }) }))

const { importTile, toggleGroupTile } = await import('./actions')
const { buildNetwork } = await import('../engine/osm')
const { tileBbox } = await import('./tiles')
const { useStore } = await import('./store')
const { DEMO_LIMIT_MESSAGE, DEMO_MAX_SECTORS, isDemo } = await import('./demo')

const sectors = Array.from({ length: DEMO_MAX_SECTORS }, (_, i) => ({ id: `s${i}`, network: { contextLoaded: true } })) as never

describe('limite de la démo', () => {
  beforeEach(() => useStore.setState({ sectors, activeId: 's0', job: { kind: 'idle' } }))
  afterEach(() => vi.unstubAllEnvs())

  it('refuse un 11e secteur avec un message visible', async () => {
    vi.stubEnv('VITE_DEMO', '1')
    await importTile({ x: 1, y: 1 } as never)
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: DEMO_LIMIT_MESSAGE })
    expect(useStore.getState().sectors).toHaveLength(DEMO_MAX_SECTORS)
  })

  it('groupe : un groupe formé ne compte pas dans la limite de 10 secteurs importés', async () => {
    vi.stubEnv('VITE_DEMO', '1')
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    const real = (x: number) => ({ id: `${x}:1`, name: `Secteur ${x}`, tile: { x, y: 1 }, network: buildNetwork({ elements: [] }, tileBbox({ x, y: 1 })), edits: [], sites: [] })
    const nine = [real(1), real(2), ...(sectors as unknown as object[]).slice(2, DEMO_MAX_SECTORS - 1)] as never[]
    useStore.setState({ sectors: nine, groups: [], groupSelection: [], activeId: '1:1' })
    expect(await toggleGroupTile('2:1')).toBeNull()
    expect(useStore.getState().groups).toHaveLength(1)
    expect(useStore.getState().sectors).toHaveLength(DEMO_MAX_SECTORS - 1)

    // A 10th sector passes the limit (this cell is then refused for being outside Quebec), an 11th does not.
    await importTile({ x: 50, y: 1 })
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: expect.stringContaining('Québec') })
    useStore.setState({ sectors: [...nine, { id: 'dixième', network: { contextLoaded: true } } as never] })
    await importTile({ x: 51, y: 1 })
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: DEMO_LIMIT_MESSAGE })
    expect(useStore.getState().groups).toHaveLength(1)
  })

  it('reste inactif hors du build démo', () => {
    expect(isDemo()).toBe(false)
  })
})
