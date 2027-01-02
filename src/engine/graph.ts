import { DEFAULT_DEMAND } from './demand'
import { haversineM, polylineLengthM } from './geo'
import { saturationFlow } from './hcm'
import { MinHeap } from './minHeap'
import { onIslandOfMontreal, rightOnRedDefault } from './rules'
import { bikeStress, capacityVph, ROAD_CLASSES } from './roadClasses'
import { refitTurnLanes, turnLanesOf } from './turnLanes'
import { DEFAULT_CYCLE_S, DEFAULT_MAIN_GREEN, type DemandParams, type Edit, type HcmParams, type LngLat, type Mode, type Network, type RoadNode, type Segment, type SignalPlan, type TurnBan } from './types'

export type SegmentStatus = 'open' | 'closed' | 'deleted'

export interface ScenarioSegment extends Segment {
  status: SegmentStatus
  lengthM: number
  added: boolean
  /** `id` of the imported segment this piece comes from, kept through every cut. Absent on a road the scenario adds. */
  importedId?: number
  /** Name before the scenario changed it: a new name must not change the calculation. */
  formerName?: string
  /** Stable reference edits use to name this segment (see `Edit`). */
  ref: number
}

/** The network as a scenario sees it: edits applied, added roads included, removed buildings gone. */
export interface ScenarioNetwork extends Omit<Network, 'segments' | 'nodes'> {
  nodes: RoadNode[]
  segments: ScenarioSegment[]
  /** Stable reference of each node, for edits. */
  nodeRefs: number[]
}

/** References of nodes and segments a scenario creates start here, far above any imported index. */
export const CREATED_REF = 1_000_000

/** Fields of an edit that name a node or a segment, by one reference or a list of them. */
const REF_FIELDS = ['ref', 'segId', 'node', 'from', 'to', 'fromSeg', 'toSeg', 'onSeg', 'segIds', 'yieldSegIds']

/**
 * Next free reference for a new node or road, above every one the edits create or name: a cut undone alone leaves in the list
 * what was set on it, which must not land on the next element. Node references are even: a split hands `ref + 1` to the second half.
 */
export function nextRef(edits: Edit[]): number {
  const named = edits.flatMap((e) => REF_FIELDS.flatMap((field) => (e as unknown as Record<string, unknown>)[field]))
  const max = named.reduce<number>((top, ref) => (Number.isSafeInteger(ref) ? Math.max(top, ref as number) : top), CREATED_REF - 2)
  return max + 2 - (max % 2)
}

/** Catmull-Rom curve through the points, so a road drawn in a few clicks bends smoothly. */
export function smoothPath(path: LngLat[], steps = 6): LngLat[] {
  // A point given twice in a row would send the curve past it and back.
  const points = path.filter((p, i) => i === 0 || p[0] !== path[i - 1][0] || p[1] !== path[i - 1][1])
  if (points.length < 3) return points.length === 2 ? points : path
  const out: LngLat[] = [points[0]]
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[Math.min(points.length - 1, i + 2)]
    for (let k = 1; k <= steps; k++) {
      const t = k / steps
      const t2 = t * t
      const t3 = t2 * t
      const at = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
      out.push([at(p0[0], p1[0], p2[0], p3[0]), at(p0[1], p1[1], p2[1], p3[1])])
    }
  }
  return out
}

/** Index of the closest point of a polyline to `p`, as the vertex before it and the projected point. */
function nearestOnPolyline(coords: LngLat[], p: LngLat): { after: number; point: LngLat; distanceM: number } {
  let best = { after: 0, point: coords[0], distanceM: Infinity }
  const kx = Math.cos((p[1] * Math.PI) / 180)
  for (let k = 1; k < coords.length; k++) {
    const [ax, ay] = coords[k - 1]
    const [bx, by] = coords[k]
    const dx = (bx - ax) * kx
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    const t = len2 > 0 ? Math.max(0, Math.min(1, (((p[0] - ax) * kx) * dx + (p[1] - ay) * dy) / len2)) : 0
    const point: LngLat = [ax + (bx - ax) * t, ay + (by - ay) * t]
    const distanceM = haversineM(point, p)
    if (distanceM < best.distanceM) best = { after: k - 1, point, distanceM }
  }
  return best
}

