import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { distToSegment, LocalProjection } from './geo'
import { buildNetwork, mergeResponses, streetsQuery, type OverpassResponse } from './osm'
import type { LngLat } from './types'

const bbox: [number, number, number, number] = [-73.58, 45.52, -73.57, 45.53]
const way = (id: number, nodes: number[], geometry: [number, number][], tags: Record<string, string>) => ({
  type: 'way' as const,
  id,
  nodes,
  geometry: geometry.map(([lon, lat]) => ({ lon, lat })),
  tags: { highway: 'primary', ...tags },
})
const node = (id: number, lon: number, lat: number, tags: Record<string, string>) => ({ type: 'node' as const, id, lon, lat, tags })

// Three streets, each 200 m long and apart from the others.
const response: OverpassResponse = {
  elements: [
    way(1, [1, 2], [[-73.578, 45.522], [-73.5755, 45.522]], { name: 'Rue A', busway: 'lane' }),
    way(2, [3, 4], [[-73.578, 45.525], [-73.5755, 45.525]], { name: 'Rue B', oneway: 'yes', lanes: '3', 'lanes:bus': '1' }),
    way(3, [5, 6], [[-73.578, 45.528], [-73.5755, 45.528]], { name: 'Rue C' }),
    way(4, [7, 8], [[-73.5775, 45.5245], [-73.5775, 45.5255]], { name: 'Rue D', 'busway:right': 'lane' }),
    way(5, [9, 12], [[-73.578, 45.5265], [-73.5755, 45.5265]], { name: 'Rue E', oneway: 'yes', busway: 'opposite_lane', lanes: '2' }),
    node(10, -73.5775, 45.5251, { highway: 'crossing', crossing: 'traffic_signals' }),
    node(11, -73.5, 45.5, { highway: 'crossing' }),
  ],
}

describe('streetsQuery', () => {
  it('asks for crossings along with signals and stops', () => {
    expect(streetsQuery(bbox)).toContain('traffic_signals|stop|crossing')
  })
})

describe('bus lanes and crossings from OSM', () => {
  const net = buildNetwork(response, bbox)
  const byName = (n: string) => net.segments.find((s) => s.name === n)!

  it('reads busway=lane on a two-way street as one bus lane per direction', () => {
    const a = byName('Rue A')
    expect([a.busLanesForward, a.busLanesBackward]).toEqual([1, 1])
  })
  it('takes lanes:bus out of a one-way street with a mapped lane count', () => {
    const b = byName('Rue B')
    expect([b.lanesForward, b.lanesBackward]).toEqual([2, 0])
    expect([b.busLanesForward, b.busLanesBackward]).toEqual([1, 0])
  })
  it('reads busway:right=lane as a forward bus lane', () => {
    expect(byName('Rue D').busLanesForward).toBe(1)
  })
  it('keeps a contraflow bus lane of a one-way street in the opposing direction', () => {
    const e = byName('Rue E')
    expect([e.busLanesForward, e.busLanesBackward]).toEqual([0, 1])
    expect(e.lanesForward).toBe(2)
  })
  it('leaves a street with no bus tag as before', () => {
    const c = byName('Rue C')
    expect(c.busLanesForward).toBeUndefined()
    expect(c.busLanesBackward).toBeUndefined()
    expect(c.lanesForward).toBe(c.lanesBackward)
  })
  it('keeps the class default lane count when OSM maps a bus lane but no lane count', () => {
    const plain = buildNetwork({ elements: [way(1, [1, 2], [[-73.578, 45.522], [-73.5755, 45.522]], { name: 'X' })] }, bbox)
    expect(byName('Rue A').lanesForward).toBe(plain.segments[0].lanesForward)
  })
  it('keeps a crossing inside the sector out of activityPoints and ties it to the nearest street', () => {
    expect(net.activityPoints).toEqual([])
    expect(net.crossings).toHaveLength(1)
    expect(net.crossings![0]).toMatchObject({ kind: 'traffic_signals', signalised: true })
    expect(net.crossings![0].segId).toBeGreaterThanOrEqual(0)
  })
})

