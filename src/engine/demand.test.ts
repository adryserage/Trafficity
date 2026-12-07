import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { tileAt, tileBbox, tileKey, type Tile } from '../state/tiles'
import { LocalProjection } from './geo'
import type { ScenarioNetwork } from './graph'
import { buildZones, DEFAULT_DEMAND, type Zone } from './demand'
import { buildGroupNetwork, type OverpassResponse } from './osm'
import type { Bbox } from './overpassQueries'
import { referenceZones } from './simulate'
import { boxAround, inStudyArea, studyCells } from './studyArea'
import type { ActivityPoint, Building, LngLat } from './types'

// Three cells of Terrebonne in an L: two side by side, one in the row below, offset (the grid is staggered).
const cells: Bbox[] = [tileBbox({ x: -5738, y: 5086 }), tileBbox({ x: -5737, y: 5086 }), tileBbox({ x: -5738, y: 5085 })]
const box = boxAround(cells)
const at = (u: number, v: number): LngLat => [box[0] + u * (box[2] - box[0]), box[1] + v * (box[3] - box[1])]

/** Twelve streets each way across the rectangle around the cells, running past it, crossing at shared nodes. */
function streets(): OverpassResponse['elements'] {
  const lines = Array.from({ length: 12 }, (_, k) => (k + 0.5) / 12)
  const node = (i: number, j: number) => 1 + i * 100 + j
  const way = (id: number, nodes: number[], points: LngLat[]) => ({ type: 'way' as const, id, nodes, geometry: points.map(([lon, lat]) => ({ lon, lat })), tags: { highway: 'residential' } })
  return [
    ...lines.map((u, i) => way(10_000 + i, [20_000 + i, ...lines.map((_, j) => node(i, j)), 30_000 + i], [at(u, -0.1), ...lines.map((v) => at(u, v)), at(u, 1.1)])),
    ...lines.map((v, j) => way(11_000 + j, [21_000 + j, ...lines.map((_, i) => node(i, j)), 31_000 + j], [at(-0.1, v), ...lines.map((u) => at(u, v)), at(1.1, v)])),
  ]
}

const building = fc.record({ u: fc.double({ min: 0, max: 1, noNaN: true }), v: fc.double({ min: 0, max: 1, noNaN: true }), size: fc.double({ min: 0.002, max: 0.02, noNaN: true }), shop: fc.boolean() })

describe('zones de demande d’un groupe', () => {
  it('groupe : aucune zone de demande ne tombe dans le coin vide d’un L, quelle que soit la taille des zones, et seuls les immeubles du groupe comptent', () => {
    fc.assert(
      fc.property(fc.array(building, { minLength: 1, maxLength: 40 }), fc.integer({ min: 100, max: 900 }), (placed, zoneSizeM) => {
        const buildings = placed.map(({ u, v, size, shop }, k) => {
          const ring = [at(u, v), at(u + size, v), at(u + size, v + size), at(u, v + size), at(u, v)]
          return { type: 'way' as const, id: k + 1, nodes: [1, 2, 3, 4, 1], geometry: ring.map(([lon, lat]) => ({ lon, lat })), tags: { building: shop ? 'retail' : 'apartments' } }
        })
        const answer: OverpassResponse = { elements: [...streets(), ...buildings] }
        const net = buildGroupNetwork(cells.map(() => answer), cells)
        for (const b of net.buildings) expect(inStudyArea(cells, ...b.center)).toBe(true)
        const kept = buildings.filter((b) => {
          const ring = b.geometry
          return inStudyArea(cells, ring.reduce((s, g) => s + g.lon, 0) / ring.length, ring.reduce((s, g) => s + g.lat, 0) / ring.length)
        })
        expect(net.buildings.map((b) => b.id).sort((a, b) => a - b)).toEqual(kept.map((b) => b.id))

        const zones = referenceZones(net, { ...DEFAULT_DEMAND, zoneSizeM })
        for (const z of zones) expect(inStudyArea(cells, ...z.center), `zone ${z.kind} ${z.center}`).toBe(true)
        // Every home of the group's buildings is in a zone: nothing is lost at the limits between cells.
        const homes = net.buildings.reduce((s, b) => s + (b.kind === 'residential' ? b.floorM2 / 100 : 0), 0)
        expect(zones.reduce((s, z) => s + z.homes, 0)).toBeCloseTo(homes, 6)
      }),
      { numRuns: 60 },
    )
  })
})

