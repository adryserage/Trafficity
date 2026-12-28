import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { BASE_PADDING, framePadding, leavesFreeZone, MIN_ZONE_SHARE, type MapPanel, type Side, underPanel } from './framePadding'

const SIDES: Side[] = ['top', 'right', 'bottom', 'left']

/** A panel against one side of the map: `depth` from that side, anywhere along it. */
function panel(width: number, height: number, side: Side, depth: number, from: number, to: number): MapPanel {
  const along = side === 'top' || side === 'bottom' ? width : height
  const [a, b] = [Math.min(from, to) * along, Math.max(from, to) * along]
  if (side === 'top') return { side, left: a, right: b, top: 0, bottom: depth }
  if (side === 'bottom') return { side, left: a, right: b, top: height - depth, bottom: height }
  if (side === 'left') return { side, left: 0, right: depth, top: a, bottom: b }
  return { side, left: width - depth, right: width, top: a, bottom: b }
}

const size = fc.integer({ min: 1, max: 4000 })
const share = fc.double({ min: 0, max: 1, noNaN: true })
/** A map and its panels; `reach` bounds their depth, as a share of the map. */
const scene = (reach: number, minSize = 1) =>
  fc
    .record({
      width: fc.integer({ min: minSize, max: 4000 }),
      height: fc.integer({ min: minSize, max: 4000 }),
      specs: fc.array(fc.record({ side: fc.constantFrom(...SIDES), depth: share, from: share, to: share }), { maxLength: 8 }),
    })
    .map(({ width, height, specs }) => ({
      width,
      height,
      panels: specs.map((s) => panel(width, height, s.side, s.depth * reach * (s.side === 'top' || s.side === 'bottom' ? height : width), s.from, s.to)),
    }))

describe('framePadding', () => {
  it('keeps the framed zone clear of every panel', async () => {
    await fc.assert(
      // Panels up to a quarter of the map on each side, on a map large enough for their gap: they always fit.
      fc.property(scene(0.25, 200), ({ width, height, panels }) => {
        const m = framePadding(width, height, panels)
        for (const p of panels) {
          const apart = p.right <= m.left + 1e-6 || p.left >= width - m.right - 1e-6 || p.bottom <= m.top + 1e-6 || p.top >= height - m.bottom - 1e-6
          expect(apart).toBe(true)
        }
      }),
      { numRuns: 500 },
    )
  })

  it('always leaves a zone with a positive width and height, even under panels larger than the map', async () => {
    await fc.assert(
      fc.property(scene(3), ({ width, height, panels }) => {
        const m = framePadding(width, height, panels)
        for (const side of SIDES) expect(m[side]).toBeGreaterThanOrEqual(0)
        expect(width - m.left - m.right).toBeGreaterThanOrEqual(width * MIN_ZONE_SHARE - 1e-6)
        expect(height - m.top - m.bottom).toBeGreaterThanOrEqual(height * MIN_ZONE_SHARE - 1e-6)
      }),
      { numRuns: 500 },
    )
  })

  it('keeps at least the base margin on each side when the map has room for it', async () => {
    const roomy = Math.ceil((2 * BASE_PADDING) / (1 - MIN_ZONE_SHARE))
    await fc.assert(
      fc.property(scene(3, roomy), ({ width, height, panels }) => {
        const m = framePadding(width, height, panels)
        for (const side of SIDES) expect(m[side]).toBeGreaterThanOrEqual(BASE_PADDING - 1e-6)
      }),
      { numRuns: 500 },
    )
  })

  it('never shrinks the margin of a side when a panel on that side grows', async () => {
    await fc.assert(
      fc.property(scene(2), size, fc.constantFrom(...SIDES), share, share, ({ width, height, panels }, depth, side, extra, from) => {
        const grown = (d: number) => framePadding(width, height, [...panels, panel(width, height, side, d, from, 1)])[side]
        expect(grown(depth + extra * 1000)).toBeGreaterThanOrEqual(grown(depth) - 1e-6)
      }),
      { numRuns: 500 },
    )
  })

  it('uses the base margin without panels', () => {
    expect(framePadding(1060, 900, [])).toEqual({ top: 40, right: 40, bottom: 40, left: 40 })
  })
})