export function applyEdits(network: Network, edits: Edit[]): ScenarioNetwork {
  const nodes: RoadNode[] = network.nodes.map((n) => ({ ...n }))
  const nodeRefs = nodes.map((_, i) => i)
  const createdNodes = new Map<number, number>()
  const nodeAt = (ref: number) => (Number.isInteger(ref) && ref >= 0 && ref < network.nodes.length ? ref : (createdNodes.get(ref) ?? -1))

  const segments: ScenarioSegment[] = network.segments.map((sg) => ({ ...sg, status: 'open', lengthM: 0, added: false, ref: sg.id, importedId: sg.id }))
  const createdSegs = new Map<number, number>()
  const segAt = (ref: number) => (Number.isInteger(ref) && ref >= 0 && ref < network.segments.length ? ref : (createdSegs.get(ref) ?? -1))

  const removedBuildings = new Set<number>()
  const signals = new Map<number, SignalPlan>(network.signals.map((sp) => [sp.node, { ...sp }]))
  const stops = new Map<number, Set<number>>((network.stops ?? []).map((st) => [st.node, new Set(st.segIds)]))
  const yieldNodes = new Set<number>((network.stops ?? []).filter((st) => st.yield).map((st) => st.node))
  const yieldApproaches = new Map<number, Set<number>>((network.stops ?? []).filter((st) => st.yieldSegIds?.length).map((st) => [st.node, new Set(st.yieldSegIds)]))
  const ror = new Map<number, boolean>((network.rightOnRed ?? []).map((r) => [r.node, r.allowed]))
  const bans = new Map<string, TurnBan>((network.turnBans ?? []).map((b) => [`${b.node}:${b.fromSeg}:${b.toSeg}`, b]))

  for (const edit of edits) {
    switch (edit.kind) {
      case 'node': {
        const index = nodes.length
        nodes.push({ lon: edit.lon, lat: edit.lat, gateway: false })
        nodeRefs.push(edit.ref)
        createdNodes.set(edit.ref, index)
        const s = edit.onSeg === null ? -1 : segAt(edit.onSeg)
        if (s === -1) break
        const sg = segments[s]
        const cut = nearestOnPolyline(sg.coords, [edit.lon, edit.lat])
        nodes[index].lon = cut.point[0]
        nodes[index].lat = cut.point[1]
        const second: ScenarioSegment = {
          ...sg,
          id: segments.length,
          ref: edit.ref + 1,
          from: index,
          coords: [cut.point, ...sg.coords.slice(cut.after + 1)],
          // Crossings have no recorded position: the first half keeps the whole count, so the delay is paid once.
          levelCrossings: undefined,
        }
        const farEnd = sg.to
        sg.to = index
        sg.coords = [...sg.coords.slice(0, cut.after + 1), cut.point]
        createdSegs.set(second.ref, second.id)
        segments.push(second)
        // Stops and turn rules at the far end now concern the second half.
        for (const approaches of [stops, yieldApproaches]) for (const set of approaches.values()) if (set.has(sg.id)) set.add(second.id)
        for (const [key, ban] of [...bans]) {
          if (ban.node !== farEnd || (ban.fromSeg !== sg.id && ban.toSeg !== sg.id)) continue
          bans.delete(key)
          const moved = { node: farEnd, fromSeg: ban.fromSeg === sg.id ? second.id : ban.fromSeg, toSeg: ban.toSeg === sg.id ? second.id : ban.toSeg }
          bans.set(`${moved.node}:${moved.fromSeg}:${moved.toSeg}`, moved)
        }
        break
      }
      case 'add': {
        const from = nodeAt(edit.from)
        const to = nodeAt(edit.to)
        if (from === -1 || to === -1 || from === to) break
        const id = segments.length
        const cycle = edit.roadClass === 'cycleway'
        segments.push({
          id,
          ref: edit.segId,
          from,
          to,
          coords: smoothPath([[nodes[from].lon, nodes[from].lat], ...(edit.via ?? []), [nodes[to].lon, nodes[to].lat]]),
          wayId: -1,
          name: 'Nouvelle rue',
          roadClass: edit.roadClass,
          ramp: false,
          lanesForward: cycle ? 0 : edit.lanes,
          lanesBackward: cycle ? 0 : edit.lanes,
          speedKmh: edit.speedKmh,
          bike: cycle ? 'path' : 'none',
          bikeContraflow: false,
          status: 'open',
          lengthM: 0,
          added: true,
        })
        createdSegs.set(edit.segId, id)
        break
      }
      case 'moveNode': {
        const n = nodeAt(edit.node)
        if (n === -1) break
        nodes[n] = { ...nodes[n], lon: edit.lon, lat: edit.lat }
        // Its streets follow at once: a later cut lands on the street as shown, not where it was.
        for (const sg of segments) {
          if (sg.from === n) sg.coords = [[edit.lon, edit.lat], ...sg.coords.slice(1)]
          if (sg.to === n) sg.coords = [...sg.coords.slice(0, -1), [edit.lon, edit.lat]]
        }
        break
      }
      case 'deleteNode': {
        const n = nodeAt(edit.node)
        for (const sg of segments) if (n !== -1 && (sg.from === n || sg.to === n)) sg.status = 'deleted'
        signals.delete(n)
        break
      }
      case 'removeBuilding':
        removedBuildings.add(edit.buildingId)
        break
      case 'signal': {
        const n = nodeAt(edit.node)
        if (n !== -1) signals.set(n, { node: n, cycleS: edit.cycleS, mainGreenShare: edit.mainGreenShare, leftPhaseShare: edit.leftPhaseShare ?? 0, source: signals.get(n)?.source ?? 'manual' })
        break
      }
      case 'rightOnRed': {
        const n = nodeAt(edit.node)
        if (n !== -1) ror.set(n, edit.allowed)
        break
      }
      case 'removeSignal':
        signals.delete(nodeAt(edit.node))
        break
      case 'stops': {
        const n = nodeAt(edit.node)
        if (n === -1) break
        stops.set(n, new Set(edit.segIds.map(segAt).filter((i) => i !== -1)))
        if (edit.yield) yieldNodes.add(n)
        else yieldNodes.delete(n)
        const yieldSegs = edit.yield ? [] : (edit.yieldSegIds ?? []).map(segAt).filter((i) => i !== -1)
        if (yieldSegs.length) yieldApproaches.set(n, new Set(yieldSegs))
        else yieldApproaches.delete(n)
        break
      }
      case 'turn': {
        const n = nodeAt(edit.node)
        const from = segAt(edit.fromSeg)
        const to = segAt(edit.toSeg)
        if (n === -1 || from === -1 || to === -1) break
        const key = `${n}:${from}:${to}`
        if (edit.allowed) bans.delete(key)
        else bans.set(key, { node: n, fromSeg: from, toSeg: to })
        break
      }
      default: {
        const sg = segments[segAt(edit.segId)]
        if (!sg) break
        switch (edit.kind) {
          case 'close':
            if (sg.status === 'open') sg.status = 'closed'
            break
          case 'delete':
            sg.status = 'deleted'
            break
          case 'direction': {
            // A project file may ask for a direction on a cycle path, which has no car lane to give.
            if (!ROAD_CLASSES[sg.roadClass].cars) break
            const lanes = Math.max(1, sg.lanesForward, sg.lanesBackward)
            const [was, wasBack] = [sg.lanesForward, sg.lanesBackward]
            sg.lanesForward = edit.direction === 'backward' ? 0 : lanes
            sg.lanesBackward = edit.direction === 'forward' ? 0 : lanes
            if (sg.lanesForward !== was) sg.turnLanesForward = refitTurnLanes(sg.turnLanesForward, sg.lanesForward)
            if (sg.lanesBackward !== wasBack) sg.turnLanesBackward = refitTurnLanes(sg.turnLanesBackward, sg.lanesBackward)
            break
          }
          case 'lanes':
            if (sg.lanesForward > 0 && sg.lanesForward !== edit.lanes) {
              sg.lanesForward = edit.lanes
              sg.turnLanesForward = refitTurnLanes(sg.turnLanesForward, edit.lanes)
            }
            if (sg.lanesBackward > 0 && sg.lanesBackward !== edit.lanes) {
              sg.lanesBackward = edit.lanes
              sg.turnLanesBackward = refitTurnLanes(sg.turnLanesBackward, edit.lanes)
            }
            break
          case 'turnLanes': {
            const lanes = edit.forward ? sg.lanesForward : sg.lanesBackward
            if (lanes <= 0) break
            const clamp = (n: number) => Math.max(0, Math.min(lanes, Math.round(n)))
            const next = { left: clamp(edit.left), through: clamp(edit.through), right: clamp(edit.right), source: 'edit' as const }
            if (edit.forward) sg.turnLanesForward = next
            else sg.turnLanesBackward = next
            break
          }
          case 'speed':
            sg.speedKmh = edit.speedKmh
            break
          case 'bike':
            sg.bike = edit.bike
            break
          case 'rename':
            sg.formerName ??= sg.name
            sg.name = edit.name
            break
          case 'reshape':
            sg.coords = smoothPath([sg.coords[0], ...edit.via, sg.coords[sg.coords.length - 1]])
            break
        }
      }
    }
  }

  for (const sg of segments) {
    const a = nodes[sg.from]
    const b = nodes[sg.to]
    sg.coords = [[a.lon, a.lat], ...sg.coords.slice(1, -1), [b.lon, b.lat]]
    sg.lengthM = Math.max(1, polylineLengthM(sg.coords))
  }
  return {
    ...network,
    nodes,
    nodeRefs,
    segments,
    signals: [...signals.values()],
    stops: [...stops]
      .filter(([node, ids]) => ids.size > 0 && !signals.has(node))
      .map(([node, ids]) => ({
        node,
        segIds: [...ids].filter((id) => segments[id].from === node || segments[id].to === node),
        ...(yieldNodes.has(node) ? { yield: true } : {}),
        ...(!yieldNodes.has(node) && yieldApproaches.has(node) ? { yieldSegIds: [...yieldApproaches.get(node)!].filter((id) => ids.has(id) && (segments[id].from === node || segments[id].to === node)) } : {}),
      })),
    turnBans: [...bans.values()],
    rightOnRed: [...ror].map(([node, allowed]) => ({ node, allowed })),
    buildings: network.buildings.filter((b) => !removedBuildings.has(b.id)),
  }
}

