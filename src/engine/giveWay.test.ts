import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { controlDelay } from './assign'
import { applyEdits, buildGraph, type ScenarioNetwork } from './graph'
import { DEFAULT_DEMAND } from './demand'
import { holdsAtStop, sampleTrips, simulate } from './simulate'
import { buildNetwork, streetsQuery, type OverpassResponse } from './osm'
import { approachSign, stopsEdit, type ApproachSign } from '../ui/stopControl'
import type { Edit, Network, StopControl } from './types'

const LAT = 45.5
const LON = -73.6
const D = 0.001
const pt = (dx: number, dy: number) => ({ lon: LON + dx * D, lat: LAT + dy * D })

/** A T junction: a primary street running west to east, and a side street joining it from the south, with a yield sign on the side street. */
function tJunction(extra: OverpassResponse['elements'] = []): OverpassResponse {
  return {
    elements: [
      { type: 'way', id: 1, nodes: [11, 12, 13], geometry: [pt(-2, 0), pt(0, 0), pt(2, 0)], tags: { highway: 'primary', name: 'Principale' } },
      { type: 'way', id: 2, nodes: [14, 20, 12], geometry: [pt(0, -2), pt(0, -0.1), pt(0, 0)], tags: { highway: 'residential', name: 'Secondaire' } },
      { type: 'node', id: 20, ...pt(0, -0.1), tags: { highway: 'give_way' } },
      ...extra,
    ],
  } as OverpassResponse
}
const bbox: [number, number, number, number] = [LON - 3 * D, LAT - 3 * D, LON + 3 * D, LAT + 3 * D]

describe('give_way import', () => {
  it('asks Overpass for give_way nodes', () => {
    expect(streetsQuery(bbox)).toContain('give_way')
  })

  it('puts a yield on the approach it sits on, and delays it less than a stop', () => {
    const net = buildNetwork(tJunction(), bbox)
    expect(net.stops).toHaveLength(1)
    const [control] = net.stops
    expect(control.yield).toBe(true)
    const side = net.segments.find((s) => s.name === 'Secondaire')!
    expect(control.segIds).toEqual([side.id])

    const yieldGraph = buildGraph(applyEdits(net, []), 'car')
    const stopGraph = buildGraph(applyEdits(net, [{ kind: 'stops', node: control.node, segIds: [side.id] }]), 'car')
    const arriving = (g: typeof yieldGraph) => [...Array(g.nLinks).keys()].find((l) => g.to[l] === control.node && g.slot[l] >> 1 === side.id)!
    const yl = arriving(yieldGraph)
    const sl = arriving(stopGraph)
    expect(yieldGraph.stop[yl]).toBe(3)
    expect(stopGraph.stop[sl]).toBe(1)
    const flow = (g: typeof yieldGraph) => new Float64Array(g.nLinks).fill(100)
    const dy = controlDelay(yieldGraph, yl, flow(yieldGraph))
    const ds = controlDelay(stopGraph, sl, flow(stopGraph))
    expect(dy).toBeGreaterThan(0)
    expect(dy).toBeLessThan(ds)
  })

  it('lets a stop sign at the same intersection win, and an edit clear the yield', () => {
    const withStop = buildNetwork(tJunction([{ type: 'node', id: 21, ...pt(-0.1, 0), tags: { highway: 'stop' } }]), bbox)
    expect(withStop.stops.every((s) => !s.yield)).toBe(true)

    const net = buildNetwork(tJunction(), bbox)
    const edited = applyEdits(net, [{ kind: 'stops', node: net.stops[0].node, segIds: net.stops[0].segIds }])
    expect(edited.stops[0].yield).toBeUndefined()
  })
})

