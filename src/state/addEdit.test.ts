import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { applyEdits } from '../engine/graph'
import type { Edit, LngLat, Network } from '../engine/types'
import { sameTarget, withEdit } from './sameTarget'
import type { Sector, SectorGroup } from './store'

vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })

const { useStore } = await import('./store')
const state = () => useStore.getState()

// Small ids, so that two drawn edits often share their target.
const id = fc.integer({ min: 0, max: 2 })
const lonLat = { lon: fc.constantFrom(-73.6, -73.5), lat: fc.constantFrom(45.6, 45.7) }
const anyEdit: fc.Arbitrary<Edit> = fc.oneof(
  fc.record({ kind: fc.constant('close' as const), segId: id }),
  fc.record({ kind: fc.constant('delete' as const), segId: id }),
  fc.record({ kind: fc.constant('direction' as const), segId: id, direction: fc.constantFrom('both' as const, 'forward' as const) }),
  fc.record({ kind: fc.constant('lanes' as const), segId: id, lanes: fc.integer({ min: 1, max: 3 }) }),
  fc.record({ kind: fc.constant('turnLanes' as const), segId: id, forward: fc.boolean(), left: id, through: id, right: id }),
  fc.record({ kind: fc.constant('speed' as const), segId: id, speedKmh: fc.constantFrom(30, 50) }),
  fc.record({ kind: fc.constant('bike' as const), segId: id, bike: fc.constantFrom('none' as const, 'lane' as const) }),
  fc.record({ kind: fc.constant('rename' as const), segId: id, name: fc.constantFrom('A', 'B') }),
  fc.record({ kind: fc.constant('reshape' as const), segId: id, via: fc.constant<LngLat[]>([]) }),
  fc.record({ kind: fc.constant('node' as const), ref: id, ...lonLat, onSeg: fc.option(id) }),
  fc.record({ kind: fc.constant('add' as const), segId: id, from: id, to: id, via: fc.constant<LngLat[]>([]), roadClass: fc.constant('residential' as const), lanes: fc.constant(1), speedKmh: fc.constant(40) }),
  fc.record({ kind: fc.constant('moveNode' as const), node: id, ...lonLat }),
  fc.record({ kind: fc.constant('deleteNode' as const), node: id }),
  fc.record({ kind: fc.constant('removeBuilding' as const), buildingId: id }),
  fc.record({ kind: fc.constant('signal' as const), node: id, cycleS: fc.constantFrom(60, 90), mainGreenShare: fc.constant(0.6) }),
  fc.record({ kind: fc.constant('rightOnRed' as const), node: id, allowed: fc.boolean() }),
  fc.record({ kind: fc.constant('removeSignal' as const), node: id }),
  fc.record({ kind: fc.constant('stops' as const), node: id, segIds: fc.array(id, { maxLength: 2 }) }),
  fc.record({ kind: fc.constant('turn' as const), node: id, fromSeg: id, toSeg: id, allowed: fc.boolean() }),
)
// A cut keeps some edits made before it: see `withEdit`. These lists hold none.
const uncut = anyEdit.map((e): Edit => (e.kind === 'node' ? { ...e, onSeg: null } : e))
const editList = fc.array(uncut, { maxLength: 8 })

// The store reads only the id and the edits of a unit.
const sector = (id: string, edits: Edit[]) => ({ id, edits }) as Sector
const group = (id: string, edits: Edit[]) => ({ id, edits }) as SectorGroup
const IDS = ['a', 'b', 'groupe:a+b', 'groupe:b+c'] as const
const project = fc.tuple(editList, editList, editList, editList).map(([a, b, g, h]) => ({
  sectors: [sector(IDS[0], a), sector(IDS[1], b)],
  groups: [group(IDS[2], g), group(IDS[3], h)],
}))
const activeId = fc.constantFrom<string>(...IDS)
const units = () => [...state().sectors, ...state().groups]
const editsOf = (id: string) => units().find((u) => u.id === id)!.edits

