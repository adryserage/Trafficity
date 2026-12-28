import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CALMING_SPEED_KMH, DEFAULT_DEMAND } from './demand'
import { distToSegment, haversineM, LocalProjection } from './geo'
import { applyEdits, buildGraph, CREATED_REF } from './graph'
import { buildNetwork, calmingKind, mergeResponses, streetsQuery, type OverpassResponse } from './osm'
import { PARAM_LIMITS } from './paramLimits'
import { CALMING_KINDS, type CalmingKind, type Edit, type LngLat, type Network, type Segment } from './types'

const LAT0 = 45.5
const LON0 = -73.6
const STEP = 0.0015
const bbox: [number, number, number, number] = [LON0 - STEP, LAT0 - STEP, LON0 + 4 * STEP, LAT0 + 2 * STEP]

/** Three streets in a row, each 2 blocks long, with a cross street in the middle so they are separate segments. */
function response(extra: OverpassResponse['elements'] = []): OverpassResponse {
  const at = (lat: number, c: number) => ({ lat: LAT0 + lat * STEP, lon: LON0 + c * STEP })
  const street = (id: number, nodes: number[], geometry: { lat: number; lon: number }[], tags: Record<string, string>) => ({ type: 'way' as const, id, nodes, geometry, tags })
  return {
    elements: [
      street(1, [1, 2, 3], [at(0, 0), at(0, 1), at(0, 2)], { highway: 'residential', name: 'Rue A', maxspeed: '50' }),
      street(2, [4, 2, 5], [at(-0.5, 1), at(0, 1), at(0.5, 1)], { highway: 'residential', name: 'Rue B', maxspeed: '50' }),
      street(3, [6, 3, 7], [at(-0.5, 2), at(0, 2), at(0.5, 2)], { highway: 'residential', name: 'Rue C', maxspeed: '50' }),
      ...extra,
    ],
  }
}

const driveTime = (net: ReturnType<typeof buildNetwork>, name: string) => {
  const g = buildGraph(applyEdits(net, []), 'car', undefined, DEFAULT_DEMAND)
  const id = net.segments.find((s) => s.name === name)!.id
  return g.freeTime[g.slot.findIndex((s) => s >> 1 === id)]
}

describe('traffic calming and level crossings from OSM', () => {
  const bump = { type: 'node' as const, id: 91, lat: LAT0, lon: LON0 + 0.5 * STEP, tags: { traffic_calming: 'bump', highway: 'traffic_calming' } }
  const table = { type: 'node' as const, id: 92, lat: LAT0 + 0.25 * STEP, lon: LON0 + STEP, tags: { traffic_calming: 'table' } }
  const crossing = { type: 'node' as const, id: 93, lat: LAT0, lon: LON0 + 1.5 * STEP, tags: { railway: 'level_crossing' } }

  it('asks Overpass for them', () => {
    const q = streetsQuery(bbox)
    expect(q).toContain('node["traffic_calming"]')
    expect(q).toContain('node["railway"="level_crossing"]')
  })

  it('pins a bump, a table and a level crossing on the right streets', () => {
    const net = buildNetwork(response([bump, table, crossing]), bbox)
    const [a1, a2] = net.segments.filter((s) => s.name === 'Rue A')
    const [first, second] = a1.coords[0][0] < a2.coords[0][0] ? [a1, a2] : [a2, a1]
    expect(first.calming).toBe('bump')
    expect(second.calming).toBeUndefined()
    expect(second.levelCrossings).toBe(1)
    expect(first.levelCrossings).toBeUndefined()
    const b = net.segments.filter((s) => s.name === 'Rue B')
    expect(b.filter((s) => s.calming === 'table')).toHaveLength(1)
    expect(net.activityPoints).toHaveLength(0)
  })

  it('slows the street to the default of its device and adds the crossing delay', () => {
    const plain = buildNetwork(response(), bbox)
    const net = buildNetwork(response([bump, crossing]), bbox)
    const [p1, p2] = plain.segments.filter((s) => s.name === 'Rue A')
    const [n1, n2] = net.segments.filter((s) => s.name === 'Rue A')
    const time = (n: typeof net, id: number) => {
      const g = buildGraph(applyEdits(n, []), 'car', undefined, DEFAULT_DEMAND)
      return g.freeTime[g.slot.findIndex((s) => s >> 1 === id)]
    }
    const bumped = n1.calming ? n1 : n2
    const crossed = n1.levelCrossings ? n1 : n2
    const pbumped = bumped.id === n1.id ? p1 : p2
    const pcrossed = crossed.id === n1.id ? p1 : p2
    expect(time(net, bumped.id)).toBeCloseTo(time(plain, pbumped.id) * (50 / DEFAULT_DEMAND.calmingSpeedKmh.bump), 3)
    expect(time(net, crossed.id)).toBeCloseTo(time(plain, pcrossed.id) + DEFAULT_DEMAND.levelCrossingDelayS, 3)
  })

  it('follows the values the user sets and never raises a lower posted speed', () => {
    const net = buildNetwork(response([bump]), bbox)
    const withBump = net.segments.find((s) => s.calming)!
    const slow = { ...DEFAULT_DEMAND, calmingSpeedKmh: { ...DEFAULT_DEMAND.calmingSpeedKmh, bump: 10 } }
    const time = (params: typeof slow, n = net) => {
      const g = buildGraph(applyEdits(n, []), 'car', undefined, params)
      return g.freeTime[g.slot.findIndex((s) => s >> 1 === withBump.id)]
    }
    expect(time(slow)).toBeGreaterThan(time(DEFAULT_DEMAND))
    const crawl = { ...net, segments: net.segments.map((s) => (s.id === withBump.id ? { ...s, speedKmh: 15 } : s)) }
    const crawlsAnyway = time({ ...DEFAULT_DEMAND, calmingSpeedKmh: { ...DEFAULT_DEMAND.calmingSpeedKmh, bump: 40 } }, crawl)
    expect(crawlsAnyway).toBeCloseTo(time(DEFAULT_DEMAND, crawl), 5)
  })

  it('leaves the network unchanged when nothing is tagged', () => {
    const net = buildNetwork(response(), bbox)
    expect(net.segments.every((s) => s.calming === undefined && s.levelCrossings === undefined)).toBe(true)
    expect(driveTime(net, 'Rue A')).toBe(driveTime(buildNetwork(response(), bbox), 'Rue A'))
  })

  it('groups OSM values', () => {
    expect([calmingKind('hump'), calmingKind('choker'), calmingKind('yes'), calmingKind('no'), calmingKind(undefined)]).toEqual(['bump', 'chicane', 'other', undefined, undefined])
  })
})