describe('roundabout import', () => {
  /** A small ring of four nodes with a street joining at the west and another at the east. */
  function roundabout(): OverpassResponse {
    const ring = [pt(-0.2, 0), pt(0, 0.2), pt(0.2, 0), pt(0, -0.2), pt(-0.2, 0)]
    return {
      elements: [
        { type: 'way', id: 1, nodes: [31, 32, 33, 34, 31], geometry: ring, tags: { highway: 'residential', junction: 'roundabout' } },
        { type: 'way', id: 2, nodes: [40, 31], geometry: [pt(-2, 0), pt(-0.2, 0)], tags: { highway: 'residential', name: 'Ouest' } },
        { type: 'way', id: 3, nodes: [33, 41], geometry: [pt(0.2, 0), pt(2, 0)], tags: { highway: 'residential', name: 'Est' } },
      ],
    } as OverpassResponse
  }

  it('makes each entry yield to the ring, and lets the fiche edit it', () => {
    const net = buildNetwork(roundabout(), bbox)
    expect(net.stops).toHaveLength(2)
    expect(net.stops.every((s) => s.yield)).toBe(true)
    const ring = new Set(net.segments.filter((s) => s.wayId === 1).map((s) => s.id))
    for (const s of net.stops) expect(s.segIds.every((id) => !ring.has(id))).toBe(true)

    const g = buildGraph(applyEdits(net, []), 'car')
    const west = net.segments.find((s) => s.name === 'Ouest')!
    const l = [...Array(g.nLinks).keys()].find((i) => g.slot[i] >> 1 === west.id && g.stop[i] === 3)!
    expect(l).toBeDefined()
    expect(g.majorStart[l + 1] - g.majorStart[l]).toBeGreaterThan(0)

    const cleared = applyEdits(net, [{ kind: 'stops', node: net.stops[0].node, segIds: [] }])
    expect(cleared.stops.some((s) => s.node === net.stops[0].node)).toBe(false)
  })
})