/** Directed graph for one mode in compressed sparse row form. */
export interface Graph {
  mode: Mode
  /** Saturation flow of one lane at a green light, passenger cars per hour: `HcmParams.baseSaturation`. A permitted left turn discharges at it. */
  baseSaturation: number
  nNodes: number
  nLinks: number
  from: Int32Array
  to: Int32Array
  /** Result slot of each link: segment id * 2, plus 1 when travelling against the segment. */
  slot: Int32Array
  lengthM: Float32Array
  freeTime: Float32Array
  capacity: Float32Array
  lanes: Float32Array
  /** Lanes that serve the left turn at the end of each car link: 1 unless the street has a marked or edited left-turn lane count. */
  leftLanes: Float32Array
  /** Signal cycle at the end of the link in seconds, 0 where there is no signal. */
  cycle: Float32Array
  /** Effective green over cycle for the link's approach, 1 where there is no signal. */
  green: Float32Array
  /** When the link's green starts, as a share of the cycle. */
  greenStart: Float32Array
  /** Control at the end of the link: 0 none or signal, 1 stop sign on a minor approach, 2 all-way stop, 3 yield sign on a minor approach. */
  stop: Uint8Array
  /** For each minor-stop link, the links of the main street it must yield to (CSR, indexed like outStart). */
  majorStart: Int32Array
  majors: Int32Array
  /** Heavy-truck access of each link: 0 allowed, 1 banned, 2 truck route. */
  truck: Uint8Array
  /** Turns cars may not make, as `inLink * nLinks + outLink`. */
  banned: Set<number>
  outStart: Int32Array
  outLinks: Int32Array
  /** Heading in degrees when entering and when leaving the link. */
  headIn: Float32Array
  headOut: Float32Array
  /** Share of the cycle given to protected left turns at the end of the link. */
  leftProtected: Float32Array
  /** 1 where a right turn on red is allowed at the end of the link. */
  rightOnRed: Uint8Array
  /** 1 where a car link with a signal or a stop ends in the agglomeration of Montréal: its movements are named on the street grid of the counts. */
  montrealGrid: Uint8Array
  /** Links arriving at the same signal from the opposite direction, which a permitted left turn yields to (CSR). */
  oppStart: Int32Array
  opposing: Int32Array
  /**
   * Movements: the turn from link `l` onto the k-th out-link of its end node has index `moveStart[l] + k`.
   * `outPos` is the position of a link among the out-links of its start node; `moveKind` is 0 straight, 1 left, 2 right.
   */
  moveStart: Int32Array
  outPos: Int32Array
  moveKind: Uint8Array
  /**
   * With `HcmParams.adjust`, the critical gap and follow-up time of each movement kind (indexed like `moveKind`) from a
   * minor stop approach, seconds. Empty otherwise: every movement of the approach then shares one gap.
   */
  stopGapS: Float64Array
  stopFollowUpS: Float64Array
}

