import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyEdits, buildGraph, nextRef, type ScenarioNetwork } from '../engine/graph'
import { buildNetwork, type OverpassResponse } from '../engine/osm'
import { ROAD_CLASSES } from '../engine/roadClasses'
import type { Edit, RoadClass, StopControl } from '../engine/types'
import { approachSign, stopControlKind, stopsEdit } from './stopControl'
import { approachesOf, approachPoint, controlHandles, type ControlHandle, NODE_REACH_PX, nodeUnder, shownSignals, stopOnApproach } from './controlHandles'

const LAT = 45.5
const LON = -73.6
const D = 0.001
const pt = (dx: number, dy: number) => ({ lon: LON + dx * D, lat: LAT + dy * D })
const bbox: [number, number, number, number] = [LON - 3 * D, LAT - 3 * D, LON + 3 * D, LAT + 3 * D]

/** The four-way crossing of `stopControl.test.ts`: four residential streets drawn toward the centre, each with an optional sign 11 m before it. */
const arms = [
  { name: 'N', end: pt(0, 2), sign: pt(0, 0.1) },
  { name: 'E', end: pt(2, 0), sign: pt(0.1, 0) },
  { name: 'S', end: pt(0, -2), sign: pt(0, -0.1) },
  { name: 'W', end: pt(-2, 0), sign: pt(-0.1, 0) },
]
type Sign = 'stop' | 'give_way' | 'traffic_signals' | undefined
function crossing(signs: Sign[] = [], centre?: Sign): OverpassResponse {
  const elements: unknown[] = []
  arms.forEach((a, i) => {
    elements.push({ type: 'way', id: 10 + i, nodes: [50 + i, 60 + i, 99], geometry: [a.end, a.sign, pt(0, 0)], tags: { highway: 'residential', name: a.name } })
    if (signs[i]) elements.push({ type: 'node', id: 60 + i, ...a.sign, tags: { highway: signs[i]! } })
  })
  if (centre) elements.push({ type: 'node', id: 99, ...pt(0, 0), tags: { highway: centre } })
  return { elements } as OverpassResponse
}

function setup(signs: Sign[] = [], centre?: Sign) {
  const base = buildNetwork(crossing(signs, centre), bbox)
  const net = applyEdits(base, [])
  const ids = arms.map((a) => net.segments.find((sg) => sg.name === a.name)!.id)
  const node = net.segments[ids[0]].to
  return { base, net, ids, node }
}

describe('control tool handles', () => {
  it('stop tool: one handle per approach, fewer once an approach has a stop, none with a signal', () => {
    const { base, net, ids, node } = setup()
    const handles = controlHandles(net, 'addStop')
    expect(handles).toHaveLength(4)
    expect(new Set(handles.map((h) => h.segId))).toEqual(new Set(ids))
    expect(handles.every((h) => h.node === node)).toBe(true)

    const stopped = applyEdits(base, [stopOnApproach(net, node, ids[0])])
    expect(controlHandles(stopped, 'addStop')).toHaveLength(3)

    const signalled = applyEdits(base, [{ kind: 'signal', node: net.nodeRefs[node], cycleS: 90, mainGreenShare: 0.5 }])
    expect(controlHandles(signalled, 'addStop')).toHaveLength(0)
  })

  it('signal tool: one handle at the centre of the crossing, none once it has a signal', () => {
    const { base, net, node } = setup()
    const handles = controlHandles(net, 'addSignal')
    expect(handles).toEqual([{ node, segId: null, at: [net.nodes[node].lon, net.nodes[node].lat] }])
    const signalled = applyEdits(base, [{ kind: 'signal', node: net.nodeRefs[node], cycleS: 90, mainGreenShare: 0.5 }])
    expect(controlHandles(signalled, 'addSignal')).toHaveLength(0)
  })

  it('a click on a handle stops that approach only and keeps the yield of another', () => {
    const { base, net, ids, node } = setup([undefined, 'give_way'])
    expect(approachSign(net.stops[0], ids[1])).toBe('yield')
    const after = applyEdits(base, [stopOnApproach(net, node, ids[2])])
    const st = after.stops.find((s) => s.node === node)
    expect(ids.map((id) => approachSign(st, id))).toEqual(['none', 'yield', 'stop', 'none'])
  })

  it('propriété : clicks one after the other stop exactly the approaches clicked, and the engine agrees', async () => {
    const { base, ids, node } = setup()
    await fc.assert(
      fc.property(fc.array(fc.constantFrom(...ids), { maxLength: 6 }), (clicks) => {
        const edits: Edit[] = []
        for (const id of clicks) edits.push(stopOnApproach(applyEdits(base, edits), node, id))
        const net = applyEdits(base, edits)
        const st = net.stops.find((s) => s.node === node)
        const clicked = new Set(clicks)
        for (const id of ids) expect(approachSign(st, id)).toBe(clicked.has(id) ? 'stop' : 'none')
        // A handle is left on every approach not yet stopped.
        expect(controlHandles(net, 'addStop').map((h) => h.segId).sort()).toEqual(ids.filter((id) => !clicked.has(id)).sort())
        const g = buildGraph(net, 'car')
        for (const id of ids) {
          const l = [...Array(g.nLinks).keys()].find((k) => g.slot[k] >> 1 === id && g.to[k] === node)!
          expect(g.stop[l] > 0).toBe(clicked.has(id))
        }
        expect(stopControlKind(st, ids) === 'allStop').toBe(clicked.size === ids.length)
      }),
      { numRuns: 100 },
    )
  })
})