/** A network with only what `buildZones` reads: one routable node, the buildings and points, no street. */
function zoneNet(bbox: Bbox, cells: Bbox[] | undefined, buildings: Building[], activityPoints: ActivityPoint[] = []): ScenarioNetwork {
  return {
    nodes: [{ lon: (bbox[0] + bbox[2]) / 2, lat: (bbox[1] + bbox[3]) / 2, gateway: false }],
    nodeRefs: [0],
    segments: [],
    signals: [],
    stops: [],
    turnBans: [],
    buildings,
    activityPoints,
    transitLines: [],
    bbox,
    cells,
    importedAt: '',
    contextLoaded: true,
  }
}

const zonesOf = (net: ScenarioNetwork, zoneSizeM: number): Zone[] =>
  buildZones(net, Uint8Array.of(1), { entry: new Uint8Array(1), exit: new Uint8Array(1) }, { ...DEFAULT_DEMAND, zoneSizeM }, { entering: new Map(), leaving: new Map() })

const home = (id: number, center: LngLat, floorM2 = 1000): Building => ({ id, kind: 'residential', center, floorM2, ring: [] })

/** A group of 1 to 4 cells of the real grid, walked from Terrebonne one cell at a time: up to 4 rows, staggered. */
const group = fc.array(fc.constantFrom<[number, number]>([0, 1], [0, -1], [1, 0], [-1, 0]), { minLength: 0, maxLength: 3 }).map((steps) => {
  const tiles: Tile[] = [{ x: -5738, y: 5085 }]
  for (const [dx, dy] of steps) {
    const [w, s, e, n] = tileBbox(tiles[tiles.length - 1])
    const next = tileAt((w + e) / 2 + dx * (e - w), (s + n) / 2 + dy * (n - s))
    if (!tiles.some((t) => tileKey(t) === tileKey(next))) tiles.push(next)
  }
  return tiles.map(tileBbox)
})

/** A place inside one cell of the group, kept off its edges so that it lies in that cell only. */
const place = fc.record({ cell: fc.nat(), u: fc.double({ min: 0.001, max: 0.999, noNaN: true }), v: fc.double({ min: 0.001, max: 0.999, noNaN: true }) })
const placed = (cells: Bbox[], { cell, u, v }: { cell: number; u: number; v: number }): LngLat => {
  const [w, s, e, n] = cells[cell % cells.length]
  return [w + u * (e - w), s + v * (n - s)]
}

const groupCase = fc.record({
  cells: group,
  homes: fc.array(fc.record({ at: place, floorM2: fc.double({ min: 50, max: 5000, noNaN: true }), kind: fc.constantFrom<Building['kind']>('residential', 'commercial', 'industrial', 'other') }), { minLength: 1, maxLength: 40 }),
  points: fc.array(fc.record({ at: place, kind: fc.constantFrom<ActivityPoint['kind']>('other', 'school', 'hospital') }), { maxLength: 10 }),
  zoneSizeM: fc.integer({ min: 100, max: 900 }),
})

type GroupCase = typeof groupCase extends fc.Arbitrary<infer T> ? T : never

function groupNet({ cells, homes, points }: GroupCase): ScenarioNetwork {
  return zoneNet(
    boxAround(cells),
    cells,
    homes.map((b, k) => ({ id: k + 1, kind: b.kind, center: placed(cells, b.at), floorM2: b.floorM2, ring: [] })),
    points.map((p) => ({ at: placed(cells, p.at), kind: p.kind })),
  )
}

