import type { ScenarioNetwork } from '../engine/graph'
import { ROAD_CLASSES } from '../engine/roadClasses'
import type { Edit } from '../engine/types'
import { approachSign, stopsEdit } from './stopControl'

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

/** Open segments that carry cars and touch the node. */
function carSegments(net: ScenarioNetwork, node: number): Seg[] {
  return net.segments.filter((sg) => sg.status === 'open' && ROAD_CLASSES[sg.roadClass].cars && (sg.from === node || sg.to === node))
}

/** Segments that bring cars into the node: at least one lane toward it. */
export function arrivingSegments(net: ScenarioNetwork, node: number): Seg[] {
  return carSegments(net, node).filter((sg) => (sg.to === node ? sg.lanesForward : sg.lanesBackward) > 0)
}

/**
 * The handles shown while a control tool is on, at intersections of 3 car segments or more without a signal.
 * Stop tool: one per arriving approach without a stop, where its sign would be drawn. Signal tool: one per intersection.
 */
export function controlHandles(net: ScenarioNetwork, tool: 'addStop' | 'addSignal'): ControlHandle[] {
  const signalNodes = new Set(net.signals.map((sp) => sp.node))
  const handles: ControlHandle[] = []
  net.nodes.forEach((n, node) => {
    if (signalNodes.has(node) || carSegments(net, node).length < 3) return
    if (tool === 'addSignal') {
      handles.push({ node, segId: null, at: [n.lon, n.lat] })
      return
    }
    const st = net.stops.find((s) => s.node === node)
    for (const sg of arrivingSegments(net, node)) {
      if (approachSign(st, sg.id) === 'stop') continue
      handles.push({ node, segId: sg.id, at: approachPoint(net, node, sg, 12, 6) })
    }
  })
  return handles
}

/** The edit for a click on an approach handle: a stop on that approach, every other approach keeping its sign. */
export function stopOnApproach(net: ScenarioNetwork, node: number, segId: number): Extract<Edit, { kind: 'stops' }> {
  const st = net.stops.find((s) => s.node === node)
  const ids = [...new Set([...arrivingSegments(net, node).map((sg) => sg.id), ...(st?.segIds ?? [])])]
  const approaches = ids.map((id) => ({ id, ref: net.segments[id].ref }))
  return stopsEdit(net.nodeRefs[node], approaches, (id) => (id === segId ? 'stop' : approachSign(st, id)))
}