describe('choix du nœud sous un clic', () => {
  // The cell and unit of `osmEdge.test.ts`: one unit is 0.001 degree.
  const cell: [number, number, number, number] = [-73.6, 45.7, -73.59, 45.71]
  const at = (x: number, y: number) => ({ lon: cell[0] + x * D, lat: cell[1] + y * D })
  const way = (id: number, nodes: number[], points: { x: number; y: number }[]) => ({ type: 'way' as const, id, nodes, geometry: points.map((p) => at(p.x, p.y)), tags: { highway: 'residential' } })
  /** About one pixel per metre. */
  const project = ([lon, lat]: [number, number]) => ({ x: (lon - cell[0]) * 78_000, y: (lat - cell[1]) * 111_000 })
  const ended = (net: ScenarioNetwork, node: number) => net.segments.some((s) => s.status !== 'deleted' && (s.from === node || s.to === node))
  const clickOn = (net: ScenarioNetwork, node: number) => nodeUnder(net, project, project([net.nodes[node].lon, net.nodes[node].lat]))

  // Streets from outside that reach the cell only at their last node, on its edge: they leave nodes with no segment.
  const orphans: Record<string, [number, number][]> = {
    A: [[0, -3.5527136788005013e-12], [0, 0]],
    B: [[5, -1], [5, 0]],
  }
  it.each(Object.entries(orphans))('ignores the nodes without a segment of input %s', (_, points) => {
    const dropped = way(1, points.map((_, i) => i + 1), points.map(([x, y]) => ({ x, y })))
    const net = applyEdits(buildNetwork({ elements: [dropped, way(2, [20, 21], [{ x: 6, y: 6 }, { x: 7, y: 7 }])] }, cell), [])
    const orphaned = net.nodes.map((_, i) => i).filter((i) => !ended(net, i))
    expect(orphaned.length).toBeGreaterThan(0)
    for (const i of orphaned) expect(clickOn(net, i)).toBe(-1)
  })

  it('propriété : a click selects the nearest node of a street not deleted, and no other signal is drawn', async () => {
    // Points a few picodegrees from the south-west corner, under 0.5 m apart, or far. The same position and copy is the
    // same OSM node, so streets share nodes and repeat points.
    const coord = fc.constantFrom(-1, -7.105427357601003e-12, -3.5527136788005013e-12, 0, 0.002, 0.004, 5, 5.002, 6)
    const point = fc.record({ x: coord, y: coord, copy: fc.constantFrom(0, 1) })
    const ways = fc.array(fc.array(point, { minLength: 2, maxLength: 5 }), { minLength: 1, maxLength: 4 })
    const pick = fc.nat({ max: 20 })
    const deletions = fc.array(fc.record({ kind: fc.constantFrom('delete' as const, 'deleteNode' as const, 'close' as const), index: pick }), { maxLength: 4 })
    const offset = fc.record({ x: fc.double({ min: -15, max: 15, noNaN: true }), y: fc.double({ min: -15, max: 15, noNaN: true }) })
    await fc.assert(
      fc.property(ways, deletions, fc.array(pick, { maxLength: 3 }), offset, (drawn, removed, signalled, off) => {
        const ids = new Map<string, number>()
        const idOf = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
        const base = buildNetwork({ elements: drawn.map((points, i) => way(i + 1, points.map((p) => idOf(`${p.x},${p.y},${p.copy}`)), points)) }, cell)
        const edits: Edit[] = signalled.filter((i) => i < base.nodes.length).map((node) => ({ kind: 'signal', node, cycleS: 60, mainGreenShare: 0.5 }))
        for (const { kind, index } of removed) {
          if (kind === 'deleteNode') {
            if (index < base.nodes.length) edits.push({ kind, node: index })
          } else if (index < base.segments.length) edits.push({ kind, segId: index })
        }
        const net = applyEdits(base, edits)
        for (const sp of shownSignals(net)) expect(ended(net, sp.node)).toBe(true)
        expect(shownSignals(net)).toEqual(net.signals.filter((sp) => ended(net, sp.node)))
        net.nodes.forEach((node, i) => {
          const p = project([node.lon, node.lat])
          for (const click of [p, { x: p.x + off.x, y: p.y + off.y }]) {
            const distance = (k: number) => {
              const q = project([net.nodes[k].lon, net.nodes[k].lat])
              return Math.hypot(q.x - click.x, q.y - click.y)
            }
            const reachable = net.nodes.map((_, k) => k).filter((k) => ended(net, k) && distance(k) < NODE_REACH_PX)
            const found = nodeUnder(net, project, click)
            if (reachable.length === 0) expect(found, `node ${i}`).toBe(-1)
            else {
              expect(reachable).toContain(found)
              expect(distance(found)).toBe(Math.min(...reachable.map(distance)))
            }
          }
        })
      }),
      { numRuns: 1000 },
    )
  })
})

