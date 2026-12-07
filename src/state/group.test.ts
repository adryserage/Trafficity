import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyEdits, CREATED_REF, type ScenarioNetwork } from '../engine/graph'
import { addContext, buildGroupNetwork, buildNetwork, mergeResponses, type OverpassResponse } from '../engine/osm'
import type { Bbox } from '../engine/overpassQueries'
import { clipToBox, inStudyArea } from '../engine/studyArea'
import type { CountSite, Edit, EdgeSection, LngLat, Network, ParkingSide } from '../engine/types'
import { checkSelection, contiguous, groupId, MAX_GROUP_TILES, remapEdits } from './group'
import type { Sector, SectorGroup } from './store'
import { tileBbox, tileKey, type Tile } from './tiles'

const cache = vi.hoisted(() => new Map<string, unknown>())
const fetchCell = vi.hoisted(() => vi.fn())
vi.mock('idb-keyval', () => ({
  get: async (key: string) => structuredClone(cache.get(key)),
  set: async (key: string, value: unknown) => void cache.set(key, structuredClone(value)),
  del: async (key: string) => void cache.delete(key),
}))
vi.mock('../engine/osm', async (orig) => ({ ...(await orig<typeof import('../engine/osm')>()), fetchCell }))
vi.mock('../sim/client', () => ({ simulationClient: { simulate: vi.fn(async () => ({ calibrationFactors: null })) } }))
vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) })

const { useStore } = await import('./store')
const { loadCommunityCounts, loadCsvCounts, loadSignalPlans, removeGroup, removeSector, startApp, toggleGroupTile } = await import('./actions')
const { simulationClient } = await import('../sim/client')
const { parseProject, serializeProject } = await import('./projectFile')

type Element = OverpassResponse['elements'][number]
type Way = Extract<Element, { type: 'way' }>

// Four cells of Terrebonne: three side by side in one row, one in the row below, offset (the grid is staggered).
const WEST: Tile = { x: -5739, y: 5086 }
const MID: Tile = { x: -5738, y: 5086 }
const EAST: Tile = { x: -5737, y: 5086 }
const SOUTH: Tile = { x: -5738, y: 5085 }
const box = (t: Tile) => tileBbox(t)
const at = (t: Tile, u: number, v: number): LngLat => {
  const [w, s, e, n] = box(t)
  return [w + u * (e - w), s + v * (n - s)]
}

const street = (id: number, nodes: number[], points: LngLat[], name: string): Way => ({
  type: 'way',
  id,
  nodes,
  geometry: points.map(([lon, lat]) => ({ lon, lat })),
  tags: { highway: 'tertiary', name },
})
const coordsOf = (w: Way): LngLat[] => (w.geometry ?? []).map((g) => [g.lon, g.lat])
/** What Overpass answers for one cell: the ways with a piece in it, whole. */
const answerFor = (cell: Bbox, elements: Element[]): OverpassResponse => ({
  elements: elements.filter((e) => {
    if (e.type !== 'way') return true
    const c = coordsOf(e)
    return c.some((p, i) => (i + 1 < c.length ? clipToBox(p, c[i + 1], cell) !== null : inStudyArea([cell], p[0], p[1])))
  }),
})

// A boulevard across the middle and east cells, crossed by one street in each.
const A = at(MID, 0.25, 0.5)
const B = at(MID, 0.75, 0.5)
const C = at(EAST, 0.25, 0.5)
const D = at(EAST, 0.75, 0.5)
const OUT: LngLat = [box(EAST)[2] + 0.002, A[1]]
const MID_TOP = at(MID, 0.75, 0.8)
const EAST_TOP = at(EAST, 0.25, 0.8)
const BOULEVARD = street(1, [1, 2, 3, 4, 5], [A, B, C, D, OUT], 'Boulevard des Seigneurs')
const MOULIN = street(2, [6, 2, 7], [at(MID, 0.75, 0.2), B, MID_TOP], 'Rue du Moulin')
const ERABLES = street(3, [8, 3, 9], [at(EAST, 0.25, 0.2), C, EAST_TOP], 'Rue des Érables')
/** A street mapped when the middle cell was imported, gone from OpenStreetMap since. */
const GONE = street(10, [11, 12], [at(MID, 0.5, 0.3), at(EAST, 0.5, 0.3)], 'Rue disparue')
const ELEMENTS: Element[] = [BOULEVARD, MOULIN, ERABLES]

const sectorOf = (tile: Tile, name: string, elements: Element[] = ELEMENTS, extra: Partial<Sector> = {}): Sector => ({
  id: tileKey(tile),
  name,
  tile,
  network: buildNetwork(answerFor(box(tile), elements), box(tile)),
  edits: [],
  sites: [],
  ...extra,
})
const groupNetwork = (tiles: Tile[], elements: Element[] = ELEMENTS) => buildGroupNetwork(tiles.map((t) => answerFor(box(t), elements)), tiles.map(box))
const same = (p: LngLat, q: LngLat) => Math.abs(p[0] - q[0]) < 1e-9 && Math.abs(p[1] - q[1]) < 1e-9
/** Index of the segment of `wayId` that starts at `from`. */
const segFrom = (net: Network, wayId: number, from: LngLat) => net.segments.findIndex((s) => s.wayId === wayId && same(s.coords[0], from))
const nodeAt = (net: Network, p: LngLat) => net.nodes.findIndex((n) => same([n.lon, n.lat], p))

/** The boulevard of the two cells, mapped in OpenStreetMap from west to east or from east to west. */
const boulevard = (reversed: boolean): Way => (reversed ? street(1, [5, 4, 3, 2, 1], [OUT, D, C, B, A], 'Boulevard des Seigneurs') : BOULEVARD)
/** Longitude of the limit between the middle and east cells. */
const LIMIT = box(MID)[2]
/** The piece of the boulevard a sector has at the limit. */
const borderPiece = (net: Network) => net.segments.findIndex((s) => s.wayId === 1 && s.coords.some((p) => Math.abs(p[0] - LIMIT) < 1e-12))
/** Longitudes a piece of the boulevard spans: it runs along one latitude. */
const span = (coords: LngLat[]): [number, number] => [Math.min(...coords.map((p) => p[0])), Math.max(...coords.map((p) => p[0]))]
const overlaps = (a: [number, number], b: [number, number]) => Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > 1e-9

interface BoulevardPlan {
  /** Where the sector cuts its piece, as a share of the way from the limit to its intersection; null: no cut. */
  cut: number | null
  /** A speed on its piece, before or after its cut; null: none. */
  speed: 'avant' | 'après' | null
}
interface BoulevardEdits {
  sector: Sector
  speedKmh: number
  /** Longitudes of the piece the speed names in its sector: the whole piece, or its first half after its own cut. */
  extent: [number, number] | null
  cutLon: number | null
}
function onBoulevard(sector: Sector, plan: BoulevardPlan, speedKmh: number): BoulevardEdits {
  const net = sector.network
  const piece = borderPiece(net)
  const far = sector.id === tileKey(MID) ? B : C
  const cutLon = plan.cut === null ? null : LIMIT + plan.cut * (far[0] - LIMIT)
  const cut: Edit[] = cutLon === null ? [] : [{ kind: 'node', ref: 1_000_000, lon: cutLon, lat: A[1], onSeg: piece }]
  const speed: Edit[] = plan.speed ? [{ kind: 'speed', segId: piece, speedKmh }] : []
  sector.edits = plan.speed === 'après' ? [...cut, ...speed] : [...speed, ...cut]
  const start = net.segments[piece].coords[0][0]
  const extent = !plan.speed ? null : plan.speed === 'après' && cutLon !== null ? span([[start, 0], [cutLon, 0]]) : span(net.segments[piece].coords)
  return { sector, speedKmh, extent, cutLon }
}

/**
 * The invariant of the report, on the boulevard between B and C once the group's edits are applied: a speed sits only on
 * pieces that overlap the piece its sector changed, and does sit there unless it is listed; a cut kept is where its sector
 * put it, never on another cut.
 */
