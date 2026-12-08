import { isApproach } from '../engine/approach'
import type { ScenarioNetwork } from '../engine/graph'
import { ROAD_CLASSES } from '../engine/roadClasses'
import type { Edit } from '../engine/types'
import { approachSign, stopsEdit, type ApproachSign } from './stopControl'

type Seg = ScenarioNetwork['segments'][number]

/** Where to click with the stop or signal tool: one approach of an intersection (`segId`), or the intersection itself (`segId` null). */
export interface ControlHandle {
  node: number
  segId: number | null
  at: [number, number]
}

/**
 * A point `back` metres before the node along the segment, `side` metres to the driver's right: where an approach's sign is drawn.
 */
export function approachPoint(net: ScenarioNetwork, node: number, sg: Seg, back: number, side: number): [number, number] {
  const n = net.nodes[node]
  const c = sg.to === node ? sg.coords[sg.coords.length - 2] : sg.coords[1]
  const kx = 111_320 * Math.cos((n.lat * Math.PI) / 180)
  const ux = (c[0] - n.lon) * kx
  const uy = (c[1] - n.lat) * 111_320
  const len = Math.hypot(ux, uy) || 1
  const along = Math.min(back, len * 0.45)
  // The driver travels against u; their right-hand side is u turned 90° counter-clockwise.
  const rx = -uy / len
  const ry = ux / len
  return [n.lon + ((ux / len) * along + rx * side) / kx, n.lat + ((uy / len) * along + ry * side) / 111_320]
}

/** Nodes ending a street the scenario has not deleted: the only ones a click on the map may select. */
function liveNodes(net: ScenarioNetwork): Set<number> {
  return new Set(net.segments.flatMap((sg) => (sg.status === 'deleted' ? [] : [sg.from, sg.to])))
}

/** Pixels around a node within which a click lands on it. */
export const NODE_REACH_PX = 10

/** The live node closest to the click, less than `NODE_REACH_PX` away, or -1. */
export function nodeUnder(net: ScenarioNetwork, project: (at: [number, number]) => { x: number; y: number }, px: { x: number; y: number }): number {
  const live = liveNodes(net)
  let best = -1
  let bestPx = NODE_REACH_PX
  net.nodes.forEach((n, i) => {
    if (!live.has(i)) return
    const p = project([n.lon, n.lat])
    const d = Math.hypot(p.x - px.x, p.y - px.y)
    if (d < bestPx) {
      bestPx = d
      best = i
    }
  })
  return best
}

/** Signals the map draws, so that can be clicked: those of live nodes. */
export function shownSignals(net: ScenarioNetwork): ScenarioNetwork['signals'] {
  const live = liveNodes(net)
  return net.signals.filter((sp) => live.has(sp.node))
}

/** Open segments that carry cars, by node they touch, each list in the order of `net.segments`. A loop is listed once. */
export function carSegmentsByNode(net: ScenarioNetwork): Map<number, Seg[]> {
  const byNode = new Map<number, Seg[]>()
  const add = (node: number, sg: Seg) => {
    const list = byNode.get(node)
    if (list) list.push(sg)
    else byNode.set(node, [sg])
  }
  for (const sg of net.segments) {
    if (sg.status !== 'open' || !ROAD_CLASSES[sg.roadClass].cars) continue
    add(sg.from, sg)
    if (sg.to !== sg.from) add(sg.to, sg)
  }
  return byNode
}

/** Of the segments touching the node, those that bring cars into it: at least one lane toward it. */
export function approachesOf(segments: Seg[], node: number): Seg[] {
  return segments.filter((sg) => isApproach(sg, node))
}

/**
 * The handles shown while a control tool is on, at intersections of 3 car segments or more without a signal.
 * Stop tool: one per arriving approach without a stop, where its sign would be drawn. Signal tool: one per intersection.
 */
export function controlHandles(net: ScenarioNetwork, tool: 'addStop' | 'addSignal'): ControlHandle[] {
  const signalNodes = new Set(net.signals.map((sp) => sp.node))
  const byNode = carSegmentsByNode(net)
  const handles: ControlHandle[] = []
  net.nodes.forEach((n, node) => {
    const segments = byNode.get(node) ?? []
    if (signalNodes.has(node) || segments.length < 3) return
    if (tool === 'addSignal') {
      handles.push({ node, segId: null, at: [n.lon, n.lat] })
      return
    }
    const st = net.stops.find((s) => s.node === node)
    for (const sg of approachesOf(segments, node)) {
      if (approachSign(st, sg.id) === 'stop') continue
      handles.push({ node, segId: sg.id, at: approachPoint(net, node, sg, 12, 6) })
    }
  })
  return handles
}

/** The edit that changes the sign of one approach and keeps the sign of every other one. */
export function signOnApproach(net: ScenarioNetwork, node: number, segId: number, sign: ApproachSign): Extract<Edit, { kind: 'stops' }> {
  const st = net.stops.find((s) => s.node === node)
  const ids = [...new Set([...approachesOf(carSegmentsByNode(net).get(node) ?? [], node).map((sg) => sg.id), ...(st?.segIds ?? [])])]
  const approaches = ids.map((id) => ({ id, ref: net.segments[id].ref }))
  return stopsEdit(net.nodeRefs[node], approaches, (id) => (id === segId ? sign : approachSign(st, id)))
}

/** The edit for a click on an approach handle. */
export function stopOnApproach(net: ScenarioNetwork, node: number, segId: number): Extract<Edit, { kind: 'stops' }> {
  return signOnApproach(net, node, segId, 'stop')
}
