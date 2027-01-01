import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyEdits, smoothPath } from './graph'
import { haversineM } from './geo'
import { network, STEP } from './engine.fixtures'
import type { Edit, LngLat } from './types'

const shift = fc.double({ min: -STEP / 2, max: STEP / 2, noNaN: true })
const street = fc.constantFrom(...network.segments)

describe('cutting a street whose intersections were moved', () => {
  const moved = street.chain((sg) =>
    fc.record({
      sg: fc.constant(sg),
      moves: fc.tuple(...[sg.from, sg.to].map((node) => fc.record({ kind: fc.constant('moveNode' as const), node: fc.constant(node), lon: shift.map((d) => network.nodes[node].lon + d), lat: shift.map((d) => network.nodes[node].lat + d) }))),
      share: fc.double({ min: 0.1, max: 0.9, noNaN: true }),
    }),
  )

  it('property: the new intersection is where the street shown was clicked', async () => {
    await fc.assert(
      fc.property(moved, ({ sg, moves, share }) => {
        const shown = applyEdits(network, moves).segments[sg.id].coords
        const [a, b] = [shown[0], shown[1]]
        const click: LngLat = [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]
        const edits: Edit[] = [...moves, { kind: 'node', ref: 1_000_000, lon: click[0], lat: click[1], onSeg: sg.id }]
        const cut = applyEdits(network, edits).nodes.at(-1)!
        expect(haversineM([cut.lon, cut.lat], click)).toBeLessThan(0.1)
      }),
    )
  })

  it('leaves the imported network as it was', () => {
    const before = structuredClone(network)
    applyEdits(network, [{ kind: 'moveNode', node: network.segments[0].from, lon: -73.6, lat: 45.5 }])
    expect(network).toEqual(before)
  })
})

describe('smoothPath', () => {
  const point = fc.tuple(fc.integer({ min: -50, max: 50 }), fc.integer({ min: -50, max: 50 })) as fc.Arbitrary<LngLat>

  it('property: a point given several times in a row draws the same street as once', async () => {
    await fc.assert(
      fc.property(fc.array(fc.tuple(point, fc.integer({ min: 1, max: 3 })), { minLength: 2, maxLength: 6 }), (path) => {
        const once = path.map(([p]) => p).filter((p, i, all) => i === 0 || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1])
        fc.pre(once.length > 1)
        expect(smoothPath(path.flatMap(([p, times]) => Array<LngLat>(times).fill(p)))).toEqual(smoothPath(once))
      }),
    )
  })

  it('does not go past the end of a straight street whose last point was clicked twice', () => {
    expect(smoothPath([[0, 0], [10, 0], [10, 0]])).toEqual([[0, 0], [10, 0]])
  })
})