describe('roundabout exits and mixed signs', () => {
  const ringGeometry = [pt(-0.2, 0), pt(0, 0.2), pt(0.2, 0), pt(0, -0.2), pt(-0.2, 0)]
  const ring = { type: 'way', id: 1, nodes: [31, 32, 33, 34, 31], geometry: ringGeometry, tags: { highway: 'residential', junction: 'roundabout' } }
  /** A two-way street at the east node: a ring with a single junction collapses into a loop the importer drops. */
  const east = { type: 'way', id: 90, nodes: [33, 190], geometry: [pt(0.2, 0), pt(2, 0)], tags: { highway: 'residential', name: 'Est' } }
  type Oneway = 'yes' | '-1' | 'no' | undefined
  /** A street joining the ring at its west node, drawn from the outside in (`inward`) or from the ring out. */
  function spoke(id: number, oneway: Oneway, inward: boolean, name: string) {
    const outside = pt(-2, 0)
    const atRing = pt(-0.2, 0)
    return {
      type: 'way',
      id,
      nodes: inward ? [100 + id, 31] : [31, 100 + id],
      geometry: inward ? [outside, atRing] : [atRing, outside],
      tags: { highway: 'residential', name, ...(oneway ? { oneway } : {}) },
    }
  }
  /** Whether cars on the street can reach the ring: drawn inward, forward travel arrives; drawn outward, backward travel does. */
  const reachesRing = (oneway: Oneway, inward: boolean) => oneway === 'no' || oneway === undefined || (oneway === 'yes') === inward

  it('gives no yield to a one-way street that leaves the ring', () => {
    const exit = spoke(2, 'yes', false, 'Sortie')
    const net = buildNetwork({ elements: [ring, east, exit] } as OverpassResponse, bbox)
    const sortie = net.segments.find((s) => s.name === 'Sortie')!
    expect(net.stops.flatMap((s) => s.segIds)).not.toContain(sortie.id)
    const g = buildGraph(applyEdits(net, []), 'car')
    expect([...Array(g.nLinks).keys()].filter((l) => g.slot[l] >> 1 === sortie.id && g.stop[l] === 3)).toEqual([])
  })

  it('keeps a one-way street that enters the ring, and a two-way one', () => {
    const net = buildNetwork({ elements: [ring, east, spoke(2, 'yes', true, 'Entree'), spoke(3, undefined, true, 'Double')] } as OverpassResponse, bbox)
    const ids = net.stops.flatMap((s) => s.segIds)
    expect(ids).toContain(net.segments.find((s) => s.name === 'Entree')!.id)
    expect(ids).toContain(net.segments.find((s) => s.name === 'Double')!.id)
  })

  it('yields exactly on the streets whose traffic can reach the ring, whatever their direction and drawing order', async () => {
    const oneways = fc.constantFrom<Oneway>('yes', '-1', 'no', undefined)
    await fc.assert(
      fc.property(fc.array(fc.record({ oneway: oneways, inward: fc.boolean() }), { minLength: 1, maxLength: 3 }), (spokes) => {
        // Spokes share the west node: lay them out at distinct angles so they stay separate segments.
        const ways = spokes.map((sp, i) => {
          const way = spoke(2 + i, sp.oneway, sp.inward, `S${i}`)
          const far = pt(-2, (i - 1) * 0.8)
          way.geometry = sp.inward ? [far, pt(-0.2, 0)] : [pt(-0.2, 0), far]
          return way
        })
        const net = buildNetwork({ elements: [ring, east, ...ways] } as OverpassResponse, bbox)
        const idOf = (name: string) => net.segments.find((s) => s.name === name)!.id
        const expected = new Set([idOf('Est'), ...spokes.flatMap((sp, i) => (reachesRing(sp.oneway, sp.inward) ? [idOf(`S${i}`)] : []))])
        const got = new Set(net.stops.flatMap((s) => s.segIds))
        expect(got).toEqual(expected)
        // Invariant: a yield link only ever arrives at its node from a segment that carries traffic toward it.
        const g = buildGraph(applyEdits(net, []), 'car')
        for (let l = 0; l < g.nLinks; l++) {
          if (g.stop[l] !== 3) continue
          const sg = net.segments[g.slot[l] >> 1]
          const lanes = g.slot[l] & 1 ? sg.lanesBackward : sg.lanesForward
          expect(lanes).toBeGreaterThan(0)
        }
      }),
      { numRuns: 40 },
    )
  })

  /** A four-way crossing, each street drawn toward the centre with an optional stop or give_way sign 11 m before it. */
  const arms = [
    { name: 'N', end: pt(0, 2), sign: pt(0, 0.1) },
    { name: 'E', end: pt(2, 0), sign: pt(0.1, 0) },
    { name: 'S', end: pt(0, -2), sign: pt(0, -0.1) },
    { name: 'W', end: pt(-2, 0), sign: pt(-0.1, 0) },
  ]
  type Sign = 'stop' | 'give_way' | undefined
  function crossing(signs: Sign[]): OverpassResponse {
    const elements: unknown[] = []
    arms.forEach((a, i) => {
      elements.push({ type: 'way', id: 10 + i, nodes: [50 + i, 60 + i, 99], geometry: [a.end, a.sign, pt(0, 0)], tags: { highway: 'residential', name: a.name } })
      if (signs[i]) elements.push({ type: 'node', id: 60 + i, ...a.sign, tags: { highway: signs[i]! } })
    })
    return { elements } as OverpassResponse
  }

  it('keeps the sign read on each approach when a stop and a yield meet at one intersection', async () => {
    const sign = fc.constantFrom<Sign>('stop', 'give_way', undefined)
    await fc.assert(
      fc.property(fc.tuple(sign, sign, sign, sign), (signs) => {
        const net = buildNetwork(crossing(signs), bbox)
        if (signs.every((x) => !x)) {
          expect(net.stops).toEqual([])
          return
        }
        const g = buildGraph(applyEdits(net, []), 'car')
        const anyYield = signs.includes('give_way')
        const every = signs.every((x) => x)
        arms.forEach((a, i) => {
          const seg = net.segments.find((s) => s.name === a.name)!
          const l = [...Array(g.nLinks).keys()].find((k) => g.slot[k] >> 1 === seg.id && g.to[k] === seg.to)!
          const expected = signs[i] === 'give_way' ? [3] : signs[i] === 'stop' ? (every && !anyYield ? [2] : [1]) : [0]
          expect(expected).toContain(g.stop[l])
        })
      }),
      { numRuns: 60 },
    )
  })

  it('clears the per-approach yields on a stops edit without yieldSegIds, as in files saved before', () => {
    const net = buildNetwork(crossing(['stop', 'give_way', undefined, undefined]), bbox)
    expect(net.stops).toHaveLength(1)
    expect(net.stops[0].yield).toBeUndefined()
    expect(net.stops[0].yieldSegIds).toHaveLength(1)
    const edited = applyEdits(net, [{ kind: 'stops', node: net.stops[0].node, segIds: net.stops[0].segIds }])
    expect(edited.stops[0].yieldSegIds).toBeUndefined()
  })

  it('changes only the approaches a stops edit with yieldSegIds names', () => {
    const net = buildNetwork(crossing(['stop', 'give_way', undefined, undefined]), bbox)
    const [st] = net.stops
    const [n, e, s] = ['N', 'E', 'S'].map((name) => net.segments.find((sg) => sg.name === name)!.id)
    // The fiche turns the south approach into a stop: the east yield stays.
    const edited = applyEdits(net, [{ kind: 'stops', node: st.node, segIds: [n, e, s], yieldSegIds: [e] }])
    expect(edited.stops[0].segIds.sort()).toEqual([n, e, s].sort())
    expect(edited.stops[0].yieldSegIds).toEqual([e])
    expect(edited.stops[0].yield).toBeUndefined()
  })

  const anySign = fc.constantFrom<Sign>('stop', 'give_way', undefined)
  const mixedSigns = fc.tuple(anySign, anySign, anySign, anySign).filter((signs) => signs.includes('stop') && signs.includes('give_way'))

  it('propriété : changing one approach in the fiche keeps the sign of every other approach', async () => {
    await fc.assert(
      fc.property(mixedSigns, fc.integer({ min: 0, max: 3 }), fc.constantFrom<ApproachSign>('stop', 'yield', 'none'), (signs, arm, sign) => {
        const net = applyEdits(buildNetwork(crossing(signs), bbox), [])
        const [st] = net.stops
        const approaches = arms.map((a) => net.segments.find((sg) => sg.name === a.name)!)
        const before = approaches.map((sg) => approachSign(st, sg.id))
        const target = approaches[arm].id
        const edit = stopsEdit(net.nodeRefs[st.node], approaches, (id) => (id === target ? sign : approachSign(st, id)))
        const after = applyEdits(net, [edit]).stops.find((x) => x.node === st.node)
        approaches.forEach((sg, i) => expect(approachSign(after, sg.id)).toBe(i === arm ? sign : before[i]))
      }),
      { numRuns: 100 },
    )
  })

  it('propriété : yieldSegIds stays a subset of segIds after any stops edits', async () => {
    const ref = fc.integer({ min: -3, max: 12 })
    const stopsEditArb = fc.record({ segIds: fc.array(ref, { maxLength: 6 }), yieldSegIds: fc.option(fc.array(ref, { maxLength: 6 }), { nil: undefined }), yield: fc.option(fc.boolean(), { nil: undefined }) })
    await fc.assert(
      fc.property(fc.tuple(anySign, anySign, anySign, anySign), fc.array(stopsEditArb, { maxLength: 3 }), (signs, edits) => {
        const net = buildNetwork(crossing(signs), bbox)
        const centre = net.nodes.findIndex((nd) => Math.abs(nd.lon - LON) < 1e-9 && Math.abs(nd.lat - LAT) < 1e-9)
        expect(centre).not.toBe(-1)
        const edited = applyEdits(net, edits.map((e) => ({ kind: 'stops' as const, node: centre, ...e })))
        for (const st of edited.stops) {
          for (const id of st.yieldSegIds ?? []) expect(st.segIds).toContain(id)
          if (st.yield) expect(st.yieldSegIds).toBeUndefined()
        }
      }),
      { numRuns: 100 },
    )
  })
})

