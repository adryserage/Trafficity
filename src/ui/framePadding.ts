export type Side = 'top' | 'right' | 'bottom' | 'left'

/** A panel lying over the map, in pixels from the map's top-left corner, and the side of the map it takes up. */
export interface MapPanel {
  side: Side
  /** Another side it can be counted on, when that leaves a better zone. */
  altSide?: Side
  /** The card of the selected element. */
  card?: boolean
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

type Box = Pick<MapPanel, Side>

/** Whether a box on screen lies, even in part, under a panel. */
export function underPanel(box: Box, panels: readonly MapPanel[]): boolean {
  return panels.some((p) => box.left < p.right && box.right > p.left && box.top < p.bottom && box.bottom > p.top)
}

/** Margins for `fitBounds`, so that the framed zone stays clear of the panels. */
export function framePadding(width: number, height: number, panels: readonly MapPanel[]): Record<Side, number> {
  const first = sideMargins(width, height, panels)
  if (!panels.some((p) => p.altSide)) return first
  const second = sideMargins(width, height, panels.map((p) => ({ ...p, side: p.altSide ?? p.side })))
  // A zone clear of every panel comes first, then the larger one.
  const score = (m: Record<Side, number>) => {
    const zone = { left: m.left, top: m.top, right: width - m.right, bottom: height - m.bottom }
    return (zone.right - zone.left) * (zone.bottom - zone.top) + (underPanel(zone, panels) ? 0 : width * height)
  }
  return score(second) > score(first) ? second : first
}

/** The margins that clear each panel from its side. */
function sideMargins(width: number, height: number, panels: readonly MapPanel[]): Record<Side, number> {
  const wanted: Record<Side, number> = { top: BASE_PADDING, right: BASE_PADDING, bottom: BASE_PADDING, left: BASE_PADDING }
  for (const p of panels) {
    const depth = { top: p.bottom, right: width - p.left, bottom: height - p.top, left: p.right }[p.side]
    wanted[p.side] = Math.max(wanted[p.side], depth + PANEL_GAP)
  }
  const [left, right] = fitAxis(width, wanted.left, wanted.right)
  const [top, bottom] = fitAxis(height, wanted.top, wanted.bottom)
  return { top, right, bottom, left }
}

/** Whether a box on screen, in pixels from the map's top-left corner, goes past the zone that `padding` leaves free. */
export function leavesFreeZone(box: Box, width: number, height: number, padding: Record<Side, number>): boolean {
  return box.left < padding.left || box.top < padding.top || box.right > width - padding.right || box.bottom > height - padding.bottom
}

/** The panels shown over the map right now, measured in the page. */
export function mapPanels(map: HTMLElement): MapPanel[] {
  const stage = map.parentElement!
  const origin = map.getBoundingClientRect()
  // An open legend makes the view controls a tall column: framing beside it keeps far more of the map than framing above it.
  // The controls above the legend are wider than it: on a narrow map, the zone lies beside the legend and below them.
  const legendOpen = stage.querySelector<HTMLElement>('.legend[open]')?.offsetHeight
  const selectors: [string, Side, Side?][] = [
    ['.map-controls > :not(.legend)', legendOpen ? 'left' : 'bottom', legendOpen ? 'top' : undefined],
    ['.map-controls > .legend', legendOpen ? 'left' : 'bottom'],
    ['.timeline', 'bottom'],
    ['.maplibregl-ctrl-top-right > *', 'right'],
    ['.sim-clock', 'top'],
  ]
  const panels = (elements: Iterable<Element>, side: Side, altSide?: Side) =>
    [...elements]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ side, altSide, left: r.left - origin.left, top: r.top - origin.top, right: r.right - origin.left, bottom: r.bottom - origin.top }))
  // The card sits beside the stage. On a narrow window it lies over the map; as a column it covers nothing.
  const card = panels(stage.parentElement?.querySelectorAll('.inspector') ?? [], 'left').filter((p) => p.right > 0 && p.left < origin.width && p.bottom > 0 && p.top < origin.height).map((p) => ({ ...p, card: true }))
  return [...selectors.flatMap(([selector, side, altSide]) => panels(stage.querySelectorAll(selector), side, altSide)), ...card]
}