/** Homes and activity a building or a point brings to its zone, from the same table as `buildZones`. */
const homesOf = (b: Building) => (b.kind === 'residential' ? b.floorM2 / 100 : b.kind === 'other' ? (b.floorM2 / 100) * DEFAULT_DEMAND.otherHomeShare : 0)
const activityOf = (b: Building) => (b.floorM2 / 100) * DEFAULT_DEMAND.attraction[b.kind]
const pointActivity = (p: ActivityPoint) => (p.kind === 'other' ? DEFAULT_DEMAND.attraction.point : DEFAULT_DEMAND.attraction[p.kind])
const total = <T>(items: T[], f: (item: T) => number) => items.reduce((s, item) => s + f(item), 0)

describe('zones de demande par case', () => {
  it('le centre d’une zone reste dans les cases du groupe, sur 3 rangées comme sur 2 (contre-exemple de #263)', () => {
    const cells = [tileBbox({ x: -5738, y: 5085 }), tileBbox({ x: -5738, y: 5086 }), tileBbox({ x: -5738, y: 5087 })]
    const net = zoneNet(boxAround(cells), cells, [home(1, [-73.792643, 45.695655]), home(2, [-73.794201, 45.697807])])
    const zones = zonesOf(net, 300)
    for (const z of zones) expect(inStudyArea(cells, ...z.center), `zone ${z.center}`).toBe(true)
  })

  it('groupe de 1 à 4 cases : aucune zone n’a son centre hors des cases, quelle que soit la taille des zones', () => {
    fc.assert(
      fc.property(group, fc.array(fc.record({ cell: fc.nat(), u: fc.double({ min: 0, max: 1, noNaN: true }), v: fc.double({ min: 0, max: 1, noNaN: true }) }), { minLength: 1, maxLength: 40 }), fc.integer({ min: 100, max: 900 }), (cells, at, zoneSizeM) => {
        const net = zoneNet(boxAround(cells), cells, at.map((p, k) => home(k + 1, placed(cells, p))))
        for (const z of zonesOf(net, zoneSizeM)) expect(inStudyArea(studyCells(net), ...z.center), `zone ${z.center}`).toBe(true)
      }),
      { numRuns: 300 },
    )
  })

  it('conservation : les zones internes gardent tous les logements et toute l’activité', () => {
    fc.assert(
      fc.property(groupCase, (c) => {
        const net = groupNet(c)
        const zones = zonesOf(net, c.zoneSizeM)
        const reference = zonesOf({ ...net, cells: undefined, bbox: boxAround(c.cells) }, c.zoneSizeM)
        const homes = total(net.buildings, homesOf)
        const activity = total(net.buildings, activityOf) + total(net.activityPoints, pointActivity)
        for (const zs of [zones, reference]) {
          expect(total(zs, (z) => z.homes)).toBeCloseTo(homes, 6)
          expect(total(zs, (z) => z.activity)).toBeCloseTo(activity, 6)
        }
      }),
      { numRuns: 200 },
    )
  })

  it('partition : chaque zone interne est dans une seule case et ne réunit que les immeubles de cette case', () => {
    fc.assert(
      fc.property(groupCase, (c) => {
        const net = groupNet(c)
        const area = studyCells(net)
        const zones = zonesOf(net, c.zoneSizeM)
        const weight = new Array<number>(area.length).fill(0)
        for (const z of zones) {
          const inside = area.flatMap((cell, i) => (inStudyArea([cell], ...z.center) ? [i] : []))
          expect(inside, `zone ${z.center}`).toHaveLength(1)
          weight[inside[0]] += z.homes + z.activity
        }
        // A zone mixing two cells would carry weight from one cell into the other.
        const expected = area.map((cell) =>
          total(net.buildings.filter((b) => inStudyArea([cell], ...b.center)), (b) => homesOf(b) + activityOf(b)) +
          total(net.activityPoints.filter((p) => inStudyArea([cell], ...p.at)), pointActivity))
        weight.forEach((w, i) => expect(w).toBeCloseTo(expected[i], 6))
      }),
      { numRuns: 200 },
    )
  })

  it('secteur seul : mêmes zones avec ou sans `cells` (mêmes centres, mêmes poids, même ordre)', () => {
    const cell = tileBbox({ x: -5738, y: 5085 })
    fc.assert(
      fc.property(fc.array(fc.record({ cell: fc.constant(0), u: fc.double({ min: 0, max: 1, noNaN: true }), v: fc.double({ min: 0, max: 1, noNaN: true }) }), { minLength: 1, maxLength: 40 }), fc.integer({ min: 100, max: 900 }), (at, zoneSizeM) => {
        const buildings = at.map((p, k) => home(k + 1, placed([cell], p), 100 + k))
        expect(zonesOf(zoneNet(cell, [cell], buildings), zoneSizeM)).toEqual(zonesOf(zoneNet(cell, undefined, buildings), zoneSizeM))
      }),
      { numRuns: 200 },
    )
  })
})

