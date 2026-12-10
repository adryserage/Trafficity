import { LANE_M } from '../engine/geo'
import type { SegmentStatus } from '../engine/graph'
import type { Crossing, LngLat, Segment } from '../engine/types'
import { escapeHtml } from './format'

type CrossedStreet = Pick<Segment, 'name' | 'coords' | 'lanesForward' | 'lanesBackward'> & { status?: SegmentStatus }

/** Painted bars of a crosswalk: width, gap between two bars, and length along the street, in metres. */
export const STRIPE_M = 0.5
export const STRIPE_GAP_M = 0.6
export const CROSSWALK_DEPTH_M = 3
/** Widest street, in lanes, that gets bars: a project file may carry any lane count, and each lane adds bars. */
export const MAX_STRIPED_LANES = 16
/** Street vertices scanned to place bars, over all crossings: beyond it, crossings stay points, whatever a project file holds. */
export const CROSSWALK_VERTEX_BUDGET = 1_000_000

/** OSM `crossing` values, in French. Anything else is shown as mapped. */
const KIND_LABELS: Record<string, string> = {
  traffic_signals: 'Avec feux',
  uncontrolled: 'Sans feux',
  marked: 'Marqué',
  unmarked: 'Non marqué',
  zebra: 'Zébra',
}

export function crossingKindLabel(kind: string | undefined): string {
  if (!kind) return 'non précisé'
  return Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind] : kind
}

export function crossingTip(c: Crossing, segments: Pick<Segment, 'name'>[]): string {
  const street = c.segId >= 0 ? segments[c.segId]?.name : ''
  return (
    `<strong>Passage piétons</strong><div>Type : ${escapeHtml(crossingKindLabel(c.kind))}</div>` +
    `<div>Signalisé : ${c.signalised ? 'oui' : 'non'}</div>` +
    (street ? `<div>Rue la plus proche : ${escapeHtml(street)}</div>` : '')
  )
}

/**
 * The bars of a crosswalk painted on the street as drawn: parallel to the street, spread across all its lanes,
 * across the street line at its closest point to the crossing. Null when the street has no usable shape near the
 * crossing, or when the crossing node lies off its roadway.
 */
export function crosswalkBars(at: LngLat, sg: Pick<Segment, 'coords' | 'lanesForward' | 'lanesBackward'>): LngLat[][] | null {
  if (!Array.isArray(sg.coords) || sg.coords.length < 2) return null
  const kx = 111_320 * Math.cos((at[1] * Math.PI) / 180)
  const ky = 111_320
  // Direction of the piece of the street closest to the crossing, in metres.
  let best = Infinity
  let u: [number, number] | null = null
  let foot: [number, number] = [0, 0]
  for (let k = 1; k < sg.coords.length; k++) {
    const [ax, ay] = [(sg.coords[k - 1][0] - at[0]) * kx, (sg.coords[k - 1][1] - at[1]) * ky]
    const [dx, dy] = [(sg.coords[k][0] - sg.coords[k - 1][0]) * kx, (sg.coords[k][1] - sg.coords[k - 1][1]) * ky]
    const len2 = dx * dx + dy * dy
    if (!(len2 > 0)) continue
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
    const d = Math.hypot(ax + t * dx, ay + t * dy)
    if (d < best) {
      best = d
      u = [dx / Math.sqrt(len2), dy / Math.sqrt(len2)]
      foot = [ax + t * dx, ay + t * dy]
    }
  }
  if (!u) return null
  // Left of the drawing direction. Lanes of a two-way street run on the right of the line in their direction; a one-way street is centred on it.
  const n: [number, number] = [-u[1], u[0]]
  const fw = Math.max(0, sg.lanesForward || 0)
  const bw = Math.max(0, sg.lanesBackward || 0)
  const total = Math.max(1, fw + bw)
  if (total > MAX_STRIPED_LANES) return null
  const [lo, hi] = fw > 0 && bw > 0 ? [-fw * LANE_M, bw * LANE_M] : [(-total * LANE_M) / 2, (total * LANE_M) / 2]
  // A crossing node off the drawn roadway (on a sidewalk or a cycle track) does not cross this street.
  if (best > Math.max(-lo, hi) + CROSSWALK_DEPTH_M) return null
  const pitch = STRIPE_M + STRIPE_GAP_M
  const count = Math.max(2, Math.floor((hi - lo - STRIPE_M) / pitch) + 1)
  const first = (lo + hi) / 2 - ((count - 1) * pitch) / 2
  // Bars sit across the street line at its closest point to the crossing node.
  const point = (across: number, along: number): LngLat => [at[0] + (foot[0] + n[0] * across + u[0] * along) / kx, at[1] + (foot[1] + n[1] * across + u[1] * along) / ky]
  return Array.from({ length: count }, (_, i) => {
    const across = first + i * pitch
    return [point(across, -CROSSWALK_DEPTH_M / 2), point(across, CROSSWALK_DEPTH_M / 2)]
  })
}

/**
 * What the map draws for each crossing: its bars on the street (lines, `widthM` wide), or a point when no street
 * carries it. `crossing` is the crossing's place in the list.
 */
export function crossingFeatures(crossings: Crossing[] | undefined, segments: CrossedStreet[]): GeoJSON.Feature<GeoJSON.Point | GeoJSON.MultiLineString>[] {
  let budget = CROSSWALK_VERTEX_BUDGET
  return (crossings ?? []).map((c, crossing) => {
    const properties = { crossing, signalised: c.signalised, marked: c.kind !== 'unmarked', widthM: STRIPE_M, tip: crossingTip(c, segments) }
    const sg = c.segId >= 0 && segments[c.segId]?.status !== 'deleted' ? segments[c.segId] : undefined
    const scanned = Array.isArray(sg?.coords) ? sg.coords.length : 0
    const bars = sg && scanned <= budget ? ((budget -= scanned), crosswalkBars(c.at, sg)) : null
    return bars
      ? { type: 'Feature', geometry: { type: 'MultiLineString', coordinates: bars }, properties }
      : { type: 'Feature', geometry: { type: 'Point', coordinates: [c.at[0], c.at[1]] }, properties }
  })
}

/** Count line for the sidebar. The model does not use crossings. */
export function crossingSummary(crossings: Crossing[] | undefined): string {
  if (!crossings) return 'Réimporter pour lire les passages piétons.'
  const signalised = crossings.filter((c) => c.signalised).length
  return `${crossings.length} passages piétons, dont ${signalised} signalisés. Le modèle ne s’en sert pas.`
}
