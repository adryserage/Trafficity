import type { LngLat } from './types.ts'

const EARTH_RADIUS_M = 6_371_008.8
const DEG = Math.PI / 180

export function haversineM(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * DEG
  const dLon = (b[0] - a[0]) * DEG
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * DEG) * Math.cos(b[1] * DEG) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)))
}

export function polylineLengthM(coords: LngLat[]): number {
  let total = 0
  for (let i = 1; i < coords.length; i++) total += haversineM(coords[i - 1], coords[i])
  return total
}

export function polylineMidpoint(coords: LngLat[]): LngLat {
  const half = polylineLengthM(coords) / 2
  let walked = 0
  for (let i = 1; i < coords.length; i++) {
    const step = haversineM(coords[i - 1], coords[i])
    if (walked + step >= half && step > 0) {
      const t = (half - walked) / step
      return [
        coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t,
        coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t,
      ]
    }
    walked += step
  }
  return coords[0]
}

/** Equirectangular projection around a reference latitude: good to well under 1% across a city. */
export class LocalProjection {
  private readonly kx: number
  private readonly ky = EARTH_RADIUS_M * DEG
  private readonly lon0: number
  private readonly lat0: number

  constructor(lon0: number, lat0: number) {
    this.lon0 = lon0
    this.lat0 = lat0
    this.kx = EARTH_RADIUS_M * DEG * Math.cos(lat0 * DEG)
  }

  x(lon: number): number {
    return (lon - this.lon0) * this.kx
  }

  y(lat: number): number {
    return (lat - this.lat0) * this.ky
  }
}

/** Metres from a point to the segment a-b. */
export function distToSegment(p: LngLat, a: LngLat, b: LngLat, proj: LocalProjection): number {
  const px = proj.x(p[0])
  const py = proj.y(p[1])
  const ax = proj.x(a[0])
  const ay = proj.y(a[1])
  const bx = proj.x(b[0])
  const by = proj.y(b[1])
  const len2 = (bx - ax) ** 2 + (by - ay) ** 2
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2))
  return Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)))
}

/** West, south, east, north. */
export type Box = [number, number, number, number]

/** West, south, east and north of a ring. */
export function ringBox(ring: LngLat[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of ring) {
    box[0] = Math.min(box[0], x)
    box[1] = Math.min(box[1], y)
    box[2] = Math.max(box[2], x)
    box[3] = Math.max(box[3], y)
  }
  return box
}

/** Whether two boxes have a point in common, edges included. */
export const overlaps = (a: Box, b: Box) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
export const inBox = (p: LngLat, b: Box) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]

/** Whether a point is inside a ring. */
export function inRing(p: LngLat, ring: LngLat[]): boolean {
  let hit = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

/** Indexes filed by the cells of a uniform grid. Cells are numbers, never text: a search reads thousands of them. */
export class CellGrid {
  private readonly columns = new Map<number, Map<number, number[]>>()

  get(cx: number, cy: number): number[] | undefined {
    return this.columns.get(cx)?.get(cy)
  }

  add(cx: number, cy: number, index: number) {
    let column = this.columns.get(cx)
    if (!column) this.columns.set(cx, (column = new Map()))
    const cell = column.get(cy)
    if (cell) cell.push(index)
    else column.set(cy, [index])
  }
}

/** Uniform grid over points for nearest-neighbour lookups within a radius. */
export class PointIndex {
  private readonly cells = new CellGrid()
  private readonly xs: Float64Array
  private readonly ys: Float64Array
  private readonly proj: LocalProjection
  private readonly cellM: number

  constructor(points: LngLat[], proj: LocalProjection, cellM = 100) {
    this.proj = proj
    this.cellM = cellM
    this.xs = new Float64Array(points.length)
    this.ys = new Float64Array(points.length)
    points.forEach(([lon, lat], i) => {
      const x = proj.x(lon)
      const y = proj.y(lat)
      this.xs[i] = x
      this.ys[i] = y
      this.cells.add(Math.floor(x / cellM), Math.floor(y / cellM), i)
    })
  }

  /** All points within `radiusM`, nearest first. */
  within(point: LngLat, radiusM: number): { index: number; distanceM: number }[] {
    const x = this.proj.x(point[0])
    const y = this.proj.y(point[1])
    const reach = Math.ceil(radiusM / this.cellM)
    const cx = Math.floor(x / this.cellM)
    const cy = Math.floor(y / this.cellM)
    const found: { index: number; distanceM: number }[] = []
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dy = -reach; dy <= reach; dy++) {
        for (const i of this.cells.get(cx + dx, cy + dy) ?? []) {
          const d = Math.hypot(this.xs[i] - x, this.ys[i] - y)
          if (d <= radiusM) found.push({ index: i, distanceM: d })
        }
      }
    }
    return found.sort((a, b) => a.distanceM - b.distanceM)
  }

  /** Index of the nearest point within `radiusM`, or -1. */
  nearest(point: LngLat, radiusM: number, accept: (i: number) => boolean = () => true): { index: number; distanceM: number } {
    const x = this.proj.x(point[0])
    const y = this.proj.y(point[1])
    const reach = Math.ceil(radiusM / this.cellM)
    const cx = Math.floor(x / this.cellM)
    const cy = Math.floor(y / this.cellM)
    let best = -1
    let bestD2 = radiusM * radiusM
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dy = -reach; dy <= reach; dy++) {
        const bucket = this.cells.get(cx + dx, cy + dy)
        if (!bucket) continue
        for (const i of bucket) {
          const d2 = (this.xs[i] - x) ** 2 + (this.ys[i] - y) ** 2
          if (d2 <= bestD2 && accept(i)) {
            bestD2 = d2
            best = i
          }
        }
      }
    }
    return { index: best, distanceM: best === -1 ? Infinity : Math.sqrt(bestD2) }
  }
}

/** Width of one traffic lane, metres. */
export const LANE_M = 3.4

/**
 * The same line moved `meters` to its right (negative: to its left), for drawing each lane
 * and placing vehicles in it. Each vertex moves along the average of its neighbours' normals.
 */
export function offsetPolyline(coords: LngLat[], meters: number): LngLat[] {
  if (meters === 0 || coords.length < 2) return coords
  const lat0 = coords[0][1]
  const kx = EARTH_RADIUS_M * DEG * Math.cos(lat0 * DEG)
  const ky = EARTH_RADIUS_M * DEG
  const normals = coords.slice(1).map((b, i) => {
    const a = coords[i]
    const dx = (b[0] - a[0]) * kx
    const dy = (b[1] - a[1]) * ky
    const len = Math.hypot(dx, dy) || 1
    return [dy / len, -dx / len]
  })
  return coords.map((c, i) => {
    const n1 = normals[Math.max(0, i - 1)]
    const n2 = normals[Math.min(normals.length - 1, i)]
    let nx = n1[0] + n2[0]
    let ny = n1[1] + n2[1]
    const len = Math.hypot(nx, ny) || 1
    nx /= len
    ny /= len
    // Keep the offset distance at sharp corners, within reason.
    const scale = Math.min(2, 1 / Math.max(0.5, nx * n1[0] + ny * n1[1]))
    return [c[0] + (nx * meters * scale) / kx, c[1] + (ny * meters * scale) / ky]
  })
}
