import * as fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Sector, SectorGroup, Tool } from '../state/store'
import { tileKey, type Tile } from '../state/tiles'
import { tileClick } from './tileClick'

vi.mock('../sim/client', () => ({ simulationClient: {} }))
vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })

const { useStore } = await import('../state/store')
const { toggleGroupTile } = await import('../state/actions')

// Cells of Terrebonne: ten in one row, side by side, an eleventh after them, and one far away.
const row: Tile[] = Array.from({ length: 11 }, (_, i) => ({ x: -5739 + i, y: 5086 }))
const FAR: Tile = { x: -5730, y: 5086 }
const [A, B] = row
const POOL = [...row, FAR]

const TOOLS: Tool[] = ['select', 'addRoad', 'addSignal', 'addStop', 'moveNode', 'reshape']
const sectorAtOf = (imported: readonly Tile[]) => (tile: Tile) => (imported.some((t) => tileKey(t) === tileKey(tile)) ? `secteur ${tileKey(tile)}` : null)

const click = (patch: Partial<Parameters<typeof tileClick>[0]>) =>
  tileClick({ tile: B, modifier: false, tool: 'select', enabled: true, activeTiles: [A], sectorAt: sectorAtOf([A, B]), ...patch })

describe('clic sur une case', () => {
  const toggle = { kind: 'toggle', sectorId: `secteur ${tileKey(B)}` }

  it('sans touche, rend actif le secteur d’une case importée', () => {
    expect(click({})).toEqual({ kind: 'activate', sectorId: `secteur ${tileKey(B)}` })
  })

  it.each([
    ['ctrlKey', { ctrlKey: true, metaKey: false }],
    ['metaKey', { ctrlKey: false, metaKey: true }],
  ])('avec %s, ajoute le secteur à la sélection', (_, keys) => {
    expect(click({ modifier: keys.ctrlKey || keys.metaKey })).toEqual(toggle)
  })

  it('avec la touche, retire une case du groupe actif', () => {
    expect(click({ modifier: true, activeTiles: [A, B] })).toEqual(toggle)
  })

  it('avec la touche sur le secteur seul actif, laisse l’outil agir', () => {
    expect(click({ tile: A, modifier: true })).toEqual({ kind: 'inside' })
  })

  it.each([false, true])('propose l’import d’une case non importée (touche : %s)', (modifier) => {
    expect(click({ tile: FAR, modifier })).toEqual({ kind: 'pick', tile: FAR })
  })

  it.each(TOOLS.filter((t) => t !== 'select'))('avec l’outil %s, ignore un clic dehors et laisse l’outil agir dedans', (tool) => {
    for (const modifier of [false, true]) {
      expect(click({ tool, modifier })).toEqual({ kind: 'ignore' })
      expect(click({ tool, modifier, tile: FAR })).toEqual({ kind: 'ignore' })
      expect(click({ tool, modifier, tile: B, activeTiles: [A, B] })).toEqual({ kind: 'inside' })
    }
  })

  it('réglage coupé, Ctrl + clic se comporte comme un clic simple', () => {
    for (const tile of POOL) {
      expect(click({ tile, enabled: false, modifier: true })).toEqual(click({ tile, enabled: false, modifier: false }))
    }
    expect(click({ enabled: false, modifier: true })).toEqual({ kind: 'activate', sectorId: `secteur ${tileKey(B)}` })
  })
})

const input = fc.record({
  tile: fc.constantFrom(...POOL),
  modifier: fc.boolean(),
  tool: fc.oneof({ weight: 3, arbitrary: fc.constant<Tool>('select') }, { weight: 1, arbitrary: fc.constantFrom(...TOOLS) }),
  enabled: fc.boolean(),
  activeTiles: fc.subarray(POOL),
  sectorAt: fc.subarray(POOL).map(sectorAtOf),
})

describe('invariants de tileClick', () => {
  const check = (predicate: (i: Parameters<typeof tileClick>[0]) => void) => fc.assert(fc.property(input, predicate), { numRuns: 200 })

  it('propriété : réglage coupé, jamais de toggle et la touche ne change rien', async () => {
    await check((i) => {
      const off = tileClick({ ...i, enabled: false })
      expect(off.kind).not.toBe('toggle')
      expect(tileClick({ ...i, enabled: false, modifier: !i.modifier })).toEqual(off)
    })
  })

  it('propriété : sans touche, le réglage ne change rien', async () => {
    await check((i) => {
      expect(tileClick({ ...i, modifier: false, enabled: true })).toEqual(tileClick({ ...i, modifier: false, enabled: false }))
    })
  })

  // « Une case active donne toujours inside » est faux : Ctrl + clic doit pouvoir retirer une case d'un groupe actif.
  it('propriété : une case active donne inside, sauf Ctrl + clic dans un groupe, qui la retire', async () => {
    await check((i) => {
      if (!i.activeTiles.some((t) => tileKey(t) === tileKey(i.tile))) return
      const leaves = i.modifier && i.enabled && i.tool === 'select' && i.activeTiles.length > 1 && i.sectorAt(i.tile) !== null
      expect(tileClick(i).kind).toBe(leaves ? 'toggle' : 'inside')
    })
  })

  it('propriété : toggle et activate ne portent que le secteur de la case cliquée', async () => {
    await check((i) => {
      const result = tileClick(i)
      if (result.kind === 'toggle' || result.kind === 'activate') expect(result.sectorId).toBe(i.sectorAt(i.tile))
      if (result.kind === 'pick') expect([result.tile, i.sectorAt(i.tile)]).toEqual([i.tile, null])
    })
  })
})

describe('refus d’une sélection', () => {
  const sectors = POOL.map((tile) => ({ id: tileKey(tile), name: tileKey(tile), tile, edits: [], sites: [] }) as unknown as Sector)
  const sectorAt = (tile: Tile) => (sectors.some((s) => s.id === tileKey(tile)) ? tileKey(tile) : null)
  const ctrlClick = async (tile: Tile, activeTiles: Tile[]) => {
    const result = tileClick({ tile, modifier: true, tool: 'select', enabled: true, activeTiles, sectorAt })
    if (result.kind !== 'toggle') throw new Error(`toggle attendu, ${result.kind} reçu`)
    await toggleGroupTile(result.sectorId)
  }

  afterEach(() => {
    vi.unstubAllEnvs()
    useStore.setState(useStore.getInitialState())
  })

  it('refus d’une case non contiguë : message affiché, sélection précédente gardée', async () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    useStore.setState({ sectors, activeId: tileKey(A), groupSelection: [tileKey(A)] })
    await ctrlClick(FAR, [A])
    const s = useStore.getState()
    expect(s.job).toEqual({ kind: 'failed', message: expect.stringContaining('se toucher par un bord') })
    expect([s.activeId, s.groupSelection, s.groups]).toEqual([tileKey(A), [tileKey(A)], []])
  })

  it('refus d’une 11e case : message affiché, groupe de 10 gardé', async () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    const ten = row.slice(0, 10)
    const members = ten.map(tileKey).sort()
    const id = `groupe:${members.join('+')}`
    const group = { ...sectors[0], id, members, notices: [] } as SectorGroup
    useStore.setState({ sectors, groups: [group], activeId: id, groupSelection: members })
    await ctrlClick(row[10], ten)
    const s = useStore.getState()
    expect(s.job).toEqual({ kind: 'failed', message: expect.stringContaining('10 cases au plus') })
    expect([s.activeId, s.groupSelection, s.groups]).toEqual([id, members, [group]])
  })
})
