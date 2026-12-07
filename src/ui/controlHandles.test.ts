import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyEdits, buildGraph } from '../engine/graph'
import { buildNetwork, type OverpassResponse } from '../engine/osm'
import type { Edit } from '../engine/types'
import { approachSign, stopControlKind } from './stopControl'
import { controlHandles, stopOnApproach } from './controlHandles'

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

  it('propriété : clicks one after the other stop exactly the approaches clicked, and the engine agrees', () => {
    const { base, ids, node } = setup()
    fc.assert(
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