function checkBoulevard(group: Network, sides: BoulevardEdits[], moved: { edits: Edit[]; unmapped: string[] }): ScenarioNetwork['segments'] {
  const scenario = applyEdits(group, moved.edits)
  const [lo, hi] = span([B, C])
  const between = scenario.segments.filter((s) => s.wayId === 1 && span(s.coords)[0] >= lo - 1e-9 && span(s.coords)[1] <= hi + 1e-9)
  const listed = (sector: Sector, what: RegExp) => moved.unmapped.some((n) => n.startsWith(`Secteur ${sector.name} :`) && what.test(n))
  let cuts = 0
  for (const { sector, speedKmh, extent, cutLon } of sides) {
    if (extent) {
      for (const s of scenario.segments.filter((s) => s.wayId === 1 && s.speedKmh === speedKmh)) expect(overlaps(span(s.coords), extent)).toBe(true)
      const probe = extent[0] + (extent[1] - extent[0]) / 3
      if (!listed(sector, /km\/h/)) expect(between.find((s) => span(s.coords)[0] < probe && probe < span(s.coords)[1])?.speedKmh).toBe(speedKmh)
    }
    if (cutLon !== null && !listed(sector, /Nouvelle intersection/)) {
      cuts++
      expect(between.some((s) => Math.abs(s.coords[0][0] - cutLon) < 1e-9)).toBe(true)
    }
  }
  expect(between).toHaveLength(1 + cuts)
  expect(new Set(scenario.segments.map((s) => s.ref)).size).toBe(scenario.segments.length)
  return between
}

describe('règle de formation', () => {
  it('refuse deux cases sans bord commun et une 5e case, accepte deux rangées décalées qui partagent une partie de bord', () => {
    const far: Tile = { x: -5736, y: 5085 }
    expect(Math.min(box(MID)[2], box(far)[2]) - Math.max(box(MID)[0], box(far)[0])).toBeLessThan(0)
    expect(checkSelection([MID, far])).toMatch(/se toucher par un bord/)
    expect(checkSelection([WEST, EAST])).toMatch(/se toucher par un bord/)

    expect(checkSelection([{ x: -5738, y: 5086 }, { x: -5738, y: 5085 }])).toBeNull()
    expect(checkSelection([WEST, MID, EAST, SOUTH])).toBeNull()
    expect(checkSelection([WEST, MID, EAST, SOUTH, { x: -5736, y: 5086 }])).toBe(`Un groupe compte ${MAX_GROUP_TILES} cases au plus.`)
    expect(checkSelection([MID, MID])).toMatch(/qu’une fois/)
    expect(checkSelection([MID])).toBeNull()
  })

  it('une sélection refusée rend un message et laisse la sélection précédente', async () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    const tiles = [WEST, MID, EAST, SOUTH, { x: -5736, y: 5086 }]
    const sectors = tiles.map((t, i) => sectorOf(t, `S${i}`))
    const four = sectors.slice(0, 4).map((s) => s.id).sort()
    useStore.setState({ sectors, groups: [], groupSelection: four, activeId: groupId(four), job: { kind: 'idle' } })
    const message = await toggleGroupTile(sectors[4].id)
    expect(message).toBe(`Un groupe compte ${MAX_GROUP_TILES} cases au plus.`)
    expect(useStore.getState()).toMatchObject({ groupSelection: four, activeId: groupId(four), groups: [], job: { kind: 'failed', message } })
    vi.unstubAllEnvs()
  })
})

describe('report des modifications de scénario', () => {
  it('scénario : une fermeture est reportée par way et position, sur un tronçon de bord prolongé comme à l’intérieur', () => {
    const mid = sectorOf(MID, 'Milieu')
    const east = sectorOf(EAST, 'Est')
    mid.edits = [{ kind: 'close', segId: segFrom(mid.network, 1, B) }]
    east.edits = [{ kind: 'close', segId: segFrom(east.network, 1, C) }]
    expect(mid.network.segments[mid.edits[0].kind === 'close' ? mid.edits[0].segId : -1].coords.at(-1)![0]).toBeCloseTo(box(MID)[2], 12)

    const group = groupNetwork([MID, EAST])
    const { edits, unmapped } = remapEdits([mid, east], group)
    expect(unmapped).toEqual([])
    // The middle cell's piece ended at the limit: in the group it runs on to the next intersection.
    const closed = applyEdits(group, edits).segments.filter((s) => s.status === 'closed')
    expect(closed.map((s) => [s.wayId, s.coords[0]])).toEqual([
      [1, B],
      [1, C],
    ])
    expect(closed[0].coords.at(-1)).toEqual(C)
    expect(closed[1].coords).toContainEqual(D)
  })

  it('scénario : un tronçon ajouté dans deux secteurs garde ses extrémités, sans collision de références', () => {
    const drawn = (sector: Sector, top: LngLat, free: LngLat): Edit[] => {
      const net = sector.network
      const cutOn = segFrom(net, sector.id === tileKey(MID) ? 2 : 3, sector.id === tileKey(MID) ? B : C)
      return [
        { kind: 'node', ref: 1_000_000, lon: free[0], lat: free[1], onSeg: null },
        { kind: 'add', segId: 1_000_002, from: nodeAt(net, top), to: 1_000_000, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 },
        { kind: 'node', ref: 1_000_004, lon: (B[0] + 0.0001), lat: (B[1] + MID_TOP[1]) / 2, onSeg: cutOn },
        { kind: 'close', segId: 1_000_005 },
      ]
    }
    const mid = sectorOf(MID, 'Milieu')
    const east = sectorOf(EAST, 'Est')
    const midFree = at(MID, 0.6, 0.9)
    const eastFree = at(EAST, 0.4, 0.9)
    mid.edits = drawn(mid, MID_TOP, midFree)
    east.edits = drawn(east, EAST_TOP, eastFree)
    east.edits[2] = { ...east.edits[2], lon: C[0] + 0.0001, lat: (C[1] + EAST_TOP[1]) / 2 } as Edit

    const group = groupNetwork([MID, EAST])
    const { edits, unmapped } = remapEdits([mid, east], group)
    expect(unmapped).toEqual([])
    // Cuts of a street go first, then the other edits sector by sector, each sector in its own block of references.
    expect(edits.map((e) => e.kind)).toEqual(['node', 'node', 'node', 'add', 'close', 'node', 'add', 'close'])
    const refs = (list: Edit[]) => list.flatMap((e) => (e.kind === 'node' ? [e.ref, e.ref + 1] : e.kind === 'add' ? [e.segId, e.to] : e.kind === 'close' ? [e.segId] : []))
    const midRefs = refs([edits[0], ...edits.slice(2, 5)])
    const eastRefs = refs([edits[1], ...edits.slice(5)])
    expect(Math.min(...midRefs)).toBeGreaterThanOrEqual(Math.max(group.nodes.length, group.segments.length))
    expect(Math.max(...midRefs)).toBeLessThan(Math.min(...eastRefs))
    expect(Math.max(...eastRefs)).toBeLessThan(CREATED_REF)

    const scenario = applyEdits(group, edits)
    const added = scenario.segments.filter((s) => s.added)
    expect(added.map((s) => [s.coords[0], s.coords.at(-1)])).toEqual([
      [MID_TOP, midFree],
      [EAST_TOP, eastFree],
    ])
    expect(new Set(scenario.segments.map((s) => s.ref)).size).toBe(scenario.segments.length)
    const closed = scenario.segments.filter((s) => s.status === 'closed')
    expect(closed.map((s) => [s.wayId, s.coords.at(-1)])).toEqual([
      [2, MID_TOP],
      [3, EAST_TOP],
    ])
  })

  it('scénario : une modification sur un tronçon de bord disparu ou un nœud de limite est signalée, avec le secteur et la rue', () => {
    const mid = sectorOf(MID, 'Milieu', [...ELEMENTS, GONE])
    const net = mid.network
    const gone = segFrom(net, 10, at(MID, 0.5, 0.3))
    const edge = net.nodes.findIndex((n) => n.gateway && Math.abs(n.lon - box(MID)[2]) < 1e-12 && Math.abs(n.lat - A[1]) < 1e-12)
    expect(gone).toBeGreaterThanOrEqual(0)
    expect(edge).toBeGreaterThanOrEqual(0)
    mid.edits = [
      { kind: 'close', segId: gone },
      { kind: 'reshape', segId: segFrom(net, 1, B), via: [at(MID, 0.9, 0.55)] },
      { kind: 'signal', node: edge, cycleS: 90, mainGreenShare: 0.6 },
      { kind: 'node', ref: 1_000_000, lon: at(MID, 0.6, 0.3)[0], lat: at(MID, 0.6, 0.3)[1], onSeg: gone },
      { kind: 'add', segId: 1_000_002, from: 1_000_000, to: nodeAt(net, A), via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 },
      { kind: 'speed', segId: segFrom(net, 1, A), speedKmh: 30 },
    ]
    const group = groupNetwork([MID, EAST])
    const moved = remapEdits([mid], group)
    expect(moved.edits).toEqual([{ kind: 'speed', segId: segFrom(group, 1, A), speedKmh: 30 }])
    expect(moved.unmapped).toEqual([
      'Secteur Milieu : « Fermer Rue disparue » non reportée dans le groupe.',
      'Secteur Milieu : « Nouveau tracé pour Boulevard des Seigneurs » non reportée dans le groupe.',
      expect.stringMatching(/^Secteur Milieu : « Feu : .* \(Boulevard des Seigneurs\) » non reportée/),
      'Secteur Milieu : « Nouvelle intersection sur Rue disparue » non reportée dans le groupe.',
      'Secteur Milieu : « Nouvelle rue (rue résidentielle) » non reportée dans le groupe.',
    ])
  })

  it('scénario : une modification non reportée sur un nœud sans rue nommée le dit', () => {
    const start = at(MID, 0.5, 0.3)
    const unnamed: Way = { ...GONE, tags: { highway: 'tertiary' } }
    const mid = sectorOf(MID, 'Milieu', [...ELEMENTS, unnamed])
    const node = nodeAt(mid.network, start)
    expect(node).toBeGreaterThanOrEqual(0)
    mid.edits = [{ kind: 'signal', node, cycleS: 90, mainGreenShare: 0.6 }]
    const { unmapped } = remapEdits([mid], groupNetwork([MID, EAST]))
    expect(unmapped).toEqual([expect.stringMatching(/^Secteur Milieu : « Feu : .* \(rue sans nom\) » non reportée dans le groupe\.$/)])
  })

  it('scénario : un secteur rapporté sur son propre réseau garde chaque référence importée', () => {
    const mid = sectorOf(MID, 'Milieu')
    const net = mid.network
    mid.edits = [
      ...net.segments.map((_, segId): Edit => ({ kind: 'lanes', segId, lanes: 2 })),
      ...net.segments.map((_, segId): Edit => ({ kind: 'reshape', segId, via: [] })),
      ...net.nodes.map((_, node): Edit => ({ kind: 'removeSignal', node })),
    ]
    expect(remapEdits([mid], net)).toEqual({ edits: mid.edits, unmapped: [] })
  })
})

