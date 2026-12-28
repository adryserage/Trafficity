import { CellGrid, LocalProjection } from './geo'
import type { Graph, ScenarioNetwork } from './graph'
import { MinHeap } from './minHeap'
import { ROAD_CLASSES } from './roadClasses'
import type { LngLat } from './types'

/** Where a place meets its street: the segment, and how far along it from 0 at `from` to 1 at `to`. */
export interface Frontage {
  seg: number
  at: number
}

/** The street a zone's places front, with their weight (homes plus activity). */
export interface ZoneFrontage extends Frontage {
  weight: number
}

/**
 * How a zone's vehicles drive between their places and the node the zone loads onto: each car link with the share of the
 * zone's vehicles that drive it on the way out (`out`) or on the way in (`in`).
 */
export interface ZoneAccess {
  outLinks: number[]
  outShares: number[]
  inLinks: number[]
  inShares: number[]
}

const CELL_M = 100
/** A piece whose bounding box covers more cells is read by every search instead of being filed in them. */
const MAX_PIECE_CELLS = 64

/**
 * Finds the street a place fronts: the nearest segment open to cars whose two ends lie in the same group of nodes, the one
 * asked for. `group` gives each node's group, 0 for none; the routable core alone is group 1. Null when the group has none.
 */
export function frontageFinder(net: ScenarioNetwork, group: ArrayLike<number>): (p: LngLat, wanted?: number) => Frontage | null {
  const [w, s, e, n] = net.bbox
  const proj = new LocalProjection((w + e) / 2, (s + n) / 2)
  const pieces: { seg: number; group: number; x0: number; y0: number; x1: number; y1: number; startM: number; lengthM: number }[] = []
  const segLength = new Map<number, number>()
  const buckets = new CellGrid()
  // Pieces left out of the cells: too wide, or too far out to count cells. A far vertex then costs no more than another.
  const unfiled: number[] = []
  for (const sg of net.segments) {
    if (sg.status !== 'open' || !ROAD_CLASSES[sg.roadClass].cars || !group[sg.from] || group[sg.from] !== group[sg.to]) continue
    let walked = 0
    for (let k = 1; k < sg.coords.length; k++) {
      const x0 = proj.x(sg.coords[k - 1][0])
      const y0 = proj.y(sg.coords[k - 1][1])
      const x1 = proj.x(sg.coords[k][0])
      const y1 = proj.y(sg.coords[k][1])
      const lengthM = Math.hypot(x1 - x0, y1 - y0)
      const index = pieces.push({ seg: sg.id, group: group[sg.from], x0, y0, x1, y1, startM: walked, lengthM }) - 1
      walked += lengthM
      const ax = Math.floor(Math.min(x0, x1) / CELL_M)
      const bx = Math.floor(Math.max(x0, x1) / CELL_M)
      const ay = Math.floor(Math.min(y0, y1) / CELL_M)
      const by = Math.floor(Math.max(y0, y1) / CELL_M)
      // Past the safe integers `cx++` no longer moves, and the loops below would never end.
      if (![ax, bx, ay, by].every(Number.isSafeInteger) || (bx - ax + 1) * (by - ay + 1) > MAX_PIECE_CELLS) {
        unfiled.push(index)
        continue
      }
      for (let cx = ax; cx <= bx; cx++) {
        for (let cy = ay; cy <= by; cy++) buckets.add(cx, cy, index)
      }
    }
    segLength.set(sg.id, walked)
  }
  /** The last search that read each piece: a piece filed in several cells is read once per search. */
  const readBy = new Int32Array(pieces.length)
  let searches = 0
  return (p, wanted = 1) => {
    const x = proj.x(p[0])
    const y = proj.y(p[1])
    const cx = Math.floor(x / CELL_M)
    const cy = Math.floor(y / CELL_M)
    let best = -1
    let bestT = 0
    let bestD2 = Infinity
    // A distance that is not finite is never kept. The nearest wins, then the lowest segment, then the first piece along
    // it, whatever the order the pieces are read in.
    const consider = (i: number) => {
      const pc = pieces[i]
      if (pc.group !== wanted) return
      const dx = pc.x1 - pc.x0
      const dy = pc.y1 - pc.y0
      const len2 = dx * dx + dy * dy
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - pc.x0) * dx + (y - pc.y0) * dy) / len2)) : 0
      const d2 = (pc.x0 + t * dx - x) ** 2 + (pc.y0 + t * dy - y) ** 2
      if (d2 < bestD2 || (best >= 0 && d2 === bestD2 && (pc.seg - pieces[best].seg || i - best) < 0)) {
        bestD2 = d2
        best = i
        bestT = t
      }
    }
    searches++
    const visit = (cx: number, cy: number) => {
      for (const i of buckets.get(cx, cy) ?? []) {
        if (readBy[i] === searches) continue
        readBy[i] = searches
        consider(i)
      }
    }
    for (const i of unfiled) consider(i)
    for (let r = 0; ; r++) {
      // Each ring costs more than the last. Once their square holds more cells than there are pieces, read every piece
      // instead: the search ends however far the place is.
      if ((2 * r + 1) ** 2 > pieces.length) {
        for (let i = 0; i < pieces.length; i++) consider(i)
        break
      }
      for (let dx = -r; dx <= r; dx++) {
        // Every cell of the two outer columns, the two ends of the others.
        const step = Math.abs(dx) === r ? 1 : 2 * r
        for (let dy = -r; dy <= r; dy += step) visit(cx + dx, cy + dy)
      }
      // Cells beyond ring r lie at least r cells from the place: stop once the best piece is nearer than that.
      if (best >= 0 && Math.sqrt(bestD2) <= r * CELL_M) break
    }
    if (best < 0) return null
    const pc = pieces[best]
    const total = segLength.get(pc.seg) ?? 0
    // A street of no length, or of a length that is not finite, has no position along it: its middle stands for it.
    return { seg: pc.seg, at: total > 0 && total < Infinity ? (pc.startM + bestT * pc.lengthM) / total : 0.5 }
  }
}

