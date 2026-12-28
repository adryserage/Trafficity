import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { tileAt, tileBbox, tileKey, type Tile } from '../state/tiles'
import { haversineM, LocalProjection, polylineMidpoint } from './geo'
import { applyEdits, type ScenarioNetwork } from './graph'
import { BUILDING_KIND_LABELS, buildDemand, buildingKindIn, buildZones, busSegments, DEFAULT_DEMAND, hourShare, type Zone } from './demand'
import { addContext, buildGroupNetwork, buildNetwork, type OverpassResponse } from './osm'
import type { Bbox } from './overpassQueries'
import { PARAM_LIMITS } from './paramLimits'
import { busLines, referenceZones } from './simulate'
import { boxAround, inStudyArea, studyCells } from './studyArea'
import type { ActivityPoint, Building, BuildingKind, Edit, LngLat, Network, PoleKind, Segment } from './types'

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
  it('groupe : aucune zone de demande ne tombe dans le coin vide d’un L, quelle que soit la taille des zones, et seuls les immeubles du groupe comptent', async () => {
    await fc.assert(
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

  it('groupe de 1 à 4 cases : aucune zone n’a son centre hors des cases, quelle que soit la taille des zones', async () => {
    await fc.assert(
      fc.property(group, fc.array(fc.record({ cell: fc.nat(), u: fc.double({ min: 0, max: 1, noNaN: true }), v: fc.double({ min: 0, max: 1, noNaN: true }) }), { minLength: 1, maxLength: 40 }), fc.integer({ min: 100, max: 900 }), (cells, at, zoneSizeM) => {
        const net = zoneNet(boxAround(cells), cells, at.map((p, k) => home(k + 1, placed(cells, p))))
        for (const z of zonesOf(net, zoneSizeM)) expect(inStudyArea(studyCells(net), ...z.center), `zone ${z.center}`).toBe(true)
      }),
      { numRuns: 300 },
    )
  })

  it('conservation : les zones internes gardent tous les logements et toute l’activité', async () => {
    await fc.assert(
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

  it('partition : chaque zone interne est dans une seule case et ne réunit que les immeubles de cette case', async () => {
    await fc.assert(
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

  it('secteur seul : mêmes zones avec ou sans `cells` (mêmes centres, mêmes poids, même ordre)', async () => {
    const cell = tileBbox({ x: -5738, y: 5085 })
    await fc.assert(
      fc.property(fc.array(fc.record({ cell: fc.constant(0), u: fc.double({ min: 0, max: 1, noNaN: true }), v: fc.double({ min: 0, max: 1, noNaN: true }) }), { minLength: 1, maxLength: 40 }), fc.integer({ min: 100, max: 900 }), (at, zoneSizeM) => {
        const buildings = at.map((p, k) => home(k + 1, placed([cell], p), 100 + k))
        expect(zonesOf(zoneNet(cell, [cell], buildings), zoneSizeM)).toEqual(zonesOf(zoneNet(cell, undefined, buildings), zoneSizeM))
      }),
      { numRuns: 200 },
    )
  })
})

describe('zones hors du cœur', () => {
  it('propriété : un immeuble sort du cœur seulement quand un nœud hors du cœur est strictement plus près que tous ceux du cœur', async () => {
    const cell = tileBbox({ x: -5738, y: 5085 })
    // A few spots only, so that a core node and an outside node often lie at the same distance.
    const spot = fc.record({ cell: fc.constant(0), u: fc.constantFrom(0.2, 0.4, 0.6, 0.8), v: fc.constantFrom(0.3, 0.7) })
    let outsideWins = 0
    let ties = 0
    await fc.assert(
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

describe('type d’un immeuble selon sa zone landuse', () => {
  const INHERITED = Object.getOwnPropertyNames(Object.prototype)
  const KINDS = Object.keys(BUILDING_KIND_LABELS) as BuildingKind[]
  const cell = tileBbox({ x: -5738, y: 5085 })
  const center: LngLat = [(cell[0] + cell[2]) / 2, (cell[1] + cell[3]) / 2]
  const untyped = (landuse: string): Building => ({ ...home(1, center), kind: 'other', landuse })

  it('un nom hérité d’Object.prototype donne « other » et une attraction finie', () => {
    for (const landuse of INHERITED) {
      expect(buildingKindIn(untyped(landuse), DEFAULT_DEMAND), landuse).toBe('other')
      const zones = zonesOf(zoneNet(cell, undefined, [untyped(landuse)]), DEFAULT_DEMAND.zoneSizeM)
      expect(total(zones, (z) => z.activity), landuse).toBeCloseTo(10 * DEFAULT_DEMAND.attraction.other, 6)
    }
  })

  it('suit chaque ligne de la table, celles de l’utilisateur comprises', () => {
    const landuseKinds: Record<string, BuildingKind> = { ...DEFAULT_DEMAND.landuseKinds, farmyard: 'industrial' }
    // Set after the literal: TypeScript types a `constructor` written inside it as a function.
    landuseKinds['constructor'] = 'commercial'
    for (const [landuse, kind] of Object.entries(landuseKinds)) expect(buildingKindIn(untyped(landuse), { ...DEFAULT_DEMAND, landuseKinds }), landuse).toBe(kind)
  })

  it('propriété : avec une table valide, le type est toujours une clé propre de BUILDING_KIND_LABELS', async () => {
    const name = fc.oneof(fc.constantFrom('residential', 'retail', ...INHERITED), fc.string())
    const table = fc.array(fc.tuple(name, fc.constantFrom(...KINDS))).map((rows) => Object.fromEntries(rows))
    await fc.assert(
      fc.property(name, fc.oneof(fc.constant(DEFAULT_DEMAND.landuseKinds), table), (landuse, landuseKinds) => {
        const kind = buildingKindIn(untyped(landuse), { ...DEFAULT_DEMAND, landuseKinds })
        expect(Object.hasOwn(BUILDING_KIND_LABELS, kind)).toBe(true)
      }),
      { examples: INHERITED.map((landuse): [string, Record<string, BuildingKind>] => [landuse, DEFAULT_DEMAND.landuseKinds]) },
    )
  })
})

describe('part de chaque heure', () => {
  const HOURS = Array.from({ length: 24 }, (_, h) => h)
  const shares = (hourlyProfile: number[]) => HOURS.map((h) => hourShare({ ...DEFAULT_DEMAND, hourlyProfile }, h))
  const ZEROS = HOURS.map(() => 0)
  const HUGE = HOURS.map(() => Number.MAX_VALUE)
  const weight = fc.oneof(fc.constant(0), fc.double({ min: 0, max: 100, noNaN: true }), fc.double({ min: 0, max: Number.MAX_VALUE, noNaN: true }))
  const profile = fc.array(weight, { minLength: 24, maxLength: 24 })

  it('vaut 0 à chaque heure quand le profil est tout à 0', () => {
    expect(shares(ZEROS)).toEqual(ZEROS)
  })

  it('propriété : chaque part est finie, entre 0 et 1, et leur somme vaut 1 dès qu’un poids est positif, 0 sinon', async () => {
    await fc.assert(
      fc.property(profile, (weights) => {
        const parts = shares(weights)
        for (const part of parts) {
          expect(Number.isFinite(part)).toBe(true)
          expect(part).toBeGreaterThanOrEqual(0)
          expect(part).toBeLessThanOrEqual(1)
        }
        expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(weights.some((w) => w > 0) ? 1 : 0, 12)
      }),
      { examples: [[ZEROS], [HUGE]], numRuns: 1000 },
    )
  })

  it('propriété : multiplier tous les poids par un même facteur ne change pas les parts', async () => {
    // 2^-1022 est le plus petit nombre normalisé.
    const normal = (v: number) => v === 0 || (Number.isFinite(v) && v >= 2 ** -1022)
    const factor = fc.oneof(fc.double({ min: 1e-3, max: 1e3, noNaN: true }), fc.double({ min: Number.MIN_VALUE, max: Number.MAX_VALUE, noNaN: true }))
    await fc.assert(
      fc.property(profile, factor, (weights, f) => {
        const scaled = weights.map((w) => w * f)
        fc.pre(scaled.every((v, h) => normal(v) && (v > 0) === weights[h] > 0))
        const before = shares(weights)
        shares(scaled).forEach((part, h) => expect(part).toBeCloseTo(before[h], 12))
      }),
      { examples: [[HOURS.map(() => 1), Number.MAX_VALUE]], numRuns: 1000 },
    )
  })

  it('garde les parts du profil par défaut', () => {
    const total = DEFAULT_DEMAND.hourlyProfile.reduce((a, b) => a + b, 0)
    shares(DEFAULT_DEMAND.hourlyProfile).forEach((part, h) => expect(Math.abs(part - DEFAULT_DEMAND.hourlyProfile[h] / total)).toBeLessThan(1e-12))
  })
})

describe('facteurs horaires et débits d’une zone', () => {
  const cell = tileBbox({ x: -5738, y: 5085 })
  const center: LngLat = [(cell[0] + cell[2]) / 2, (cell[1] + cell[3]) / 2]
  const POLES = Object.keys(DEFAULT_DEMAND.poleProfiles) as PoleKind[]
  const HOURS = Array.from({ length: 24 }, (_, h) => h)
  const series = (value: fc.Arbitrary<number>) => fc.array(value, { minLength: 24, maxLength: 24 })
  const weight = fc.oneof(fc.constant(0), fc.double({ min: 0.01, max: 100, noNaN: true }))
  const kinds = fc.array(fc.constantFrom(...POLES), { minLength: 1, maxLength: 6 })
  const zoneAt = (poles: PoleKind[], params: typeof DEFAULT_DEMAND) => {
    const net = zoneNet(cell, undefined, [], poles.map((kind) => ({ at: center, kind })))
    return buildZones(net, Uint8Array.of(1), { entry: new Uint8Array(1), exit: new Uint8Array(1) }, params, { entering: new Map(), leaving: new Map() })[0]
  }
  const profiles = (value: fc.Arbitrary<number>) => fc.record({ school: series(value), college: series(value), university: series(value), hospital: series(value) })

  it('propriété : aucun facteur n’est négatif, quel que soit l’arrondi des poids de plusieurs lieux', async () => {
    const attraction = fc.double({ min: 0.01, max: 100, noNaN: true })
    await fc.assert(
      fc.property(kinds, fc.tuple(attraction, attraction, attraction, attraction), (poles, weights) => {
        const poleProfiles = Object.fromEntries(POLES.map((k) => [k, HOURS.map((h) => (h === 8 ? 1 : 0))])) as typeof DEFAULT_DEMAND.poleProfiles
        const params = { ...DEFAULT_DEMAND, poleProfiles, attraction: { ...DEFAULT_DEMAND.attraction, ...Object.fromEntries(POLES.map((k, i) => [k, weights[i]])) } }
        const { to, from } = zoneAt(poles, params).hourly!
        for (const factor of [...to, ...from]) expect(factor).toBeGreaterThanOrEqual(0)
      }),
      { numRuns: 2000 },
    )
  })

  it('propriété : multiplier les poids d’un profil de lieu par un même facteur ne change pas les facteurs horaires', async () => {
    // 2^-1022 est le plus petit nombre normalisé.
    const normal = (v: number) => v === 0 || (Number.isFinite(v) && v >= 2 ** -1022)
    const factor = fc.oneof(fc.double({ min: 1e-3, max: 1e3, noNaN: true }), fc.double({ min: 1e-300, max: 1e306, noNaN: true }))
    await fc.assert(
      fc.property(kinds, profiles(weight), fc.constantFrom(...POLES), factor, (poles, poleProfiles, scaledKind, f) => {
        const scaled = poleProfiles[scaledKind].map((w) => w * f)
        fc.pre(scaled.every(normal))
        const before = zoneAt(poles, { ...DEFAULT_DEMAND, poleProfiles }).hourly!
        const after = zoneAt(poles, { ...DEFAULT_DEMAND, poleProfiles: { ...poleProfiles, [scaledKind]: scaled } }).hourly!
        for (const direction of ['to', 'from'] as const) after[direction].forEach((v, h) => expect(v).toBeCloseTo(before[direction][h], 9))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : dans chaque direction, la moyenne des facteurs pondérée par les déplacements de l’heure vaut 1', async () => {
    const share = fc.oneof(fc.constantFrom(0, 1), fc.double({ min: 0.01, max: 0.99, noNaN: true }))
    await fc.assert(
      fc.property(kinds, profiles(weight), series(weight), series(share), (poles, poleProfiles, hourlyProfile, outboundShare) => {
        const params = { ...DEFAULT_DEMAND, poleProfiles, hourlyProfile, outboundShare }
        const { hourly } = zoneAt(poles, params)
        for (const direction of ['to', 'from'] as const) {
          const weights = HOURS.map((h) => hourShare(params, h) * (direction === 'to' ? outboundShare[h] : 1 - outboundShare[h]))
          const mass = weights.reduce((a, b) => a + b, 0)
          const pulled = weights.reduce((sum, w, h) => sum + w * hourly![direction][h], 0)
          // `pulled` vaut 0 quand le lieu n’attire personne aux heures où l’on se déplace.
          if (mass > 0 && pulled > 0) expect(pulled / mass).toBeCloseTo(1, 9)
        }
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : la part de l’heure et le sens fois le facteur restent finis, entre 0 et 24, pour toute valeur que le chargeur accepte', async () => {
    // Quelques heures posées sur un fond de 0 : c’est ce qui donne les très grands facteurs.
    const sparse = (value: fc.Arbitrary<number>) =>
      fc.oneof(series(value), fc.array(fc.tuple(fc.nat({ max: 23 }), value), { minLength: 1, maxLength: 4 }).map((set) => HOURS.map((h) => new Map(set).get(h) ?? 0)))
    const any = fc.oneof(fc.constantFrom(0, 1, 1e-307, 1e-320, Number.MIN_VALUE, Number.MAX_VALUE), fc.double({ min: 0, max: Number.MAX_VALUE, noNaN: true }))
    const share = fc.oneof(fc.constantFrom(0, 0.5, 1), fc.double({ min: 0, max: 1, noNaN: true }))
    const attraction = fc.oneof(fc.constantFrom(0, Number.MIN_VALUE, 3, 1e6), fc.double({ min: 0, max: 1e6, noNaN: true }))
    await fc.assert(
      fc.property(kinds, fc.tuple(attraction, attraction, attraction, attraction), profiles(any), sparse(any), sparse(share), (poles, weights, poleProfiles, hourlyProfile, outboundShare) => {
        const params = { ...DEFAULT_DEMAND, poleProfiles, hourlyProfile, outboundShare, attraction: { ...DEFAULT_DEMAND.attraction, ...Object.fromEntries(POLES.map((k, i) => [k, weights[i]])) } }
        // Sans zone quand aucun lieu ne pèse, sans facteurs quand l’activité est nulle.
        const hourly = zoneAt(poles, params)?.hourly
        if (!hourly) return
        for (const h of HOURS) {
          const part = hourShare(params, h)
          for (const product of [part * outboundShare[h] * hourly.to[h], part * (1 - outboundShare[h]) * hourly.from[h]]) {
            expect(Number.isFinite(product)).toBe(true)
            expect(product).toBeGreaterThanOrEqual(0)
            expect(product).toBeLessThanOrEqual(24)
          }
        }
      }),
      { numRuns: 3000 },
    )
  })
})

describe('répartition des déplacements selon la distance', () => {
  const cell = tileBbox({ x: -5738, y: 5085 })
  const { min } = PARAM_LIMITS.distanceDecayPerKm
  // No upper bound is set: the largest finite number is accepted.
  const max = Math.min(PARAM_LIMITS.distanceDecayPerKm.max, Number.MAX_VALUE)
  const moderate = fc.double({ min, max: 5, noNaN: true })
  /** The whole accepted range: the usual values, those around the underflow of the exponential, and the huge ones. */
  const anyDecay = fc.oneof(moderate, fc.double({ min: 5, max: 1e5, noNaN: true }), fc.double({ min, max, noNaN: true }), fc.constant(max))
  const amount = fc.oneof(fc.constant(0), fc.double({ min: 0.01, max: 1e4, noNaN: true }))
  // A few spots shared by several places, so that destinations often lie at the same distance.
  const coordinate = fc.oneof(fc.constantFrom(0, 0.5, 1), fc.double({ min: 0, max: 1, noNaN: true }))
  const place = fc.record({ type: fc.constantFrom('internal', 'internal', 'internal', 'entries', 'gateway'), homes: amount, activity: amount, u: coordinate, v: coordinate })
  const zonesAt = fc.array(place, { minLength: 1, maxLength: 12 }).map((places) =>
    places.map(({ type, homes, activity, u, v }, node) => ({
      kind: type === 'gateway' ? 'gateway' : 'internal',
      ...(type === 'entries' ? { entries: [] } : {}),
      node,
      center: [cell[0] + u * (cell[2] - cell[0]), cell[1] + v * (cell[3] - cell[1])],
      homes,
      activity,
      throughDaily: 0,
      exitDaily: 0,
      open: true,
    }) as unknown as Zone),
  )
  const internal = (z: Zone) => z.kind === 'internal' && !z.entries
  /** Both matrices, with what a zone produces in each and what draws trips to a destination. */
  const matrices = (zones: Zone[], distanceDecayPerKm: number) => {
    const demand = buildDemand(zones, { ...DEFAULT_DEMAND, distanceDecayPerKm })
    const homeTotal = total(zones.filter(internal), (z) => z.homes)
    const activityTotal = total(zones.filter(internal), (z) => z.activity)
    const half = (homeTotal * DEFAULT_DEMAND.tripsPer100m2Home) / 2
    const direction = (name: 'outbound' | 'inbound', from: 'homes' | 'activity', to: 'homes' | 'activity', fromTotal: number) => ({
      name,
      m: demand[name],
      produced: (z: Zone) => (internal(z) && fromTotal > 0 ? (z[from] / fromTotal) * half : 0),
      weight: (z: Zone) => (internal(z) ? z[to] : 0),
    })
    return [direction('outbound', 'homes', 'activity', homeTotal), direction('inbound', 'activity', 'homes', activityTotal)]
  }
  const km = (a: Zone, b: Zone) => haversineM(a.center, b.center) / 1000
  const near = (value: number, expected: number) => expect(Math.abs(value - expected)).toBeLessThanOrEqual(1e-9 * expected)
  const pair = [-73.6, -73.595].map((lon) => ({ kind: 'internal', center: [lon, 45.5], homes: 100, activity: 100 }) as Zone)

  it('deux zones à 390 m gardent leurs déplacements à toute décroissance (contre-exemple de #538)', () => {
    for (const decay of [1910, 2000, max]) {
      for (const { m } of matrices(pair, decay)) expect([...m], `decay ${decay}`).toEqual([0, 150, 150, 0])
    }
  })

  it('propriété : chaque ligne de `outbound` et de `inbound` somme à ce que produit la zone dès qu’une destination existe, 0 sinon, avec des cases finies et positives ou nulles', async () => {
    await fc.assert(
      fc.property(zonesAt, anyDecay, (zones, decay) => {
        for (const { name, m, produced, weight } of matrices(zones, decay)) {
          for (const value of m) expect(Number.isFinite(value) && value >= 0, `${name} ${value}`).toBe(true)
          zones.forEach((z, i) => {
            const row = m.slice(i * zones.length, (i + 1) * zones.length).reduce((a, b) => a + b, 0)
            near(row, zones.some((other, j) => j !== i && weight(other) > 0) ? produced(z) : 0)
          })
        }
      }),
      { numRuns: 1000, examples: [[pair, 2000], [pair, max]] },
    )
  })

  it('propriété : rien sur la diagonale ni vers une destination de poids nul, porte et zone avec `entries` comprises', async () => {
    await fc.assert(
      fc.property(zonesAt, anyDecay, (zones, decay) => {
        for (const { m, weight } of matrices(zones, decay)) {
          zones.forEach((_, i) => zones.forEach((other, j) => {
            if (i === j || weight(other) === 0) expect(m[i * zones.length + j]).toBe(0)
          }))
        }
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : aux décroissances de 0 à 5, chaque case suit poids × exp(-décroissance × km), normalisé par ligne', async () => {
    await fc.assert(
      fc.property(zonesAt, moderate, (zones, decay) => {
        for (const { m, produced, weight } of matrices(zones, decay)) {
          zones.forEach((z, i) => {
            const terms = zones.map((other, j) => (j === i ? 0 : weight(other) * Math.exp(-decay * km(z, other))))
            const sum = terms.reduce((a, b) => a + b, 0)
            terms.forEach((term, j) => near(m[i * zones.length + j], sum > 0 ? (produced(z) * term) / sum : 0))
          })
        }
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : à très grande décroissance, les déplacements vont aux destinations les plus proches, partagés selon leur poids', async () => {
    // From 1e30 per km, a difference of one rounding step between two distances is already enough to leave nothing to the farther one.
    const huge = fc.double({ min: 1e30, max, noNaN: true })
    await fc.assert(
      fc.property(zonesAt, huge, (zones, decay) => {
        for (const { m, produced, weight } of matrices(zones, decay)) {
          zones.forEach((z, i) => {
            const reachable = zones.filter((other, j) => j !== i && weight(other) > 0)
            const nearest = Math.min(...reachable.map((other) => km(z, other)))
            const sum = total(reachable.filter((other) => km(z, other) === nearest), weight)
            zones.forEach((other, j) => {
              const chosen = j !== i && weight(other) > 0 && km(z, other) === nearest
              near(m[i * zones.length + j], chosen ? (produced(z) * weight(other)) / sum : 0)
            })
          })
        }
      }),
      { numRuns: 500 },
    )
  })
})


describe('zones desservies par le transport en commun', () => {
  const area: Bbox = [-73.601, 45.499, -73.598, 45.516]
  /** A short way east to west, `north` degrees above 45.5: a street (two-way or one-way, maybe closed) or a cycle path. */
  const way = fc.record({
    north: fc.double({ min: 0, max: 0.014, noNaN: true }),
    path: fc.boolean(),
    oneway: fc.constantFrom('no', 'yes', '-1'),
    closed: fc.boolean(),
  })
  const transitCase = fc.record({
    ways: fc.array(way, { minLength: 1, maxLength: 6 }),
    /** Each bus route lists some of the ways, by index. */
    routes: fc.array(fc.array(fc.nat(5), { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 4 }),
    shops: fc.array(fc.double({ min: 0, max: 0.014, noNaN: true }), { minLength: 1, maxLength: 4 }),
  })
  type TransitCase = typeof transitCase extends fc.Arbitrary<infer T> ? T : never

  const allRoutable = (net: ScenarioNetwork) => {
    const n = net.nodes.length
    return buildZones(net, new Uint8Array(n).fill(1), { entry: new Uint8Array(n), exit: new Uint8Array(n) }, DEFAULT_DEMAND, { entering: new Map(), leaving: new Map() })
  }

  function served({ ways, routes, shops }: TransitCase) {
    const idOf = (k: number) => (k % ways.length) + 1
    const imported = buildNetwork(
      {
        elements: ways.map(({ north, path, oneway }, k) => ({
          type: 'way' as const,
          id: k + 1,
          nodes: [10 * k + 1, 10 * k + 2],
          geometry: [{ lon: -73.6, lat: 45.5 + north }, { lon: -73.5995, lat: 45.5 + north }],
          tags: { highway: path ? 'cycleway' : 'residential', oneway },
        })),
      },
      area,
    )
    const network = addContext(imported, {
      elements: [
        ...routes.map((members, r) => ({ type: 'relation' as const, id: 100 + r, tags: { type: 'route', route: 'bus', ref: String(r + 1) }, members: members.map((k) => ({ type: 'way' as const, ref: idOf(k), role: '' })) })),
        ...shops.map((north, i) => ({ type: 'node' as const, id: 200 + i, lon: -73.5998, lat: 45.5 + north, tags: { shop: 'bakery' } })),
      ],
    })
    const net = applyEdits(network, network.segments.filter((sg) => ways[sg.wayId - 1].closed).map((sg) => ({ id: `close-${sg.id}`, kind: 'close' as const, segId: sg.id })))
    const zones = allRoutable(net)
    expect(net.transitLines).toHaveLength(routes.length)
    expect(zones.length).toBeGreaterThan(0)
    return { net, zones }
  }

  it('propriété : une zone reçoit une ligne si et seulement si un tronçon où ses autobus roulent est à distance de marche', async () => {
    await fc.assert(
      fc.property(transitCase, (c) => {
        const { net, zones } = served(c)
        const buses = busLines(net)
        for (const z of zones) {
          // Indexes of `net.transitLines`, increasing and without repeats.
          const near = buses.flatMap(({ slots }, i) => (slots.some((slot) => haversineM(polylineMidpoint(net.segments[slot >> 1].coords), z.center) <= DEFAULT_DEMAND.walkAccessM) ? [i] : []))
          expect(z.lines).toEqual(near)
          expect(z.servedByTransit).toBe(z.lines.length > 0)
        }
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : une ligne tracée seulement sur des pistes ne dessert aucune zone', async () => {
    await fc.assert(
      fc.property(transitCase, (c) => {
        const { zones } = served({ ...c, ways: c.ways.map((w) => ({ ...w, path: true })) })
        for (const z of zones) expect([z.lines, z.servedByTransit]).toEqual([[], false])
      }),
      { numRuns: 100 },
    )
  })

  it('propriété : ajouter des pistes à une ligne ne change les lignes d’aucune zone', async () => {
    await fc.assert(
      fc.property(transitCase, (c) => {
        const { net, zones } = served(c)
        // A line left without a way keeps its place in the list.
        const transitLines = net.transitLines.map((line) => ({ ...line, wayIds: line.wayIds.filter((id) => !c.ways[id - 1].path) }))
        expect(zones.map((z) => z.lines)).toEqual(allRoutable({ ...net, transitLines }).map((z) => z.lines))
      }),
      { numRuns: 300 },
    )
  })
})

describe('tronçons où roulent les autobus d’une ligne', () => {
  // Several segments share a way (ids 1 to 4); a line also lists ways the network lacks (5 and 6), and repeats some.
  const street = fc.record({ wayId: fc.integer({ min: 1, max: 4 }), lanesForward: fc.nat(2), lanesBackward: fc.nat(2) })
  const anyNetwork: fc.Arbitrary<Network> = fc
    .record({
      streets: fc.array(street, { minLength: 1, maxLength: 12 }),
      lines: fc.array(fc.array(fc.integer({ min: 1, max: 6 }), { maxLength: 8 }), { minLength: 1, maxLength: 4 }),
    })
    .map(({ streets, lines }) => ({
      nodes: streets.flatMap((_, k) => [0, 1].map((end) => ({ lon: -73.6 + end * 0.001, lat: 45.5 + k * 0.001, gateway: false }))),
      segments: streets.map((s, id): Segment => ({ ...s, id, from: 2 * id, to: 2 * id + 1, coords: [[-73.6, 45.5 + id * 0.001], [-73.599, 45.5 + id * 0.001]], name: '', roadClass: 'residential', ramp: false, speedKmh: 40, bike: 'none', bikeContraflow: false })),
      signals: [],
      stops: [],
      turnBans: [],
      buildings: [],
      activityPoints: [],
      transitLines: lines.map((wayIds, i) => ({ id: i + 1, ref: String(i + 1), name: '', wayIds })),
      bbox: [-73.601, 45.499, -73.598, 45.516],
      importedAt: '',
      contextLoaded: true,
    }))

  const seg = fc.nat(30)
  const node = fc.nat(30)
  /** Changes that close, remove, redirect, cut or add streets, on references that may not exist. */
  const anyEdit: fc.Arbitrary<Edit> = fc.oneof(
    fc.record({ kind: fc.constantFrom('close' as const, 'delete' as const), segId: seg }),
    fc.record({ kind: fc.constant('direction' as const), segId: seg, direction: fc.constantFrom('both' as const, 'forward' as const, 'backward' as const) }),
    fc.record({ kind: fc.constant('deleteNode' as const), node }),
    fc.record({ kind: fc.constant('node' as const), ref: fc.nat(30).map((k) => 1_000_000_000 + 2 * k), lon: fc.constant(-73.5995), lat: fc.double({ min: 45.5, max: 45.512, noNaN: true }), onSeg: fc.option(seg) }),
    fc.record({ kind: fc.constant('add' as const), segId: fc.nat(30).map((k) => 2_000_000_000 + k), from: node, to: node, via: fc.constant<LngLat[]>([]), roadClass: fc.constantFrom('residential' as const, 'cycleway' as const), lanes: fc.integer({ min: 1, max: 2 }), speedKmh: fc.constant(40) }),
  )
  const scenario = fc.tuple(anyNetwork, fc.array(anyEdit, { maxLength: 10 })).map(([network, edits]) => applyEdits(network, edits))

  it('propriété : `net.segments[i].id` vaut `i` après les modifications d’un scénario', async () => {
    await fc.assert(
      fc.property(scenario, (net) => {
        expect(net.segments.map((sg) => sg.id)).toEqual([...net.segments.keys()])
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : les tronçons d’une ligne sont les tronçons ouverts, d’une voie de la ligne, avec au moins une voie d’auto', async () => {
    await fc.assert(
      fc.property(scenario, (net) => {
        const found = busSegments(net)
        expect(found).toHaveLength(net.transitLines.length)
        net.transitLines.forEach(({ wayIds }, i) => {
          const expected = net.segments.filter((sg) => sg.status === 'open' && wayIds.includes(sg.wayId) && sg.lanesForward + sg.lanesBackward > 0).map((sg) => sg.id)
          expect([...found[i]].sort((a, b) => a - b)).toEqual(expected)
        })
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : les slots d’une ligne sont uniques, sur des sens avec une voie d’auto, dans l’ordre des voies, des tronçons, puis des sens', async () => {
    await fc.assert(
      fc.property(scenario, (net) => {
        busLines(net).forEach(({ slots }, i) => {
          const { wayIds } = net.transitLines[i]
          expect(new Set(slots).size).toBe(slots.length)
          for (const slot of slots) {
            const sg = net.segments[slot >> 1]
            expect(slot % 2 ? sg.lanesBackward : sg.lanesForward).toBeGreaterThan(0)
          }
          // `indexOf` gives the first appearance of a repeated way.
          const rank = (slot: number) => wayIds.indexOf(net.segments[slot >> 1].wayId)
          expect(slots).toEqual([...slots].sort((a, b) => rank(a) - rank(b) || a - b))
          // Every car direction of every open segment of the line is there.
          const directions = net.segments.filter((sg) => sg.status === 'open' && wayIds.includes(sg.wayId)).flatMap((sg) => [sg.lanesForward, sg.lanesBackward].filter((lanes) => lanes > 0))
          expect(slots).toHaveLength(directions.length)
        })
      }),
      { numRuns: 500 },
    )
  })
})
