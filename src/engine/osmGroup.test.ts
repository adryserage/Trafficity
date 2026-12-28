import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { neighborTiles, tileBbox, type Tile } from '../state/tiles'
import { polylineLengthM } from './geo'
import { applyEdits } from './graph'
import { addContext, buildGroupNetwork, buildNetwork, mergeResponses, MAX_GROUP_CELLS, type OverpassResponse } from './osm'
import type { Bbox } from './overpassQueries'
import { clipToArea, clipToBox, inStudyArea, studyCells, type StudyArea } from './studyArea'
import type { LngLat, Network } from './types'

type Element = OverpassResponse['elements'][number]
type Way = Extract<Element, { type: 'way' }>

const street = (id: number, nodes: number[], points: LngLat[], tags: Record<string, string> = { highway: 'residential' }): Way => ({
  type: 'way',
  id,
  nodes,
  geometry: points.map(([lon, lat]) => ({ lon, lat })),
  tags,
})
const coordsOf = (w: Way): LngLat[] => (w.geometry ?? []).map((g) => [g.lon, g.lat])
/** What Overpass answers for one cell: the ways with a piece in it, whole, and the nodes inside it. */
const answerFor = (cell: Bbox, elements: Element[]): OverpassResponse => ({
  elements: elements.filter((e) => {
    if (e.type === 'node') return inStudyArea([cell], e.lon, e.lat)
    if (e.type !== 'way') return true
    const c = coordsOf(e)
    return c.some((p, i) => (i + 1 < c.length ? clipToBox(p, c[i + 1], cell) !== null : inStudyArea([cell], p[0], p[1])))
  }),
})
const withoutDate = (net: Network) => ({ ...net, importedAt: '' })
const lengthOf = (net: Network, wayId: number) => net.segments.filter((s) => s.wayId === wayId).reduce((sum, s) => sum + polylineLengthM(s.coords), 0)
/**
 * Length of a polyline inside the area, each clipped piece measured on its own like the network measures its segments.
 * Scaling the length of the whole segment by the clipped fraction is not equivalent: haversine is not proportional to the
 * position along a line in degrees, and over a segment of several km the two differ by about 0.1 m per piece.
 */
const lengthIn = (coords: LngLat[], area: StudyArea) => {
  let sum = 0
  const at = (p: LngLat, q: LngLat, t: number): LngLat => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]
  for (let i = 0; i + 1 < coords.length; i++) {
    const [p, q] = [coords[i], coords[i + 1]]
    for (const [t0, t1] of clipToArea(p, q, area)) sum += polylineLengthM([at(p, q, t0), at(p, q, t1)])
  }
  return sum
}
/** Test definition of a gateway on the outer edge: in the union (to the rounding of the cut), with one of its 8 probes 1e-7° away outside. */
const PROBE = 1e-7
const ROUNDING = 1e-12
const onOuterEdge = (area: StudyArea, lon: number, lat: number) => {
  const near = area.some(([w, s, e, n]) => lon >= w - ROUNDING && lon <= e + ROUNDING && lat >= s - ROUNDING && lat <= n + ROUNDING)
  const probes = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => [dx, dy])).filter(([dx, dy]) => dx || dy)
  return near && probes.some(([dx, dy]) => !inStudyArea(area, lon + dx * PROBE, lat + dy * PROBE))
}

// Four cells of Terrebonne: three side by side in one row, one in the row below, offset (the grid is staggered).
const T = (x: number, y: number): Bbox => tileBbox({ x, y })
const WEST = T(-5739, 5086)
const MID = T(-5738, 5086)
const EAST = T(-5737, 5086)
const SOUTH = T(-5738, 5085)

/** An L of three square cells: west and east at the bottom, north above the west one. The north-east corner of the rectangle around them is empty. */
const L = 0.01
const X0 = -73.6
const Y0 = 45.5
const SW: Bbox = [X0, Y0, X0 + L, Y0 + L]
const SE: Bbox = [X0 + L, Y0, X0 + 2 * L, Y0 + L]
const NW: Bbox = [X0, Y0 + L, X0 + L, Y0 + 2 * L]
const LP = (u: number, v: number): LngLat => [X0 + u * L, Y0 + v * L]
const inEmptyCorner = (lon: number, lat: number) => lon > X0 + L && lat > Y0 + L

