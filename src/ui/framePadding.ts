export type Side = 'top' | 'right' | 'bottom' | 'left'

/** A panel lying over the map, in pixels from the map's top-left corner, and the side of the map it takes up. */
export interface MapPanel {
  side: Side
  left: number
  top: number
  right: number
  bottom: number
}

/** Margin kept on a side without a panel. */
export const BASE_PADDING = 40
/** Space between a panel and the framed zone. */
export const PANEL_GAP = 12
/** Share of the map the framed zone keeps in each direction, however large the panels are. */
export const MIN_ZONE_SHARE = 0.25

/** The two margins of one axis, shrunk toward the base margin when the panels leave too little of the map. */
function fitAxis(size: number, before: number, after: number): [number, number] {
  const room = size * (1 - MIN_ZONE_SHARE)
  if (before + after <= room) return [before, after]
  const floor = Math.min(BASE_PADDING, room / 2)
  const ratio = (room - 2 * floor) / (before - floor + (after - floor))
  return [floor + (before - floor) * ratio, floor + (after - floor) * ratio]
}

/** Margins for `fitBounds`, so that the framed zone stays clear of the panels. */
export function framePadding(width: number, height: number, panels: readonly MapPanel[]): Record<Side, number> {
  const wanted: Record<Side, number> = { top: BASE_PADDING, right: BASE_PADDING, bottom: BASE_PADDING, left: BASE_PADDING }
  for (const p of panels) {
    const depth = { top: p.bottom, right: width - p.left, bottom: height - p.top, left: p.right }[p.side]
    wanted[p.side] = Math.max(wanted[p.side], depth + PANEL_GAP)
  }
  const [left, right] = fitAxis(width, wanted.left, wanted.right)
  const [top, bottom] = fitAxis(height, wanted.top, wanted.bottom)
  return { top, right, bottom, left }
}

/** The panels shown over the map right now, measured in the page. */
export function mapPanels(map: HTMLElement): MapPanel[] {
  const stage = map.parentElement!
  const origin = map.getBoundingClientRect()
  // An open legend makes the view controls a tall column: framing beside it keeps far more of the map than framing above it.
  const legendOpen = stage.querySelector<HTMLElement>('.legend[open]')?.offsetHeight
  const selectors: [string, Side][] = [
    ['.map-controls > *', legendOpen ? 'left' : 'bottom'],
    ['.timeline', 'bottom'],
    ['.maplibregl-ctrl-top-right > *', 'right'],
    ['.sim-clock', 'top'],
  ]
  return selectors.flatMap(([selector, side]) =>
    [...stage.querySelectorAll(selector)]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ side, left: r.left - origin.left, top: r.top - origin.top, right: r.right - origin.left, bottom: r.bottom - origin.top })),
  )
}