describe('report des modifications de deux secteurs sur une même rue', () => {
  it('scénario : une coupe dans un secteur, une vitesse puis une coupe dans l’autre : chacune vise le morceau de son secteur, dans les deux sens du tracé', () => {
    for (const reversed of [false, true]) {
      const elements = [boulevard(reversed), MOULIN, ERABLES]
      const group = groupNetwork([MID, EAST], elements)
      expect([30, 40]).not.toContain(group.segments[segFrom(group, 1, reversed ? C : B)].speedKmh)
      for (const cutter of ['Milieu', 'Est']) {
        for (const secondCut of [null, 0.5]) {
          const mid = sectorOf(MID, 'Milieu', elements)
          const east = sectorOf(EAST, 'Est', elements)
          const cuts: BoulevardPlan = { cut: 0.5, speed: null }
          const changes: BoulevardPlan = { cut: secondCut, speed: 'avant' }
          const sides = [onBoulevard(mid, cutter === 'Milieu' ? cuts : changes, 30), onBoulevard(east, cutter === 'Est' ? cuts : changes, 40)]
          // Members in id order, as the group is formed: the east cell first.
          const moved = remapEdits([east, mid], group)
          expect(moved.unmapped).toEqual([])
          checkBoulevard(group, sides, moved)
        }
      }
    }
  })

  it('scénario : boulevard tracé d’est en ouest, coupe dans l’Est, vitesse dans le Milieu : la limite vise le tronçon qui contient le morceau du Milieu', () => {
    const elements = [boulevard(true), MOULIN, ERABLES]
    const group = groupNetwork([MID, EAST], elements)
    const mid = sectorOf(MID, 'Milieu', elements)
    const east = sectorOf(EAST, 'Est', elements)
    onBoulevard(east, { cut: 0.5, speed: null }, 40)
    onBoulevard(mid, { cut: null, speed: 'avant' }, 30)
    const moved = remapEdits([east, mid], group)
    expect(moved.unmapped).toEqual([])
    const cut = LIMIT + 0.5 * (C[0] - LIMIT)
    const between = applyEdits(group, moved.edits).segments.filter((s) => s.wayId === 1 && span(s.coords)[0] >= B[0] - 1e-9 && span(s.coords)[1] <= C[0] + 1e-9)
    expect(between.map((s) => [s.coords[0][0], s.coords.at(-1)![0], s.speedKmh])).toEqual([
      [C[0], expect.closeTo(cut, 12), group.segments[segFrom(group, 1, C)].speedKmh],
      [expect.closeTo(cut, 12), B[0], 30],
    ])
  })

  it('scénario : deux secteurs qui donnent deux vitesses au même tronçon : la première reste, l’autre est signalée', () => {
    const mid = sectorOf(MID, 'Milieu')
    const east = sectorOf(EAST, 'Est')
    mid.edits = [{ kind: 'speed', segId: borderPiece(mid.network), speedKmh: 30 }]
    east.edits = [{ kind: 'speed', segId: borderPiece(east.network), speedKmh: 40 }]
    const group = groupNetwork([MID, EAST])
    const moved = remapEdits([east, mid], group)
    expect(moved.edits).toEqual([{ kind: 'speed', segId: segFrom(group, 1, B), speedKmh: 40 }])
    expect(moved.unmapped).toEqual(['Secteur Milieu : « Boulevard des Seigneurs : 30 km/h » non reportée dans le groupe : le secteur Est donne une autre valeur à ce tronçon.'])
    // The same value on both sides of the limit is no disagreement.
    mid.edits = [{ kind: 'speed', segId: borderPiece(mid.network), speedKmh: 40 }]
    expect(remapEdits([east, mid], group)).toEqual({ edits: [...moved.edits, ...moved.edits], unmapped: [] })
  })

  it('scénario : une coupe qui étendrait la modification d’un autre secteur au-delà de son morceau est signalée, avec ce qui en dépend', () => {
    const mid = sectorOf(MID, 'Milieu')
    const east = sectorOf(EAST, 'Est')
    const piece = borderPiece(east.network)
    mid.edits = [{ kind: 'speed', segId: borderPiece(mid.network), speedKmh: 30 }]
    // The east cell changes its piece before cutting it: the cut keeps its place, after the middle cell's speed.
    east.edits = [
      { kind: 'lanes', segId: piece, lanes: 2 },
      { kind: 'node', ref: 1_000_000, lon: LIMIT + 0.5 * (C[0] - LIMIT), lat: A[1], onSeg: piece },
      { kind: 'close', segId: 1_000_001 },
    ]
    const group = groupNetwork([MID, EAST])
    const moved = remapEdits([mid, east], group)
    expect(moved.edits).toEqual([
      { kind: 'speed', segId: segFrom(group, 1, B), speedKmh: 30 },
      { kind: 'lanes', segId: segFrom(group, 1, B), lanes: 2 },
    ])
    expect(moved.unmapped).toEqual([
      'Secteur Est : « Nouvelle intersection sur Boulevard des Seigneurs » non reportée dans le groupe : ce tronçon porte une modification du secteur Milieu.',
      'Secteur Est : « Fermer rue sans nom » non reportée dans le groupe.',
    ])
  })

  it('propriété : coupes et vitesses de deux secteurs sur une rue qui traverse leur limite restent chacune sur le morceau de leur secteur', () => {
    const plan = fc.record({
      cut: fc.option(fc.integer({ min: 1, max: 9 }).map((k) => k / 10), { nil: null }),
      speed: fc.constantFrom<BoulevardPlan['speed']>(null, 'avant', 'après'),
    })
    const networks = [false, true].map((reversed) => {
      const elements = [boulevard(reversed), MOULIN, ERABLES]
      return { elements, group: groupNetwork([MID, EAST], elements) }
    })
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), plan, plan, (reversed, midFirst, midPlan, eastPlan) => {
        const { elements, group } = networks[Number(reversed)]
        const mid = sectorOf(MID, 'Milieu', elements)
        const east = sectorOf(EAST, 'Est', elements)
        const sides = [onBoulevard(mid, midPlan, 30), onBoulevard(east, eastPlan, 40)]
        const moved = remapEdits(midFirst ? [mid, east] : [east, mid], group)
        checkBoulevard(group, sides, moved)
        // Only two speeds on one street may clash: a cut and a speed always find their piece.
        if (!midPlan.speed || !eastPlan.speed) expect(moved.unmapped).toEqual([])
      }),
      { numRuns: 200 },
    )
  })
})

