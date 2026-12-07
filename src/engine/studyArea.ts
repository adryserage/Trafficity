import type { Bbox } from './overpassQueries.ts'
import type { LngLat, Network } from './types.ts'

/** The cells a network was imported from, each [w, s, e, n]: the zone under study is their union. */
export type StudyArea = readonly Bbox[]

/** A network without `cells` (a single sector, a version 1 file) is one cell equal to its `bbox`. */
export function studyCells(net: Pick<Network, 'bbox' | 'cells'>): StudyArea {
  return net.cells?.length ? net.cells : [net.bbox]
}

/** Rectangle around the boxes, each [w, s, e, n]. The list must not be empty. */
export function boxAround(boxes: readonly Bbox[]): Bbox {
  return [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))]
}

/** Bounds included: a point on the edge shared by two cells, or on the outer edge, is inside. */
export function inStudyArea(area: StudyArea, lon: number, lat: number): boolean {
  return area.some(([w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n)
}

/** Part of the segment p-q inside the box (Liang-Barsky), as [t0, t1] along it; null when it misses the box. */
export function clipToBox(p: LngLat, q: LngLat, [w, s, e, n]: Bbox): [number, number] | null {
  let t0 = 0
  let t1 = 1
  const dx = q[0] - p[0]
  const dy = q[1] - p[1]
  for (const [d, room] of [
    [-dx, p[0] - w],
    [dx, e - p[0]],
    [-dy, p[1] - s],
    [dy, n - p[1]],
  ]) {
    if (d === 0) {
      if (room < 0) return null
      continue
    }
    const r = room / d
    if (d < 0) t0 = Math.max(t0, r)
    else t1 = Math.min(t1, r)
  }
  return t1 >= t0 ? [t0, t1] : null
}

/** Gap along p-q under which two pieces inside the area join: the edge shared by two cells cuts nothing. */
const JOIN_GAP = 1e-12

/**
 * Parts of the segment p-q inside the union of the cells, as [t0, t1] along it, sorted and joined. The union may not be
 * convex: p and q can both be inside while the segment leaves it and comes back. A segment that only touches a cell keeps
 * its single point, [t, t].
 */
export function clipToArea(p: LngLat, q: LngLat, area: StudyArea): [number, number][] {
  const pieces = area.flatMap((cell) => {
    const piece = clipToBox(p, q, cell)
    return piece ? [piece] : []
  })
  pieces.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out: [number, number][] = []
  for (const [t0, t1] of pieces) {
    const last = out[out.length - 1]
    if (last && t0 <= last[1] + JOIN_GAP) last[1] = Math.max(last[1], t1)
    else out.push([t0, t1])
  }
  return out
}