describe('signs on one-way streets leaving an intersection', () => {
  type Oneway = 'yes' | '-1' | 'no' | undefined
  type Sign = 'stop' | 'all' | 'give_way' | undefined
  interface Arm {
    oneway: Oneway
    inward: boolean
    sign: Sign
  }
  const ends = [pt(0, 2), pt(2, 0), pt(0, -2), pt(-2, 0)]
  const signAt = [pt(0, 0.1), pt(0.1, 0), pt(0, -0.1), pt(-0.1, 0)]
  /** Each arm is drawn toward the centre (`inward`) or from it, with its sign 5 % of its length from the centre. */
  function junction(arms: Arm[]): OverpassResponse {
    const elements: unknown[] = []
    arms.forEach((a, i) => {
      const nodes = [50 + i, 60 + i, 99]
      const geometry = [ends[i], signAt[i], pt(0, 0)]
      elements.push({
        type: 'way',
        id: 10 + i,
        nodes: a.inward ? nodes : [...nodes].reverse(),
        geometry: a.inward ? geometry : [...geometry].reverse(),
        tags: { highway: 'residential', name: `A${i}`, ...(a.oneway ? { oneway: a.oneway } : {}) },
      })
      if (a.sign) elements.push({ type: 'node', id: 60 + i, ...signAt[i], tags: a.sign === 'all' ? { highway: 'stop', stop: 'all' } : { highway: a.sign } })
    })
    return { elements } as OverpassResponse
  }
  const reaches = (a: Arm) => a.oneway === 'no' || a.oneway === undefined || (a.oneway === 'yes') === a.inward
  const arm = fc.record({
    oneway: fc.constantFrom<Oneway>('yes', '-1', 'no', undefined),
    inward: fc.boolean(),
    sign: fc.constantFrom<Sign>('stop', 'all', 'give_way', undefined),
  })

  it('reads no stop on a one-way street drawn toward the centre that carries cars away from it', () => {
    const two = { oneway: undefined, inward: true, sign: undefined }
    const net = buildNetwork(junction([{ oneway: '-1', inward: true, sign: 'stop' }, two, two, two]), bbox)
    expect(net.stops).toEqual([])
  })

  it('keeps only the approaches that arrive at the node, and the sign read on each', async () => {
    await fc.assert(
      fc.property(fc.array(arm, { minLength: 3, maxLength: 4 }), (arms) => {
        const net = buildNetwork(junction(arms), bbox)
        const seg = (i: number) => net.segments.find((s) => s.name === `A${i}`)!
        const anyAll = arms.some((a) => a.sign === 'all')
        const expected = new Set(arms.flatMap((a, i) => (reaches(a) && (anyAll || a.sign) ? [seg(i).id] : [])))
        expect(new Set(net.stops.flatMap((s) => s.segIds))).toEqual(expected)
        for (const c of net.stops) {
          // At least one approach, each touching the node and carrying cars toward it; the yields are among them.
          expect(c.segIds.length).toBeGreaterThan(0)
          expect(new Set(c.segIds).size).toBe(c.segIds.length)
          for (const id of c.segIds) {
            const sg = net.segments[id]
            expect(sg.from === c.node || sg.to === c.node).toBe(true)
            expect(sg.to === c.node ? sg.lanesForward : sg.lanesBackward).toBeGreaterThan(0)
          }
          for (const id of c.yieldSegIds ?? []) expect(c.segIds).toContain(id)
        }
        // A sign read on a real approach keeps its type.
        const yields = (id: number) => net.stops.some((c) => c.segIds.includes(id) && (c.yield || (c.yieldSegIds ?? []).includes(id)))
        arms.forEach((a, i) => {
          if (!reaches(a) || !a.sign) return
          if (a.sign === 'give_way' && !anyAll) expect(yields(seg(i).id)).toBe(true)
          if (a.sign !== 'give_way') expect(yields(seg(i).id)).toBe(false)
        })
      }),
      { numRuns: 200 },
    )
  })
})