describe('réseau d’un groupe de cases', () => {
  it('groupe : une rue à cheval sur deux cases reste d’un seul tenant, sans gateway sur la limite commune', () => {
    const lat = (MID[1] + MID[3]) / 2
    const way = street(1, [1, 2, 3], [[(MID[0] + MID[2]) / 2, lat], [(EAST[0] + EAST[2]) / 2, lat], [EAST[2] + 0.002, lat]])
    const elements = [way]
    const group = buildGroupNetwork([answerFor(MID, elements), answerFor(EAST, elements)], [MID, EAST])
    expect(group.segments).toHaveLength(1)
    expect(group.nodes.filter((n) => Math.abs(n.lon - MID[2]) < 1e-9)).toEqual([])
    const gateways = group.nodes.filter((n) => n.gateway)
    expect(gateways).toHaveLength(1)
    expect(Math.abs(gateways[0].lon - EAST[2])).toBeLessThan(1e-12)
    expect(Math.abs(lengthOf(group, 1) - lengthIn(coordsOf(way), [MID, EAST]))).toBeLessThan(0.01)

    // Each cell alone cuts the street at the limit, with a gateway there.
    const alone = buildNetwork(answerFor(MID, elements), MID)
    expect(alone.nodes.filter((n) => n.gateway).map((n) => n.lon)).toEqual([MID[2]])
  })

  it('groupe : une rue qui traverse le coin vide d’un L y est coupée, avec une gateway à chaque bord', () => {
    // From the east cell to the north one, through the empty corner: both ends are inside, the middle is not.
    const way = street(1, [1, 2], [LP(1.5, 0.9), LP(0.9, 1.5)])
    const cells = [SW, SE, NW]
    const group = buildGroupNetwork(cells.map((c) => answerFor(c, [way])), cells)
    expect(group.segments).toHaveLength(2)
    const gateways = group.nodes.filter((n) => n.gateway)
    expect(gateways).toHaveLength(2)
    for (const g of gateways) expect(onOuterEdge(cells, g.lon, g.lat)).toBe(true)
    for (const sg of group.segments) for (const [lon, lat] of sg.coords) expect(inEmptyCorner(lon, lat)).toBe(false)
    expect(Math.abs(lengthOf(group, 1) - lengthIn(coordsOf(way), cells))).toBeLessThan(0.01)
  })

  it('groupe : une limite commune partielle entre deux rangées ne coupe rien, le reste du bord reste un bord', () => {
    // The middle cell and the one below share 8 % of an edge: a street crossing there stays whole, one crossing beside it is cut.
    const shared = SOUTH[0] + 0.0005
    expect(shared > SOUTH[0] && shared < MID[2]).toBe(true)
    const beside = MID[0] + 0.003
    const elements = [street(1, [1, 2], [[shared, MID[1] + 0.003], [shared, MID[1] - 0.003]]), street(2, [3, 4], [[beside, MID[1] + 0.003], [beside, MID[1] - 0.003]])]
    const group = buildGroupNetwork([answerFor(MID, elements), answerFor(SOUTH, elements)], [MID, SOUTH])
    expect(group.segments.filter((s) => s.wayId === 1)).toHaveLength(1)
    expect(group.nodes.filter((n) => n.gateway).map((n) => [n.lon, n.lat])).toEqual([[beside, MID[1]]])
  })

  it('groupe : deux cases d’une même rangée donnent le réseau de leur rectangle', async () => {
    const point = fc.tuple(fc.double({ min: -0.3, max: 1.3, noNaN: true }), fc.double({ min: -0.3, max: 1.3, noNaN: true }))
    const box: Bbox = [MID[0], MID[1], EAST[2], EAST[3]]
    await fc.assert(
      fc.property(fc.array(fc.array(point, { minLength: 2, maxLength: 5 }), { minLength: 1, maxLength: 6 }), (lines) => {
        const ways = lines.map((pts, k) => street(k + 1, pts.map((_, i) => 100 * (k + 1) + i), pts.map(([u, v]): LngLat => [box[0] + u * (box[2] - box[0]), box[1] + v * (box[3] - box[1])])))
        const group = buildGroupNetwork([answerFor(MID, ways), answerFor(EAST, ways)], [MID, EAST])
        const whole = buildNetwork(mergeResponses([answerFor(MID, ways), answerFor(EAST, ways)]), box)
        const { cells, ...rest } = withoutDate(group)
        expect(cells).toEqual([MID, EAST])
        expect(rest).toEqual(withoutDate(whole))
      }),
      { numRuns: 150 },
    )
  })

  it('groupe : refuse aucune case, plus de 10 cases, ou une réponse qui manque', () => {
    const r: OverpassResponse = { elements: [] }
    expect(() => buildGroupNetwork([], [])).toThrow('de 1 à 10 cases')
    const eleven = Array.from({ length: 11 }, (_, i) => T(-5739 + i, 5086))
    expect(eleven.length).toBeGreaterThan(MAX_GROUP_CELLS)
    expect(() => buildGroupNetwork(eleven.map(() => r), eleven)).toThrow('de 1 à 10 cases')
    expect(() => buildGroupNetwork([r], [MID, EAST])).toThrow('une réponse')
  })

  it('groupe : refuse une réponse partielle d’OpenStreetMap', () => {
    expect(() => mergeResponses([{ elements: [] }, { elements: [], remark: 'runtime error: Query timed out' }])).toThrow('incomplète')
  })
})