describe('formation du groupe', () => {
  const tiles = [WEST, MID, EAST, SOUTH]
  const sectors = () => tiles.map((t, i) => sectorOf(t, ['Ouest', 'Milieu', 'Est', 'Sud'][i]))
  const ids = tiles.map(tileKey).sort()
  const three = ids.filter((id) => id !== tileKey(SOUTH))

  beforeEach(() => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: { records: [] } }) })))
    cache.clear()
    fetchCell.mockReset()
    fetchCell.mockImplementation(async (kind: string, bbox: Bbox) => (kind === 'streets' ? answerFor(bbox, ELEMENTS) : { elements: [] }))
    useStore.setState({ sectors: sectors(), groups: [], groupSelection: three, activeId: groupId(three), runs: {}, job: { kind: 'idle' } })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.stubGlobal('fetch', globalThis.fetch)
  })

  it('cache : aucune requête quand les cases sont en cache, 8 au plus sinon', async () => {
    expect(await toggleGroupTile(tileKey(SOUTH))).toBeNull()
    expect(fetchCell).toHaveBeenCalledTimes(8)
    expect(fetchCell.mock.calls.filter(([kind]) => kind === 'streets')).toHaveLength(4)
    const group = useStore.getState().groups[0]
    expect(group.id).toBe(groupId(ids))
    expect(useStore.getState()).toMatchObject({ activeId: group.id, groupSelection: ids, job: { kind: 'idle' } })
    expect(group.network.cells).toHaveLength(4)
    expect(group.network.contextLoaded).toBe(true)

    removeGroup(group.id)
    expect(useStore.getState().groups).toEqual([])
    useStore.setState({ groupSelection: three, activeId: groupId(three) })
    fetchCell.mockClear()
    expect(await toggleGroupTile(tileKey(SOUTH))).toBeNull()
    expect(fetchCell).not.toHaveBeenCalled()
    expect(useStore.getState().groups.map((g) => g.id)).toEqual([groupId(ids)])
  })

  it('cache : un échec de téléchargement laisse le projet comme avant, avec un message', async () => {
    fetchCell.mockImplementation(async (kind: string, bbox: Bbox) => {
      if (bbox[1] === box(SOUTH)[1]) throw new Error('Le serveur OpenStreetMap ne répond pas pour le moment.')
      return kind === 'streets' ? answerFor(bbox, ELEMENTS) : { elements: [] }
    })
    const before = useStore.getState()
    const message = await toggleGroupTile(tileKey(SOUTH))
    expect(message).toContain('ne répond pas')
    const after = useStore.getState()
    expect(after.job).toEqual({ kind: 'failed', message })
    expect([after.sectors, after.groups, after.activeId, after.groupSelection]).toEqual([before.sectors, before.groups, before.activeId, before.groupSelection])
  })

  it('cache : un calcul en cours refuse la sélection sans rien changer', async () => {
    useStore.setState({ job: { kind: 'busy', label: 'Import', share: null } })
    expect(await toggleGroupTile(tileKey(SOUTH))).toMatch(/calcul est en cours/)
    expect(fetchCell).not.toHaveBeenCalled()
    expect(useStore.getState().groupSelection).toEqual(three)
  })

  it('données : comptages et sections du MTMD réunis sans doublon, matrice O-D et feux absents dans les avis', async () => {
    const site = (id: string) => ({ id, source: 'csv', name: id, lon: 0, lat: 0, target: 'node', hourly: {}, daily: null, year: null }) as CountSite
    const section = (id: string): EdgeSection => ({ id, name: id, daily: 1000, year: 2025, lines: [] })
    const [west, mid, east, south] = sectors()
    mid.sites = [site('a'), site('b')]
    east.sites = [{ ...site('b'), name: 'copie' }, site('c')]
    mid.network = { ...mid.network, edgeSections: [section('mtmd:1')] }
    east.network = { ...east.network, edgeSections: [section('mtmd:1'), section('mtmd:2')] }
    mid.od = { source: 'Essai', year: 2023, importedAt: '2026-12-07T00:00:00.000Z', zones: [], rows: [] } as never
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })))
    useStore.setState({ sectors: [west, mid, east, south] })
    expect(await toggleGroupTile(tileKey(SOUTH))).toBeNull()
    const group = useStore.getState().groups[0]
    // Members in id order: the east cell comes first, so its copy of `b` stays.
    expect(group.members).toEqual(ids)
    expect(group.sites.map((s) => [s.id, s.name])).toEqual([
      ['b', 'copie'],
      ['c', 'c'],
      ['a', 'a'],
    ])
    expect(group.network.edgeSections?.map((s) => s.id)).toEqual(['mtmd:1', 'mtmd:2'])
    expect(group.od).toBeUndefined()
    expect(group.notices).toEqual([expect.stringContaining('Secteur Milieu : sa matrice Origine-Destination ne suit pas'), expect.stringContaining('Feux de la Ville de Montréal non chargés')])
    expect(useStore.getState().sectors).toEqual([west, mid, east, south])
  })

  it('retrait : retirer un secteur membre retire le groupe, avec un avis', async () => {
    await toggleGroupTile(tileKey(SOUTH))
    const group = useStore.getState().groups[0]
    useStore.setState({ runs: { [group.id]: { running: false } as never } })
    removeSector(tileKey(MID))
    const state = useStore.getState()
    expect(state.groups).toEqual([])
    expect(state.runs).toEqual({})
    expect(state.sectors.map((s) => s.id)).not.toContain(tileKey(MID))
    expect(state.activeId).toBe(group.members.find((m) => m !== tileKey(MID)))
    expect(state.job).toEqual({ kind: 'failed', message: `Groupe « ${group.name} » retiré avec son secteur « Milieu ».` })
  })

  it('réglage : coupé, aucun groupe ne se forme et un projet avec groupe s’ouvre sans lui, qui reste dans le fichier', async () => {
    await toggleGroupTile(tileKey(SOUTH))
    const project = { ...useStore.getState(), activeId: groupId(ids) }
    const text = serializeProject(project)
    vi.stubEnv('VITE_SECTOR_GROUPS', '0')

    useStore.setState({ groups: [], groupSelection: three, activeId: groupId(three), job: { kind: 'idle' } })
    fetchCell.mockClear()
    const before = useStore.getState()
    expect(await toggleGroupTile(tileKey(SOUTH))).toBeNull()
    expect(fetchCell).not.toHaveBeenCalled()
    expect(useStore.getState()).toBe(before)

    const opened = parseProject(text)
    expect(opened.groups.map((g) => g.id)).toEqual([groupId(ids)])
    expect(opened.activeId).toBe(ids[0])
    const { activeSector } = await import('./store')
    expect(activeSector({ ...opened, activeId: groupId(ids) })).toBeNull()
    const rewritten = JSON.parse(serializeProject(opened))
    expect(rewritten.version).toBe(2)
    expect(rewritten.project.groups).toEqual(JSON.parse(text).project.groups)
  })
})