describe('level crossings on a street cut by new intersections', () => {
  /** A street going east, with bends: its longitude only grows, so a point on it projects onto itself. */
  const path = fc
    .array(fc.record({ east: fc.double({ min: 0.0005, max: 0.003, noNaN: true }), north: fc.double({ min: -0.001, max: 0.001, noNaN: true }) }), { minLength: 1, maxLength: 5 })
    .map((steps) => steps.reduce<LngLat[]>((c, s) => [...c, [c[c.length - 1][0] + s.east, LAT0 + s.north]], [[LON0, LAT0]]))

  /** The point `share` of the way along the street, and its distance from the start in metres. */
  function along(coords: LngLat[], share: number): { point: LngLat; at: number } {
    const lengths = coords.slice(1).map((c, i) => haversineM(coords[i], c))
    const at = share * lengths.reduce((a, b) => a + b, 0)
    let walked = 0
    let i = 0
    while (i < lengths.length - 1 && walked + lengths[i] < at) walked += lengths[i++]
    const t = (at - walked) / lengths[i]
    const [a, b] = [coords[i], coords[i + 1]]
    return { point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], at }
  }

  /** One to four intersections on the street, in any order, each naming the piece it falls on. No piece is under 1 m. */
  function cutEdits(coords: LngLat[], shares: number[]): Edit[] {
    const total = along(coords, 1).at
    const pieces = [{ ref: 0, from: 0, to: total }]
    return shares.flatMap((share, k): Edit[] => {
      const { point, at } = along(coords, share)
      const piece = pieces.find((p) => at >= p.from + 2 && at <= p.to - 2)
      if (!piece) return []
      const ref = CREATED_REF + 2 * k
      pieces.push({ ref: ref + 1, from: at, to: piece.to })
      piece.to = at
      return [{ kind: 'node', ref, lon: point[0], lat: point[1], onSeg: piece.ref }]
    })
  }

  const street = fc
    .record({ coords: path, shares: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 4 }) })
    .map(({ coords, shares }) => ({ coords, edits: cutEdits(coords, shares) }))
    .filter(({ edits }) => edits.length > 0)

  const count = fc.oneof(fc.constant(undefined), fc.integer({ min: 0, max: 20 }))
  const calming = fc.constantFrom<CalmingKind | undefined>(undefined, ...(Object.keys(DEFAULT_DEMAND.calmingSpeedKmh) as CalmingKind[]))
  const delay = fc.double({ ...PARAM_LIMITS.levelCrossingDelayS, noNaN: true })
  const empty = buildNetwork(response(), bbox)

  function oneStreet(coords: LngLat[], extra: Partial<Segment> = {}): Network {
    const end = coords[coords.length - 1]
    const segment: Segment = { id: 0, from: 0, to: 1, coords, wayId: 1, name: 'Rue', roadClass: 'residential', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 50, bike: 'none', bikeContraflow: false, ...extra }
    return {
      ...empty,
      nodes: [{ lon: coords[0][0], lat: coords[0][1], gateway: true }, { lon: end[0], lat: end[1], gateway: true }],
      segments: [segment],
      signals: [],
      stops: [],
      turnBans: [],
      rightOnRed: [],
    }
  }

  const freeTimes = (net: Network, edits: Edit[], levelCrossingDelayS: number) => buildGraph(applyEdits(net, edits), 'car', undefined, { ...DEFAULT_DEMAND, levelCrossingDelayS })
  const total = (counts: (number | undefined)[]) => counts.reduce<number>((a, b) => a + (b ?? 0), 0)

  it('keeps the number of crossings through any series of cuts', async () => {
    await fc.assert(
      fc.property(street, count, ({ coords, edits }, levelCrossings) => {
        const pieces = applyEdits(oneStreet(coords, { levelCrossings }), edits).segments
        expect(pieces).toHaveLength(edits.length + 1)
        expect(total(pieces.map((p) => p.levelCrossings))).toBe(levelCrossings ?? 0)
      }),
    )
  })

  it('keeps the car free time of each direction, to Float32 rounding', async () => {
    await fc.assert(
      fc.property(street, count, calming, delay, ({ coords, edits }, levelCrossings, device, delayS) => {
        const net = oneStreet(coords, { levelCrossings, calming: device })
        const [whole, cut] = [freeTimes(net, [], delayS), freeTimes(net, edits, delayS)]
        expect(cut.nLinks).toBe(2 * (edits.length + 1))
        for (const direction of [0, 1]) {
          const sum = (g: typeof whole) => g.freeTime.reduce((a, t, i) => a + ((g.slot[i] & 1) === direction ? t : 0), 0)
          expect(Math.abs(sum(cut) - sum(whole))).toBeLessThanOrEqual(sum(whole) * 2 ** -23 + 1e-5)
        }
      }),
    )
  })

  it('draws no crossing out of an unusable count', async () => {
    const unusable = fc.oneof(
      fc.integer({ max: -1 }),
      fc.double().filter((v) => !Number.isSafeInteger(v)),
      fc.string(),
      fc.constantFrom<unknown>(null, true, {}, [2], 2 ** 53, 1e308),
    )
    await fc.assert(
      fc.property(street, unusable, delay, ({ coords, edits }, value, delayS) => {
        const broken = freeTimes(oneStreet(coords, { levelCrossings: value as number }), edits, delayS).freeTime
        expect(broken.every(Number.isFinite)).toBe(true)
        expect(broken).toEqual(freeTimes(oneStreet(coords), edits, delayS).freeTime)
      }),
    )
  })

  it('leaves the received network alone and gives the same counts each time', async () => {
    await fc.assert(
      fc.property(street, count, ({ coords, edits }, levelCrossings) => {
        const net = oneStreet(coords, { levelCrossings })
        const before = structuredClone(net)
        const counts = () => applyEdits(net, edits).segments.map((p) => p.levelCrossings)
        expect(counts()).toEqual(counts())
        expect(net).toStrictEqual(before)
      }),
    )
  })

  it('leaves the count of a street that is not cut', async () => {
    await fc.assert(
      fc.property(street, count, count, ({ coords, edits }, levelCrossings, other) => {
        const net = oneStreet(coords, { levelCrossings })
        net.segments.push({ ...net.segments[0], id: 1, levelCrossings: other })
        // References of imported segments are their indices, so the second street is 1 and the cuts stay on the first.
        expect(applyEdits(net, edits).segments[1].levelCrossings).toBe(other)
      }),
    )
  })

  it('keeps the calming device and the speed on every piece', async () => {
    await fc.assert(
      fc.property(street, calming, ({ coords, edits }, device) => {
        for (const piece of applyEdits(oneStreet(coords, { calming: device }), edits).segments) {
          expect(piece.calming).toBe(device)
          expect(piece.speedKmh).toBe(50)
        }
      }),
    )
  })
})