/** Straight, left or right for a car that arrives heading `headIn` and leaves heading `headOut`. U-turns count as left. */
export function turnKindOf(headIn: number, headOut: number): 0 | 1 | 2 {
  const delta = ((headOut - headIn + 540) % 360) - 180
  if (Math.abs(delta) < 35) return 0
  return delta > 0 ? 2 : 1
}

function bearingDeg(a: LngLat, b: LngLat): number {
  const dx = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180)
  return ((Math.atan2(dx, b[1] - a[1]) * 180) / Math.PI + 360) % 360
}

/** Seconds of each cycle lost to amber and all-red, two phases. */
export const SIGNAL_LOST_S = 8
/** Saturation flow per lane at a green light: the default of `HcmParams.baseSaturation`. */
export const SATURATION_PER_LANE = 1800
/** Largest share of the cycle a protected left phase may take. */
export const MAX_LEFT_PHASE = 0.3

/** Longest street between two signals of one junction: the crossings of two dual carriageways are some 10 to 25 m apart. */
export const SIGNAL_GROUP_M = 30

/**
 * Streets inside one signalised junction: open car segments of at most `SIGNAL_GROUP_M` with a signal at both ends.
 * Where two dual carriageways cross, OSM puts a light on each crossing node; a car meets only the light of the node it enters by.
 */
export function signalInternalSegments(net: ScenarioNetwork): Set<number> {
  const signalled = new Set(net.signals.map((sp) => sp.node))
  const internal = new Set<number>()
  for (const sg of net.segments) {
    if (sg.status !== 'open' || !ROAD_CLASSES[sg.roadClass].cars || sg.from === sg.to || sg.lengthM > SIGNAL_GROUP_M) continue
    if (signalled.has(sg.from) && signalled.has(sg.to)) internal.add(sg.id)
  }
  return internal
}

/** For each node of a junction whose signals stand on several nodes, the smallest of those nodes: their lights share one timing. */
export function signalGroupLeaders(net: ScenarioNetwork): Map<number, number> {
  const parent = new Map<number, number>()
  // Iterative, so an imported network cannot set the depth of the call stack.
  const find = (n: number): number => {
    let root = n
    for (let p = parent.get(root); p !== undefined && p !== root; p = parent.get(root)) root = p
    while (n !== root) {
      const next = parent.get(n)!
      parent.set(n, root)
      n = next
    }
    return root
  }
  const members: number[] = []
  for (const id of signalInternalSegments(net)) {
    const { from, to } = net.segments[id]
    members.push(from, to)
    const a = find(from)
    const b = find(to)
    if (a !== b) parent.set(Math.max(a, b), Math.min(a, b))
  }
  return new Map(members.map((n) => [n, find(n)]))
}

/** Two approaches this far apart in direction (degrees) are on different axes. */
const AXIS_DEG = 45
/** Streets that cross at a smaller angle than `AXIS_DEG` are still two axes from this one on, with four approaches or more; else one street that bends, splits or joins. */
const SHARP_CROSSING_DEG = 30

/**
 * Whether an approach of a junction is on its main axis, the direction of the street of the highest class; between streets of
 * that class, the direction with the most lanes, then the first street. With fewer than three streets nothing crosses: all are
 * on it. Streets that cross at less than `AXIS_DEG` are told apart by their class,
 * or by the half of their angle when they have the same.
 */
function mainAxis(legs: { sg: ScenarioSegment; node: number }[]): (sg: ScenarioSegment, node: number) => boolean {
  if (legs.length < 3) return () => true
  const bearing = ({ coords: c, from }: ScenarioSegment, node: number) => (from === node ? bearingDeg(c[0], c[1]) : bearingDeg(c[c.length - 1], c[c.length - 2]))
  const apart = (a: number, b: number) => Math.min(Math.abs(a - b) % 180, 180 - (Math.abs(a - b) % 180))
  const rank = (sg: ScenarioSegment) => ROAD_CLASSES[sg.roadClass].rank
  const mainRank = Math.max(...legs.map(({ sg }) => rank(sg)))
  const top = legs.filter(({ sg }) => rank(sg) === mainRank).map(({ sg, node }) => ({ at: bearing(sg, node), lanes: sg.lanesForward + sg.lanesBackward }))
  const lanesAlong = (at: number) => top.reduce((sum, o) => sum + (apart(at, o.at) <= AXIS_DEG ? o.lanes : 0), 0)
  const axis = top.reduce((best, o) => (lanesAlong(o.at) > lanesAlong(best.at) ? o : best)).at
  const widest = Math.max(...legs.map(({ sg, node }) => apart(axis, bearing(sg, node))))
  if (widest <= AXIS_DEG && top.length < legs.length) return (sg) => rank(sg) === mainRank
  const limit = widest > AXIS_DEG || widest < SHARP_CROSSING_DEG || legs.length < 4 ? AXIS_DEG : widest / 2
  return (sg, node) => apart(axis, bearing(sg, node)) <= limit
}