describe('a pedestrian crossing as close to two streets', () => {
  type Element = OverpassResponse['elements'][number]
  const LON0 = -73.6
  const LAT0 = 45.5
  const STEP = 0.0015
  const area: [number, number, number, number] = [LON0 - STEP, LAT0 - STEP, LON0 + 4 * STEP, LAT0 + 2 * STEP]
  const proj = new LocalProjection((area[0] + area[2]) / 2, (area[1] + area[3]) / 2)
  const JUNCTION = 1

  const street = (id: number, points: { ref: number; at: LngLat }[], highway = 'residential') =>
    way(id, points.map((p) => p.ref), points.map((p) => p.at), { highway })
  const crossing = (id: number, [lon, lat]: LngLat) => node(id, lon, lat, { highway: 'crossing' })
  const shuffled = <T>(items: T[]) => fc.shuffledSubarray(items, { minLength: items.length })
  const wayIds = (n: number) => fc.uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { minLength: n, maxLength: n })

  /** The street of each crossing, named by way and shape: indices change with the order of the streets. */
  const tied = (elements: Element[]) => {
    const net = buildNetwork({ elements }, area)
    return net
      .crossings!.map(({ at, segId }) => {
        const sg = net.segments[segId]
        return { at, street: sg ? { wayId: sg.wayId, coords: sg.coords } : null }
      })
      .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1])
  }

  /** Two to four streets leaving the junction a quarter turn apart, each drawn from or towards it, or through it. */
  const offset = fc.double({ min: 0, max: STEP, noNaN: true })
  const arms = fc.integer({ min: 2, max: 4 }).chain((n) =>
    fc.record({ x: offset, y: offset, ids: wayIds(n), towards: fc.array(fc.boolean(), { minLength: n, maxLength: n }), through: fc.boolean() }),
  )
  const junctionCase = arms.chain(({ x, y, ids, towards, through }) => {
    const at: LngLat = [LON0 + x, LAT0 + y]
    const turns = [[1, 0], [0, 1], [-1, 0], [0, -1]]
    const end = (i: number) => ({ ref: 10 + i, at: [at[0] + turns[i][0] * 0.5 * STEP, at[1] + turns[i][1] * 0.5 * STEP] as LngLat })
    const middle = { ref: JUNCTION, at }
    // The first street may go on to the opposite side: it is then cut in two pieces at the junction.
    const cut = through && ids.length < 3
    const streets = ids.map((id, i) => (i === 0 && cut ? street(id, [end(0), middle, end(2)]) : street(id, towards[i] ? [end(i), middle] : [middle, end(i)])))
    const smallest = Math.min(...ids)
    // On the cut street, the first piece along the way starts at its first point.
    const first = cut && smallest === ids[0] ? end(0).at : undefined
    return fc.record({ streets: fc.constant(streets), other: shuffled(streets), device: fc.constant(crossing(900, at)), smallest: fc.constant(smallest), first: fc.constant(first) })
  })

  it('does not depend on the order of the streets', async () => {
    await fc.assert(
      fc.property(junctionCase, ({ streets, other, device }) => {
        expect(tied([...other, device])).toEqual(tied([...streets, device]))
      }),
    )
  })

  it('goes to the smallest way id, on the first piece along that way', async () => {
    await fc.assert(
      fc.property(junctionCase, ({ other, device, smallest, first }) => {
        const [{ street: held }] = tied([...other, device])
        expect(held!.wayId).toBe(smallest)
        if (first) expect(held!.coords[0]).toEqual(first)
      }),
    )
  })

  // Offsets in powers of two, so that both junctions are at the very same distance from the crossing.
  const UNIT = 2 ** -16
  const middleLon = -73.5
  const tieArea: [number, number, number, number] = [middleLon - 512 * UNIT, LAT0 - 512 * UNIT, middleLon + 512 * UNIT, LAT0 + 512 * UNIT]
  /** A crossing halfway between two junctions of three streets each, up to 34 m away on either side, drawn from or towards them. */
  const six = fc.array(fc.boolean(), { minLength: 6, maxLength: 6 })
  const betweenJunctions = fc.record({ half: fc.integer({ min: 1, max: 28 }), ids: wayIds(6), towards: six }).chain(({ half, ids, towards }) => {
    const streets = [-1, 1].flatMap((side, j) => {
      const lon = middleLon + side * half * UNIT
      const middle = { ref: JUNCTION + j, at: [lon, LAT0] as LngLat }
      const ends: LngLat[] = [[lon, LAT0 - 128 * UNIT], [lon, LAT0 + 128 * UNIT], [lon + side * 128 * UNIT, LAT0]]
      return ends.map((at, i) => {
        const end = { ref: 10 + 3 * j + i, at }
        return street(ids[3 * j + i], towards[3 * j + i] ? [end, middle] : [middle, end])
      })
    })
    return fc.record({ streets: fc.constant(streets), other: shuffled(streets), device: fc.constant(crossing(900, [middleLon, LAT0])) })
  })

  it('is the same crossing in every field halfway between two junctions, whatever the order of the streets', async () => {
    // The index of a street changes with the order: it is replaced by its way and shape.
    const read = (elements: Element[]) => {
      const net = buildNetwork({ elements }, tieArea)
      return net.crossings!.map(({ segId, ...rest }) => ({ ...rest, street: { wayId: net.segments[segId].wayId, coords: net.segments[segId].coords } }))
    }
    await fc.assert(
      fc.property(betweenJunctions, ({ streets, other, device }) => {
        expect(read([...other, device])).toEqual(read([...streets, device]))
      }),
    )
  })

  /** A street parallel to the equator, `metres` north of `spot`. */
  const spot: LngLat = [LON0 + STEP, LAT0]
  const parallel = (id: number, metres: number) => {
    const lat = spot[1] + metres / proj.y((area[1] + area[3]) / 2 + 1)
    return street(id, [{ ref: 2 * id + 10, at: [LON0, lat] }, { ref: 2 * id + 11, at: [LON0 + 2 * STEP, lat] }])
  }

  it('counts as a tie 1 mm at most beyond the nearest street, whatever the order', async () => {
    // Steps under 1 mm chain: the third street is within 1 mm of the second but not of the nearest.
    const step = fc.oneof(fc.double({ min: 0, max: 0.0009, noNaN: true }), fc.double({ min: 0.0011, max: 2, noNaN: true }))
    const lines = fc
      .record({ nearest: fc.double({ min: 0, max: 28, noNaN: true }), steps: fc.array(step, { minLength: 1, maxLength: 3 }), ids: wayIds(4) })
      .map(({ nearest, steps, ids }) => {
        const metres = steps.reduce((list, s) => [...list, list[list.length - 1] + s], [nearest])
        return metres.map((m, i) => ({ id: ids[i], beyond: m - nearest, element: parallel(ids[i], m) }))
      })
      // A street too close to the 1 mm limit would be decided by rounding.
      .filter((list) => list.every((l) => Math.abs(l.beyond - 0.001) > 0.00005))
    await fc.assert(
      fc.property(lines.chain((list) => fc.tuple(fc.constant(list), shuffled(list))), ([list, other]) => {
        const expected = Math.min(...list.filter((l) => l.beyond < 0.001).map((l) => l.id))
        expect(tied([...other.map((l) => l.element), crossing(900, spot)])[0].street!.wayId).toBe(expected)
      }),
    )
  })

  it('has no street from 35 m, tie or not', async () => {
    const metres = fc.double({ min: 34.99, max: 35.01, noNaN: true }).filter((m) => Math.abs(m - 35) > 0.00001)
    await fc.assert(
      fc.property(metres, metres, (a, b) => {
        const near = [{ id: 2, m: a }, { id: 1, m: b }].filter((l) => l.m < 35)
        const min = Math.min(...near.map((l) => l.m))
        // Between 0.9 and 1.1 mm of each other, rounding decides.
        fc.pre(near.every((l) => Math.abs(l.m - min - 0.001) > 0.0001))
        const [{ street: held }] = tied([parallel(2, a), parallel(1, b), crossing(900, spot)])
        expect(held?.wayId).toBe(near.length ? Math.min(...near.filter((l) => l.m - min < 0.001).map((l) => l.id)) : undefined)
      }),
    )
  })

  /** Streets and cycle paths between points of a coarse grid, which they share, and crossings on and around those points. */
  const gridPoint = fc.record({ col: fc.integer({ min: 0, max: 3 }), row: fc.integer({ min: 0, max: 1 }) })
  const onGrid = ({ col, row }: { col: number; row: number }): LngLat => [LON0 + col * 0.4 * STEP, LAT0 + row * 0.4 * STEP]
  const gridStreets = fc
    .uniqueArray(
      fc.record({
        id: fc.integer({ min: 1, max: 1000 }),
        points: fc.uniqueArray(gridPoint, { selector: (p) => `${p.col},${p.row}`, minLength: 2, maxLength: 4 }),
        highway: fc.constantFrom('residential', 'primary', 'cycleway'),
      }),
      { selector: (s) => s.id, minLength: 1, maxLength: 6 },
    )
    .map((list) => list.map((s) => street(s.id, s.points.map((p) => ({ ref: 10 + p.col * 2 + p.row, at: onGrid(p) })), s.highway)))
  const around = fc.record({ x: fc.double({ min: -0.4, max: 1.6, noNaN: true }), y: fc.double({ min: -0.4, max: 0.8, noNaN: true }) })
  const spots = fc.array(fc.oneof(gridPoint.map(onGrid), around.map(({ x, y }): LngLat => [LON0 + x * STEP, LAT0 + y * STEP])), { minLength: 1, maxLength: 8 })
  const grid = fc.record({ streets: gridStreets, spots }).chain(({ streets, spots }) => {
    const devices = spots.map((p, i) => crossing(900 + i, p))
    return fc.record({ streets: fc.constant(streets), other: shuffled(streets), spots: fc.constant(spots), devices: fc.constant(devices) })
  })

  it('goes only to a car street, 1 mm at most beyond the nearest and under 35 m, and has none otherwise', async () => {
    await fc.assert(
      fc.property(grid, ({ other, devices }) => {
        const net = buildNetwork({ elements: [...other, ...devices] }, area)
        net.segments.forEach((s, i) => expect(s.id).toBe(i))
        const cars = net.segments.filter((s) => s.roadClass !== 'cycleway')
        for (const { at, segId } of net.crossings!) {
          const reach = (coords: LngLat[]) => Math.min(...coords.slice(1).map((c, i) => distToSegment(at, coords[i], c, proj)))
          const nearest = Math.min(...cars.map((s) => reach(s.coords)))
          if (!(nearest < 35)) {
            expect(segId).toBe(-1)
            continue
          }
          const held = net.segments[segId]
          expect(held.roadClass).not.toBe('cycleway')
          expect(reach(held.coords)).toBeLessThanOrEqual(nearest + 0.001)
          expect(reach(held.coords)).toBeLessThan(35)
        }
      }),
    )
  })

  it('gives one crossing per node of the sector, repeated or not, whatever the order of the streets', async () => {
    const outside = crossing(899, [area[2] + STEP, LAT0])
    await fc.assert(
      fc.property(grid, ({ streets, other, spots, devices }) => {
        const expected = spots.map((p) => p.join()).sort()
        for (const order of [streets, other]) {
          const net = buildNetwork({ elements: [...order, ...devices, ...devices, outside] }, area)
          expect(net.crossings!.map((c) => c.at.join()).sort()).toEqual(expected)
        }
      }),
    )
  })

  it('reads one cell and the same cell merged alike, streets in any order', async () => {
    await fc.assert(
      fc.property(grid, ({ other, devices }) => {
        const elements = [...other, ...devices]
        expect(tied(mergeResponses([{ elements }]).elements)).toEqual(tied(elements))
      }),
    )
  })
})