describe('addEdit', () => {
  it('donne le même état qu’un lot d’une modification sur l’unité active', async () => {
    await fc.assert(
      fc.property(project, fc.option(activeId), uncut, (p, active, edit) => {
        useStore.setState({ ...p, activeId: active })
        state().addEdit(edit)
        const single = { sectors: state().sectors, groups: state().groups }
        useStore.setState(p)
        state().addEdits(state().activeId, [edit])
        expect({ sectors: state().sectors, groups: state().groups }).toEqual(single)
        if (active === null) expect(single).toEqual(p)
      }),
      { numRuns: 500 },
    )
  })

  it('met la modification en fin de liste, retire celles de même cible et garde l’ordre des autres', async () => {
    await fc.assert(
      fc.property(project, activeId, uncut, (p, active, edit) => {
        useStore.setState({ ...p, activeId: active })
        const before = editsOf(active)
        state().addEdit(edit)
        const after = editsOf(active)
        expect(after.at(-1)).toBe(edit)
        const kept = edit.kind === 'add' || edit.kind === 'node' ? before : before.filter((e) => !sameTarget(e, edit))
        expect(after.slice(0, -1)).toEqual(kept)
      }),
      { numRuns: 500 },
    )
  })

  it('ne change que l’unité visée', async () => {
    await fc.assert(
      fc.property(project, activeId, uncut, (p, active, edit) => {
        useStore.setState({ ...p, activeId: active })
        const before = units()
        state().addEdit(edit)
        expect(units().map((u) => u.id)).toEqual([...IDS])
        for (const [i, unit] of units().entries()) if (unit.id !== active) expect(unit).toBe(before[i])
      }),
    )
  })
})

const hasTarget = (e: Edit) => e.kind !== 'add' && e.kind !== 'node'
const targets = (batch: Edit[], e: Edit) => batch.some((b) => sameTarget(e, b))

describe('addEdits', () => {
  it('donne le même état qu’addEdit appelé pour chaque modification du lot', async () => {
    await fc.assert(
      fc.property(project, activeId, editList, (p, active, batch) => {
        useStore.setState({ ...p, activeId: active })
        for (const edit of batch) state().addEdit(edit)
        const oneByOne = { sectors: state().sectors, groups: state().groups }
        useStore.setState(p)
        state().addEdits(active, batch)
        expect({ sectors: state().sectors, groups: state().groups }).toEqual(oneByOne)
      }),
      { numRuns: 500 },
    )
  })

  it('ne garde d’une cible du lot que sa dernière modification', async () => {
    await fc.assert(
      fc.property(project, activeId, editList, (p, id, batch) => {
        useStore.setState(p)
        state().addEdits(id, batch)
        for (const edit of batch.filter(hasTarget)) {
          const last = batch.findLast((b) => sameTarget(edit, b))
          expect(editsOf(id).filter((e) => sameTarget(edit, e))).toEqual([last])
        }
      }),
      { numRuns: 500 },
    )
  })

  it('garde l’ordre : les anciennes d’abord, puis le lot à la place de chaque dernière occurrence, avec toutes les add et node', async () => {
    await fc.assert(
      fc.property(project, activeId, editList, (p, id, batch) => {
        useStore.setState(p)
        const before = editsOf(id)
        state().addEdits(id, batch)
        // `add` and `node` have no target, so `targets` never drops them.
        const kept = before.filter((e) => !targets(batch, e))
        const added = batch.filter((e, i) => !targets(batch.slice(i + 1), e))
        expect(editsOf(id)).toEqual([...kept, ...added])
        const untargeted = (list: Edit[]) => list.filter((e) => !hasTarget(e))
        expect(untargeted(editsOf(id))).toEqual([...untargeted(before), ...untargeted(batch)])
      }),
      { numRuns: 500 },
    )
  })

  it('est idempotent pour un lot sans add ni node', async () => {
    await fc.assert(
      fc.property(project, activeId, editList.map((l) => l.filter(hasTarget)), (p, id, batch) => {
        useStore.setState(p)
        state().addEdits(id, batch)
        const once = editsOf(id)
        state().addEdits(id, batch)
        expect(editsOf(id)).toEqual(once)
      }),
      { numRuns: 500 },
    )
  })

  it('ne change que l’unité visée, même inactive, et un lot vide ne change rien', async () => {
    await fc.assert(
      fc.property(project, fc.option(activeId), activeId, editList, (p, active, id, batch) => {
        useStore.setState({ ...p, activeId: active })
        const before = units()
        const list = editsOf(id)
        state().addEdits(id, [])
        expect(editsOf(id)).toEqual(list)
        state().addEdits(id, batch)
        expect(units().map((u) => u.id)).toEqual([...IDS])
        for (const [i, unit] of units().entries()) if (unit.id !== id) expect(unit).toBe(before[i])
        // Edits the batch does not target stay, duplicates included.
        expect(editsOf(id).filter((e) => !targets(batch, e) && list.includes(e))).toEqual(list.filter((e) => !targets(batch, e)))
      }),
      { numRuns: 500 },
    )
  })
})

