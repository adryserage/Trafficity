import * as fc from 'fast-check'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { network } from '../engine/engine.fixtures'
import { nextRef } from '../engine/graph'
import type { Edit } from '../engine/types'
import type { Sector } from './store'

vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })

const { activeSector, scenarioNetwork, useStore } = await import('./store')
const sector = (id: string): Sector => ({ id, name: id, tile: { x: 0, y: 0 } as unknown as Sector['tile'], network, edits: [], sites: [] })
const state = () => useStore.getState()
const net = () => scenarioNetwork(activeSector(state())!)

/** Cuts the piece `pick` of the network in its middle, or adds a road between two nodes. */
function change(cut: boolean, pick: number) {
  const { edits } = activeSector(state())!
  const { segments, nodeRefs } = net()
  const ref = nextRef(edits)
  const sg = segments[pick % segments.length]
  const [a, b] = sg.coords
  const edit: Edit = cut
    ? { kind: 'node', ref, onSeg: sg.ref, lon: (a[0] + b[0]) / 2, lat: (a[1] + b[1]) / 2 }
    : { kind: 'add', segId: ref, from: nodeRefs[pick % nodeRefs.length], to: nodeRefs[(pick + 1) % nodeRefs.length], via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 }
  state().addEdit(edit)
}

/** Stable reference of what the card shows and of the intersection being moved. */
const shown = () => {
  const { selection, pendingNode } = state()
  const { segments, nodeRefs } = net()
  const at = (kind: string, id: number) => (kind === 'segment' ? segments[id]?.ref : nodeRefs[id])
  return { selected: selection && at(selection.kind, selection.id), moved: pendingNode === null ? null : nodeRefs[pendingNode] }
}

describe('the selection when changes are undone', () => {
  beforeEach(() => useStore.setState({ ...useStore.getInitialState(), sectors: [sector('a'), sector('b')], activeId: 'a' }))

  it('keeps its element, or goes with it: never another one, never none', async () => {
    const steps = fc.array(fc.record({ cut: fc.boolean(), pick: fc.nat() }), { minLength: 1, maxLength: 6 })
    await fc.assert(
      fc.property(steps, fc.constantFrom('segment' as const, 'node' as const), fc.nat(), fc.nat(), fc.boolean(), (list, kind, fromEnd, undo, all) => {
        useStore.setState({ ...useStore.getInitialState(), sectors: [sector('a')], activeId: 'a' })
        for (const { cut, pick } of list) change(cut, pick)
        const { segments, nodeRefs } = net()
        // Near the end of the list: the elements the scenario creates.
        const last = (length: number) => length - 1 - (fromEnd % 12)
        state().set({ selection: { kind, id: last(kind === 'segment' ? segments.length : nodeRefs.length) }, tool: 'moveNode', pendingNode: last(nodeRefs.length) })
        const before = shown()
        if (all) state().updateSector('a', { edits: [] })
        else state().removeEdit(undo % activeSector(state())!.edits.length)
        const refs: (number | null)[] = kind === 'segment' ? net().segments.map((sg) => sg.ref) : net().nodeRefs
        expect(shown().selected).toBe(refs.includes(before.selected as number) ? before.selected : null)
        const kept = net().nodeRefs.includes(before.moved as number)
        expect(shown().moved).toBe(kept ? before.moved : null)
        expect(state().tool).toBe(kept ? 'moveNode' : 'select')
      }),
    )
  })

  it('stays the same object when its element did not move, so the focus stays too', () => {
    change(true, 0)
    const selection = { kind: 'segment' as const, id: 1 }
    state().set({ selection })
    state().removeEdit(0)
    expect(state().selection).toBe(selection)
  })

  it('ends the road being drawn when the street or intersection it starts from goes', () => {
    change(true, 0)
    const ref = net().nodeRefs.at(-1)!
    const at = net().segments[1].coords[0]
    const draft = { start: { kind: 'node' as const, ref: 0, at }, via: [] }
    state().set({ tool: 'addRoad', draft })
    state().removeEdit(0)
    expect(state()).toMatchObject({ tool: 'addRoad', draft })
    for (const start of [{ kind: 'node' as const, ref, at }, { kind: 'cut' as const, segRef: ref + 1, at }]) {
      change(true, 0)
      state().set({ tool: 'addRoad', draft: { start, via: [] } })
      state().removeEdit(0)
      expect(state()).toMatchObject({ tool: 'select', draft: null })
    }
  })
})

describe('a drawing when another sector is chosen', () => {
  it.each([
    ['a road', { tool: 'addRoad' as const, draft: { start: { kind: 'node' as const, ref: 3, at: [0, 0] as [number, number] }, via: [] } }],
    ['a new shape', { tool: 'reshape' as const, reshapeSeg: 3, draft: { start: { kind: 'node' as const, ref: 3, at: [0, 0] as [number, number] }, via: [] } }],
    ['a move', { tool: 'moveNode' as const, pendingNode: 3 }],
  ])('ends %s, which would land on the streets of the other sector', (_name, drawing) => {
    useStore.setState({ ...useStore.getInitialState(), sectors: [sector('a'), sector('b')], activeId: 'a' })
    state().set(drawing)
    state().set({ activeId: 'b' })
    expect(state()).toMatchObject({ tool: 'select', draft: null, pendingNode: null, reshapeSeg: null })
  })
})

describe('the message about unreadable vehicle paths', () => {
  it('leaves as soon as another sector is shown, and only then', () => {
    useStore.setState({ ...useStore.getInitialState(), sectors: [sector('a'), sector('b')], activeId: 'a' })
    state().set({ animationFailed: true })
    state().set({ activeId: 'a', hour: 9 })
    expect(state().animationFailed).toBe(true)
    state().set({ activeId: 'b' })
    expect(state().animationFailed).toBe(false)
  })
})