describe('contexte d’un groupe', () => {
  const ring = (u: number, v: number, size = 0.05): LngLat[] => [LP(u, v), LP(u + size, v), LP(u + size, v + size), LP(u, v + size), LP(u, v)]
  const building = (id: number, points: LngLat[]): Way => ({ ...street(id, points.map((_, i) => id * 10 + i), points, { building: 'apartments' }) })
  const shop = (id: number, [lon, lat]: LngLat, tags: Record<string, string> = { shop: 'bakery' }): Element => ({ type: 'node', id, lon, lat, tags })
  const cells = [SW, SE, NW]

  it('contexte : un élément vu par deux cases n’est gardé qu’une fois, et rien hors des cases du groupe n’entre', () => {
    const across = building(1, ring(0.98, 0.4)) // on the limit between the two cells of the bottom row
    const inCorner = building(2, ring(1.4, 1.4)) // in the empty corner of the L
    const outside = building(3, ring(2.3, 0.4)) // east of the group
    const inside = building(4, ring(0.3, 1.3))
    const onLimit = shop(5, LP(1, 0.5)) // a shop on the limit itself
    const cornerShop = shop(6, LP(1.5, 1.5))
    const route: Element = { type: 'relation', id: 7, members: [{ type: 'way', ref: 100, role: '' }], tags: { route: 'bus', ref: '24' } }
    // Overpass answers each cell with what touches it; the bus route comes back from all three.
    const answers: OverpassResponse[] = [
      { elements: [across, onLimit, route] },
      { elements: [across, onLimit, route, inCorner, outside] },
      { elements: [inside, route, inCorner, cornerShop] },
    ]
    const roads = street(100, [1, 2], [LP(0.2, 0.5), LP(1.8, 0.5)])
    const net = addContext(buildGroupNetwork(cells.map((c) => answerFor(c, [roads])), cells), mergeResponses(answers))
    expect(net.buildings.map((b) => b.id).sort()).toEqual([1, 4])
    expect(net.activityPoints).toHaveLength(1)
    expect(net.transitLines.map((l) => l.id)).toEqual([7])
    for (const b of net.buildings) expect(inStudyArea(cells, b.center[0], b.center[1])).toBe(true)
  })

  it('contexte : garde la copie la plus complète d’un élément lu deux fois', () => {
    const bare: Element = { type: 'node', id: 9, lon: LP(0.5, 0.5)[0], lat: LP(0.5, 0.5)[1] }
    const full: Element = { ...bare, tags: { shop: 'bakery', amenity: 'cafe' } }
    expect(mergeResponses([{ elements: [bare] }, { elements: [full] }]).elements).toEqual([full])
    expect(mergeResponses([{ elements: [full] }, { elements: [bare] }]).elements).toEqual([full])
  })
})

