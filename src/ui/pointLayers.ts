/** Colours of DESIGN.md that the map and its legend share, then those of the point layers (signals, crossings). */
export const INK = '#1e2a30'
/** Road marking yellow: the selection. Its brown shows where yellow would be too light. */
export const MARKING = '#f2b705'
export const MARKING_INK = '#6b4f00'
const WHITE = '#ffffff'

export const SIGNAL_COLORS = { fill: INK, stroke: WHITE } as const
/** Crosswalks: white bars on the street, and a white point outlined in ink where no street carries the crossing. */
export const CROSSING_COLORS = { bar: WHITE, stroke: INK } as const
/** Legend swatch of a crosswalk: white bars on asphalt. */
export const CROSSWALK_SWATCH = `repeating-linear-gradient(90deg, ${WHITE} 0 2px, #6f7a80 2px 4px)`
/** Crosswalk bars are drawn at their real width, so they only show once the streets are drawn at theirs. */
export const CROSSINGS_MIN_ZOOM = 17

export type PointLayer = 'signals' | 'crossings'

export interface PointLegendEntry {
  layer: PointLayer
  label: string
  fill: string
  stroke: string
}

const SIGNAL_ENTRY: PointLegendEntry = { layer: 'signals', label: 'Feu de circulation', ...SIGNAL_COLORS }
const CROSSING_ENTRIES: PointLegendEntry[] = [
  { layer: 'crossings', label: 'Passage piéton (bandes sur la chaussée)', fill: CROSSWALK_SWATCH, stroke: CROSSING_COLORS.stroke },
  { layer: 'crossings', label: 'Passage piéton hors d’une rue', fill: CROSSING_COLORS.bar, stroke: CROSSING_COLORS.stroke },
]

/** Legend entries of the point layers the map draws: signals in every view, crossings only when the box is ticked. */
export function pointLegend(showCrossings: boolean): PointLegendEntry[] {
  return showCrossings ? [SIGNAL_ENTRY, ...CROSSING_ENTRIES] : [SIGNAL_ENTRY]
}
