/** Colours of the point layers (signals, crossings), shared by the map and its legend. */
export const INK = '#1e2a30'
const WHITE = '#ffffff'
const CROSSING_PINK = '#d94f70'
const CROSSING_LIGHT = '#f4f1ea'

export const SIGNAL_COLORS = { fill: INK, stroke: WHITE } as const
export const CROSSING_COLORS = { signalised: CROSSING_PINK, unsignalised: CROSSING_LIGHT, stroke: CROSSING_PINK } as const
export const CROSSINGS_MIN_ZOOM = 15

export type PointLayer = 'signals' | 'crossings'

export interface PointLegendEntry {
  layer: PointLayer
  label: string
  fill: string
  stroke: string
}

const SIGNAL_ENTRY: PointLegendEntry = { layer: 'signals', label: 'Feu de circulation', ...SIGNAL_COLORS }
const CROSSING_ENTRIES: PointLegendEntry[] = [
  { layer: 'crossings', label: 'Passage piéton avec feu', fill: CROSSING_COLORS.signalised, stroke: CROSSING_COLORS.stroke },
  { layer: 'crossings', label: 'Passage piéton sans feu', fill: CROSSING_COLORS.unsignalised, stroke: CROSSING_COLORS.stroke },
]

/** Legend entries of the point layers the map draws: signals in every view, crossings only when the box is ticked. */
export function pointLegend(showCrossings: boolean): PointLegendEntry[] {
  return showCrossings ? [SIGNAL_ENTRY, ...CROSSING_ENTRIES] : [SIGNAL_ENTRY]
}