/**
 * Per approach of a signalized intersection, keyed by the arriving segment: cycle, green ratio, and when its green starts
 * as a share of the cycle (main axis first, then the cross street). A street inside the junction is no approach, and the
 * nodes of one junction share its main axis.
 */
export function signalApproaches(net: ScenarioNetwork): Map<number, Map<number, { cycle: number; green: number; start: number; left: number }>> {
  const internal = signalInternalSegments(net)
  const leaders = signalGroupLeaders(net)
  const incident = new Map<number, ScenarioSegment[]>()
  for (const sg of net.segments) {
    if (sg.status !== 'open' || !ROAD_CLASSES[sg.roadClass].cars) continue
    for (const node of [sg.from, sg.to]) incident.set(node, [...(incident.get(node) ?? []), sg])
  }
  const junctionOf = (node: number) => leaders.get(node) ?? node
  const legs = new Map<number, { sg: ScenarioSegment; node: number }[]>()
  for (const { node } of net.signals) {
    const own = (incident.get(node) ?? []).filter((sg) => !internal.has(sg.id)).map((sg) => ({ sg, node }))
    legs.set(junctionOf(node), [...(legs.get(junctionOf(node)) ?? []), ...own])
  }
  const axes = new Map([...legs].map(([junction, list]) => [junction, mainAxis(list)]))
  const out = new Map<number, Map<number, { cycle: number; green: number; start: number; left: number }>>()
  for (const plan of net.signals) {
    const segs = incident.get(plan.node) ?? []
    if (segs.length < 2) continue
    const left = Math.min(MAX_LEFT_PHASE, Math.max(0, plan.leftPhaseShare ?? 0))
    const usable = usableGreen(plan)
    const byApproach = new Map<number, { cycle: number; green: number; start: number; left: number }>()
    for (const sg of segs) {
      if (internal.has(sg.id)) continue
      const main = axes.get(junctionOf(plan.node))!(sg, plan.node)
      const share = main ? plan.mainGreenShare : 1 - plan.mainGreenShare
      const start = main ? 0 : (usable * plan.mainGreenShare * plan.cycleS + SIGNAL_LOST_S / 2) / plan.cycleS
      byApproach.set(sg.id, { cycle: plan.cycleS, green: Math.max(0.05, usable * share), start, left })
    }
    out.set(plan.node, byApproach)
  }
  return out
}

/** Share of the cycle the two axes split between them: what the yellow, the all-red and the protected left turn leave. */
export const usableGreen = ({ cycleS, leftPhaseShare }: SignalPlan) =>
  Math.max(0.1, (cycleS - SIGNAL_LOST_S) / cycleS - Math.min(MAX_LEFT_PHASE, Math.max(0, leftPhaseShare ?? 0)))

export const defaultSignal = (node: number): SignalPlan => ({ node, cycleS: DEFAULT_CYCLE_S, mainGreenShare: DEFAULT_MAIN_GREEN })

interface Arc {
  from: number
  to: number
  slot: number
  lengthM: number
  cost: number
  capacity: number
  lanes: number
  leftLanes: number
  truck: number
  headIn: number
  headOut: number
  laneWidthM?: number
  /** Parking along the curb of this direction, which slows the lane next to it. */
  curbParking: boolean
}

/**
 * Fewest and most lanes the car graph counts for an open direction. A file or an OpenStreetMap tag can hold any finite
 * count: a tiny one rounds to a capacity of 0 in a Float32, a huge one goes past what it holds. The network keeps its
 * own value.
 */
const MIN_GRAPH_LANES = 0.001
const MAX_GRAPH_LANES = 1000

/** Lanes of one direction in the car graph: 0 means no link. */
const graphLanes = (lanes: number) => (lanes > 0 ? Math.min(Math.max(lanes, MIN_GRAPH_LANES), MAX_GRAPH_LANES) : 0)

/**
 * Lanes that carry the left turn of one direction. The Highway Code default lets every lane turn left, which says
 * nothing about a lane reserved for it, so a default counts one shared lane. A count read from OpenStreetMap or edited
 * counts as given, at least one.
 */
function leftLanesOf(sg: Parameters<typeof turnLanesOf>[0], forward: boolean): number {
  const turn = turnLanesOf(sg, forward)
  return turn.source === 'default' ? 1 : Math.max(1, turn.left)
}

/**
 * Whether cars park along the curb of one direction: the right side in the direction of travel, or either side on a
 * one-way street. A segment without parking data has none.
 */
function curbParking(sg: Segment, forward: boolean): boolean {
  const p = sg.parking
  if (!p) return false
  if (sg.lanesForward === 0 || sg.lanesBackward === 0) return p.left !== 'none' || p.right !== 'none'
  return (forward ? p.right : p.left) !== 'none'
}

const TRUCK_CODE = { allowed: 0, banned: 1, route: 2 } as const

/** What slows cars on a street beyond its posted speed: devices and level crossings. */
export type SlowingParams = Pick<DemandParams, 'calmingSpeedKmh' | 'levelCrossingDelayS'>