describe('a node as close to two streets', () => {
  type Element = OverpassResponse['elements'][number]
  const JUNCTION = 1
  const node = (id: number, [lon, lat]: LngLat, tags: Record<string, string>): Element => ({ type: 'node', id, lon, lat, tags })
  const street = (id: number, points: { ref: number; at: LngLat }[], highway = 'residential'): Element => ({
    type: 'way',
    id,
    nodes: points.map((p) => p.ref),
    geometry: points.map(({ at: [lon, lat] }) => ({ lon, lat })),
    tags: { highway },
  })

  const crossingTags = { railway: 'level_crossing' }
  const anyTags = fc.constantFrom<Record<string, string>>(crossingTags, { traffic_calming: 'bump' })
  const offset = fc.double({ min: 0, max: STEP, noNaN: true })
  const junction = fc.tuple(offset, offset).map(([x, y]): LngLat => [LON0 + x, LAT0 + y])
  const wayIds = (n: number) => fc.uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { minLength: n, maxLength: n })

  /** Two to four streets leaving the junction a quarter turn apart, each drawn from or towards it, or through it. */
  const arms = fc.integer({ min: 2, max: 4 }).chain((n) =>
    fc.record({ at: junction, ids: wayIds(n), towards: fc.array(fc.boolean(), { minLength: n, maxLength: n }), through: fc.boolean() }),
  )
  function armStreets({ at, ids, towards, through }: { at: LngLat; ids: number[]; towards: boolean[]; through: boolean }): Element[] {
    const turns = [[1, 0], [0, 1], [-1, 0], [0, -1]]
    const end = (i: number) => ({ ref: 10 + i, at: [at[0] + turns[i][0] * 0.5 * STEP, at[1] + turns[i][1] * 0.5 * STEP] as LngLat })
    const middle = { ref: JUNCTION, at }
    return ids.map((id, i) => {
      // The first street may go on to the opposite side: it is then cut in two pieces at the junction.
      if (i === 0 && through && ids.length < 3) return street(id, [end(0), middle, end(2)])
      return street(id, towards[i] ? [end(i), middle] : [middle, end(i)])
    })
  }

  /** What each piece of street received, named by way and shape: indices change with the order of the streets. */
  const received = (elements: Element[]) =>
    buildNetwork({ elements }, bbox)
      .segments.filter((s) => s.calming !== undefined || s.levelCrossings !== undefined)
      .map((s) => ({ wayId: s.wayId, coords: s.coords, calming: s.calming, levelCrossings: s.levelCrossings }))
      .sort((a, b) => a.wayId - b.wayId || JSON.stringify(a.coords).localeCompare(JSON.stringify(b.coords)))

  const shuffled = <T>(items: T[]) => fc.shuffledSubarray(items, { minLength: items.length })
  const junctionCase = fc.record({ shape: arms, tags: anyTags }).chain(({ shape, tags }) => {
    const streets = armStreets(shape)
    return fc.record({ shape: fc.constant(shape), streets: fc.constant(streets), other: shuffled(streets), device: fc.constant(node(900, shape.at, tags)) })
  })

  it('does not depend on the order of the streets', async () => {
    await fc.assert(
      fc.property(junctionCase, ({ streets, other, device }) => {
        expect(received([...other, device])).toEqual(received([...streets, device]))
      }),
    )
  })

  it('goes to the smallest way id, on the first piece along that way', async () => {
    await fc.assert(
      fc.property(junctionCase, ({ shape, other, device }) => {
        const held = received([...other, device])
        expect(held.map((h) => h.wayId)).toEqual([Math.min(...shape.ids)])
        const way = other.find((e) => e.type === 'way' && e.id === held[0].wayId)!
        const first = (way as Extract<Element, { type: 'way' }>).geometry![0]
        if (shape.through && shape.ids.length < 3 && held[0].wayId === shape.ids[0]) expect(held[0].coords[0]).toEqual([first.lon, first.lat])
      }),
    )
  })

  it('never goes to a street closed to cars, even with a smaller way id', async () => {
    await fc.assert(
      fc.property(junctionCase, ({ shape, streets, device }) => {
        const path = street(0, [{ ref: JUNCTION, at: shape.at }, { ref: 99, at: [shape.at[0] + 0.3 * STEP, shape.at[1] + 0.3 * STEP] }], 'cycleway')
        expect(received([path, ...streets, device]).map((h) => h.wayId)).toEqual([Math.min(...shape.ids)])
      }),
    )
  })

  /** Parallel streets north of a node, `metres` away from it. */
  const proj = new LocalProjection((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2)
  const degreesNorth = (metres: number) => metres / proj.y((bbox[1] + bbox[3]) / 2 + 1)
  const spot: LngLat = [LON0 + STEP, LAT0]
  const parallel = (id: number, metres: number) => {
    const lat = spot[1] + degreesNorth(metres)
    return street(id, [{ ref: 2 * id + 10, at: [LON0, lat] }, { ref: 2 * id + 11, at: [LON0 + 2 * STEP, lat] }])
  }

  it('counts as a tie 1 mm at most beyond the nearest street, whatever the order', async () => {
    // Steps under 1 mm chain: the third street is within 1 mm of the second but not of the nearest.
    const step = fc.oneof(fc.double({ min: 0, max: 0.0009, noNaN: true }), fc.double({ min: 0.0011, max: 2, noNaN: true }))
    const lines = fc
      .record({ nearest: fc.double({ min: 0, max: 10, noNaN: true }), steps: fc.array(step, { minLength: 1, maxLength: 3 }), ids: wayIds(4) })
      .map(({ nearest, steps, ids }) => {
        const metres = steps.reduce((list, s) => [...list, list[list.length - 1] + s], [nearest])
        return metres.map((m, i) => ({ id: ids[i], beyond: m - nearest, element: parallel(ids[i], m) }))
      })
      // A street too close to the 1 mm limit would be decided by rounding.
      .filter((list) => list.every((l) => Math.abs(l.beyond - 0.001) > 0.00005))
    await fc.assert(
      fc.property(lines.chain((list) => fc.tuple(fc.constant(list), shuffled(list))), anyTags, ([list, other], tags) => {
        const expected = Math.min(...list.filter((l) => l.beyond < 0.001).map((l) => l.id))
        expect(received([...other.map((l) => l.element), node(900, spot, tags)]).map((h) => h.wayId)).toEqual([expected])
      }),
    )
  })

  it('is out of reach from 15 m, tie or not', async () => {
    const metres = fc.double({ min: 14.99, max: 15.01, noNaN: true }).filter((m) => Math.abs(m - 15) > 0.00001)
    await fc.assert(
      fc.property(metres, metres, (a, b) => {
        const held = received([parallel(2, a), parallel(1, b), node(900, spot, crossingTags)])
        const near = [{ id: 2, m: a }, { id: 1, m: b }].filter((l) => l.m < 15)
        const min = Math.min(...near.map((l) => l.m))
        // Between 0.9 and 1.1 mm of each other, rounding decides.
        fc.pre(near.every((l) => Math.abs(l.m - min - 0.001) > 0.0001))
        expect(held.map((h) => h.wayId)).toEqual(near.length ? [Math.min(...near.filter((l) => l.m - min < 0.001).map((l) => l.id))] : [])
      }),
    )
  })

  /** Streets and cycle paths between points of a coarse grid, which they share, and nodes on and around those points. */
  const gridPoint = fc.record({ col: fc.integer({ min: 0, max: 3 }), row: fc.integer({ min: 0, max: 1 }) })
  const at = ({ col, row }: { col: number; row: number }): LngLat => [LON0 + col * 0.2 * STEP, LAT0 + row * 0.2 * STEP]
  const gridStreets = fc
    .uniqueArray(
      fc.record({
        id: fc.integer({ min: 1, max: 1000 }),
        points: fc.uniqueArray(gridPoint, { selector: (p) => `${p.col},${p.row}`, minLength: 2, maxLength: 4 }),
        highway: fc.constantFrom('residential', 'primary', 'cycleway'),
      }),
      { selector: (s) => s.id, minLength: 1, maxLength: 6 },
    )
    .map((list) => list.map((s) => street(s.id, s.points.map((p) => ({ ref: 10 + p.col * 2 + p.row, at: at(p) })), s.highway)))
  const spots = fc.array(
    fc.oneof(
      gridPoint.map(at),
      fc.record({ x: fc.double({ min: -0.2, max: 0.8, noNaN: true }), y: fc.double({ min: -0.2, max: 0.4, noNaN: true }) }).map(({ x, y }): LngLat => [LON0 + x * STEP, LAT0 + y * STEP]),
    ),
    { minLength: 1, maxLength: 8 },
  )
  const grid = fc.record({ streets: gridStreets, spots }).chain(({ streets, spots }) => fc.record({ streets: fc.constant(streets), other: shuffled(streets), spots: fc.constant(spots) }))

  /** Metres from `p` to a piece of street. */
  const reach = (p: LngLat, coords: LngLat[]) => Math.min(...coords.slice(1).map((c, i) => distToSegment(p, coords[i], c, proj)))

  it('counts every level crossing within 15 m of a car street once', async () => {
    await fc.assert(
      fc.property(grid, ({ other, spots }) => {
        const net = buildNetwork({ elements: [...other, ...spots.map((p, i) => node(900 + i, p, crossingTags))] }, bbox)
        const cars = net.segments.filter((s) => s.roadClass !== 'cycleway')
        const within = spots.filter((p) => cars.some((s) => reach(p, s.coords) < 15))
        expect(net.segments.reduce((sum, s) => sum + (s.levelCrossings ?? 0), 0)).toBe(within.length)
      }),
    )
  })

  it('goes only to a car street, 1 mm at most beyond the nearest and under 15 m', async () => {
    await fc.assert(
      fc.property(grid, anyTags, ({ other, spots }, tags) => {
        const net = buildNetwork({ elements: [...other, node(900, spots[0], tags)] }, bbox)
        const cars = net.segments.filter((s) => s.roadClass !== 'cycleway')
        const nearest = Math.min(...cars.map((s) => reach(spots[0], s.coords)))
        const held = net.segments.filter((s) => s.calming !== undefined || s.levelCrossings !== undefined)
        expect(held).toHaveLength(nearest < 15 ? 1 : 0)
        for (const s of held) {
          expect(s.roadClass).not.toBe('cycleway')
          expect(reach(spots[0], s.coords)).toBeLessThanOrEqual(nearest + 0.001)
          expect(reach(spots[0], s.coords)).toBeLessThan(15)
        }
      }),
    )
  })

  it('reads one cell and the same cell merged alike, streets in any order', async () => {
    // One kind of device per run: which of two kinds a piece keeps is not what is checked here.
    await fc.assert(
      fc.property(grid, anyTags, ({ other, spots }, tags) => {
        const elements = [...other, ...spots.map((p, i) => node(900 + i, p, tags))]
        const merged = mergeResponses([{ elements }]).elements
        expect(received(merged)).toEqual(received(elements))
      }),
    )
  })
  describe('the distance from a node to a piece of street', () => {
    /** The loop `attachSlowing` had of its own, kept as the reference. */
    const former = (p: LngLat, coords: LngLat[]) => {
      let best = Infinity
      for (let i = 0; i + 1 < coords.length; i++) {
        const [ax, ay, bx, by] = [proj.x(coords[i][0]), proj.y(coords[i][1]), proj.x(coords[i + 1][0]), proj.y(coords[i + 1][1])]
        const [px, py] = [proj.x(p[0]), proj.y(p[1])]
        const len2 = (bx - ax) ** 2 + (by - ay) ** 2
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2))
        best = Math.min(best, Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay))))
      }
      return best
    }

    const anywhere: fc.Arbitrary<LngLat> = fc.tuple(fc.double({ min: LON0 - 0.1, max: LON0 + 0.1, noNaN: true }), fc.double({ min: LAT0 - 0.1, max: LAT0 + 0.1, noNaN: true }))
    const vertex = fc.oneof(anywhere, gridPoint.map(at))
    /** From `minLength` points, some repeated in place: pieces of zero length. */
    const line = (minLength: number) =>
      fc.array(fc.tuple(vertex, fc.integer({ min: 1, max: 3 })), { minLength, maxLength: 6 }).map((list) => list.flatMap(([v, times]) => Array<LngLat>(times).fill(v)))

    it('is what the former loop gave, Infinity under two points', async () => {
      const a: LngLat = [LON0, LAT0]
      await fc.assert(
        fc.property(vertex, line(0), (p, coords) => {
          expect(reach(p, coords)).toBe(former(p, coords))
          expect(reach(p, coords) === Infinity).toBe(coords.length < 2)
        }),
        { examples: [[a, []], [a, [a]], [a, [a, a]]] },
      )
    })

    it('is never negative nor over the distance to a point of the street', async () => {
      await fc.assert(
        fc.property(vertex, line(2), (p, coords) => {
          const toVertices = coords.map((c) => Math.hypot(proj.x(c[0]) - proj.x(p[0]), proj.y(c[1]) - proj.y(p[1])))
          expect(reach(p, coords)).toBeGreaterThanOrEqual(0)
          expect(reach(p, coords)).toBeLessThanOrEqual(Math.min(...toVertices) + 0.001)
        }),
      )
    })

    it('does not depend on the direction of the street', async () => {
      await fc.assert(
        fc.property(vertex, line(2), (p, coords) => {
          expect(Math.abs(reach(p, [...coords].reverse()) - reach(p, coords))).toBeLessThan(0.001)
        }),
      )
    })

    it('never gives a piece of street under two points', async () => {
      // Streets of one point and more, inside the sector and across its edge, on nodes they may share.
      const refPoint = fc.record({ ref: fc.integer({ min: 1, max: 8 }), at: fc.tuple(fc.integer({ min: -3, max: 12 }), fc.integer({ min: -3, max: 6 })).map(([x, y]): LngLat => [LON0 + 0.5 * x * STEP, LAT0 + 0.5 * y * STEP]) })
      const ways = fc.array(fc.array(refPoint, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 6 })
      await fc.assert(
        fc.property(ways, (list) => {
          const net = buildNetwork({ elements: list.map((points, i) => street(i + 1, points)) }, bbox)
          for (const s of net.segments) expect(s.coords.length).toBeGreaterThanOrEqual(2)
        }),
      )
    })

    // The lone street has a node of its own: one shared with another street cuts it there.
    it('is not changed by a street of one point under the node', async () => {
      await fc.assert(
        fc.property(grid, anyTags, ({ other, spots }, tags) => {
          const lone = street(0, [{ ref: 999, at: spots[0] }])
          const device = node(900, spots[0], tags)
          expect(buildNetwork({ elements: [lone, device] }, bbox).segments).toEqual([])
          expect(buildNetwork({ elements: [lone, ...other, device] }, bbox).segments).toEqual(buildNetwork({ elements: [...other, device] }, bbox).segments)
        }),
      )
    })
  })
})