describe('cutting a street that ends at a signed intersection', () => {
  /** Two four-way intersections joined by a bent street. Half of the side streets are drawn toward their intersection, half away from it. */
  function twoCrossings(): Network {
    const way = (id: number, nodes: number[], geometry: { lon: number; lat: number }[]) => ({ type: 'way', id, nodes, geometry, tags: { highway: 'residential' } })
    const elements = [way(1, [100, 102, 101], [pt(-1, 0), pt(0, 0.2), pt(1, 0)])]
    for (const [i, x] of [-1, 1].entries()) {
      const junction = 100 + i
      elements.push(
        way(10 + i, [200 + i, junction], [pt(2 * x, 0), pt(x, 0)]),
        way(20 + i, [junction, 300 + i], [pt(x, 0), pt(x, 1)]),
        way(30 + i, [400 + i, junction], [pt(x, -1), pt(x, 0)]),
      )
    }
    return buildNetwork({ elements } as OverpassResponse, bbox)
  }
  const base = twoCrossings()
  const touches = (sg: { from: number; to: number }, node: number) => sg.from === node || sg.to === node
  const junctions = base.nodes.map((_, n) => n).filter((n) => base.segments.filter((sg) => touches(sg, n)).length === 4)

  /** The signs of one intersection, in the shape the importer and the fiche both write, read from the network or added by a `stops` edit. */
  const signs = fc.record({ approaches: fc.array(fc.constantFrom<ApproachSign>('stop', 'yield', 'none'), { minLength: 4, maxLength: 4 }), edited: fc.boolean() })
  const setup = fc.tuple(signs, signs).map((both) => {
    const stops: StopControl[] = []
    const edits: Edit[] = []
    both.forEach(({ approaches, edited }, j) => {
      const node = junctions[j]
      const segs = base.segments.filter((sg) => touches(sg, node))
      const edit = stopsEdit(node, segs.map((sg) => ({ id: sg.id, ref: sg.id })), (id) => approaches[segs.findIndex((sg) => sg.id === id)])
      const { kind: _, ...control } = edit
      if (edited) edits.push(edit)
      else if (control.segIds.length) stops.push(control)
    })
    return { net: { ...base, stops }, edits }
  })

  /** A cut of any piece that exists at that point, earlier halves included, anywhere along it. */
  const cut = fc.record({ kind: fc.constant('cut' as const), piece: fc.nat(), at: fc.double({ min: 0, max: 1, noNaN: true }) })
  /** A `stops` edit on any node, cut nodes included, naming any pieces, whether or not they reach it. */
  const restop = fc.record({ kind: fc.constant('stops' as const), node: fc.nat(), pieces: fc.array(fc.nat(), { maxLength: 6 }), yields: fc.array(fc.nat(), { maxLength: 4 }), yield: fc.boolean() })
  const cuts = fc.array(cut, { minLength: 1, maxLength: 6 })

  function play(net: Network, first: Edit[], ops: ((typeof cut | typeof restop) extends fc.Arbitrary<infer Op> ? Op : never)[]): ScenarioNetwork {
    const edits = [...first]
    ops.forEach((op, i) => {
      const now = applyEdits(net, edits)
      const refOf = (n: number) => now.segments[n % now.segments.length].ref
      if (op.kind === 'stops') {
        const segIds = op.pieces.map(refOf)
        edits.push({ kind: 'stops', node: now.nodeRefs[op.node % now.nodes.length], segIds, yield: op.yield, yieldSegIds: op.yields.map(refOf) })
        return
      }
      const sg = now.segments[op.piece % now.segments.length]
      const k = Math.min(sg.coords.length - 2, Math.floor(op.at * (sg.coords.length - 1)))
      const t = op.at * (sg.coords.length - 1) - k
      const [a, b] = [sg.coords[k], sg.coords[k + 1]]
      edits.push({ kind: 'node', ref: 1000 + 2 * i, onSeg: sg.ref, lon: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t })
    })
    return applyEdits(net, edits)
  }

  /** `Graph.stop` of the link that arrives at `node` from the segment. */
  function graphStop(net: ScenarioNetwork) {
    const g = buildGraph(net, 'car')
    return (segId: number, node: number) => g.stop[[...Array(g.nLinks).keys()].find((l) => g.slot[l] >> 1 === segId && g.to[l] === node)!]
  }

  it('propriété : each approach keeps its sign, carried by the piece that reaches the intersection', async () => {
    expect(junctions).toHaveLength(2)
    await fc.assert(
      fc.property(setup, cuts, ({ net, edits }, ops) => {
        const before = applyEdits(net, edits)
        const after = play(net, edits, ops)
        const [stopBefore, stopAfter] = [graphStop(before), graphStop(after)]
        for (const node of junctions) {
          const was = before.stops.find((st) => st.node === node)
          const is = after.stops.find((st) => st.node === node)
          for (const sg of before.segments.filter((s) => touches(s, node))) {
            const pieces = after.segments.filter((s) => s.importedId === sg.id && touches(s, node))
            expect(pieces).toHaveLength(1)
            expect(approachSign(is, pieces[0].id)).toBe(approachSign(was, sg.id))
            expect(stopAfter(pieces[0].id, node)).toBe(stopBefore(sg.id, node))
          }
        }
      }),
      { numRuns: 200 },
    )
  })

  it('propriété : the control at the start of the cut street does not change', async () => {
    await fc.assert(
      fc.property(setup, cuts, ({ net, edits }, ops) => {
        const before = applyEdits(net, edits)
        const after = play(net, edits, ops)
        const seen = (n: ScenarioNetwork, node: number, segId: number) => approachSign(n.stops.find((st) => st.node === node), segId)
        // The first half keeps the id of the street, so the start of every street reads exactly as before.
        for (const sg of base.segments.filter((s) => junctions.includes(s.from))) {
          expect(after.segments[sg.id].from).toBe(sg.from)
          expect(seen(after, sg.from, sg.id)).toBe(seen(before, sg.from, sg.id))
        }
      }),
      { numRuns: 100 },
    )
  })

  it('propriété : a cut node gets no control', async () => {
    await fc.assert(
      fc.property(setup, cuts, ({ net, edits }, ops) => {
        for (const st of play(net, edits, ops).stops) expect(junctions).toContain(st.node)
      }),
      { numRuns: 100 },
    )
  })

  it('propriété : a yield on the whole intersection stays one', async () => {
    await fc.assert(
      fc.property(setup, cuts, ({ net, edits }, ops) => {
        const after = play(net, edits, ops)
        const stop = graphStop(after)
        for (const was of applyEdits(net, edits).stops.filter((st) => st.yield)) {
          const is = after.stops.find((st) => st.node === was.node)!
          expect(is.yield).toBe(true)
          expect(is.segIds).toHaveLength(was.segIds.length)
          for (const id of is.segIds) expect(stop(id, is.node)).toBe(3)
        }
      }),
      { numRuns: 100 },
    )
  })

  it('propriété : after any cuts and stops edits, yields are among the approaches and every approach touches its node', async () => {
    await fc.assert(
      fc.property(setup, fc.array(fc.oneof(cut, restop), { maxLength: 8 }), ({ net, edits }, ops) => {
        const after = play(net, edits, ops)
        for (const st of after.stops) {
          for (const id of st.yieldSegIds ?? []) expect(st.segIds).toContain(id)
          for (const id of st.segIds) expect(touches(after.segments[id], st.node)).toBe(true)
        }
      }),
      { numRuns: 200 },
    )
  })
})