// The streets are filed in 100 m cells of the projection, which starts at the centre of the area.
describe('a pedestrian crossing and the streets of the cells around it', () => {
  const area: [number, number, number, number] = [-73.61, 45.49, -73.59, 45.51]
  const proj = new LocalProjection((area[0] + area[2]) / 2, (area[1] + area[3]) / 2)
  const lonM = proj.x((area[0] + area[2]) / 2 + 1)
  const latM = proj.y((area[1] + area[3]) / 2 + 1)
  const lngLat = ([x, y]: [number, number]): LngLat => [(area[0] + area[2]) / 2 + x / lonM, (area[1] + area[3]) / 2 + y / latM]

  /** Metres on both sides of the origin, often on or next to a cell limit, or a reach away from one. */
  const metre = fc.oneof(
    fc.double({ min: -450, max: 450, noNaN: true }),
    fc.record({ cell: fc.integer({ min: -4, max: 4 }), off: fc.constantFrom(-35, -15, -0.001, -1e-7, 0, 1e-7, 0.001, 15, 35) }).map(({ cell, off }) => cell * 100 + off),
  )
  const point = fc.tuple(metre, metre)
  /** Pieces of any length, across several cells too, some of length zero. */
  const shape = fc
    .record({ points: fc.array(point, { minLength: 2, maxLength: 4 }), repeated: fc.nat(3) })
    .map(({ points, repeated }) => points.flatMap((p, i) => (i === repeated ? [p, p] : [p])))
  const shapes = fc.array(fc.record({ points: shape, highway: fc.constantFrom('residential', 'primary', 'cycleway') }), { minLength: 1, maxLength: 8 })
  /** A point beside a piece, anywhere along it, up to a little past the reach. */
  const beside = fc.record({ street: fc.nat(), piece: fc.nat(), t: fc.double({ min: 0, max: 1, noNaN: true }), off: fc.double({ min: -40, max: 40, noNaN: true }) })
  const world = fc.record({ shapes, beside: fc.array(beside, { minLength: 1, maxLength: 8 }), anywhere: fc.array(point, { maxLength: 4 }) })

  it('goes to the street a reading of every street picks, none included', async () => {
    await fc.assert(
      fc.property(world, ({ shapes, beside, anywhere }) => {
        const streets = shapes.map(({ points, highway }, i) =>
          way(i + 1, points.map((_, k) => 100 * (i + 1) + k), points.map(lngLat), { highway }),
        )
        const near = beside.map(({ street, piece, t, off }): [number, number] => {
          const { points } = shapes[street % shapes.length]
          const k = piece % (points.length - 1)
          const [[ax, ay], [bx, by]] = [points[k], points[k + 1]]
          const length = Math.hypot(bx - ax, by - ay) || 1
          return [ax + t * (bx - ax) - (off * (by - ay)) / length, ay + t * (by - ay) + (off * (bx - ax)) / length]
        })
        const devices = [...near, ...anywhere].map((p, i) => {
          const [lon, lat] = lngLat(p)
          return node(9000 + i, lon, lat, { highway: 'crossing' })
        })
        const net = buildNetwork({ elements: [...streets, ...devices] }, area)
        const cars = net.segments.filter((s) => s.roadClass !== 'cycleway')
        for (const { at, segId } of net.crossings!) {
          const reached = cars
            .map((s) => ({ s, d: Math.min(...s.coords.slice(1).map((c, i) => distToSegment(at, s.coords[i], c, proj))) }))
            .filter((r) => r.d < 35)
          const limit = Math.min(...reached.map((r) => r.d)) + 0.001
          const expected = reached.filter((r) => r.d <= limit).sort((a, b) => a.s.wayId - b.s.wayId)[0]
          expect(segId).toBe(expected?.s.id ?? -1)
        }
      }),
      { numRuns: 300 },
    )
  })

  it('goes to the smallest way id between two streets filed in different cells', async () => {
    const limit = fc.integer({ min: -4, max: 4 }).map((cell) => cell * 100)
    const ids = fc.uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { minLength: 2, maxLength: 2 })
    // The crossing is on a cell limit, each street the same distance away on its own side of it.
    const gap = fc.double({ min: 0.01, max: 34, noNaN: true })
    await fc.assert(
      fc.property(limit, gap, ids, fc.boolean(), (y, apart, [one, two], upsideDown) => {
        const line = (id: number, north: number) => way(id, [2 * id, 2 * id + 1], [lngLat([-300, north]), lngLat([300, north])], {})
        const streets = [line(one, y - apart), line(two, y + apart)]
        const [lon, lat] = lngLat([0, y])
        const net = buildNetwork({ elements: [...(upsideDown ? streets.reverse() : streets), node(9000, lon, lat, { highway: 'crossing' })] }, area)
        expect(net.segments[net.crossings![0].segId].wayId).toBe(Math.min(one, two))
      }),
    )
  })

  it('goes to the first piece along a way cut on a cell limit', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: -3, max: 3 }), fc.boolean(), (cell, eastwards) => {
        const x = cell * 100
        const ends = [lngLat([x - 80, 0]), lngLat([x + 80, 0])]
        const [from, to] = eastwards ? ends : [ends[1], ends[0]]
        const through = way(1, [1, 2, 3], [from, lngLat([x, 0]), to], {})
        const across = way(2, [4, 2, 5], [lngLat([x, -80]), lngLat([x, 0]), lngLat([x, 80])], {})
        const [lon, lat] = lngLat([x, 0])
        const net = buildNetwork({ elements: [across, through, node(9000, lon, lat, { highway: 'crossing' })] }, area)
        const held = net.segments[net.crossings![0].segId]
        expect([held.wayId, held.coords[0]]).toEqual([1, from])
      }),
    )
  })

  it('keeps every street inside the sector, however far a vertex of its way is', async () => {
    const far = fc.tuple(fc.double({ min: -180, max: 180, noNaN: true }), fc.double({ min: -85, max: 85, noNaN: true }))
    await fc.assert(
      fc.property(far, (away) => {
        const street = way(1, [1, 2, 3], [lngLat([-50, 0]), lngLat([50, 0]), away], {})
        const [lon, lat] = lngLat([0, 5])
        const net = buildNetwork({ elements: [street, node(9000, lon, lat, { highway: 'crossing' })] }, area)
        for (const [x, y] of net.segments.flatMap((s) => s.coords)) {
          expect(x).toBeGreaterThanOrEqual(area[0] - 1e-9)
          expect(x).toBeLessThanOrEqual(area[2] + 1e-9)
          expect(y).toBeGreaterThanOrEqual(area[1] - 1e-9)
          expect(y).toBeLessThanOrEqual(area[3] + 1e-9)
        }
        expect(net.crossings![0].segId).toBeGreaterThanOrEqual(0)
      }),
    )
  })
})