function carArcs(sg: ScenarioSegment, slowing?: SlowingParams): Arc[] {
  if (sg.status !== 'open' || !ROAD_CLASSES[sg.roadClass].cars) return []
  const speedKmh = slowing && sg.calming ? Math.min(sg.speedKmh, slowing.calmingSpeedKmh[sg.calming]) : sg.speedKmh
  // A project file may hold any value here. A safe integer times the bounded delay stays finite in `freeTime`.
  const crossings = Number.isSafeInteger(sg.levelCrossings) ? Math.max(0, sg.levelCrossings!) : 0
  const time = sg.lengthM / (speedKmh / 3.6) + (slowing ? crossings * slowing.levelCrossingDelayS : 0)
  const truck = TRUCK_CODE[sg.trucks ?? 'allowed']
  const arcs: Arc[] = []
  const c = sg.coords
  const n = c.length
  const forward = graphLanes(sg.lanesForward)
  const backward = graphLanes(sg.lanesBackward)
  if (forward > 0)
    arcs.push({ from: sg.from, to: sg.to, slot: sg.id * 2, lengthM: sg.lengthM, cost: time, capacity: capacityVph(sg.roadClass, forward, sg.ramp), lanes: forward, leftLanes: Math.min(leftLanesOf(sg, true), MAX_GRAPH_LANES), truck, headIn: bearingDeg(c[n - 2], c[n - 1]), headOut: bearingDeg(c[0], c[1]), laneWidthM: sg.laneWidthM, curbParking: curbParking(sg, true) })
  if (backward > 0)
    arcs.push({ from: sg.to, to: sg.from, slot: sg.id * 2 + 1, lengthM: sg.lengthM, cost: time, capacity: capacityVph(sg.roadClass, backward, sg.ramp), lanes: backward, leftLanes: Math.min(leftLanesOf(sg, false), MAX_GRAPH_LANES), truck, headIn: bearingDeg(c[1], c[0]), headOut: bearingDeg(c[n - 1], c[n - 2]), laneWidthM: sg.laneWidthM, curbParking: curbParking(sg, false) })
  return arcs
}

function bikeArcs(sg: ScenarioSegment, bikeSpeedKmh: number): Arc[] {
  if (sg.status !== 'open') return []
  const stress = bikeStress(sg.roadClass, sg.bike)
  if (!Number.isFinite(stress)) return []
  const cost = (sg.lengthM / (bikeSpeedKmh / 3.6)) * stress
  const twoWay = sg.roadClass === 'cycleway' || sg.bikeContraflow || sg.bike === 'track'
  const arcs: Arc[] = []
  if (twoWay || sg.lanesForward > 0) arcs.push({ from: sg.from, to: sg.to, slot: sg.id * 2, lengthM: sg.lengthM, cost, capacity: Infinity, lanes: 0, leftLanes: 0, truck: 0, headIn: 0, headOut: 0, curbParking: false })
  if (twoWay || sg.lanesBackward > 0) arcs.push({ from: sg.to, to: sg.from, slot: sg.id * 2 + 1, lengthM: sg.lengthM, cost, capacity: Infinity, lanes: 0, leftLanes: 0, truck: 0, headIn: 0, headOut: 0, curbParking: false })
  return arcs
}

export function buildGraph(net: ScenarioNetwork, mode: 'car' | 'bike', bikeSpeedKmh = 16, slowing?: SlowingParams, hcm: HcmParams = DEFAULT_DEMAND.hcm): Graph {
  const arcs = net.segments.flatMap((sg) => (mode === 'car' ? carArcs(sg, slowing) : bikeArcs(sg, bikeSpeedKmh)))
  const nNodes = net.nodes.length
  const nLinks = arcs.length
  const g: Graph = {
    mode,
    baseSaturation: hcm.baseSaturation,
    nNodes,
    nLinks,
    from: new Int32Array(nLinks),
    to: new Int32Array(nLinks),
    slot: new Int32Array(nLinks),
    lengthM: new Float32Array(nLinks),
    freeTime: new Float32Array(nLinks),
    capacity: new Float32Array(nLinks),
    lanes: new Float32Array(nLinks),
    leftLanes: new Float32Array(nLinks),
    truck: new Uint8Array(nLinks),
    cycle: new Float32Array(nLinks),
    green: new Float32Array(nLinks).fill(1),
    greenStart: new Float32Array(nLinks),
    stop: new Uint8Array(nLinks),
    majorStart: new Int32Array(nLinks + 1),
    majors: new Int32Array(0),
    banned: new Set<number>(),
    outStart: new Int32Array(nNodes + 1),
    outLinks: new Int32Array(nLinks),
    headIn: new Float32Array(nLinks),
    headOut: new Float32Array(nLinks),
    leftProtected: new Float32Array(nLinks),
    rightOnRed: new Uint8Array(nLinks),
    montrealGrid: new Uint8Array(nLinks),
    oppStart: new Int32Array(nLinks + 1),
    opposing: new Int32Array(0),
    moveStart: new Int32Array(nLinks + 1),
    outPos: new Int32Array(nLinks),
    moveKind: new Uint8Array(0),
    stopGapS: new Float64Array(0),
    stopFollowUpS: new Float64Array(0),
  }
  const rorRules = new Map((net.rightOnRed ?? []).map((r) => [r.node, r.allowed]))
  const approaches = mode === 'car' ? signalApproaches(net) : new Map()
  arcs.forEach((arc, i) => {
    const signal = approaches.get(arc.to)?.get(arc.slot >> 1)
    if (signal) {
      g.cycle[i] = signal.cycle
      g.green[i] = signal.green
      g.greenStart[i] = signal.start
      g.leftProtected[i] = signal.left
      const node = net.nodes[arc.to]
      g.rightOnRed[i] = (rorRules.get(arc.to) ?? rightOnRedDefault(node.lon, node.lat)) ? 1 : 0
      arc.capacity = Math.min(arc.capacity, saturationFlow(arc.lanes, arc.laneWidthM, arc.curbParking, hcm) * signal.green)
    }
    g.from[i] = arc.from
    g.to[i] = arc.to
    g.slot[i] = arc.slot
    g.headIn[i] = arc.headIn
    g.headOut[i] = arc.headOut
    g.lengthM[i] = arc.lengthM
    g.freeTime[i] = arc.cost
    g.capacity[i] = arc.capacity
    g.lanes[i] = arc.lanes
    g.leftLanes[i] = arc.leftLanes
    g.truck[i] = arc.truck
    g.outStart[arc.from + 1]++
  })
  for (let n = 0; n < nNodes; n++) g.outStart[n + 1] += g.outStart[n]
  const fill = g.outStart.slice(0, nNodes)
  for (let i = 0; i < nLinks; i++) {
    g.outPos[i] = fill[g.from[i]] - g.outStart[g.from[i]]
    g.outLinks[fill[g.from[i]]++] = i
  }
  if (mode === 'car') {
    applyStopsAndBans(net, g, hcm)
    // Only controlled approaches have named movements, and the boundary test is too slow to run on every link.
    for (let l = 0; l < nLinks; l++) if (g.cycle[l] > 0 || g.stop[l]) g.montrealGrid[l] = onIslandOfMontreal(net.nodes[g.to[l]].lon, net.nodes[g.to[l]].lat) ? 1 : 0
    applyMovements(g)
  }
  return g
}