describe('withEdit', () => {
  const street = (id: number, from: number, to: number, coords: LngLat[]) => ({ id, from, to, coords, name: 'Rue', roadClass: 'residential', lanesForward: 1, lanesBackward: 1, speedKmh: 50, bike: 'none' })
  const at: LngLat[] = [[-73.6, 45.5], [-73.59, 45.5], [-73.58, 45.501]]
  const network = {
    nodes: at.map(([lon, lat]) => ({ lon, lat, gateway: false })),
    segments: [street(0, 0, 1, [at[0], at[1]]), street(1, 1, 2, [at[1], at[2]])],
    signals: [], stops: [], turnBans: [], buildings: [],
  } as unknown as Network

  /** The list the store holds once the edits are made one by one. */
  const added = (...edits: Edit[]) => {
    useStore.setState({ sectors: [{ ...sector('a', []), network }], groups: [], activeId: 'a', selection: null })
    for (const edit of edits) state().addEdit(edit)
    return editsOf('a')
  }

  it('garde sur l’autre moitié la vitesse donnée à la rue avant sa coupe', () => {
    const edits = added(
      { kind: 'speed', segId: 0, speedKmh: 30 },
      { kind: 'node', ref: 1_000_000, lon: -73.595, lat: 45.5, onSeg: 0 },
      { kind: 'speed', segId: 0, speedKmh: 40 },
    )
    expect(applyEdits(network, edits).segments.map((s) => s.speedKmh)).toEqual([40, 50, 30])
  })

  it('laisse la coupe sur le tracé où elle a été faite quand une moitié change de forme', () => {
    const cut: Edit[] = [
      { kind: 'reshape', segId: 0, via: [[-73.595, 45.502]] },
      { kind: 'node', ref: 1_000_000, lon: -73.595, lat: 45.502, onSeg: 0 },
    ]
    const edits = added(...cut, { kind: 'reshape', segId: 0, via: [] })
    expect(applyEdits(network, edits).nodes.at(-1)).toEqual(applyEdits(network, cut).nodes.at(-1))
  })

  it('donne le réseau de la liste complète, quel que soit l’ordre des coupes et des réglages', async () => {
    const seg = fc.constantFrom(0, 1, 1_000_001, 1_000_003)
    const point = { lon: fc.double({ min: -73.6, max: -73.58, noNaN: true }), lat: fc.double({ min: 45.499, max: 45.502, noNaN: true }) }
    const step: fc.Arbitrary<Edit> = fc.oneof(
      fc.record({ kind: fc.constant('speed' as const), segId: seg, speedKmh: fc.constantFrom(20, 30, 40) }),
      fc.record({ kind: fc.constant('lanes' as const), segId: seg, lanes: fc.constantFrom(1, 2, 3) }),
      fc.record({ kind: fc.constant('rename' as const), segId: seg, name: fc.constantFrom('A', 'B') }),
      fc.record({ kind: fc.constant('moveNode' as const), node: fc.constantFrom(0, 1, 2, 1_000_000), ...point }),
      fc.record({ kind: fc.constant('node' as const), ref: fc.constant(0), ...point, onSeg: seg }),
    )
    await fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        let cuts = 0
        const all = steps.map((e): Edit => (e.kind === 'node' ? { ...e, ref: 1_000_000 + 2 * cuts++ } : e))
        expect(applyEdits(network, all.reduce(withEdit, [] as Edit[])).segments).toEqual(applyEdits(network, all).segments)
      }),
      { numRuns: 1000 },
    )
  })
})

describe('sameTarget', () => {
  it('est réflexive, symétrique et transitive hors add et node', async () => {
    await fc.assert(
      fc.property(fc.array(anyEdit.filter(hasTarget), { minLength: 3, maxLength: 12 }), (list) => {
        for (const a of list) {
          expect(sameTarget(a, { ...a })).toBe(true)
          for (const b of list) {
            expect(sameTarget(a, b)).toBe(sameTarget(b, a))
            if (!sameTarget(a, b)) continue
            for (const c of list) if (sameTarget(b, c)) expect(sameTarget(a, c)).toBe(true)
          }
        }
      }),
      { numRuns: 500 },
    )
  })
})