describe('yield in the animation', () => {
  it('passes the yield type to the animation controls, and does not hold cars on it', () => {
    const net = buildNetwork(tJunction(), bbox)
    const params = { ...DEFAULT_DEMAND, zoneSizeM: 300 }
    const sim = simulate({ scenarioKey: 'yield', network: net, edits: [], params, sites: [], factors: null, calibrate: false })
    const { controls } = sampleTrips(sim, params, 8, 50)
    const side = net.segments.find((s) => s.name === 'Secondaire')!
    expect([controls.stop[side.id * 2], controls.stop[side.id * 2 + 1]]).toContain(3)
    expect(holdsAtStop(1)).toBe(true)
    expect(holdsAtStop(2)).toBe(true)
    expect(holdsAtStop(3)).toBe(false)
    expect(holdsAtStop(0)).toBe(false)
  })
})

describe('streets that loop back on themselves', () => {
  // Few OSM nodes, some outside the sector: ways repeat them, close on them and cross the edge there.
  const places = [pt(0, 0), pt(0.4, 0), pt(0, 0.4), pt(-0.4, 0), pt(0, -0.4), pt(0.4, 0.4), pt(4, 0), pt(0, 4)]
  const place = fc.nat({ max: places.length - 1 })
  const way = fc.record({ nodes: fc.array(place, { minLength: 2, maxLength: 7 }), oneway: fc.constantFrom('yes', '-1', 'no') })
  const sign = fc.record({ near: place, dx: fc.integer({ min: -2, max: 2 }), dy: fc.integer({ min: -2, max: 2 }), all: fc.boolean() })

  // A segment from a node to itself would be listed twice at that node at import, and once on the map.
  it('propriété : the import makes no segment from a node to itself, and each sign lists distinct approaches', async () => {
    await fc.assert(
      fc.property(fc.array(way, { minLength: 1, maxLength: 5 }), fc.array(sign, { maxLength: 5 }), (ways, signs) => {
        const elements = [
          ...ways.map((w, i) => ({ type: 'way', id: i + 1, nodes: w.nodes.map((n) => 100 + n), geometry: w.nodes.map((n) => places[n]), tags: { highway: 'residential', oneway: w.oneway } })),
          ...signs.map((s, i) => ({ type: 'node', id: 500 + i, lon: places[s.near].lon + s.dx * 0.05 * D, lat: places[s.near].lat + s.dy * 0.05 * D, tags: { highway: 'stop', ...(s.all ? { stop: 'all' } : {}) } })),
        ]
        const net = buildNetwork({ elements } as OverpassResponse, bbox)
        for (const sg of net.segments) expect(sg.from).not.toBe(sg.to)
        for (const c of net.stops) {
          expect(new Set(c.segIds).size).toBe(c.segIds.length)
          for (const id of c.segIds) {
            const sg = net.segments[id]
            expect([sg.from, sg.to]).toContain(c.node)
            expect(sg.to === c.node ? sg.lanesForward : sg.lanesBackward).toBeGreaterThan(0)
          }
        }
      }),
      { numRuns: 1000 },
    )
  })
})