/** Saturation flow at an all-way stop, shared by its approaches (vehicles per hour per lane): the default of `HcmParams.allWayStopFlow`. */
export const ALL_WAY_STOP_FLOW = 2200

/**
 * Marks stop-controlled links, lists the main-street links each minor approach yields to, and indexes banned turns.
 * With `hcm.adjust`, also gives each movement kind from a minor stop approach its own gap.
 */
function applyStopsAndBans(net: ScenarioNetwork, g: Graph, hcm: HcmParams) {
  const arriving = new Map<number, number[]>()
  for (let l = 0; l < g.nLinks; l++) arriving.set(g.to[l], [...(arriving.get(g.to[l]) ?? []), l])
  const majorLists: number[][] = Array.from({ length: g.nLinks }, () => [])
  for (const st of net.stops) {
    const links = arriving.get(st.node) ?? []
    const stopped = new Set(st.segIds)
    const segsArriving = new Set(links.map((l) => g.slot[l] >> 1))
    const yields = st.yield ? stopped : new Set(st.yieldSegIds ?? [])
    const allWay = yields.size === 0 && [...segsArriving].every((id) => stopped.has(id))
    for (const l of links) {
      if (!stopped.has(g.slot[l] >> 1)) continue
      if (yields.has(g.slot[l] >> 1)) {
        g.stop[l] = 3
        majorLists[l] = links.filter((m) => !stopped.has(g.slot[m] >> 1))
      } else if (allWay) {
        g.stop[l] = 2
        g.capacity[l] = Math.min(g.capacity[l], (hcm.allWayStopFlow / links.length) * Math.max(1, g.lanes[l]))
      } else {
        g.stop[l] = 1
        majorLists[l] = links.filter((m) => !stopped.has(g.slot[m] >> 1))
      }
    }
  }
  let total = 0
  for (let l = 0; l < g.nLinks; l++) {
    g.majorStart[l] = total
    total += majorLists[l].length
  }
  g.majorStart[g.nLinks] = total
  g.majors = Int32Array.from(majorLists.flat())
  if (hcm.adjust) {
    // Indexed like `moveKind`: 0 straight, 1 left, 2 right.
    const gaps = [hcm.stopGaps.through, hcm.stopGaps.left, hcm.stopGaps.right]
    g.stopGapS = Float64Array.from(gaps, (x) => x.criticalGapS)
    g.stopFollowUpS = Float64Array.from(gaps, (x) => x.followUpS)
  }

  const bySegment = new Map<number, number[]>()
  for (let l = 0; l < g.nLinks; l++) bySegment.set(g.slot[l] >> 1, [...(bySegment.get(g.slot[l] >> 1) ?? []), l])
  for (const ban of net.turnBans) {
    for (const inLink of bySegment.get(ban.fromSeg) ?? []) {
      if (g.to[inLink] !== ban.node) continue
      for (const outLink of bySegment.get(ban.toSeg) ?? []) if (g.from[outLink] === ban.node) g.banned.add(inLink * g.nLinks + outLink)
    }
  }
}

/** Indexes every movement with its kind, and lists the opposing links of each signalized approach. */
function applyMovements(g: Graph) {
  for (let l = 0; l < g.nLinks; l++) g.moveStart[l + 1] = g.moveStart[l] + g.outStart[g.to[l] + 1] - g.outStart[g.to[l]]
  g.moveKind = new Uint8Array(g.moveStart[g.nLinks])
  for (let l = 0; l < g.nLinks; l++) {
    const node = g.to[l]
    for (let k = g.outStart[node]; k < g.outStart[node + 1]; k++) g.moveKind[g.moveStart[l] + k - g.outStart[node]] = turnKindOf(g.headIn[l], g.headOut[g.outLinks[k]])
  }
  const arriving = new Map<number, number[]>()
  for (let l = 0; l < g.nLinks; l++) if (g.cycle[l] > 0) arriving.set(g.to[l], [...(arriving.get(g.to[l]) ?? []), l])
  const lists: number[][] = Array.from({ length: g.nLinks }, () => [])
  for (const links of arriving.values()) {
    for (const l of links) {
      for (const m of links) {
        const delta = Math.abs(((g.headIn[m] - g.headIn[l] + 540) % 360) - 180)
        if (m !== l && delta > 145) lists[l].push(m)
      }
    }
  }
  let total = 0
  for (let l = 0; l < g.nLinks; l++) {
    g.oppStart[l] = total
    total += lists[l].length
  }
  g.oppStart[g.nLinks] = total
  g.opposing = Int32Array.from(lists.flat())
}