describe('cases d’un réseau', () => {
  const way = street(1, [1, 2], [[WEST[0] - 0.001, (MID[1] + MID[3]) / 2], [EAST[2] + 0.001, (MID[1] + MID[3]) / 2]])
  const cells = [EAST, SOUTH, MID, WEST]
  const group = buildGroupNetwork(cells.map((c) => answerFor(c, [way])), cells)

  it('une case ou plus : le réseau porte ses cases, triées par sud puis ouest, et bbox reste le rectangle englobant', () => {
    expect(group.cells).toEqual([SOUTH, WEST, MID, EAST])
    expect(group.bbox).toEqual([WEST[0], SOUTH[1], EAST[2], WEST[3]])
    expect(studyCells(group)).toBe(group.cells)
    expect(buildGroupNetwork([answerFor(MID, [way])], [MID]).cells).toBeUndefined()
  })

  it('une case : un réseau sans liste de cases (secteur existant, fichier version 1) se lit comme une seule case égale à son bbox', () => {
    const sector = buildNetwork(answerFor(MID, [way]), MID)
    expect(sector.cells).toBeUndefined()
    expect(studyCells(sector)).toEqual([MID])
    expect(studyCells({ bbox: MID, cells: [] })).toEqual([MID])
  })

  it('une case ou plus : la liste des cases traverse applyEdits et le worker', () => {
    expect(applyEdits(group, [{ kind: 'close', segId: 0 }]).cells).toEqual(group.cells)
    // The worker receives the network through postMessage, a structured clone.
    expect(structuredClone(group).cells).toEqual(group.cells)
  })
})

/** A group of 1 to 4 cells of the real (staggered) grid, grown from one cell by its neighbours, rows above and below included. */
const groupArb = fc
  .record({
    x: fc.integer({ min: -5745, max: -5730 }),
    y: fc.integer({ min: 5080, max: 5092 }),
    picks: fc.array(fc.tuple(fc.nat(), fc.nat()), { maxLength: MAX_GROUP_CELLS - 1 }),
  })
  .map(({ x, y, picks }) => {
    const tiles: Tile[] = [{ x, y }]
    for (const [from, pick] of picks) {
      const options = neighborTiles(tiles[from % tiles.length]).filter((t) => !tiles.some((u) => u.x === t.x && u.y === t.y))
      if (options.length) tiles.push(options[pick % options.length])
    }
    return tiles.map(tileBbox)
  })

/** Streets drawn through a shared pool of points (shared points are intersections). Each point sits in or near one cell of the group, so streets go from cell to cell. */
interface Streets {
  pool: [number, number, number][]
  lines: { stops: number[]; car: boolean }[]
  signal: number
}
const streetsArb: fc.Arbitrary<Streets> = fc.record({
  pool: fc.array(fc.tuple(fc.nat(), fc.double({ min: -0.2, max: 1.2, noNaN: true }), fc.double({ min: -0.2, max: 1.2, noNaN: true })), { minLength: 4, maxLength: 14 }),
  lines: fc.array(fc.record({ stops: fc.array(fc.nat(), { minLength: 2, maxLength: 6 }), car: fc.boolean() }), { minLength: 1, maxLength: 8 }),
  signal: fc.nat(),
})
function waysFor(cells: readonly Bbox[], { pool, lines, signal }: Streets): Element[] {
  const at = (k: number): LngLat => {
    const [cell, u, v] = pool[k]
    const [w, s, e, n] = cells[cell % cells.length]
    return [w + u * (e - w), s + v * (n - s)]
  }
  const ways: Element[] = lines.flatMap(({ stops, car }, k) => {
    const ids = stops.map((s) => s % pool.length).filter((s, i, all) => i === 0 || s !== all[i - 1])
    return ids.length < 2 ? [] : [street(1000 + k, ids.map((s) => s + 1), ids.map(at), { highway: car ? 'residential' : 'cycleway' })]
  })
  const [lon, lat] = at(signal % pool.length)
  return [...ways, { type: 'node', id: signal % pool.length + 1, lon, lat, tags: { highway: 'traffic_signals' } }]
}

/**
 * Properties of the network of a group of cells. Each street keeps its length in the union (to a millimetre: the piece
 * lengths are summed in a different order) and, with any length in the union, at least one segment.
 */
function checkGateway(cells: Bbox[], streets: Streets) {
  const elements = waysFor(cells, streets)
  const net = buildGroupNetwork(cells.map((c) => answerFor(c, elements)), cells)
  for (const g of net.nodes.filter((n) => n.gateway)) expect(onOuterEdge(cells, g.lon, g.lat), JSON.stringify([g.lon, g.lat])).toBe(true)
  // Every piece of every segment lies in the union, even when the union is not convex.
  for (const sg of net.segments) for (let i = 1; i < sg.coords.length; i++) expect(lengthIn([sg.coords[i - 1], sg.coords[i]], cells)).toBeCloseTo(polylineLengthM([sg.coords[i - 1], sg.coords[i]]), 2)
  for (const w of elements) {
    if (w.type !== 'way') continue
    const inUnion = lengthIn(coordsOf(w), cells)
    expect(Math.abs(lengthOf(net, w.id) - inUnion), `way ${w.id}`).toBeLessThan(0.001)
    if (inUnion > 0.01) expect(net.segments.some((sg) => sg.wayId === w.id), `way ${w.id} a ${inUnion} m dans l’union et aucun segment`).toBe(true)
  }
}

