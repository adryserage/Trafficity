import type { ExpressionSpecification, FilterSpecification } from 'maplibre-gl'
import { bikeStress, ROAD_CLASSES } from '../engine/roadClasses'
import type { ScenarioNetwork } from '../engine/graph'
import { LANE_M, offsetPolyline } from '../engine/geo'
import { approachService, DELAY_THRESHOLDS, SERVICE_LEVELS, type ServiceLevel } from '../engine/service'
import type { LngLat, RunResult } from '../engine/types'
import type { MapView } from '../state/store'

/** From this zoom on, streets are drawn at their real width with lanes. Below it, the map shows the sector as a whole. */
export const CLOSE_ZOOM = 16.5

type Seg = ScenarioNetwork['segments'][number]

const dirLanes = (sg: Seg, slot: number) => (slot & 1 ? sg.lanesBackward : sg.lanesForward)
const otherLanes = (sg: Seg, slot: number) => (slot & 1 ? sg.lanesForward : sg.lanesBackward)

/** Metres from the centreline to the middle of lane `lane` of this slot, to the right of travel. Bikes ride at the right edge. */
export function laneCenterM(sg: Seg, slot: number, lane: number, bike = false): number {
  if (sg.roadClass === 'cycleway') return 0
  const n = dirLanes(sg, slot)
  const twoWay = n > 0 && otherLanes(sg, slot) > 0
  if (bike) {
    if (n === 0) return (otherLanes(sg, slot) / 2) * LANE_M + 0.9
    return (twoWay ? n * LANE_M : (n / 2) * LANE_M) + 0.9
  }
  return twoWay ? (lane + 0.5) * LANE_M : (lane - (n - 1) / 2) * LANE_M
}

/** Metres from the line of a segment to the right curb of the street drawn for a slot that carries cars. */
export function curbOffsetM(sg: Seg, slot: number): number {
  return laneCenterM(sg, slot, dirLanes(sg, slot) - 1) + LANE_M / 2
}

/** The coordinates of a slot in its direction of travel. */
export const slotCoords = (sg: Seg, slot: number): LngLat[] => (slot & 1 ? [...sg.coords].reverse() : sg.coords)

export interface RoadLayers {
  /** Centrelines, one feature per direction: colours and widths in pixels at city zoom. */
  lines: GeoJSON.FeatureCollection<GeoJSON.LineString>
  /** The paved band of each direction at its real width, for close zoom. */
  surface: GeoJSON.FeatureCollection<GeoJSON.LineString>
  /** Centre lines and lane dividers. */
  markings: GeoJSON.FeatureCollection<GeoJSON.LineString>
  /** Middle of each direction's first lane, for direction arrows. */
  arrows: GeoJSON.FeatureCollection<GeoJSON.LineString>
  /** Cycle lanes and tracks along streets, at their real place and width. */
  bikeBands: GeoJSON.FeatureCollection<GeoJSON.LineString>
}

/** One feature per direction a mode can travel, so each direction has its own colour, width and lanes. */
export function roadGeometry(net: ScenarioNetwork): RoadLayers {
  const lines: GeoJSON.Feature<GeoJSON.LineString>[] = []
  const surface: GeoJSON.Feature<GeoJSON.LineString>[] = []
  const markings: GeoJSON.Feature<GeoJSON.LineString>[] = []
  const arrows: GeoJSON.Feature<GeoJSON.LineString>[] = []
  const bikeBands: GeoJSON.Feature<GeoJSON.LineString>[] = []
  for (const sg of net.segments) {
    if (sg.status === 'deleted') continue
    const bikes = Number.isFinite(bikeStress(sg.roadClass, sg.bike))
    const bikesBothWays = sg.roadClass === 'cycleway' || sg.bikeContraflow || sg.bike === 'track'
    const forward = sg.lanesForward > 0 || (bikes && bikesBothWays)
    const backward = sg.lanesBackward > 0 || (bikes && bikesBothWays)
    const twoWay = forward && backward
    const carsTwoWay = sg.lanesForward > 0 && sg.lanesBackward > 0
    const common = { seg: sg.id, rank: ROAD_CLASSES[sg.roadClass].rank, twoWay, open: sg.status === 'open', path: sg.roadClass === 'cycleway', bike: sg.bike }
    const slots = [...(forward || !backward ? [sg.id * 2] : []), ...(backward ? [sg.id * 2 + 1] : [])]
    for (const slot of slots) {
      const coords = slotCoords(sg, slot)
      const n = dirLanes(sg, slot)
      const props = { ...common, slot, c: 0, w: 0, name: slot === slots[0] ? sg.name : '' }
      lines.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: props })
      const widthM = sg.roadClass === 'cycleway' ? 2.5 : n > 0 ? n * LANE_M : 1.6
      const centerM = sg.roadClass === 'cycleway' ? 0 : n > 0 ? (carsTwoWay ? widthM / 2 : 0) : laneCenterM(sg, slot, 0, true)
      surface.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: offsetPolyline(coords, centerM) }, properties: { ...props, widthM } })
      if (n > 0 && sg.roadClass !== 'cycleway') {
        for (let lane = 0; lane < n; lane++) {
          arrows.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: offsetPolyline(coords, laneCenterM(sg, slot, lane)) }, properties: { seg: sg.id, lane } })
        }
        if (sg.bike !== 'none' && sg.status === 'open') {
          bikeBands.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: offsetPolyline(coords, laneCenterM(sg, slot, 0, true)) }, properties: { bike: sg.bike } })
        }
        for (let k = 1; k < n; k++) {
          const at = carsTwoWay ? k * LANE_M : (k - n / 2) * LANE_M
          markings.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: offsetPolyline(coords, at) }, properties: { kind: 'lane' } })
        }
      }
    }
    if (carsTwoWay) markings.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: sg.coords }, properties: { kind: 'center' } })
  }
  const fc = (features: GeoJSON.Feature<GeoJSON.LineString>[]) => ({ type: 'FeatureCollection' as const, features })
  return { lines: fc(lines), surface: fc(surface), markings: fc(markings), arrows: fc(arrows), bikeBands: fc(bikeBands) }
}