describe('several devices on one piece of street', () => {
  const kinds = CALMING_KINDS.map((c) => c.kind)
  const kind = fc.constantFrom<CalmingKind>(...kinds)

  /** Nodes with distinct ids, in any order, anywhere along the three streets, intersections included. */
  const nodesOf = (tags: fc.Arbitrary<Record<string, string>>) =>
    fc.uniqueArray(
      fc
        .record({ id: fc.integer({ min: 100, max: 10_000 }), street: fc.constantFrom(0, 1, 2), share: fc.double({ min: 0, max: 1, noNaN: true }), tags })
        .map(({ id, street, share, tags }) => ({
          type: 'node' as const,
          id,
          lat: LAT0 + (street === 0 ? 0 : share - 0.5) * STEP,
          lon: LON0 + (street === 0 ? 2 * share : street) * STEP,
          tags,
        })),
      { selector: (n) => n.id, minLength: 1, maxLength: 12 },
    )
  const devices = nodesOf(kind.map((k) => ({ traffic_calming: k })))
  const shuffled = <T>(items: fc.Arbitrary<T[]>) => items.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length })))

  const calmingOf = (r: OverpassResponse) => buildNetwork(r, bbox).segments.map((s) => s.calming)

  /** Several devices on the first block of Rue A only. */
  const onOneBlock = (list: CalmingKind[]) =>
    list.map((k, i) => ({ type: 'node' as const, id: 100 + i, lat: LAT0, lon: LON0 + (0.2 + (0.6 * i) / list.length) * STEP, tags: { traffic_calming: k } }))

  /** Rue A with its own `traffic_calming`, and a posted speed. */
  const taggedStreet = (extra: OverpassResponse['elements'], device: CalmingKind | undefined, maxspeed = 50): OverpassResponse => ({
    elements: response(extra).elements.map((e) =>
      e.type === 'way' && e.id === 1 ? { ...e, tags: { ...e.tags, maxspeed: String(maxspeed), ...(device ? { traffic_calming: device } : {}) } } : e,
    ),
  })

  it('does not depend on the order of the nodes', async () => {
    await fc.assert(
      fc.property(shuffled(devices), ([list, other]) => {
        expect(calmingOf(response(other))).toEqual(calmingOf(response(list)))
      }),
    )
  })

  it('lists the kinds slowest first at the default speeds', () => {
    const speeds = kinds.map((k) => DEFAULT_CALMING_SPEED_KMH[k])
    expect(speeds).toEqual([...speeds].sort((a, b) => a - b))
  })

  it('keeps the slowest kind, and the first of CALMING_KINDS between equals', async () => {
    await fc.assert(
      fc.property(fc.array(kind, { minLength: 1, maxLength: 8 }), (list) => {
        const held = calmingOf(response(onOneBlock(list))).filter((c) => c !== undefined)
        expect(held).toEqual([kinds.find((k) => list.includes(k))])
      }),
    )
  })

  it('reads one cell and the same cell merged alike', async () => {
    await fc.assert(
      fc.property(devices, (list) => {
        expect(calmingOf(mergeResponses([response(list)]))).toEqual(calmingOf(response(list)))
      }),
    )
    const [bump, table] = [
      { type: 'node' as const, id: 2, lat: LAT0, lon: LON0 + 0.3 * STEP, tags: { traffic_calming: 'bump' } },
      { type: 'node' as const, id: 1, lat: LAT0, lon: LON0 + 0.7 * STEP, tags: { traffic_calming: 'table' } },
    ]
    for (const r of [response([bump, table]), response([table, bump]), mergeResponses([response([bump, table])])])
      expect(calmingOf(r).filter((c) => c !== undefined)).toEqual(['bump'])
  })

  it('never replaces the device tagged on the street with one from a node', async () => {
    await fc.assert(
      fc.property(kind, fc.array(kind, { minLength: 1, maxLength: 8 }), (own, list) => {
        const rueA = buildNetwork(taggedStreet(onOneBlock(list), own), bbox).segments.filter((s) => s.name === 'Rue A')
        expect(rueA.map((s) => s.calming)).toEqual([own, own])
      }),
    )
  })

  it('never makes a street faster by adding a device, at the default speeds', async () => {
    const freeTime = (r: OverpassResponse) => [...buildGraph(applyEdits(buildNetwork(r, bbox), []), 'car', undefined, DEFAULT_DEMAND).freeTime]
    await fc.assert(
      fc.property(devices, fc.option(kind, { nil: undefined }), fc.integer({ min: 10, max: 70 }), (list, own, maxspeed) => {
        const before = freeTime(taggedStreet(list.slice(0, -1), own, maxspeed))
        freeTime(taggedStreet(list, own, maxspeed)).forEach((t, i) => expect(t).toBeGreaterThanOrEqual(before[i]))
      }),
    )
  })

  it('counts level crossings whatever the order of the nodes', async () => {
    const crossings = nodesOf(fc.constant({ railway: 'level_crossing' }))
    const countsOf = (r: OverpassResponse) => buildNetwork(r, bbox).segments.map((s) => s.levelCrossings)
    await fc.assert(
      fc.property(shuffled(crossings), ([list, other]) => {
        expect(countsOf(response(other))).toEqual(countsOf(response(list)))
      }),
    )
  })
})