describe('propriétés de la règle de contiguïté', () => {
  /** Cells around the middle one: two rows above and below, two columns each side. */
  const near = fc.record({ x: fc.integer({ min: -2, max: 2 }), y: fc.integer({ min: -2, max: 2 }) }).map(({ x, y }): Tile => ({ x: MID.x + x, y: MID.y + y }))
  const distinct = fc.uniqueArray(near, { minLength: 1, maxLength: 6, selector: tileKey })

  it('propriété : la règle rend la même réponse quel que soit l’ordre des cases', () => {
    fc.assert(
      fc.property(distinct.chain((tiles) => fc.tuple(fc.constant(tiles), fc.shuffledSubarray(tiles, { minLength: tiles.length, maxLength: tiles.length }))), ([tiles, shuffled]) => {
        expect(contiguous(shuffled)).toBe(contiguous(tiles))
        expect(checkSelection(shuffled)).toBe(checkSelection(tiles))
        expect(groupId(shuffled.map(tileKey))).toBe(groupId(tiles.map(tileKey)))
      }),
      { numRuns: 200 },
    )
  })

  it('propriété : ajouter puis retirer une case rend la sélection de départ', async () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: { records: [] } }) })))
    fetchCell.mockImplementation(async () => ({ elements: [] }))
    const start = fc.uniqueArray(near, { minLength: 1, maxLength: 3, selector: tileKey }).filter((tiles) => checkSelection(tiles) === null)
    await fc.assert(
      fc.asyncProperty(start, near, async (tiles, extra) => {
        fc.pre(!tiles.some((t) => tileKey(t) === tileKey(extra)))
        const sectors = [...tiles, extra].map((t) => sectorOf(t, tileKey(t), []))
        const selection = tiles.map(tileKey).sort()
        const active = selection.length === 1 ? selection[0] : groupId(selection)
        useStore.setState({ sectors, groups: [], groupSelection: selection, activeId: active, job: { kind: 'idle' } })
        const added = await toggleGroupTile(tileKey(extra))
        if (added !== null) {
          expect(useStore.getState()).toMatchObject({ groupSelection: selection, activeId: active })
          return
        }
        expect(useStore.getState().groupSelection).toEqual([...selection, tileKey(extra)].sort())
        expect(await toggleGroupTile(tileKey(extra))).toBeNull()
        expect(useStore.getState()).toMatchObject({ groupSelection: selection, activeId: active })
      }),
      { numRuns: 100 },
    )
    vi.unstubAllEnvs()
  })

  it('propriété : les références créées de chaque secteur restent dans leur bloc, au-dessus des indices importés du groupe', () => {
    const group = groupNetwork([MID, EAST])
    const mid = sectorOf(MID, 'Milieu')
    const created = fc.integer({ min: 1_000_000, max: 1_000_050 })
    const edits = fc.array(
      fc.oneof(
        created.map((ref): Edit => ({ kind: 'node', ref, lon: B[0], lat: B[1], onSeg: null })),
        fc.tuple(created, created, created).map(([segId, from, to]): Edit => ({ kind: 'add', segId, from, to, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 })),
        fc.oneof(created, fc.integer({ min: 0, max: mid.network.segments.length - 1 })).map((segId): Edit => ({ kind: 'close', segId })),
      ),
      { maxLength: 8 },
    )
    fc.assert(
      fc.property(fc.array(edits, { minLength: 1, maxLength: 4 }), (lists) => {
        const moved = remapEdits(lists.map((list, k) => ({ ...mid, id: `m${k}`, name: `M${k}`, edits: list })), group)
        expect(moved.unmapped).toEqual([])
        // No cut of a street here: the edits come out sector by sector, in their order.
        expect(moved.edits).toHaveLength(lists.flat().length)
        let floor = Math.max(group.nodes.length, group.segments.length)
        let from = 0
        for (const list of lists) {
          const mine = moved.edits.slice(from, from + list.length)
          from += list.length
          const refs = mine.flatMap((e) => (e.kind === 'node' ? [e.ref, e.ref + 1] : e.kind === 'add' ? [e.segId, e.from, e.to] : e.kind === 'close' && e.segId >= group.segments.length ? [e.segId] : []))
          for (const r of refs) expect(r).toBeGreaterThanOrEqual(floor)
          if (refs.length) floor = Math.max(...refs) + 1
        }
        expect(floor).toBeLessThan(CREATED_REF)
      }),
      { numRuns: 200 },
    )
  })
})

describe('groupe enregistré', () => {
  it('réglage : un groupe du fichier n’est jamais actif tant que les groupes sont coupés', () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '0')
    const [mid, east] = [sectorOf(MID, 'Milieu'), sectorOf(EAST, 'Est')]
    const members = [mid.id, east.id].sort()
    const group: SectorGroup = { ...sectorOf(MID, 'Groupe'), id: groupId(members), members, notices: [], network: groupNetwork([MID, EAST]) }
    const opened = parseProject(serializeProject({ sectors: [mid, east], groups: [group], activeId: group.id, params: useStore.getState().params, calibrate: true }))
    expect(opened.activeId).toBe(members[0])
    expect(opened.groups).toHaveLength(1)
  })

  afterEach(() => vi.unstubAllEnvs())
})