describe('index des segments par nœud', () => {
  type Seg = ScenarioNetwork['segments'][number]

  /** The scan before the index, one pass over every segment for each node: the reference. */
  const scanCars = (net: ScenarioNetwork, node: number) => net.segments.filter((sg) => sg.status === 'open' && ROAD_CLASSES[sg.roadClass].cars && (sg.from === node || sg.to === node))
  const scanArriving = (net: ScenarioNetwork, node: number) => scanCars(net, node).filter((sg) => (sg.to === node ? sg.lanesForward : sg.lanesBackward) > 0)
  function scanHandles(net: ScenarioNetwork, tool: 'addStop' | 'addSignal') {
    const signalNodes = new Set(net.signals.map((sp) => sp.node))
    return net.nodes.flatMap((n, node): ControlHandle[] => {
      if (signalNodes.has(node) || scanCars(net, node).length < 3) return []
      if (tool === 'addSignal') return [{ node, segId: null, at: [n.lon, n.lat] }]
      const st = net.stops.find((s) => s.node === node)
      return scanArriving(net, node)
        .filter((sg) => approachSign(st, sg.id) !== 'stop')
        .map((sg) => ({ node, segId: sg.id, at: approachPoint(net, node, sg, 12, 6) }))
    })
  }
  function scanStopOnApproach(net: ScenarioNetwork, node: number, segId: number) {
    const st = net.stops.find((s) => s.node === node)
    const ids = [...new Set([...scanArriving(net, node).map((sg) => sg.id), ...(st?.segIds ?? [])])]
    return stopsEdit(net.nodeRefs[node], ids.map((id) => ({ id, ref: net.segments[id].ref })), (id) => (id === segId ? 'stop' : approachSign(st, id)))
  }

  // Few nodes and many segments: streets share nodes, loop on one, and often meet 3 or more.
  const NODES = 5
  const node = fc.nat({ max: NODES - 1 })
  const segment = fc.record({
    from: node,
    to: node,
    status: fc.constantFrom('open' as const, 'open' as const, 'open' as const, 'closed' as const, 'deleted' as const),
    roadClass: fc.constantFrom<RoadClass>('residential', 'primary', 'motorway', 'cycleway'),
    lanesForward: fc.nat({ max: 2 }),
    lanesBackward: fc.nat({ max: 2 }),
  })
  const network = fc.array(segment, { maxLength: 14 }).chain((segments) => {
    const segId = fc.nat({ max: Math.max(0, segments.length - 1) })
    const segIds = fc.uniqueArray(segId, { maxLength: segments.length && 4 })
    // Two entries may name one node: only the first applies.
    const stop = fc.record({ node, segIds, yield: fc.boolean(), yieldSegIds: segIds })
    return fc.record({ stops: fc.array(stop, { maxLength: 6 }), signalled: fc.array(node, { maxLength: 2 }) }).map(
      ({ stops, signalled }) =>
        ({
          nodes: Array.from({ length: NODES }, (_, i) => ({ lon: LON + i * D, lat: LAT + (i % 2) * D })),
          nodeRefs: Array.from({ length: NODES }, (_, i) => 100 + i),
          segments: segments.map((sg, id) => ({
            ...sg,
            id,
            ref: 200 + id,
            coords: [
              [LON + sg.from * D, LAT],
              [LON + id * D, LAT + D],
              [LON + sg.to * D, LAT - D],
            ],
          })),
          stops: stops as StopControl[],
          signals: signalled.map((n) => ({ node: n })),
        }) as unknown as ScenarioNetwork,
    )
  })

  it('propriété : same handles and same edit as the scan of every segment for each node', async () => {
    await fc.assert(
      fc.property(network, (net) => {
        for (const tool of ['addStop', 'addSignal'] as const) expect(controlHandles(net, tool)).toEqual(scanHandles(net, tool))
        for (let n = 0; n < NODES; n++) for (const sg of net.segments) expect(stopOnApproach(net, n, sg.id)).toEqual(scanStopOnApproach(net, n, sg.id))
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : approachesOf returns only segments of the list it receives, in their order', async () => {
    // Any list: unsorted, with repeats, with segments that do not touch the node.
    const picked = network.chain((net) => fc.tuple(fc.constant(net), net.segments.length ? fc.array(fc.constantFrom(...net.segments), { maxLength: 8 }) : fc.constant<Seg[]>([]), node))
    await fc.assert(
      fc.property(picked, ([, list, n]) => {
        const result = approachesOf(list, n)
        let from = 0
        for (const sg of result) {
          const at = list.indexOf(sg, from)
          expect(at).toBeGreaterThanOrEqual(0)
          from = at + 1
        }
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : 3 open car segments make an intersection, a loop counts once, and only approaches without a stop get a handle', async () => {
    await fc.assert(
      fc.property(network, (net) => {
        const signals = controlHandles(net, 'addSignal')
        const stops = controlHandles(net, 'addStop')
        net.nodes.forEach((_, n) => {
          const cars = (sg: Seg) => sg.status === 'open' && ROAD_CLASSES[sg.roadClass].cars
          // Each segment is counted once, whatever its lanes, even with both ends on the node.
          const touching = net.segments.filter((sg) => cars(sg) && [sg.from, sg.to].includes(n))
          const intersection = touching.length >= 3 && !net.signals.some((sp) => sp.node === n)
          expect(signals.filter((h) => h.node === n)).toHaveLength(intersection ? 1 : 0)
          const first = net.stops.find((s) => s.node === n)
          // A loop ends at its node going forward: its backward lanes make no approach.
          const approaches = touching.filter((sg) => (sg.to === n ? sg.lanesForward > 0 : sg.lanesBackward > 0) && approachSign(first, sg.id) !== 'stop')
          expect(stops.filter((h) => h.node === n).map((h) => h.segId)).toEqual(intersection ? approaches.map((sg) => sg.id) : [])
        })
        expect(signals.map((h) => h.node)).toEqual(signals.map((h) => h.node).sort((a, b) => a - b))
        expect(stops.map((h) => h.node)).toEqual(stops.map((h) => h.node).sort((a, b) => a - b))
      }),
      { numRuns: 1000 },
    )
  })
})

describe('numéros des segments', () => {
  it('propriété : after any edits, a segment sits at the index of its id, signed segments included', async () => {
    const { base, net, ids, node } = setup(['stop', 'give_way'])
    const step = fc.record({ kind: fc.constantFrom('node' as const, 'add' as const, 'close' as const, 'delete' as const, 'stops' as const), pick: fc.nat(), other: fc.nat() })
    await fc.assert(
      fc.property(fc.array(step, { maxLength: 8 }), (steps) => {
        const edits: Edit[] = [stopOnApproach(net, node, ids[2])]
        for (const { kind, pick, other } of steps) {
          const now = applyEdits(base, edits)
          const sg = now.segments[pick % now.segments.length]
          const ref = nextRef(edits)
          const at = (k: number) => now.nodeRefs[k % now.nodes.length]
          if (kind === 'node') edits.push({ kind, ref, onSeg: sg.ref, lon: (sg.coords[0][0] + sg.coords[1][0]) / 2, lat: (sg.coords[0][1] + sg.coords[1][1]) / 2 })
          else if (kind === 'add') edits.push({ kind, segId: ref, from: at(pick), to: at(other), via: [], roadClass: 'residential', lanes: 1, speedKmh: 30 })
          else if (kind === 'stops') edits.push({ kind, node: at(other), segIds: [sg.ref] })
          else edits.push({ kind, segId: sg.ref })
        }
        const after = applyEdits(base, edits)
        after.segments.forEach((sg, i) => expect(sg.id).toBe(i))
        // A signed segment that is no longer an approach (closed, deleted) is still read by its index.
        for (const st of after.stops) for (const id of st.segIds) expect(after.segments[id].id).toBe(id)
      }),
      { numRuns: 300 },
    )
  })
})