describe('zones hors du cœur', () => {
  it('propriété : un immeuble sort du cœur seulement quand un nœud hors du cœur est strictement plus près que tous ceux du cœur', () => {
    const cell = tileBbox({ x: -5738, y: 5085 })
    // A few spots only, so that a core node and an outside node often lie at the same distance.
    const spot = fc.record({ cell: fc.constant(0), u: fc.constantFrom(0.2, 0.4, 0.6, 0.8), v: fc.constantFrom(0.3, 0.7) })
    let outsideWins = 0
    let ties = 0
    fc.assert(
      fc.property(fc.array(spot, { minLength: 1, maxLength: 5 }), fc.array(spot, { minLength: 1, maxLength: 5 }), fc.array(spot, { minLength: 1, maxLength: 12 }), (core, cut, places) => {
        const points = [...core, ...cut].map((p) => placed([cell], p))
        const net = zoneNet(cell, undefined, places.map((p, k) => home(k + 1, placed([cell], p), 100 + k)))
        net.nodes = points.map(([lon, lat]) => ({ lon, lat, gateway: false }))
        // One street at each node outside the core: places load only onto a node a street reaches.
        net.segments = cut.map((_, k) => {
          const node = core.length + k
          return { id: k, wayId: k, from: node, to: node, coords: [points[node], points[node]], roadClass: 'residential', status: 'open' } as unknown as ScenarioNetwork['segments'][number]
        })
        const routable = Uint8Array.from(points, (_, i) => Number(i < core.length))
        const isolated = new Map(cut.map((_, k) => [core.length + k, { entries: [0], leaves: [0] }]))
        const zones = buildZones(net, routable, { entry: new Uint8Array(points.length), exit: new Uint8Array(points.length), isolated }, DEFAULT_DEMAND, { entering: new Map(), leaving: new Map() })

        const proj = new LocalProjection((cell[0] + cell[2]) / 2, (cell[1] + cell[3]) / 2)
        const gap = (a: LngLat, b: LngLat) => (proj.x(a[0]) - proj.x(b[0])) ** 2 + (proj.y(a[1]) - proj.y(b[1])) ** 2
        const left = net.buildings.filter((b) => {
          const inCore = Math.min(...points.slice(0, core.length).map((p) => gap(b.center, p)))
          const out = Math.min(...points.slice(core.length).map((p) => gap(b.center, p)))
          if (out === inCore) ties++
          return out < inCore
        })
        outsideWins += left.length
        expect(total(zones.filter((z) => z.entries), (z) => z.homes)).toBeCloseTo(total(left, homesOf), 6)
      }),
      { numRuns: 200 },
    )
    expect(outsideWins).toBeGreaterThan(0)
    expect(ties).toBeGreaterThan(0)
  })
})
