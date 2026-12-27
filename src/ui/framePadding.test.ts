import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { BASE_PADDING, framePadding, leavesFreeZone, MIN_ZONE_SHARE, type MapPanel, type Side } from './framePadding'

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
  it('keeps the framed zone clear of every panel', () => {
    fc.assert(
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

  it('always leaves a zone with a positive width and height, even under panels larger than the map', () => {
    fc.assert(
      fc.property(scene(3), ({ width, height, panels }) => {
        const m = framePadding(width, height, panels)
        for (const side of SIDES) expect(m[side]).toBeGreaterThanOrEqual(0)
        expect(width - m.left - m.right).toBeGreaterThanOrEqual(width * MIN_ZONE_SHARE - 1e-6)
        expect(height - m.top - m.bottom).toBeGreaterThanOrEqual(height * MIN_ZONE_SHARE - 1e-6)
      }),
      { numRuns: 500 },
    )
  })

  it('keeps at least the base margin on each side when the map has room for it', () => {
    const roomy = Math.ceil((2 * BASE_PADDING) / (1 - MIN_ZONE_SHARE))
    fc.assert(
      fc.property(scene(3, roomy), ({ width, height, panels }) => {
        const m = framePadding(width, height, panels)
        for (const side of SIDES) expect(m[side]).toBeGreaterThanOrEqual(BASE_PADDING - 1e-6)
      }),
      { numRuns: 500 },
    )
  })

  it('never shrinks the margin of a side when a panel on that side grows', () => {
    fc.assert(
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

  it('never reports a box, or a point, inside the free zone', () => {
    fc.assert(
      fc.property(framed, fc.boolean(), ({ width, height, padding, box }, point) => {
        const b = point ? { ...box, right: box.left, bottom: box.top } : box
        expect(leavesFreeZone(b, width, height, padding)).toBe(false)
      }),
      { numRuns: 500 },
    )
  })

  it('always reports a box, or a point, that goes past one side', () => {
    fc.assert(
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