describe('propriétés du réseau d’un groupe', () => {
  it('propriété ordre : les cases dans n’importe quel ordre donnent les mêmes nœuds, tronçons et gateway', async () => {
    await fc.assert(
      fc.property(groupArb.chain((cells) => fc.tuple(fc.constant(cells), fc.shuffledSubarray(cells.map((_, i) => i), { minLength: cells.length, maxLength: cells.length }))), streetsArb, ([cells, order], streets) => {
        const elements = waysFor(cells, streets)
        const answers = cells.map((c) => answerFor(c, elements))
        const first = buildGroupNetwork(answers, cells)
        const second = buildGroupNetwork(order.map((i) => answers[i]), order.map((i) => cells[i]))
        expect(withoutDate(second)).toEqual(withoutDate(first))
      }),
      { numRuns: 200 },
    )
  })

  it('propriété une case : un groupe d’une seule case donne le réseau de buildNetwork sur cette case', async () => {
    await fc.assert(
      fc.property(groupArb, streetsArb, (cells, streets) => {
        const cell = cells[0]
        const answer = answerFor(cell, waysFor([cell], streets))
        expect(withoutDate(buildGroupNetwork([answer], [cell]))).toEqual(withoutDate(buildNetwork(answer, cell)))
      }),
      { numRuns: 200 },
    )
  })

  it('propriété gateway : toute gateway du réseau fusionné est au bord extérieur de l’union, et chaque rue garde sa longueur dans l’union', async () => {
    await fc.assert(fc.property(groupArb, streetsArb, checkGateway), { numRuns: 200 })
  })

  // Found by the property above (seed -1441255563): one street going back and forth four times over 5.3 km, across seven
  // cells with gaps between them. The old measure scaled the whole segment length by the clipped fraction and read 0.5 m
  // too short; the network was right.
  it('gateway : une rue qui va et vient sur 5 km à travers des cases séparées garde sa longueur dans l’union', () => {
    const cells: Bbox[] = [
      [-73.61936235577463, 45.63420768954366, -73.60651429951707, 45.64319080129357],
      [-73.62040849899921, 45.625224577793745, -73.60756250205296, 45.63420768954366],
      [-73.63325449594547, 45.625224577793745, -73.62040849899921, 45.63420768954366],
      [-73.64714399357881, 45.61624146604384, -73.63430005496815, 45.625224577793745],
      [-73.60546757048027, 45.64319080129357, -73.59261745393515, 45.65217391304348],
      [-73.60651429951707, 45.63420768954366, -73.59366624325952, 45.64319080129357],
      [-73.66103085125873, 45.607258354293926, -73.6481889700085, 45.61624146604384],
    ]
    const streets: Streets = {
      pool: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [1170164281, 0, 0], [0, 0, 1.1472840925034529], [0, 0, 0]],
      lines: [{ stops: [1526634310, 1367302011, 1046037898, 762281631, 1928135614], car: false }],
      signal: 0,
    }
    checkGateway(cells, streets)
  })

  it('propriété dédoublonnage : chaque way n’apparaît qu’une fois, quel que soit le nombre de cases qui la contiennent', async () => {
    await fc.assert(
      fc.property(groupArb, streetsArb, (cells, streets) => {
        const elements = waysFor(cells, streets)
        const answers = cells.map((c) => answerFor(c, elements))
        const merged = mergeResponses(answers)
        const keys = merged.elements.map((e) => `${e.type}:${e.id}`)
        expect(new Set(keys).size).toBe(keys.length)
        const seen = new Set(answers.flatMap((r) => r.elements.map((e) => `${e.type}:${e.id}`)))
        expect(new Set(keys)).toEqual(seen)
        // Each element in the first answer that holds it only: the network does not change.
        const once = answers.map((r, i) => ({ elements: r.elements.filter((e) => !answers.slice(0, i).some((p) => p.elements.some((x) => x.type === e.type && x.id === e.id))) }))
        expect(withoutDate(buildGroupNetwork(once, cells))).toEqual(withoutDate(buildGroupNetwork(answers, cells)))
      }),
      { numRuns: 200 },
    )
  })
})