describe('the traffic_calming value of a node', () => {
  /** Anywhere on Rue A, with its intersections and ends drawn often. */
  const column = fc.oneof(fc.constantFrom(0, 1, 2), fc.double({ min: 0, max: 2, noNaN: true }))
  const node = (c: number, tags: Record<string, string>) => ({ type: 'node' as const, id: 94, lat: LAT0, lon: LON0 + c * STEP, tags })
  const network = (extra: OverpassResponse['elements'] = []): Network => ({ ...buildNetwork(response(extra), bbox), importedAt: '' })
  const devices = (net: Network) => [...new Set(net.segments.flatMap((s) => s.calming ?? []))]
  const value = fc.oneof(
    fc.constantFrom('no', 'yes', 'bump', 'hump', 'table', 'raised_crossing', 'cushion', 'chicane', 'choker', 'island'),
    fc.string({ minLength: 1 }),
  )
  /** Tags that say something about a point without giving it a part in the network. */
  const details = fc.record({ kerb: fc.constant('lowered'), tactile_paving: fc.constant('no'), 'crossing:island': fc.constant('no') }, { requiredKeys: [] })
  const role = fc.constantFrom<Record<string, string>>(
    { highway: 'traffic_signals' },
    { highway: 'stop', stop: 'all' },
    { highway: 'give_way' },
    { highway: 'crossing', crossing: 'zebra' },
    { railway: 'level_crossing' },
    { highway: 'bus_stop', name: 'Arrêt' },
    { amenity: 'bicycle_rental', capacity: '10' },
    { amenity: 'parking' },
    { amenity: 'school' },
    { amenity: 'cafe' },
    { shop: 'bakery' },
    { office: 'company' },
  )

  it('slows no street with traffic_calming=no', async () => {
    await fc.assert(
      fc.property(column, details, fc.option(role, { nil: {} }), (c, more, tags) => {
        expect(devices(network([node(c, { ...more, ...tags, traffic_calming: 'no' })]))).toEqual([])
      }),
    )
  })

  it('keeps every other part of a traffic_calming=no node', async () => {
    await fc.assert(
      fc.property(column, details, role, (c, more, tags) => {
        const other = { ...more, ...tags }
        expect(network([node(c, { ...other, traffic_calming: 'no' })])).toEqual(network([node(c, other)]))
      }),
    )
  })

  it('adds nothing for a traffic_calming=no node with no other part, activity point included', async () => {
    const without = network()
    await fc.assert(
      fc.property(column, details, (c, more) => {
        expect(network([node(c, { ...more, traffic_calming: 'no' })])).toEqual(without)
      }),
    )
  })

  it('reads a value the same on a node and on a way', async () => {
    await fc.assert(
      fc.property(value, (v) => {
        const way = response()
        way.elements = way.elements.map((e) => (e.type === 'way' && e.id === 1 ? { ...e, tags: { ...e.tags, traffic_calming: v } } : e))
        const onWay = devices(buildNetwork(way, bbox))
        const onNode = devices(network([node(0.5, { traffic_calming: v })]))
        expect(onNode).toEqual(onWay)
        expect(onNode).toEqual(v === 'no' ? [] : [calmingKind(v)])
      }),
    )
  })
})