describe('report des stationnements corrigés à la main', () => {
  const tiles = [WEST, MID, EAST]
  const names = ['Ouest', 'Milieu', 'Est']
  // A street that leaves the middle cell and comes back: two pieces in its sector, one in the group.
  const LOOP = street(20, [20, 21, 22, 23], [at(MID, 0.8, 0.1), at(EAST, 0.2, 0.1), at(EAST, 0.2, 0.15), at(MID, 0.8, 0.15)], 'Rue en boucle')
  // A street cut since the sectors were imported, by a cross street new to OpenStreetMap.
  const PINS = street(30, [30, 31, 32], [at(MID, 0.1, 0.65), at(MID, 0.3, 0.65), at(MID, 0.5, 0.65)], 'Rue des Pins')
  const CROSS = street(31, [33, 31, 34], [at(MID, 0.3, 0.6), at(MID, 0.3, 0.65), at(MID, 0.3, 0.7)], 'Rue nouvelle')

  const lotNode = (id: number, [lon, lat]: LngLat): Element => ({ type: 'node', id, lon, lat, tags: { amenity: 'parking' } })
  const lotWay = (id: number, tile: Tile, u: number, v: number): Way => {
    const ring = [at(tile, u, v), at(tile, u + 0.05, v), at(tile, u + 0.05, v + 0.05), at(tile, u, v)]
    return { type: 'way', id, nodes: [1, 2, 3, 1], geometry: ring.map(([lon, lat]) => ({ lon, lat })), tags: { amenity: 'parking' } }
  }
  const LOTS: Element[] = [
    lotNode(100, at(MID, 0.2, 0.3)),
    // Same id as the node above: OpenStreetMap numbers nodes and ways apart.
    lotWay(100, EAST, 0.6, 0.6),
    // On the limit: both the middle and the east sectors have it.
    lotNode(101, [LIMIT, at(MID, 0, 0.4)[1]]),
    lotNode(103, at(WEST, 0.5, 0.5)),
  ]
  /** A car park gone from OpenStreetMap since the middle cell was imported. */
  const GONE_LOT = lotNode(102, at(MID, 0.4, 0.4))

  const THEN: Element[] = [...ELEMENTS, LOOP, PINS, GONE]
  const NOW: Element[] = [...ELEMENTS, LOOP, PINS, CROSS]

  const imported = (lotsThen: Element[] = [...LOTS, GONE_LOT]) =>
    tiles.map((t, i): Sector => {
      const sector = sectorOf(t, names[i], THEN)
      return { ...sector, network: addContext(sector.network, answerFor(box(t), lotsThen)) }
    })
  const [west, mid, east] = tiles.map(tileKey)

  const correctStreet = (sector: Sector, index: number, left: ParkingSide, right: ParkingSide) => {
    sector.network.segments[index] = { ...sector.network.segments[index], parking: { left, right, source: 'edited' } }
  }
  const correctLot = (sector: Sector, index: number, capacity: number) => {
    const lots = sector.network.parkingLots!
    lots[index] = { ...lots[index], capacity, capacityEstimated: false, edited: true }
  }
  const lotIndex = (sector: Sector, id: number) => sector.network.parkingLots!.findIndex((l) => l.id === id)

  /** Forms the group of the three sectors, clicked in this order, through the store. */
  async function form(sectors: Sector[], order: string[] = [west, mid, east]): Promise<SectorGroup> {
    useStore.setState({ sectors, groups: [], groupSelection: [order[0]], activeId: order[0], runs: {}, job: { kind: 'idle' } })
    for (const id of order.slice(1)) expect(await toggleGroupTile(id)).toBeNull()
    return useStore.getState().groups.find((g) => g.id === groupId(order))!
  }
  /** The group as OpenStreetMap alone gives it, without any correction. */
  const untouched = () => addContext(groupNetwork(tiles, NOW), mergeResponses(tiles.map((t) => answerFor(box(t), LOTS))))
  const parkingNotices = (group: SectorGroup) => group.notices.filter((n) => /Stationnement sur |stationnement hors rue/.test(n))

  beforeEach(() => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: { records: [] } }) })))
    cache.clear()
    fetchCell.mockReset()
    fetchCell.mockImplementation(async (kind: string, bbox: Bbox) => answerFor(bbox, kind === 'streets' ? NOW : LOTS))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.stubGlobal('fetch', globalThis.fetch)
  })

  it('stationnement : les côtés d’une rue corrigés sont reportés sur le tronçon du groupe qui couvre le morceau', async () => {
    const sectors = imported()
    const piece = borderPiece(sectors[1].network)
    correctStreet(sectors[1], piece, 'diagonal', 'none')
    const group = await form(sectors)
    const target = segFrom(group.network, 1, B)
    expect(group.network.segments[target].parking).toEqual({ left: 'diagonal', right: 'none', source: 'edited' })
    expect(group.network.segments.filter((s) => s.parking?.source === 'edited')).toHaveLength(1)
    expect(parkingNotices(group)).toEqual([])
  })

  it('stationnement : une capacité corrigée est reportée sur le même stationnement, pas sur son homonyme', async () => {
    const sectors = imported()
    correctLot(sectors[1], lotIndex(sectors[1], 100), 42)
    const group = await form(sectors)
    const [lon, lat] = at(MID, 0.2, 0.3)
    expect(group.network.parkingLots!.filter((l) => l.edited)).toEqual([expect.objectContaining({ id: 100, center: [lon, lat], capacity: 42, capacityEstimated: false })])
    expect(group.network.parkingLots!.filter((l) => l.id === 100)).toHaveLength(2)
    expect(parkingNotices(group)).toEqual([])
  })

  it('stationnement : une correction sans correspondance ou en conflit est nommée dans les avis', async () => {
    const sectors = imported()
    const [, middle, eastern] = sectors
    correctStreet(middle, segFrom(middle.network, 10, at(MID, 0.5, 0.3)), 'none', 'none')
    correctStreet(middle, segFrom(middle.network, 30, at(MID, 0.1, 0.65)), 'none', 'parallel')
    correctStreet(middle, borderPiece(middle.network), 'diagonal', 'none')
    correctStreet(eastern, borderPiece(eastern.network), 'diagonal', 'parallel')
    correctLot(middle, lotIndex(middle, 102), 7)
    correctLot(middle, lotIndex(middle, 101), 10)
    correctLot(eastern, lotIndex(eastern, 101), 20)
    const group = await form(sectors)
    // Members in id order: the east sector comes first and keeps its values.
    expect(group.members).toEqual([east, mid, west])
    expect(group.network.segments[segFrom(group.network, 1, B)].parking).toEqual({ left: 'diagonal', right: 'parallel', source: 'edited' })
    expect(group.network.parkingLots!.find((l) => l.id === 101)).toMatchObject({ capacity: 20, edited: true })
    const where = (p: LngLat) => `${p[1].toFixed(5)}, ${p[0].toFixed(5)}`
    expect([...parkingNotices(group)].sort()).toEqual(
      [
        'Secteur Milieu : « Stationnement sur Rue disparue » non reportée dans le groupe.',
        'Secteur Milieu : « Stationnement sur Rue des Pins » non reportée dans le groupe.',
        'Secteur Milieu : « Stationnement sur Boulevard des Seigneurs » non reportée dans le groupe : le secteur Est donne une autre valeur à ce tronçon.',
        `Secteur Milieu : « Capacité de 7 places du stationnement hors rue ${where(at(MID, 0.4, 0.4))} » non reportée dans le groupe.`,
        `Secteur Milieu : « Capacité de 10 places du stationnement hors rue ${where([LIMIT, at(MID, 0, 0.4)[1]])} » non reportée dans le groupe : le secteur Est donne une autre valeur à ce stationnement.`,
      ].sort(),
    )
  })

  it('stationnement : au-delà de 50 avis, les corrections perdues entrent dans le compte de la dernière ligne', async () => {
    const gone = Array.from({ length: 60 }, (_, i) => lotNode(1000 + i, at(MID, 0.1 + i / 100, 0.9)))
    const sectors = imported(gone)
    sectors[1].network.parkingLots!.forEach((_, i) => correctLot(sectors[1], i, 5))
    const group = await form(sectors)
    expect(group.notices).toHaveLength(50)
    expect(group.notices.at(-1)).toBe('11 autres avis non affichés.')
  })

  /** Corrections drawn for each sector, over its street pieces and car parks (modulo their count). */
  const side = fc.constantFrom<ParkingSide>('none', 'diagonal')
  const corrections = fc.array(
    fc.record({
      streets: fc.array(fc.record({ index: fc.nat(30), left: side, right: side }), { maxLength: 6 }),
      lots: fc.array(fc.record({ index: fc.nat(10), capacity: fc.constantFrom(5, 9) }), { maxLength: 4 }),
    }),
    { minLength: 3, maxLength: 3 },
  )
  const corrected = (drawn: { streets: { index: number; left: ParkingSide; right: ParkingSide }[]; lots: { index: number; capacity: number }[] }[]) => {
    const sectors = imported()
    drawn.forEach((d, k) => {
      const { segments, parkingLots = [] } = sectors[k].network
      for (const c of d.streets) correctStreet(sectors[k], c.index % segments.length, c.left, c.right)
      for (const c of d.lots) if (parkingLots.length) correctLot(sectors[k], c.index % parkingLots.length, c.capacity)
    })
    return sectors
  }
  /** Every point of `piece` lies on `line`: both run along straight pieces here. */
  const liesOn = (piece: LngLat[], line: LngLat[]) =>
    piece.every(([x, y]) => line.slice(1).some(([bx, by], i) => {
      const [ax, ay] = line[i]
      return Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) < 1e-12 && x >= Math.min(ax, bx) - 1e-9 && x <= Math.max(ax, bx) + 1e-9 && y >= Math.min(ay, by) - 1e-9 && y <= Math.max(ay, by) + 1e-9
    }))

  it('propriété stationnement : aucune correction ne disparaît sans avis, aucune ne touche un autre élément, les secteurs restent tels quels', async () => {
    const baseline = untouched()
    await fc.assert(
      fc.asyncProperty(corrections, async (drawn) => {
        const sectors = corrected(drawn)
        const before = structuredClone(sectors)
        const group = await form(sectors)
        expect(useStore.getState().sectors).toEqual(before)

        const lost: string[] = []
        for (const sector of before) {
          for (const piece of sector.network.segments.filter((s) => s.parking?.source === 'edited')) {
            const held = group.network.segments.some((s) => s.wayId === piece.wayId && liesOn(piece.coords, s.coords) && JSON.stringify(s.parking) === JSON.stringify(piece.parking))
            if (!held) lost.push(`Secteur ${sector.name} : « Stationnement sur ${piece.name} »`)
          }
          for (const lot of sector.network.parkingLots!.filter((l) => l.edited)) {
            const held = group.network.parkingLots!.some((l) => l.id === lot.id && same(l.center, lot.center) && l.edited && !l.capacityEstimated && l.capacity === lot.capacity)
            if (!held) lost.push(`Secteur ${sector.name} : « Capacité de ${lot.capacity} places du stationnement hors rue ${lot.center[1].toFixed(5)}, ${lot.center[0].toFixed(5)} »`)
          }
        }
        expect(parkingNotices(group).map((n) => n.slice(0, n.indexOf('»') + 1)).sort()).toEqual(lost.sort())

        expect(group.network.segments).toHaveLength(baseline.segments.length)
        group.network.segments.forEach((s, i) => {
          if (s.parking?.source !== 'edited') return expect(s.parking).toEqual(baseline.segments[i].parking)
          const from = before.flatMap((sector) => sector.network.segments).filter((p) => p.wayId === s.wayId && liesOn(p.coords, s.coords))
          expect(from.map((p) => p.parking)).toContainEqual(s.parking)
        })
        expect(group.network.parkingLots).toHaveLength(baseline.parkingLots!.length)
        group.network.parkingLots!.forEach((l, i) => {
          if (!l.edited) return expect(l).toEqual(baseline.parkingLots![i])
          const from = before.flatMap((sector) => sector.network.parkingLots!).filter((p) => p.edited && p.id === l.id && same(p.center, l.center))
          expect(from.map((p) => p.capacity)).toContain(l.capacity)
        })
      }),
      { numRuns: 150 },
    )
  })

  it('propriété stationnement : l’ordre des clics ne change ni les valeurs ni les avis', async () => {
    const orders = fc.constantFrom<string[]>([west, mid, east], [mid, west, east], [mid, east, west], [east, mid, west])
    const values = (g: SectorGroup) => [g.network.segments.map((s) => s.parking), g.network.parkingLots, g.notices]
    await fc.assert(
      fc.asyncProperty(corrections, orders, orders, async (drawn, first, second) => {
        const sectors = corrected(drawn)
        const one = values(await form(sectors, first))
        expect(values(await form([...sectors].reverse(), second))).toEqual(one)
      }),
      { numRuns: 60 },
    )
  })
})