/** Shortest free-flow times from `origin` (forward) or to it (backward) until every target is settled, with the link each node is left or entered by. */
function search(g: Graph, inStart: Int32Array, inLinks: Int32Array, origin: number, forward: boolean, targets: Set<number>, cost: Float64Array, pred: Int32Array) {
  cost.fill(Infinity)
  pred.fill(-1)
  cost[origin] = 0
  const heap = new MinHeap()
  heap.push(origin, 0)
  let left = targets.size - (targets.has(origin) ? 1 : 0)
  while (heap.size > 0 && left > 0) {
    const node = heap.pop()
    if (heap.lastKey > cost[node]) continue
    if (node !== origin && targets.has(node)) left--
    const start = forward ? g.outStart[node] : inStart[node]
    const end = forward ? g.outStart[node + 1] : inStart[node + 1]
    for (let k = start; k < end; k++) {
      const link = forward ? g.outLinks[k] : inLinks[k]
      const next = forward ? g.to[link] : g.from[link]
      const c = cost[node] + g.freeTime[link]
      if (c < cost[next]) {
        cost[next] = c
        pred[next] = link
        heap.push(next, c)
      }
    }
  }
}

/**
 * Sets `access` on each zone with frontages: the free-flow route from the zone's node to each street its places front, and
 * back. A zone loads onto one node, so without these routes a street no shortest path takes between nodes (the long side
 * of a loop, the end of a cul-de-sac) would carry none of the cars of the places along it.
 */
export function addZoneAccess(g: Graph, net: ScenarioNetwork, zones: { node: number; frontage?: ZoneFrontage[]; access?: ZoneAccess }[]) {
  const segEnds = (seg: number) => [net.segments[seg].from, net.segments[seg].to]
  const linkOfSlot = new Int32Array(net.segments.length * 2).fill(-1)
  for (let l = 0; l < g.nLinks; l++) linkOfSlot[g.slot[l]] = l
  const inStart = new Int32Array(g.nNodes + 1)
  for (let l = 0; l < g.nLinks; l++) inStart[g.to[l] + 1]++
  for (let i = 0; i < g.nNodes; i++) inStart[i + 1] += inStart[i]
  const inLinks = new Int32Array(g.nLinks)
  const fill = inStart.slice(0, g.nNodes)
  for (let l = 0; l < g.nLinks; l++) inLinks[fill[g.to[l]]++] = l
  const inCost = new Float64Array(g.nNodes)
  const inPred = new Int32Array(g.nNodes)
  const outCost = new Float64Array(g.nNodes)
  const outPred = new Int32Array(g.nNodes)

  for (const zone of zones) {
    if (!zone.frontage?.length) continue
    const total = zone.frontage.reduce((sum, f) => sum + f.weight, 0)
    if (total <= 0) continue
    const targets = new Set<number>()
    for (const f of zone.frontage) for (const end of segEnds(f.seg)) targets.add(end)
    search(g, inStart, inLinks, zone.node, true, targets, inCost, inPred)
    search(g, inStart, inLinks, zone.node, false, targets, outCost, outPred)
    const outShare = new Map<number, number>()
    const inShare = new Map<number, number>()
    const add = (map: Map<number, number>, link: number, share: number) => map.set(link, (map.get(link) ?? 0) + share)
    for (const f of zone.frontage) {
      const share = f.weight / total
      const [a, b] = segEnds(f.seg)
      const forward = linkOfSlot[f.seg * 2]
      const backward = linkOfSlot[f.seg * 2 + 1]
      const part = (link: number, along: number) => (link < 0 ? Infinity : along * g.freeTime[link])
      // In: from the zone's node to an end, then along the street to the place.
      const inA = inCost[a] + part(forward, f.at)
      const inB = inCost[b] + part(backward, 1 - f.at)
      if (Number.isFinite(Math.min(inA, inB))) {
        const [end, link] = inA <= inB ? [a, forward] : [b, backward]
        add(inShare, link, share)
        for (let node = end; inPred[node] >= 0; node = g.from[inPred[node]]) add(inShare, inPred[node], share)
      }
      // Out: along the street to an end, then to the zone's node.
      const outB = part(forward, 1 - f.at) + outCost[b]
      const outA = part(backward, f.at) + outCost[a]
      if (Number.isFinite(Math.min(outA, outB))) {
        const [end, link] = outB <= outA ? [b, forward] : [a, backward]
        add(outShare, link, share)
        for (let node = end; outPred[node] >= 0; node = g.to[outPred[node]]) add(outShare, outPred[node], share)
      }
    }
    zone.access = { outLinks: [...outShare.keys()], outShares: [...outShare.values()], inLinks: [...inShare.keys()], inShares: [...inShare.values()] }
  }
}