export interface ShortestPathTree {
  /** Cheapest cost to reach each node, over any arriving link. */
  cost: Float64Array
  /** Arriving link of that cheapest way into each node, -1 for the origin and unreachable nodes. */
  predLink: Int32Array
  /** Cost to reach the end of each link, and the link before it on that route. */
  linkCost: Float64Array
  linkPred: Int32Array
  /** Links in the order they were settled. */
  order: Int32Array
  settled: number
}

export function copyTree(tree: ShortestPathTree): ShortestPathTree {
  return {
    cost: tree.cost.slice(),
    predLink: tree.predLink.slice(),
    linkCost: tree.linkCost.slice(),
    linkPred: tree.linkPred.slice(),
    order: tree.order.slice(0, tree.settled),
    settled: tree.settled,
  }
}

/**
 * Dijkstra on links rather than nodes, so a route knows how it arrived at each intersection.
 * That is what lets banned turns and U-turns be refused.
 */
export class Router {
  private readonly heap = new MinHeap()
  private readonly done: Uint8Array
  private readonly g: Graph
  readonly tree: ShortestPathTree

  constructor(g: Graph) {
    this.g = g
    this.done = new Uint8Array(g.nLinks)
    this.tree = {
      cost: new Float64Array(g.nNodes),
      predLink: new Int32Array(g.nNodes),
      linkCost: new Float64Array(g.nLinks),
      linkPred: new Int32Array(g.nLinks),
      order: new Int32Array(g.nLinks),
      settled: 0,
    }
  }

  /** `moveExtra` adds seconds per movement (indexed like `Graph.moveStart`) to what the arriving link's control delay already counts. */
  run(origin: number, linkCost: ArrayLike<number>, moveExtra?: ArrayLike<number>): ShortestPathTree {
    const { cost, predLink, linkCost: reach, linkPred, order } = this.tree
    const g = this.g
    const done = this.done
    cost.fill(Infinity)
    predLink.fill(-1)
    reach.fill(Infinity)
    linkPred.fill(-1)
    done.fill(0)
    cost[origin] = 0
    this.heap.size = 0
    for (let k = g.outStart[origin]; k < g.outStart[origin + 1]; k++) {
      const link = g.outLinks[k]
      if (linkCost[link] < reach[link]) {
        reach[link] = linkCost[link]
        this.heap.push(link, reach[link])
      }
    }
    let settled = 0
    const banned = g.banned
    while (this.heap.size > 0) {
      const link = this.heap.pop()
      if (done[link]) continue
      done[link] = 1
      order[settled++] = link
      const base = this.heap.lastKey
      const node = g.to[link]
      if (base < cost[node]) {
        cost[node] = base
        predLink[node] = link
      }
      const start = g.outStart[node]
      const end = g.outStart[node + 1]
      for (let k = start; k < end; k++) {
        const next = g.outLinks[k]
        // No U-turn back onto the same street, unless it is a dead end.
        if (g.to[next] === g.from[link] && g.slot[next] >> 1 === g.slot[link] >> 1 && end - start > 1) continue
        if (banned.size > 0 && banned.has(link * g.nLinks + next)) continue
        const candidate = base + linkCost[next] + (moveExtra ? moveExtra[g.moveStart[link] + k - start] : 0)
        if (candidate < reach[next]) {
          reach[next] = candidate
          linkPred[next] = link
          this.heap.push(next, candidate)
        }
      }
    }
    this.tree.settled = settled
    return this.tree
  }
}

export function pathTo(tree: ShortestPathTree, _g: Graph, destination: number): number[] | null {
  if (!Number.isFinite(tree.cost[destination])) return null
  const path: number[] = []
  for (let link = tree.predLink[destination]; link !== -1; link = tree.linkPred[link]) path.push(link)
  return path.reverse()
}

/** Which nodes can be reached from `seed`, and which can reach it. */
export function connectivity(g: Graph, seed: number): { reached: Uint8Array; reaching: Uint8Array } {
  const reach = (forward: boolean) => {
    const adjacency: number[][] = Array.from({ length: g.nNodes }, () => [])
    for (let i = 0; i < g.nLinks; i++) (forward ? adjacency[g.from[i]] : adjacency[g.to[i]]).push(forward ? g.to[i] : g.from[i])
    const seen = new Uint8Array(g.nNodes)
    const stack = [seed]
    seen[seed] = 1
    while (stack.length) {
      for (const next of adjacency[stack.pop()!]) {
        if (seen[next]) continue
        seen[next] = 1
        stack.push(next)
      }
    }
    return seen
  }
  return { reached: reach(true), reaching: reach(false) }
}

/** The node with the most car links: almost always inside the main connected part of the network. */
export function hubNode(g: Graph): number {
  const degree = new Int32Array(g.nNodes)
  for (let l = 0; l < g.nLinks; l++) {
    degree[g.from[l]]++
    degree[g.to[l]]++
  }
  let best = 0
  for (let n = 1; n < g.nNodes; n++) if (degree[n] > degree[best]) best = n
  return best
}

export const nodeDistanceM = (a: RoadNode, b: RoadNode) => haversineM([a.lon, a.lat], [b.lon, b.lat])