describe('groupe intermédiaire', () => {
  const tiles = [WEST, MID, EAST, SOUTH]
  const [west, mid, east, south] = tiles.map(tileKey)
  const pair = [mid, east].sort()
  const triple = [west, mid, east].sort()
  const state = () => useStore.getState()
  const groupIds = () => state().groups.map((g) => g.id).sort()
  const groupOf = (members: string[]) => state().groups.find((g) => g.id === groupId(members))
  const baseSectors = tiles.map((t, i) => sectorOf(t, ['Ouest', 'Milieu', 'Est', 'Sud'][i]))
  const answer = async (kind: string, bbox: Bbox) => (kind === 'streets' ? answerFor(bbox, ELEMENTS) : { elements: [] })
  const reset = () => useStore.setState({ sectors: baseSectors, groups: [], groupSelection: [mid], activeId: mid, selection: null, runs: {}, job: { kind: 'idle' } })
  const click = async (...ids: string[]) => {
    for (const id of ids) expect(await toggleGroupTile(id)).toBeNull()
  }
  const result = { running: false } as never

  beforeEach(() => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: { records: [] } }) })))
    cache.clear()
    fetchCell.mockReset()
    fetchCell.mockImplementation(answer)
    reset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.stubGlobal('fetch', globalThis.fetch)
  })

  it('intermédiaire : deux Ctrl + clic de 2 puis 3 cases ne laissent que le groupe de 3, sans résultat du groupe de 2', async () => {
    await click(east)
    useStore.setState({ runs: { [groupId(pair)]: result } })
    await click(west)
    expect(groupIds()).toEqual([groupId(triple)])
    expect(state().runs).toEqual({})
    expect(state()).toMatchObject({ activeId: groupId(triple), groupSelection: triple })
  })

  it('intermédiaire : un groupe de 3 réduit à 2 est retiré, que le groupe de 2 soit formé ou réactivé', async () => {
    await click(east, west)
    useStore.setState({ runs: { [groupId(triple)]: result } })
    await click(west)
    expect(groupIds()).toEqual([groupId(pair)])
    expect(state().runs).toEqual({})

    // The group of 2, kept by a return to one sector, is there when the group of 3 gives way to it: it is reactivated.
    reset()
    await click(east)
    const kept = state().groups[0]
    await click(east)
    await click(west, east)
    expect(state().activeId).toBe(groupId(triple))
    useStore.setState({ runs: { [groupId(triple)]: result } })
    fetchCell.mockClear()
    await click(west)
    expect(fetchCell).not.toHaveBeenCalled()
    expect(groupOf(pair)).toBe(kept)
    expect(groupOf(triple)).toBeUndefined()
    expect(state()).toMatchObject({ activeId: groupId(pair), groupSelection: pair, runs: {} })
  })

  const site = { id: 'x', source: 'csv', name: 'x', lon: 0, lat: 0, target: 'node', hourly: {}, daily: null, year: null } as CountSite
  const close: Edit = { kind: 'close', segId: 0 }
  const active = () => state().groups.find((g) => g.id === state().activeId)!
  const write = (patch: Partial<Sector>) => state().updateSector(state().activeId!, patch)
  /** One action per kind of work of the issue, each on the active group. */
  const work: Record<string, () => void | Promise<unknown>> = {
    'modification ajoutée': () => state().addEdit(close),
    'modification ajoutée puis annulée': () => {
      state().addEdit(close)
      state().removeEdit(active().edits.length - 1)
    },
    'modification reportée changée': () => write({ edits: [] }),
    'plans de feux': () => state().addEdits([{ kind: 'signal', node: 0, cycleS: 90, mainGreenShare: 0.6 }]),
    'plans de feux d’un fichier': () => loadSignalPlans({ text: async () => `longitude,latitude,cycle_s,vert_principal_pct\n${B[0]},${B[1]},90,60\n` } as File),
    comptages: () => loadCsvCounts({ text: async () => `lat,lon,heure,vehicules\n${B[1]},${B[0]},8,100\n` } as File),
    'comptages de la communauté': () => loadCommunityCounts(),
    'comptages écrits': () => write({ sites: [site] }),
    'matrice O-D': () => write({ od: { source: 'Essai', year: 2023, importedAt: '2026-12-07T00:00:00.000Z', zones: [], rows: [] } as never }),
    'horaires GTFS': () => write({ network: { ...active().network, gtfs: { source: 'essai.zip', importedAt: '2026-12-07T00:00:00.000Z' } as never } }),
    'stationnement sur rue': () =>
      write({ network: { ...active().network, segments: active().network.segments.map((s, i) => (i ? s : { ...s, parking: { left: 'none', right: 'none', source: 'edited' } as never })) } }),
    'stationnement hors rue': () => write({ network: { ...active().network, parkingLots: [{ id: 1, capacity: 12, capacityEstimated: false, edited: true } as never] } }),
  }
  /** A speed and a street parking corrected in the middle sector, both carried into every group that holds it. */
  const withCarriedWork = () =>
    baseSectors.map((s) => {
      if (s.id !== mid) return s
      const piece = borderPiece(s.network)
      const parking = { left: 'none', right: 'none', source: 'edited' } as never
      const segments = s.network.segments.map((x, i) => (i === piece ? { ...x, parking } : x))
      return { ...s, network: { ...s.network, segments }, edits: [{ kind: 'speed', segId: piece, speedKmh: 30 } as Edit] }
    })

  it.each(Object.keys(work))('intermédiaire : un groupe travaillé reste, intact (%s)', async (name) => {
    useStore.setState({ sectors: withCarriedWork() })
    await click(east)
    const before = active()
    await work[name]()
    const worked = active()
    expect(worked).not.toBe(before)
    await click(west)
    expect(groupIds()).toEqual([groupId(pair), groupId(triple)].sort())
    expect(groupOf(pair)).toBe(worked)
    // Reactivating a group leaves a worked one in place too.
    await work[name]()
    const second = active()
    await click(west)
    expect(groupOf(triple)).toBe(second)
  })

  it('intermédiaire : les modifications et stationnements reportés des secteurs ne comptent pas comme travail', async () => {
    useStore.setState({ sectors: withCarriedWork() })
    await click(east)
    expect(active().edits).toHaveLength(1)
    expect(active().network.segments.some((s) => s.parking?.source === 'edited')).toBe(true)
    await click(west)
    expect(groupIds()).toEqual([groupId(triple)])
  })

  /** Holds the download of the west cell until `release`. */
  const holdWest = (fails = false) => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    fetchCell.mockImplementation(async (kind: string, bbox: Bbox) => {
      if (bbox[0] === box(WEST)[0] && bbox[1] === box(WEST)[1]) {
        await gate
        if (fails) throw new Error('Le serveur OpenStreetMap ne répond pas pour le moment.')
      }
      return answer(kind, bbox)
    })
    return () => release()
  }

  it('intermédiaire : un travail fait sur le groupe quitté pendant la formation du suivant le garde', async () => {
    await click(east)
    const release = holdWest()
    const forming = toggleGroupTile(west)
    state().addEdit(close)
    const worked = active()
    release()
    expect(await forming).toBeNull()
    expect(groupOf(pair)).toBe(worked)
    expect(groupIds()).toEqual([groupId(pair), groupId(triple)].sort())
  })

  it('intermédiaire : une sélection refusée, un échec de téléchargement ou un secteur retiré pendant la formation gardent le groupe quitté', async () => {
    await click(east)
    const left = active()
    const far = sectorOf({ x: MID.x + 5, y: MID.y }, 'Loin')
    useStore.setState({ sectors: [...baseSectors, far] })
    expect(await toggleGroupTile(far.id)).toMatch(/se toucher par un bord/)
    expect(state().groups).toEqual([left])

    useStore.setState({ job: { kind: 'idle' } })
    let release = holdWest(true)
    let forming = toggleGroupTile(west)
    release()
    expect(await forming).toMatch(/ne répond pas/)
    expect(state().groups).toEqual([left])

    useStore.setState({ job: { kind: 'idle' } })
    cache.clear()
    release = holdWest()
    forming = toggleGroupTile(west)
    removeSector(west)
    release()
    expect(await forming).toMatch(/retiré pendant sa formation/)
    expect(state().groups).toEqual([left])
  })

  it('intermédiaire : revenir à un seul secteur, par Ctrl + clic ou clic simple, ne retire aucun groupe', async () => {
    await click(east, east)
    expect(state().activeId).toBe(mid)
    expect(groupIds()).toEqual([groupId(pair)])
    // A plain click on a sector, then a new group from it: the first one was not left for it.
    useStore.setState({ activeId: groupId(pair), groupSelection: pair })
    useStore.setState({ activeId: mid, selection: null })
    await click(south)
    expect(groupIds()).toEqual([groupId(pair), groupId([mid, south])].sort())
  })

  it('intermédiaire : un groupe lu d’un fichier ou de la sauvegarde du navigateur reste', async () => {
    await click(east)
    const { sectors, groups, activeId, params, calibrate } = state()
    const project = { sectors, groups, activeId, params, calibrate }

    const fromFile = parseProject(serializeProject(project))
    useStore.setState({ ...fromFile, groupSelection: [], runs: {} })
    await click(west)
    expect(groupIds()).toEqual([groupId(pair), groupId(triple)].sort())

    reset()
    cache.set('trafficity:project:v2', structuredClone(project))
    const subscribe = vi.spyOn(useStore, 'subscribe')
    startApp()
    await vi.waitFor(() => expect(groupIds()).toEqual([groupId(pair)]))
    ;(subscribe.mock.results[0].value as () => void)()
    subscribe.mockRestore()
    await click(west)
    expect(groupIds()).toEqual([groupId(pair), groupId(triple)].sort())
  })

  it('intermédiaire : un calcul du groupe quitté qui finit après son retrait ne recrée pas son résultat', async () => {
    let finish = () => {}
    vi.mocked(simulationClient.simulate).mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ calibrationFactors: null } as never))))
    vi.mocked(simulationClient.simulate).mockClear()
    const subscribe = vi.spyOn(useStore, 'subscribe')
    startApp()
    const unsubscribe = subscribe.mock.results[0].value as () => void
    subscribe.mockRestore()
    await click(east)
    await vi.waitFor(() => expect(simulationClient.simulate).toHaveBeenCalledTimes(1))
    unsubscribe()
    expect(state().runs[groupId(pair)]).toMatchObject({ running: true })
    await click(west)
    expect(state().runs).toEqual({})
    finish()
    await new Promise((resolve) => setTimeout(resolve, 20))
    // Only the group now active has results.
    expect(Object.keys(state().runs)).toEqual([groupId(triple)])
  })

  /** A Ctrl + click on one of the four sectors, or one of the writes of the app on the active group. */
  const clicks = fc.constantFrom(...tiles.map(tileKey))
  const writes = fc.constantFrom<string>('addEdit', 'addEdits', 'removeEdit', 'updateSector')
  const apply = (kind: string, n: number) => {
    const edit: Edit = { kind: 'speed', segId: n, speedKmh: 30 }
    if (kind === 'addEdit') state().addEdit(edit)
    else if (kind === 'addEdits') state().addEdits([edit])
    else if (kind === 'removeEdit') state().removeEdit(0)
    else write({ name: `Nom ${n}` })
  }
  /** Invariants after any Ctrl + click: something present is active, groups are unique, sectors are as they were. */
  const checkProject = () => {
    expect([...state().sectors, ...state().groups].map((u) => u.id)).toContain(state().activeId)
    for (const g of state().groups) expect(g.id).toBe(groupId(g.members))
    expect(new Set(groupIds()).size).toBe(state().groups.length)
    expect(state().sectors).toBe(baseSectors)
  }

  it('propriété intermédiaire : après des Ctrl + clic seuls, chaque groupe présent est actif ou a été quitté pour un seul secteur', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(clicks, { maxLength: 8 }), async (sequence) => {
        reset()
        /** Groups last left for a single sector. */
        const keptBySingle = new Set<string>()
        for (const id of sequence) {
          const before = state().activeId!
          const message = await toggleGroupTile(id)
          useStore.setState({ job: { kind: 'idle' } })
          const after = state().activeId!
          if (message === null && after !== before && before.startsWith('groupe:')) {
            if (after.startsWith('groupe:')) keptBySingle.delete(before)
            else keptBySingle.add(before)
          }
          checkProject()
          for (const g of state().groups) expect(g.id === after || keptBySingle.has(g.id)).toBe(true)
        }
      }),
      { numRuns: 60 },
    )
  }, 30_000)

  it('propriété intermédiaire : aucun groupe travaillé n’est perdu ni changé, et chaque écriture remplace son objet', async () => {
    const step = fc.oneof(
      { weight: 3, arbitrary: clicks.map((id) => ({ click: id })) },
      { weight: 2, arbitrary: fc.record({ write: writes, n: fc.nat(3) }) },
    )
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 10 }), async (sequence) => {
        reset()
        const worked = new Map<string, { object: SectorGroup; copy: string }>()
        for (const action of sequence) {
          if ('click' in action) {
            await toggleGroupTile(action.click)
            useStore.setState({ job: { kind: 'idle' } })
            checkProject()
          } else {
            const target = active()
            if (!target) continue
            const copy = JSON.stringify(target)
            apply(action.write, action.n)
            // The write replaces the object and leaves the former one as it was.
            expect(active()).not.toBe(target)
            expect(JSON.stringify(target)).toBe(copy)
            worked.set(target.id, { object: active(), copy: JSON.stringify(active()) })
          }
          for (const [id, { object, copy }] of worked) {
            const now = state().groups.find((g) => g.id === id)
            expect(now).toBe(object)
            expect(JSON.stringify(now)).toBe(copy)
          }
        }
      }),
      { numRuns: 60 },
    )
  }, 30_000)
})