// The streets are filed in 100 m cells of the projection, which starts at the centre of the sector.
describe('a level crossing and the streets of the cells around it', () => {
  const area: [number, number, number, number] = [-73.61, 45.49, -73.59, 45.51]
  const [lon0, lat0] = [(area[0] + area[2]) / 2, (area[1] + area[3]) / 2]
  const proj = new LocalProjection(lon0, lat0)
  const lonM = proj.x(lon0 + 1)
  const latM = proj.y(lat0 + 1)
  const lngLat = ([x, y]: [number, number]): LngLat => [lon0 + x / lonM, lat0 + y / latM]
  const way = (id: number, points: [number, number][], highway: string) => ({
    type: 'way' as const,
    id,
    nodes: points.map((_, k) => 100 * id + k),
    geometry: points.map(lngLat).map(([lon, lat]) => ({ lon, lat })),
    tags: { highway },
  })

  /** Metres on both sides of the origin, often on or next to a cell limit, or a reach away from one. */
  const metre = fc.oneof(
    fc.double({ min: -450, max: 450, noNaN: true }),
    fc.record({ cell: fc.integer({ min: -4, max: 4 }), off: fc.constantFrom(-15, -0.001, -1e-7, 0, 1e-7, 0.001, 15) }).map(({ cell, off }) => cell * 100 + off),
  )
  const point = fc.tuple(metre, metre)
  /** Pieces of any length, across several cells too, some of length zero. */
  const shape = fc
    .record({ points: fc.array(point, { minLength: 2, maxLength: 4 }), repeated: fc.nat(3) })
    .map(({ points, repeated }) => points.flatMap((p, i) => (i === repeated ? [p, p] : [p])))
  const shapes = fc.array(fc.record({ points: shape, highway: fc.constantFrom('residential', 'primary', 'cycleway') }), { minLength: 1, maxLength: 8 })
  /** A point beside a piece, anywhere along it, up to a little past the reach. */
  const beside = fc.record({ street: fc.nat(), piece: fc.nat(), t: fc.double({ min: 0, max: 1, noNaN: true }), off: fc.double({ min: -18, max: 18, noNaN: true }) })

  it('goes to the street a reading of every street picks, none included', async () => {
    await fc.assert(
      fc.property(shapes, fc.array(beside, { minLength: 1, maxLength: 8 }), fc.array(point, { maxLength: 4 }), (shapes, beside, anywhere) => {
        const streets = shapes.map(({ points, highway }, i) => way(i + 1, points, highway))
        const near = beside.map(({ street, piece, t, off }): [number, number] => {
          const { points } = shapes[street % shapes.length]
          const k = piece % (points.length - 1)
          const [[ax, ay], [bx, by]] = [points[k], points[k + 1]]
          const length = Math.hypot(bx - ax, by - ay) || 1
          return [ax + t * (bx - ax) - (off * (by - ay)) / length, ay + t * (by - ay) + (off * (bx - ax)) / length]
        })
        const spots = [...near, ...anywhere].map(lngLat).filter(([x, y]) => x >= area[0] && x <= area[2] && y >= area[1] && y <= area[3])
        const devices = spots.map(([lon, lat], i) => ({ type: 'node' as const, id: 9000 + i, lon, lat, tags: { railway: 'level_crossing' } }))
        const net = buildNetwork({ elements: [...streets, ...devices] }, area)
        const cars = net.segments.filter((s) => s.roadClass !== 'cycleway')
        const expected = net.segments.map(() => 0)
        for (const at of spots) {
          const reached = cars
            .map((s) => ({ s, d: Math.min(...s.coords.slice(1).map((c, i) => distToSegment(at, s.coords[i], c, proj))) }))
            .filter((r) => r.d < 15)
          const limit = Math.min(...reached.map((r) => r.d)) + 0.001
          const picked = reached.filter((r) => r.d <= limit).sort((a, b) => a.s.wayId - b.s.wayId)[0]
          if (picked) expected[picked.s.id]++
        }
        expect(net.segments.map((s) => s.levelCrossings ?? 0)).toEqual(expected)
      }),
      { numRuns: 300 },
    )
  })
})