describe('framePadding with the legend open beside the street card', () => {
  /** The panels measured at 1280 × 800, moved down with the bottom of a taller map. */
  const measured = (width: number, height: number): MapPanel[] => {
    const down = height - 800
    const right = width - 580
    return [
      { side: 'left', altSide: 'top', left: 12, top: 97 + down, right: 452, bottom: 133 + down },
      { side: 'left', altSide: 'top', left: 12, top: 141 + down, right: 160, bottom: 163 + down },
      { side: 'left', left: 12, top: 171 + down, right: 312, bottom: 654 + down },
      { side: 'bottom', left: 12, top: 662 + down, right: width - 12, bottom: 788 + down },
      { side: 'right', left: 541 + right, top: 10, right: 570 + right, bottom: 78 },
      { side: 'right', left: 501 + right, top: 88, right: 570 + right, bottom: 110 },
      { side: 'top', left: 406 + right, top: 12, right: 524 + right, bottom: 40 },
    ]
  }

  it('aims at a zone under no panel, from the 580 px map up', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 580, max: 3000 }), fc.integer({ min: 800, max: 2000 }), (width, height) => {
        const panels = measured(width, height)
        const m = framePadding(width, height, panels)
        expect(underPanel({ left: m.left, top: m.top, right: width - m.right, bottom: height - m.bottom }, panels)).toBe(false)
      }),
      { numRuns: 500, examples: [[580, 800]] },
    )
  })

  it('reports the street left under the view buttons', () => {
    const panels = measured(580, 800)
    const street = { left: 371, top: 114, right: 483, bottom: 116 }
    expect(underPanel(street, panels)).toBe(true)
    expect(leavesFreeZone(street, 580, 800, framePadding(580, 800, panels))).toBe(true)
  })

  it('keeps the zone beside all the controls when that one is larger', () => {
    expect(framePadding(1800, 1300, measured(1800, 1300)).left).toBe(464)
  })
})

describe('underPanel', () => {
  it('reports a box exactly when it shares a point inside a panel', async () => {
    const at = fc.integer({ min: 0, max: 30 })
    const box = fc.tuple(at, at, at, at).map(([a, b, c, d]) => ({ left: Math.min(a, b), right: Math.max(a, b) + 1, top: Math.min(c, d), bottom: Math.max(c, d) + 1 }))
    await fc.assert(
      fc.property(box, box, (a, b) => {
        let shared = false
        for (let x = a.left; x < a.right; x++) for (let y = a.top; y < a.bottom; y++) shared ||= x >= b.left && x < b.right && y >= b.top && y < b.bottom
        expect(underPanel(a, [{ side: 'left', ...b }])).toBe(shared)
      }),
      { numRuns: 500 },
    )
  })
})

describe('leavesFreeZone', () => {
  const margin = fc.double({ min: 0, max: 300, noNaN: true })
  /** A map with margins that leave a zone, and four positions inside that zone (a point when two are equal). */
  const framed = fc
    .record({ padding: fc.record({ top: margin, right: margin, bottom: margin, left: margin }), zoneWidth: size, zoneHeight: size, xs: fc.tuple(share, share), ys: fc.tuple(share, share) })
    .map(({ padding, zoneWidth, zoneHeight, xs, ys }) => {
      const width = padding.left + zoneWidth + padding.right
      const height = padding.top + zoneHeight + padding.bottom
      const x = (s: number) => Math.min(padding.left + s * zoneWidth, width - padding.right)
      const y = (s: number) => Math.min(padding.top + s * zoneHeight, height - padding.bottom)
      const box = { left: x(Math.min(...xs)), right: x(Math.max(...xs)), top: y(Math.min(...ys)), bottom: y(Math.max(...ys)) }
      return { width, height, padding, box }
    })

  it('never reports a box, or a point, inside the free zone', async () => {
    await fc.assert(
      fc.property(framed, fc.boolean(), ({ width, height, padding, box }, point) => {
        const b = point ? { ...box, right: box.left, bottom: box.top } : box
        expect(leavesFreeZone(b, width, height, padding)).toBe(false)
      }),
      { numRuns: 500 },
    )
  })

  it('always reports a box, or a point, that goes past one side', async () => {
    await fc.assert(
      fc.property(framed, fc.constantFrom(...SIDES), fc.double({ min: 0.001, max: 1000, noNaN: true }), fc.boolean(), ({ width, height, padding, box }, side, over, point) => {
        const b = point ? { ...box, right: box.left, bottom: box.top } : { ...box }
        const edge = { left: padding.left - over, right: width - padding.right + over, top: padding.top - over, bottom: height - padding.bottom + over }[side]
        b[side] = edge
        if (point) b[({ left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const)[side]] = edge
        expect(leavesFreeZone(b, width, height, padding)).toBe(true)
      }),
      { numRuns: 500 },
    )
  })
})