/** Pixels per metre at a zoom level and latitude (Web Mercator). */
export const pxPerMeter = (zoom: number, lat: number) => 2 ** zoom / (156_543.03 * Math.cos((lat * Math.PI) / 180))

/** A length in metres, held in property `prop`, as a line width in pixels at every zoom. */
export function metersExpression(prop: string, lat: number): ExpressionSpecification {
  return ['interpolate', ['exponential', 2], ['zoom'], 14, ['*', ['get', prop], pxPerMeter(14, lat)], 22, ['*', ['get', prop], pxPerMeter(22, lat)]]
}

/**
 * Writes this hour's numbers into the properties the map styles read:
 * `c` drives the colour and `w` the width, in the units of the chosen view.
 */
export function applyTraffic(fc: GeoJSON.FeatureCollection, base: RunResult | null, scenario: RunResult | null, hour: number, view: MapView) {
  const shown = scenario ?? base
  for (const f of fc.features) {
    const p = f.properties!
    const slot = p.slot as number
    if (!shown) {
      p.c = 0
      p.w = 0
      continue
    }
    const car = shown.car[hour][slot] ?? 0
    switch (view) {
      case 'car': {
        const cap = shown.carCapacity[slot]
        p.c = cap > 0 ? (car + 2 * (shown.bus[hour][slot] ?? 0)) / cap : 0
        p.w = car
        break
      }
      case 'bike':
        p.c = shown.bike[hour][slot] ?? 0
        p.w = p.c
        break
      case 'bus':
        p.c = shown.bus[hour][slot] ?? 0
        p.w = p.c * 60
        break
      case 'los': {
        const a = approachService(shown, hour, slot)
        p.c = a ? SERVICE_LEVELS.indexOf(a.level) : -1
        p.w = car
        break
      }
      case 'delta': {
        const before = base && slot < base.nSlots ? base.car[hour][slot] : 0
        p.c = scenario ? car - before : 0
        p.w = Math.abs(p.c as number)
        break
      }
    }
  }
}

export interface LegendStep {
  color: string
  label: string
}

export const VC_STEPS: { upTo: number; color: string; label: string }[] = [
  { upTo: 0.3, color: '#a9b6ba', label: 'Fluide, moins de 30 % de la capacité' },
  { upTo: 0.6, color: '#f0c46e', label: 'Chargé, 30 à 60 %' },
  { upTo: 0.85, color: '#ec8a3a', label: 'Dense, 60 à 85 %' },
  { upTo: 1, color: '#d4442a', label: 'Saturé, 85 à 100 %' },
  { upTo: Infinity, color: '#871c16', label: 'Au-delà de la capacité' },
]

export const LOS_COLORS: Record<ServiceLevel, string> = {
  A: '#2e9e5b',
  B: '#8cbf3f',
  C: '#e4cf3a',
  D: '#ec8a3a',
  E: '#d4442a',
  F: '#871c16',
}

const BIKE_STOPS: [number, string][] = [
  [0, '#cfe3e0'],
  [20, '#7cc2b6'],
  [80, '#21907f'],
  [250, '#0b5c50'],
]

const BUS_STOPS: [number, string][] = [
  [0, '#d7e3f4'],
  [4, '#84b9f3'],
  [10, '#2370cd'],
  [20, '#0e3d7e'],
]

export const DELTA_STOPS: [number, string][] = [
  [-300, '#1b64be'],
  [-30, '#84b9f3'],
  [0, '#c9d0d2'],
  [30, '#f4a2a2'],
  [300, '#c42e2f'],
]

export function legend(view: MapView): LegendStep[] {
  switch (view) {
    case 'car':
      return VC_STEPS.map(({ color, label }) => ({ color, label }))
    case 'bike':
      return BIKE_STOPS.map(([v, color], k) => ({ color, label: k === 0 ? 'Aucun ou presque' : `${v} vélos/h et plus` }))
    case 'bus':
      return BUS_STOPS.map(([v, color], k) => ({ color, label: k === 0 ? 'Aucun autobus' : `${v} autobus/h et plus` }))
    case 'los':
      return [
        ...SERVICE_LEVELS.map((level, k) => ({
          color: LOS_COLORS[level],
          label:
            k < 5
              ? `${level} : délai d’au plus ${DELAY_THRESHOLDS.signal[k]} s aux feux, ${DELAY_THRESHOLDS.stop[k]} s à un arrêt`
              : `F : plus de ${DELAY_THRESHOLDS.signal[4]} s aux feux, ${DELAY_THRESHOLDS.stop[4]} s à un arrêt, ou volume au-delà de la capacité`,
        })),
        { color: '#a9b6ba', label: 'Approche sans feu ni arrêt' },
      ]
    case 'delta':
      return [
        { color: DELTA_STOPS[0][1], label: '300 voitures/h de moins' },
        { color: DELTA_STOPS[1][1], label: '30 de moins' },
        { color: DELTA_STOPS[2][1], label: 'Sans changement' },
        { color: DELTA_STOPS[3][1], label: '30 de plus' },
        { color: DELTA_STOPS[4][1], label: '300 voitures/h de plus' },
      ]
  }
}

/** Off-street cycle path, outside the bike view. */
export const PATH_COLOR = '#9fd3c7'

/** Cycle lanes and tracks step back in every view but their own. */
export const bikeOpacity = (view: MapView) => (view === 'bike' ? 1 : 0.35)

const interpolate = (stops: [number, string][]): ExpressionSpecification =>
  ['interpolate', ['linear'], ['get', 'c'], ...stops.flat()] as ExpressionSpecification

export function colorExpression(view: MapView): ExpressionSpecification {
  const byView: ExpressionSpecification =
    view === 'car'
      ? (['step', ['get', 'c'], VC_STEPS[0].color, ...VC_STEPS.slice(0, -1).flatMap((s, k) => [s.upTo, VC_STEPS[k + 1].color])] as ExpressionSpecification)
      : view === 'bike'
        ? interpolate(BIKE_STOPS)
        : view === 'los'
          ? (['step', ['get', 'c'], '#a9b6ba', ...SERVICE_LEVELS.flatMap((level, k) => [k, LOS_COLORS[level]])] as ExpressionSpecification)
          : view === 'bus'
            ? interpolate(BUS_STOPS)
            : interpolate(DELTA_STOPS)
  // Off-street cycle paths carry no cars nor buses: outside the bike view they show as pale paths, not as empty streets.
  const path: ExpressionSpecification = view === 'bike' ? byView : ['case', ['get', 'path'], PATH_COLOR, byView]
  return ['case', ['!', ['get', 'open']], '#5b6669', path]
}

/** Width grows with the volume shown and with zoom. `extra` widens it, for the selection halo. */
export function widthExpression(extra = 0): ExpressionSpecification {
  const byVolume = (scale: number): ExpressionSpecification => [
    'interpolate',
    ['linear'],
    ['get', 'w'],
    0,
    1 * scale + extra,
    100,
    1.8 * scale + extra,
    500,
    3.4 * scale + extra,
    1500,
    6 * scale + extra,
    3500,
    9 * scale + extra,
  ]
  return ['interpolate', ['linear'], ['zoom'], 13, byVolume(0.6), 16, byVolume(1), 18, byVolume(1.8)]
}

/** Two-way segments draw each direction on its own side of the centreline (right-hand traffic). Zoom must stay at the top level. */
export function offsetExpression(): ExpressionSpecification {
  const side = (px: number): ExpressionSpecification => ['case', ['get', 'twoWay'], px, 0]
  return ['interpolate', ['linear'], ['zoom'], 13, side(1.2), 16, side(3), 18, side(7)]
}

export const BUILDING_COLORS = {
  residential: '#cdd6da',
  commercial: '#f1d49a',
  industrial: '#bcc8a9',
  other: '#e1dfdb',
} as const

/** One neutral tint at sector scale, where the load of the streets is what counts; a colour per kind at close zoom. */
export function buildingColorExpression(): ExpressionSpecification {
  const { residential, commercial, industrial, other } = BUILDING_COLORS
  return ['step', ['zoom'], other, CLOSE_ZOOM, ['match', ['get', 'kind'], 'residential', residential, 'commercial', commercial, 'industrial', industrial, other]]
}

/** Direction arrows at sector scale: first lane of the street under the pointer and of the one selected. */
export const arrowFilter = (hovered: number | null, selected: number | null): FilterSpecification => [
  'all',
  ['==', ['get', 'lane'], 0],
  ['in', ['get', 'seg'], ['literal', [hovered, selected].filter((seg) => seg !== null)]],
]

export const BUILDING_LABELS = {
  residential: 'Résidentiel',
  commercial: 'Commerce et bureaux',
  industrial: 'Industriel',
  other: 'Autre (institution, mixte, non précisé)',
} as const
