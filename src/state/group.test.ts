import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyEdits, CREATED_REF, type ScenarioNetwork } from '../engine/graph'
import { addContext, buildGroupNetwork, buildNetwork, mergeResponses, type OverpassResponse } from '../engine/osm'
import type { Bbox } from '../engine/overpassQueries'
import { describeEdit } from '../engine/report'
import { clipToBox, inStudyArea } from '../engine/studyArea'
import type { GtfsCell } from '../engine/gtfsCell'
import type { CountSite, Edit, EdgeSection, LngLat, Network, ParkingLot, ParkingSide } from '../engine/types'
import { carryParking, checkSelection, contiguous, groupId, MAX_GROUP_TILES, MAX_NOTICE_LENGTH, remapEdits } from './group'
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
const { loadCommunityCounts, loadCsvCounts, loadGtfsFile, loadSignalPlans, removeGroup, removeGtfs, removeSector, startApp, toggleGroupTile } = await import('./actions')
const { simulationClient } = await import('../sim/client')
const { parseProject, repairSavedSpeeds, serializeProject } = await import('./projectFile')
const { setGtfsSource } = await import('./gtfsPreload')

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

/** The network with `lanes[wayId]` lanes on every street of that way, in each direction it runs. */
const widened = (net: Network, lanes: Record<number, number>): Network => ({
  ...net,
  segments: net.segments.map((s) => {
    const n = lanes[s.wayId]
    return n === undefined ? s : { ...s, lanesForward: s.lanesForward && n, lanesBackward: s.lanesBackward && n }
  }),
})

/** The edits that need an element `applyEdits` does not have yet; stops and a new intersection act without a segment. */
const idleIn = (net: Network, edits: Edit[]) =>
  edits.filter((e, i) => {
    const before = applyEdits(net, edits.slice(0, i))
    const nodes = e.kind === 'add' ? [e.from, e.to] : 'node' in e ? [e.node] : []
    const segments = e.kind === 'turn' ? [e.fromSeg, e.toSeg] : e.kind !== 'add' && 'segId' in e ? [e.segId] : []
    return nodes.some((r) => !before.nodeRefs.includes(r)) || segments.some((r) => !before.segments.some((sg) => sg.ref === r))
  })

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

/** A notice as its fixed words and, between them, the names it holds. */
type Parts = (string | { name: string })[]

/**
 * The notice is the whole text when that fits. Otherwise it fits, keeps every fixed word, holds each name whole or as its
 * start followed by « … » (40 characters at least), wastes next to no room and splits no character in two.
 */
function expectNotice(notice: string, parts: Parts) {
  const whole = parts.map((p) => (typeof p === 'string' ? p : p.name)).join('')
  expect(notice.length).toBeLessThanOrEqual(MAX_NOTICE_LENGTH)
  if (whole.length <= MAX_NOTICE_LENGTH) return expect(notice).toBe(whole)
  const names = parts.filter((p) => typeof p !== 'string')
  expect(notice.length).toBeGreaterThanOrEqual(MAX_NOTICE_LENGTH - 2 * names.length)
  if (names.every((p) => !/\p{Surrogate}/u.test(p.name))) expect(notice).not.toMatch(/\p{Surrogate}/u)
  let rest = notice
  parts.forEach((part, i) => {
    if (typeof part === 'string') {
      expect(rest.slice(0, part.length)).toBe(part)
      rest = rest.slice(part.length)
      return
    }
    const next = parts[i + 1] as string
    const end = rest.indexOf(next)
    expect(end).toBeGreaterThanOrEqual(0)
    const shown = rest.slice(0, end)
    if (shown !== part.name) {
      expect(shown.endsWith('…')).toBe(true)
      expect(part.name.startsWith(shown.slice(0, -1))).toBe(true)
      expect(shown.length).toBeGreaterThanOrEqual(40)
    }
    rest = rest.slice(end)
  })
  expect(rest).toBe('')
}

/** A name that starts with `tag`, short or long, with characters outside the basic plane; no fixed word of a notice can come out of it. */
const longName = (tag: string) =>
  fc
    .oneof(fc.string({ unit: fc.constantFrom('a', 'é', '😀', '𠀋'), maxLength: 20 }), fc.string({ unit: fc.constantFrom('a', 'é', '😀', '𠀋'), minLength: 100, maxLength: 700 }))
    .map((filler) => `${tag}${filler}`)

describe('avis aux noms très longs', () => {
  it('propriété avis : chaque modification non reportée donne un avis, dans l’ordre, qui la nomme avec sa raison', async () => {
    await fc.assert(
      fc.property(longName('M'), longName('E'), longName('B'), longName('R'), longName('N'), (midName, eastName, boulevardName, moulinName, newName) => {
        const elements: Element[] = [{ ...BOULEVARD, tags: { highway: 'tertiary', name: boulevardName } }, { ...MOULIN, tags: { highway: 'tertiary', name: moulinName } }, ERABLES]
        const mid = sectorOf(MID, midName, elements)
        const east = sectorOf(EAST, eastName, [...elements, GONE])
        const piece = borderPiece(mid.network)
        east.edits = [
          { kind: 'speed', segId: borderPiece(east.network), speedKmh: 30 },
          { kind: 'close', segId: segFrom(east.network, 10, [box(EAST)[0], GONE.geometry![0].lat]) },
        ]
        mid.edits = [
          { kind: 'speed', segId: piece, speedKmh: 40 },
          { kind: 'node', ref: 1_000_000, lon: (B[0] + LIMIT) / 2, lat: A[1], onSeg: piece },
        ]
        // A group without the street of the middle cell: its turn, signal and renaming have nowhere to go.
        const alone = remapEdits(
          [{ ...mid, edits: [{ kind: 'turn', node: nodeAt(mid.network, B), fromSeg: piece, toSeg: segFrom(mid.network, 2, B), allowed: false }, { kind: 'removeSignal', node: nodeAt(mid.network, B) }, { kind: 'rename', segId: piece, name: newName }] }],
          groupNetwork([WEST]),
        )
        const m = { name: midName }
        const e = { name: eastName }
        const b = { name: boulevardName }
        const r = { name: moulinName }
        const expected: Parts[] = [
          ['Secteur ', m, ' : « Interdire un virage de ', b, ' vers ', r, ' » non reportée dans le groupe.'],
          ['Secteur ', m, ' : « Retirer un feu (', b, ' / ', r, ') » non reportée dans le groupe.'],
          ['Secteur ', m, ' : « Renommer une rue : ', { name: newName }, ' » non reportée dans le groupe.'],
        ]
        expect(alone.unmapped).toHaveLength(expected.length)
        alone.unmapped.forEach((notice, i) => expectNotice(notice, expected[i]))

        const { unmapped } = remapEdits([east, mid], groupNetwork([MID, EAST], elements))
        const both: Parts[] = [
          ['Secteur ', e, ' : « Fermer Rue disparue » non reportée dans le groupe.'],
          ['Secteur ', m, ' : « ', b, ' : 40 km/h » non reportée dans le groupe : le secteur ', e, ' donne une autre valeur à ce tronçon.'],
          ['Secteur ', m, ' : « Nouvelle intersection sur ', b, ' » non reportée dans le groupe : ce tronçon porte une modification du secteur ', e, '.'],
        ]
        expect(unmapped).toHaveLength(both.length)
        unmapped.forEach((notice, i) => expectNotice(notice, both[i]))
      }),
      { numRuns: 100 },
    )
  })

  it('propriété avis : un stationnement de rue non reporté est nommé, avec le secteur qui donne l’autre valeur', async () => {
    const coords: LngLat[] = [A, B]
    const piece = (name: string, left: ParkingSide) => ({ wayId: 1, name, coords, parking: { left, right: 'none', source: 'edited' } })
    const unit = (name: string, segments: unknown[]) => ({ name, network: { segments } }) as unknown as Sector
    await fc.assert(
      fc.property(longName('M'), longName('E'), longName('B'), fc.boolean(), (midName, eastName, streetName, conflict) => {
        const sectors = [...(conflict ? [unit(eastName, [piece(streetName, 'none')])] : []), unit(midName, [piece(streetName, 'diagonal')])]
        const group = { segments: conflict ? [{ wayId: 1, coords }] : [] } as unknown as Network
        const { unmapped } = carryParking(sectors, group)
        expect(unmapped).toHaveLength(1)
        const lost: Parts = ['Secteur ', { name: midName }, ' : « Stationnement sur ', { name: streetName }, ' » non reportée dans le groupe']
        expectNotice(unmapped[0], conflict ? [...lost, ' : le secteur ', { name: eastName }, ' donne une autre valeur à ce tronçon.'] : [...lost, '.'])
      }),
    )
  })
})

describe('règle de formation', () => {
  it('refuse deux cases sans bord commun et une 11e case, accepte deux rangées décalées qui partagent une partie de bord', () => {
    const far: Tile = { x: -5736, y: 5085 }
    expect(Math.min(box(MID)[2], box(far)[2]) - Math.max(box(MID)[0], box(far)[0])).toBeLessThan(0)
    expect(checkSelection([MID, far])).toMatch(/se toucher par un bord/)
    expect(checkSelection([WEST, EAST])).toMatch(/se toucher par un bord/)

    expect(checkSelection([{ x: -5738, y: 5086 }, { x: -5738, y: 5085 }])).toBeNull()
    expect(checkSelection([WEST, MID, EAST, SOUTH])).toBeNull()
    const row = (n: number): Tile[] => Array.from({ length: n }, (_, i) => ({ x: WEST.x + i, y: WEST.y }))
    expect(checkSelection(row(MAX_GROUP_TILES))).toBeNull()
    expect(checkSelection(row(MAX_GROUP_TILES + 1))).toBe(`Un groupe compte ${MAX_GROUP_TILES} cases au plus.`)
    expect(checkSelection([MID, MID])).toMatch(/qu’une fois/)
    expect(checkSelection([MID])).toBeNull()
  })

  it('une sélection refusée rend un message et laisse la sélection précédente', async () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    const tiles: Tile[] = Array.from({ length: MAX_GROUP_TILES + 1 }, (_, i) => ({ x: WEST.x + i, y: WEST.y }))
    const sectors = tiles.map((t, i) => sectorOf(t, `S${i}`))
    const full = sectors.slice(0, MAX_GROUP_TILES).map((s) => s.id).sort()
    useStore.setState({ sectors, groups: [], groupSelection: full, activeId: groupId(full), job: { kind: 'idle' } })
    const message = await toggleGroupTile(sectors[MAX_GROUP_TILES].id)
    expect(message).toBe(`Un groupe compte ${MAX_GROUP_TILES} cases au plus.`)
    expect(useStore.getState()).toMatchObject({ groupSelection: full, activeId: groupId(full), groups: [], job: { kind: 'failed', message } })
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

  it('propriété : coupes et vitesses de deux secteurs sur une rue qui traverse leur limite restent chacune sur le morceau de leur secteur', async () => {
    const plan = fc.record({
      cut: fc.option(fc.integer({ min: 1, max: 9 }).map((k) => k / 10), { nil: null }),
      speed: fc.constantFrom<BoulevardPlan['speed']>(null, 'avant', 'après'),
    })
    const networks = [false, true].map((reversed) => {
      const elements = [boulevard(reversed), MOULIN, ERABLES]
      return { elements, group: groupNetwork([MID, EAST], elements) }
    })
    await fc.assert(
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

  it('propriété données : les avis de matrice et d’horaires disent ce qui ne suit pas, quel que soit le nom du secteur', async () => {
    await fc.assert(
      fc.property(longName('M'), async (name) => {
        const drawn = sectors()
        drawn[1] = { ...drawn[1], name, od: { source: 'Essai', year: 2023, importedAt: '2026-12-07T00:00:00.000Z', zones: [], rows: [] } as never, network: { ...drawn[1].network, gtfs: { source: 'essai.zip', importedAt: '2026-12-07T00:00:00.000Z' } as never } }
        useStore.setState({ sectors: drawn, groups: [], groupSelection: three, activeId: groupId(three) })
        expect(await toggleGroupTile(tileKey(SOUTH))).toBeNull()
        const { notices } = useStore.getState().groups[0]
        expect(notices).toHaveLength(2)
        expectNotice(notices[0], ['Secteur ', { name }, ' : sa matrice Origine-Destination ne suit pas dans le groupe, importez-la pour le groupe.'])
        expectNotice(notices[1], ['Secteur ', { name }, ' : ses horaires GTFS ne suivent pas dans le groupe, importez-les pour le groupe.'])
      }),
      { numRuns: 25, examples: [['M'.repeat(500)]] },
    )
  })

  it('voies : une rue élargie dans les secteurs et pas dans le groupe donne un groupe qui se rouvre, avec un avis par modification, comptés au-delà de 50', async () => {
    for (const count of [1, 60]) {
      const wide = sectors().map((s) => (s.id === tileKey(MID) ? { ...s, network: widened(s.network, { 1: 8 }) } : s))
      const mid = wide.find((s) => s.id === tileKey(MID))!
      mid.edits = Array.from({ length: count }, (): Edit => ({ kind: 'lanes', segId: segFrom(mid.network, 1, B), lanes: 7 }))
      useStore.setState({ sectors: wide, groups: [], groupSelection: three, activeId: groupId(three), job: { kind: 'idle' } })
      expect(await toggleGroupTile(tileKey(SOUTH))).toBeNull()
      const group = useStore.getState().groups[0]
      expect(group.edits).toEqual([])
      expect(group.notices[0]).toBe('Secteur Milieu : « Boulevard des Seigneurs : 7 voies par sens » non reportée dans le groupe : aucune rue du groupe n’a autant de voies.')
      expect(group.notices).toHaveLength(Math.min(count, 50))
      if (count > 50) expect(group.notices.at(-1)).toBe('11 autres avis non affichés.')
      expect(parseProject(serializeProject(useStore.getState())).groups[0].edits).toEqual([])
      removeGroup(group.id)
    }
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

  it('propriété : la règle rend la même réponse quel que soit l’ordre des cases', async () => {
    await fc.assert(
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
      fc.property(start, near, async (tiles, extra) => {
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

  it('propriété : les références créées de chaque secteur restent dans leur bloc, au-dessus des indices importés du groupe', async () => {
    const group = groupNetwork([MID, EAST])
    const mid = sectorOf(MID, 'Milieu')
    const created = fc.integer({ min: 1_000_000, max: 1_000_006 })
    const edits = fc.array(
      fc.oneof(
        created.map((ref): Edit => ({ kind: 'node', ref, lon: B[0], lat: B[1], onSeg: null })),
        fc.tuple(created, created, created).map(([segId, from, to]): Edit => ({ kind: 'add', segId, from, to, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 })),
        fc.oneof(created, fc.integer({ min: 0, max: mid.network.segments.length - 1 })).map((segId): Edit => ({ kind: 'close', segId })),
      ),
      { maxLength: 8 },
    )
    await fc.assert(
      fc.property(fc.array(edits, { minLength: 1, maxLength: 4 }), (lists) => {
        const moved = remapEdits(lists.map((list, k) => ({ ...mid, id: `m${k}`, name: `M${k}`, edits: list })), group)
        const kept = lists.map((list) => list.length - idleIn(mid.network, list).length)
        // No cut of a street here: the edits come out sector by sector, in their order.
        expect(moved.edits).toHaveLength(kept.reduce((a, b) => a + b, 0))
        expect(moved.unmapped).toHaveLength(lists.flat().length - moved.edits.length)
        let floor = Math.max(group.nodes.length, group.segments.length)
        let from = 0
        for (const length of kept) {
          const mine = moved.edits.slice(from, from + length)
          from += length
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

describe('report des champs facultatifs et des arrêts', () => {
  const group = groupNetwork([MID, EAST])
  const mid = sectorOf(MID, 'Milieu', [...ELEMENTS, GONE])
  const net = mid.network
  const crossing = nodeAt(net, B)
  const approaches = net.segments.flatMap((s, i) => (s.from === crossing || s.to === crossing ? [i] : []))
  const gone = segFrom(net, 10, at(MID, 0.5, 0.3))
  /** A node on the limit of the cell: no street of the group ends there. */
  const edge = net.nodes.findIndex((n) => n.gateway && Math.abs(n.lon - LIMIT) < 1e-12 && Math.abs(n.lat - A[1]) < 1e-12)
  const FREE = at(MID, 0.6, 0.9)
  const free: Edit = { kind: 'node', ref: 1_000_000, lon: FREE[0], lat: FREE[1], onSeg: null }

  it('propriété : un champ facultatif à null est reporté comme un champ absent', async () => {
    const optionals = ['via', 'leftPhaseShare', 'yield', 'yieldSegIds'] as const
    /** The edits with each of `fields` set to null, or removed, wherever an edit has it. */
    const without = (edits: Edit[], fields: readonly string[], asNull: boolean) =>
      edits.map((e) => Object.fromEntries(Object.entries(e).flatMap(([k, v]) => (!fields.includes(k) ? [[k, v]] : asNull ? [[k, null]] : []))) as unknown as Edit)
    const drawn = fc.record({
      node: fc.constantFrom(crossing, edge),
      top: fc.constantFrom(nodeAt(net, MID_TOP), edge),
      via: fc.constantFrom<LngLat[]>([], [at(MID, 0.7, 0.85)]),
      leftPhaseShare: fc.constantFrom(0, 0.2),
      segIds: fc.subarray([...approaches, gone]),
      yield: fc.boolean(),
      yieldSegIds: fc.subarray(approaches),
      nulled: fc.subarray([...optionals], { minLength: 1 }),
    })
    await fc.assert(
      fc.property(drawn, (d) => {
        const edits: Edit[] = [
          free,
          { kind: 'add', segId: 1_000_002, from: d.top, to: 1_000_000, via: d.via, roadClass: 'residential', lanes: 1, speedKmh: 40 },
          { kind: 'signal', node: d.node, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare: d.leftPhaseShare },
          { kind: 'stops', node: d.node, segIds: d.segIds, yield: d.yield, yieldSegIds: d.yieldSegIds },
        ]
        const withNull = remapEdits([{ ...mid, edits: without(edits, d.nulled, true) }], group)
        const absent = remapEdits([{ ...mid, edits: without(edits, d.nulled, false) }], group)
        expect(withNull.unmapped).toEqual(absent.unmapped)
        expect(without(withNull.edits, d.nulled, false)).toEqual(absent.edits)
        expect(applyEdits(group, withNull.edits)).toEqual(applyEdits(group, absent.edits))
      }),
      { numRuns: 200 },
    )
  })

  it('propriété : des arrêts sont reportés en entier ou pas du tout, les cédez le passage restant parmi les approches', async () => {
    // Approaches with no match in the group: a street gone since, and the far half of a cut that is left out with it.
    const lost = [gone, 1_000_001]
    const cut: Edit = { kind: 'node', ref: 1_000_000, lon: at(MID, 0.6, 0.3)[0], lat: at(MID, 0.6, 0.3)[1], onSeg: gone }
    const refs = fc.oneof(fc.subarray(approaches), fc.subarray([...approaches, ...lost]))
    const drawn = refs.chain((segIds) => fc.record({ segIds: fc.constant(segIds), yieldSegIds: fc.option(fc.oneof(fc.subarray(segIds), refs), { nil: undefined }) }))
    await fc.assert(
      fc.property(drawn, ({ segIds, yieldSegIds }) => {
        const stops: Edit = { kind: 'stops', node: crossing, segIds, ...(yieldSegIds ? { yieldSegIds } : {}) }
        const moved = remapEdits([{ ...mid, edits: [cut, stops] }], group)
        const matched = ![...segIds, ...(yieldSegIds ?? [])].some((r) => lost.includes(r))
        // The cut of the street gone is always left out, with its own notice.
        expect(moved.unmapped).toHaveLength(matched ? 1 : 2)
        expect(moved.edits).toHaveLength(matched ? 1 : 0)
        const [out] = moved.edits
        if (out?.kind !== 'stops') return
        const ways = (n: Network, list: number[]) => list.map((i) => n.segments[i].wayId)
        expect(ways(group, out.segIds)).toEqual(ways(net, segIds))
        expect(out.yieldSegIds === undefined).toBe(yieldSegIds === undefined)
        if (!yieldSegIds) return
        expect(ways(group, out.yieldSegIds!)).toEqual(ways(net, yieldSegIds))
        if (yieldSegIds.every((r) => segIds.includes(r))) for (const r of out.yieldSegIds!) expect(out.segIds).toContain(r)
      }),
      { numRuns: 200 },
    )
  })
})

describe('références que rien ne crée avant la modification', () => {
  const mid = sectorOf(MID, 'Milieu')
  const net = mid.network
  const crossing = nodeAt(net, B)
  const approaches = net.segments.flatMap((s, i) => (s.from === crossing || s.to === crossing ? [i] : []))
  const top = nodeAt(net, MID_TOP)
  /** Even references, as `nextRef` hands them out; a cut of a street also creates `ref + 1`. The last is never created. */
  const REFS = [1_000_000, 1_000_002, 1_000_004]
  const UNKNOWN = 1_000_010
  const nodeRef = fc.constantFrom(crossing, top, nodeAt(net, A), ...REFS, UNKNOWN)
  const segRef = fc.constantFrom(...approaches, ...REFS, ...REFS.map((r) => r + 1), UNKNOWN, net.segments.length + 3)
  const newRef = fc.constantFrom(...REFS)
  const cutOf = (ref: number, onSeg: number | null, share: number): Edit => {
    const line = net.segments[onSeg ?? -1]?.coords ?? [at(MID, 0.3, 0.8), at(MID, 0.45, 0.9)]
    const [[ax, ay], [bx, by]] = line
    return { kind: 'node', ref, lon: ax + share * (bx - ax), lat: ay + share * (by - ay), onSeg }
  }
  /** Every kind of edit that names a node or a segment, and those that create them. */
  const anyEdit: fc.Arbitrary<Edit> = fc.oneof(
    { weight: 4, arbitrary: fc.tuple(newRef, fc.option(segRef), fc.constantFrom(0.25, 0.5, 0.75)).map(([r, s, share]) => cutOf(r, s, share)) },
    { weight: 3, arbitrary: fc.tuple(newRef, nodeRef, nodeRef).map(([segId, from, to]): Edit => ({ kind: 'add', segId, from, to, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 })) },
    { weight: 2, arbitrary: fc.record({ node: nodeRef, segIds: fc.uniqueArray(segRef, { maxLength: 4 }), yield: fc.boolean(), yieldSegIds: fc.uniqueArray(segRef, { maxLength: 2 }) }).map((d): Edit => ({ kind: 'stops', ...d })) },
    fc.record({ node: nodeRef, fromSeg: segRef, toSeg: segRef }).map((d): Edit => ({ kind: 'turn', ...d, allowed: false })),
    nodeRef.map((node): Edit => ({ kind: 'signal', node, cycleS: 90, mainGreenShare: 0.6 })),
    nodeRef.map((node): Edit => ({ kind: 'removeSignal', node })),
    fc.tuple(nodeRef, fc.boolean()).map(([node, allowed]): Edit => ({ kind: 'rightOnRed', node, allowed })),
    nodeRef.map((node): Edit => ({ kind: 'moveNode', node, lon: at(MID, 0.55, 0.55)[0], lat: at(MID, 0.55, 0.55)[1] })),
    nodeRef.map((node): Edit => ({ kind: 'deleteNode', node })),
    segRef.chain((segId) =>
      fc.constantFrom<Edit>(
        { kind: 'close', segId },
        { kind: 'delete', segId },
        { kind: 'direction', segId, direction: 'forward' },
        { kind: 'lanes', segId, lanes: 2 },
        { kind: 'turnLanes', segId, forward: true, left: 1, through: 1, right: 0 },
        { kind: 'speed', segId, speedKmh: 30 },
        { kind: 'bike', segId, bike: 'lane' },
        { kind: 'rename', segId, name: 'Rue Neuve' },
        { kind: 'reshape', segId, via: [at(MID, 0.6, 0.6)] },
      ),
    ),
  )
  const createdBy = (e: Edit) => (e.kind === 'node' ? e.ref : e.kind === 'add' ? e.segId : null)
  /** No reference is created twice: `nextRef` stays above every creation left in the list. It may be named before. */
  const history = fc
    .array(anyEdit, { maxLength: 10 })
    .map((edits) => edits.filter((e, i) => createdBy(e) === null || edits.findIndex((o) => createdBy(o) === createdBy(e)) === i))

  /** What `applyEdits` gives, each element told by positions rather than by index. */
  const effect = (s: ScenarioNetwork) => {
    const point = (i: number) => `${s.nodes[i].lon},${s.nodes[i].lat}`
    const street = (i: number) => JSON.stringify({ ...s.segments[i], id: 0, ref: 0, importedId: 0, from: point(s.segments[i].from), to: point(s.segments[i].to) })
    const streets = (ids: number[] | undefined) => ids?.map(street).sort()
    const sorted = <T,>(items: T[], tell: (item: T) => unknown) => items.map((item) => JSON.stringify(tell(item))).sort()
    return {
      segments: sorted(s.segments, (sg) => street(sg.id)),
      signals: sorted(s.signals, (p) => ({ ...p, node: point(p.node) })),
      stops: sorted(s.stops ?? [], (p) => ({ ...p, node: point(p.node), segIds: streets(p.segIds), yieldSegIds: streets(p.yieldSegIds) })),
      turnBans: sorted(s.turnBans ?? [], (b) => [point(b.node), street(b.fromSeg), street(b.toSeg)]),
      rightOnRed: sorted(s.rightOnRed ?? [], (r) => [point(r.node), r.allowed]),
    }
  }
  const sameEffect = (edits: Edit[]) => {
    const moved = remapEdits([{ ...mid, edits }], net)
    expect(effect(applyEdits(net, moved.edits))).toEqual(effect(applyEdits(net, edits)))
    return moved
  }

  const isPoint = (line: LngLat[]) => line.every((p) => same(p, line[0]))
  /** Two pieces of one street have no length at the same point: nothing tells which one a reference names. */
  const twins = (edits: Edit[]) => {
    // Cuts alone, as the report reads the pieces: a new shape or a moved node does not tell them apart.
    const points = applyEdits(net, edits.filter((e) => e.kind === 'node')).segments.filter((sg) => !sg.added && isPoint(sg.coords))
    return points.some((a, i) => points.slice(i + 1).some((b) => a.wayId === b.wayId && same(a.coords[0], b.coords[0])))
  }

  it('propriété : sur le même réseau, le groupe a l’effet du secteur et ne laisse de côté que les modifications sans effet', async () => {
    await fc.assert(
      fc.property(history, (edits) => {
        const idle = idleIn(net, edits)
        // Twins add notices: each edit is still carried over or named, the idle ones among those named.
        if (twins(edits)) {
          const { edits: carried, unmapped } = remapEdits([{ ...mid, edits }], net)
          expect(carried.length + unmapped.length).toBe(edits.length)
          expect(unmapped.length).toBeGreaterThanOrEqual(idle.length)
          return
        }
        const moved = sameEffect(edits)
        expect(moved.edits).toHaveLength(edits.length - idle.length)
        expect(moved.unmapped).toHaveLength(idle.length)
        idle.forEach((e, i) => expect(moved.unmapped[i]).toContain(`« ${describeEdit(e, net)}`))
      }),
      { numRuns: 1000 },
    )
  })

  /**
   * Cuts of one approach, then of the pieces they give, at their ends too: past the end of a piece, or twice at one
   * point, a cut leaves a piece of no length. `refs` are the approach and the halves the cuts create.
   */
  const cutting = fc
    .tuple(fc.constantFrom(...approaches), fc.array(fc.tuple(fc.nat(), fc.constantFrom(0, 0.25, 0.5, 0.75, 1)), { minLength: 1, maxLength: 4 }))
    .map(([approach, drawn]) => {
      const refs = [approach]
      const cuts = drawn.map(([pick, share], k): Edit => {
        const ref = 1_000_000 + 2 * k
        const onSeg = refs[pick % refs.length]
        refs.push(ref + 1)
        return { ...cutOf(ref, approach, share), onSeg } as Edit
      })
      return { cuts, refs }
    })
  const aimed = cutting.chain(({ cuts, refs }) => fc.record({ cuts: fc.constant(cuts), target: fc.constantFrom(...refs) }))
  const naming = (segId: number, other: number): Edit[] => [
    { kind: 'stops', node: crossing, segIds: [segId] },
    { kind: 'stops', node: crossing, segIds: [other], yieldSegIds: [segId] },
    { kind: 'turn', node: crossing, fromSeg: segId, toSeg: other, allowed: false },
    { kind: 'turn', node: crossing, fromSeg: other, toSeg: segId, allowed: false },
    { kind: 'close', segId },
    { kind: 'speed', segId, speedKmh: 30 },
    { kind: 'reshape', segId, via: [at(MID, 0.6, 0.6)] },
  ]

  it('propriété : une modification d’un morceau de longueur nulle a dans le groupe l’effet du secteur, ou laisse un avis', async () => {
    await fc.assert(
      fc.property(aimed, fc.nat(6), ({ cuts, target }, kind) => {
        const edit = naming(target, approaches.find((r) => r !== (cuts[0] as { onSeg: number }).onSeg)!)[kind]
        const edits = [...cuts, edit]
        if (!twins(edits)) {
          expect(sameEffect(edits).unmapped).toEqual([])
          return
        }
        const moved = remapEdits([{ ...mid, edits }], net)
        expect(moved.edits.length + moved.unmapped.length).toBe(edits.length)
        if (!moved.unmapped.length) expect(effect(applyEdits(net, moved.edits))).toEqual(effect(applyEdits(net, edits)))
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : la référence d’un morceau se traduit par elle-même ou laisse un avis, jamais par un autre', async () => {
    await fc.assert(
      fc.property(aimed, fc.boolean(), ({ cuts, target }, samePoints) => {
        const edit: Edit = samePoints ? { kind: 'reshape', segId: target, via: [] } : { kind: 'rename', segId: target, name: 'Visée' }
        const moved = remapEdits([{ ...mid, edits: [...cuts, edit] }], net)
        const out = moved.edits.find((e) => e.kind === edit.kind)
        if (!out || !('segId' in out)) {
          expect(moved.unmapped.at(-1)).toContain(`« ${describeEdit(edit, net)}`)
          return
        }
        // The first cut is always carried over: it gives where the block of created references of the sector starts.
        const offset = (moved.edits[0] as { ref: number }).ref - 1_000_000
        expect(out.segId).toBe(target < net.segments.length ? target : target + offset)
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : dans un groupe à la rue plus longue, un morceau de longueur non nulle va sur un morceau qui passe par ses points, dans l’ordre', async () => {
    const group = groupNetwork([MID, EAST])
    // The boulevard from B to the east limit of the cell, where the sector cut it. It runs straight east.
    const clipped = segFrom(net, 1, B)
    const [from, to] = [net.segments[clipped].coords[0], net.segments[clipped].coords.at(-1)!]
    expect(group.segments.some((sg) => sg.wayId === 1 && same(sg.coords[0], B) && sg.coords.at(-1)![0] > to[0])).toBe(true)
    const drawn = fc.array(fc.tuple(fc.nat(), fc.constantFrom(0, 0.25, 0.5, 0.75, 1)), { maxLength: 4 })
    await fc.assert(
      fc.property(drawn, fc.nat(), (list, pick) => {
        const refs = [clipped]
        const cuts = list.map(([on, share], k): Edit => {
          const onSeg = refs[on % refs.length]
          refs.push(1_000_001 + 2 * k)
          return { kind: 'node', ref: 1_000_000 + 2 * k, lon: from[0] + share * (to[0] - from[0]), lat: from[1], onSeg }
        })
        const own = applyEdits(net, cuts).segments
        const long = refs.filter((r) => !isPoint(own.find((sg) => sg.ref === r)!.coords))
        const target = long[pick % long.length]
        const close: Edit = { kind: 'close', segId: target }
        const moved = remapEdits([{ ...mid, edits: [...cuts, close] }], group)
        // A piece of no length cut again may be left out, never the piece of some length.
        for (const line of moved.unmapped) expect(line).not.toContain(`« ${describeEdit(close, net)}`)
        const out = moved.edits.find((e) => e.kind === 'close')
        expect(out).toBeDefined()
        const piece = own.find((sg) => sg.ref === target)!.coords
        const held = applyEdits(group, moved.edits).segments.find((sg) => sg.ref === (out as { segId: number }).segId)!
        expect(held.wayId).toBe(1)
        const lons = held.coords.map((p) => p[0])
        expect(lons).toEqual([...lons].sort((a, b) => a - b))
        for (const [lon, lat] of piece) {
          expect(lat).toBeCloseTo(from[1], 9)
          expect(lon).toBeGreaterThanOrEqual(lons[0] - 1e-9)
          expect(lon).toBeLessThanOrEqual(lons.at(-1)! + 1e-9)
        }
        expect(piece[0][0]).toBeLessThan(piece.at(-1)![0])
      }),
      { numRuns: 500 },
    )
  })

  it('un feu posé sur une coupe annulée ne revient pas avec la coupe suivante', () => {
    const cut = cutOf(1_000_000, approaches[0], 0.5)
    const signal: Edit = { kind: 'signal', node: 1_000_000, cycleS: 90, mainGreenShare: 0.6 }
    // Cut, signal, cut undone, cut again: the new cut takes the same reference.
    const moved = sameEffect([signal, cut])
    expect(moved.edits.map((e) => e.kind)).toEqual(['node'])
    expect(applyEdits(net, moved.edits).signals).toEqual(net.signals)
    expect(moved.unmapped).toEqual([expect.stringContaining('non reportée dans le groupe : sans effet dans le secteur')])
  })

  it('une nouvelle rue sans effet ne retient pas sa référence', () => {
    const road = (from: number): Edit => ({ kind: 'add', segId: 1_000_004, from, to: top, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 })
    const moved = sameEffect([road(UNKNOWN), road(crossing), { kind: 'close', segId: 1_000_004 }])
    expect(moved.edits.map((e) => e.kind)).toEqual(['add', 'close'])
    expect(moved.unmapped).toHaveLength(1)
  })

  it('propriété : des arrêts et une intersection à rue introuvable gardent leur effet, rues raccordées comprises', async () => {
    // 1_000_001 is only created later, by a cut that goes first in the group.
    const orphan = fc.constantFrom(1_000_001, UNKNOWN, net.segments.length + 3)
    const refs = fc.uniqueArray(fc.oneof(fc.constantFrom(...approaches), orphan), { maxLength: 4 })
    await fc.assert(
      fc.property(refs, refs, orphan, fc.constantFrom(...approaches), (segIds, yieldSegIds, onSeg, later) => {
        const edits: Edit[] = [
          { kind: 'stops', node: crossing, segIds, yieldSegIds },
          cutOf(1_000_002, onSeg, 0.5),
          { kind: 'add', segId: 1_000_004, from: top, to: 1_000_002, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 },
          cutOf(1_000_000, later, 0.5),
        ]
        const moved = sameEffect(edits)
        expect(moved.unmapped).toEqual([])
        expect(moved.edits).toHaveLength(edits.length)
      }),
      { numRuns: 200 },
    )
  })

  it('un groupe qui garde une rue introuvable s’enregistre et se rouvre', () => {
    const [west, east] = [mid, sectorOf(EAST, 'Est')]
    const members = [west.id, east.id].sort()
    const network = groupNetwork([MID, EAST])
    const { edits } = remapEdits([{ ...west, edits: [{ kind: 'stops', node: crossing, segIds: [UNKNOWN], yieldSegIds: [UNKNOWN] }, cutOf(1_000_000, UNKNOWN, 0.5)] }], network)
    expect(edits).toMatchObject([{ segIds: [-1], yieldSegIds: [-1] }, { onSeg: -1 }])
    const group: SectorGroup = { ...sectorOf(MID, 'Groupe'), id: groupId(members), members, notices: [], network, edits }
    const opened = parseProject(serializeProject({ sectors: [west, east], groups: [group], activeId: group.id, params: useStore.getState().params, calibrate: true }))
    expect(opened.groups[0].edits).toEqual(edits)
  })

  it('propriété : une modification sans effet et une rue introuvable ne changent rien à l’ordre ni au contenu du report', async () => {
    /** The list without its idle edits, each other missing segment replaced by one nothing ever creates. */
    const cleaned = (edits: Edit[]) => {
      const idle = new Set(idleIn(net, edits))
      return edits.flatMap((e, i): Edit[] => {
        // An idle new road still holds its place in the block of references.
        if (idle.has(e) && e.kind !== 'add') return []
        const before = applyEdits(net, edits.slice(0, i)).segments
        const known = (r: number) => (before.some((sg) => sg.ref === r) ? r : UNKNOWN)
        if (e.kind === 'stops') return [{ ...e, segIds: e.segIds.map(known), yieldSegIds: e.yieldSegIds?.map(known) }]
        return [e.kind === 'node' && e.onSeg !== null ? { ...e, onSeg: known(e.onSeg) } : e]
      })
    }
    const sectorsOf = (lists: Edit[][]) => lists.map((edits, k) => ({ ...mid, id: `m${k}`, name: `M${k}`, edits }))
    // Before a cut of a street: an idle edit that names it, an idle deletion, then stops and an intersection that name the
    // half the cut creates.
    const before = fc.subarray<Edit>([
      { kind: 'turn', node: UNKNOWN, fromSeg: approaches[0], toSeg: approaches[1], allowed: false },
      { kind: 'deleteNode', node: UNKNOWN },
      { kind: 'stops', node: crossing, segIds: [1_000_001] },
      { kind: 'signal', node: crossing, cycleS: 90, mainGreenShare: 0.6 },
      cutOf(1_000_002, 1_000_001, 0.5),
    ])
    const cutting = before.map((edits): Edit[] => [...edits, cutOf(1_000_000, approaches[0], 0.5)])
    const speeding: Edit[] = [{ kind: 'speed', segId: approaches[0], speedKmh: 30 }]
    await fc.assert(
      fc.property(fc.array(fc.oneof(history, cutting, fc.constant(speeding)), { minLength: 1, maxLength: 3 }), (lists) => {
        expect(remapEdits(sectorsOf(lists), net).edits).toEqual(remapEdits(sectorsOf(lists.map(cleaned)), net).edits)
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : chaque modification est reportée ou signalée une fois, dans l’ordre des secteurs', async () => {
    const group = groupNetwork([MID, EAST])
    await fc.assert(
      fc.property(fc.array(history, { minLength: 1, maxLength: 3 }), (lists) => {
        const moved = remapEdits(lists.map((edits, k) => ({ ...mid, id: `m${k}`, name: `M${k}`, edits })), group)
        expect(moved.edits.length + moved.unmapped.length).toBe(lists.flat().length)
        const order = moved.unmapped.map((line) => Number(/^Secteur M(\d+)/.exec(line)![1]))
        expect(order).toEqual([...order].sort((a, b) => a - b))
      }),
      { numRuns: 200 },
    )
  })

  it('propriété : les références créées de deux secteurs restent distinctes, la seconde moitié d’une coupe à ref + 1', async () => {
    const group = groupNetwork([MID, EAST])
    const sectors = fc.array(fc.tuple(newRef, fc.constantFrom(...approaches), fc.boolean()), { minLength: 1, maxLength: 3 })
    await fc.assert(
      fc.property(sectors, (drawn) => {
        const moved = remapEdits(
          drawn.map(([ref, onSeg, stray], k) => ({
            ...mid,
            id: `m${k}`,
            name: `M${k}`,
            // A reference nothing creates, far from the others, takes no room in the block.
            edits: [cutOf(ref, onSeg, 0.5), { kind: 'rename', segId: ref + 1, name: `Moitié ${k}` }, ...(stray ? [{ kind: 'signal', node: UNKNOWN, cycleS: 90, mainGreenShare: 0.6 } as Edit] : [])] as Edit[],
          })),
          group,
        )
        const created: number[] = []
        for (const e of moved.edits) {
          if (e.kind !== 'node') continue
          created.push(e.ref, e.ref + 1)
        }
        expect(new Set(created).size).toBe(created.length)
        for (const r of created) expect(r).toBeGreaterThanOrEqual(Math.max(group.nodes.length, group.segments.length))
        for (const e of moved.edits) {
          if (e.kind !== 'rename') continue
          const k = Number(e.name.split(' ')[1])
          expect(created).toContain(e.segId)
          expect(applyEdits(group, moved.edits).segments.find((sg) => sg.ref === e.segId)!.name).toBe(`Moitié ${k}`)
          expect(moved.edits.some((c) => c.kind === 'node' && c.ref + 1 === e.segId)).toBe(true)
        }
      }),
      { numRuns: 200 },
    )
  })
})

describe('report sur un nœud importé', () => {
  it('propriété : le nœud retrouvé par sa position a au moins un segment', async () => {
    // Streets of no length or under 0.5 m, on a node of the streets or alone, and streets that only touch the south edge,
    // which leave a node with no segment. Their ids are read before or after those of the real streets, so their nodes
    // come first or last at a shared position.
    const EDGE = at(MID, 0.5, 0)
    const slivers = fc.uniqueArray(
      fc.record({ id: fc.constantFrom(0, 40, 41, 42), place: fc.constantFrom(A, B, C, MID_TOP, at(MID, 0.5, 0.9), EDGE), shift: fc.constantFrom(0, 1e-6), fromOutside: fc.boolean() }),
      { selector: (s) => s.id, maxLength: 4 },
    )
    await fc.assert(
      fc.property(slivers, (drawn) => {
        const bouts = drawn.map(({ id, place, shift, fromOutside }) =>
          street(id, [900 + id * 2, 901 + id * 2], fromOutside ? [[EDGE[0], EDGE[1] - 0.001], EDGE] : [place, [place[0] + shift, place[1]]], 'Bout'),
        )
        const elements = [...ELEMENTS, ...bouts]
        const mid = sectorOf(MID, 'Milieu', elements)
        const group = groupNetwork([MID, EAST], elements)
        const ends = (net: Network) => new Set(net.segments.flatMap((s) => [s.from, s.to]))
        for (let node = 0; node < mid.network.nodes.length; node++) {
          const moved = remapEdits([{ ...mid, edits: [{ kind: 'removeSignal', node }] }], group)
          const here: LngLat = [mid.network.nodes[node].lon, mid.network.nodes[node].lat]
          const twin = [...ends(group)].some((i) => group.nodes[i].lon === here[0] && group.nodes[i].lat === here[1])
          // Found when a street of the group ends there, told to the user otherwise.
          expect(moved.edits).toHaveLength(twin ? 1 : 0)
          expect(moved.unmapped).toHaveLength(twin ? 0 : 1)
          for (const edit of moved.edits) if (edit.kind === 'removeSignal') expect(ends(group).has(edit.node)).toBe(true)
        }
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

  const AMBIGUOUS = 'plusieurs stationnements ont le même identifiant et le même centre'

  /** A way and a node of one id at the same center, the sector holding `inSector` and the group `inGroup`. */
  const twins = (inSector: string[], inGroup: string[]) => {
    const way = { ...lotWay(100, MID, 0.6, 0.6), tags: { amenity: 'parking', capacity: '9' } }
    const mean = (k: 'lon' | 'lat') => way.geometry!.reduce((a, p) => a + p[k], 0) / way.geometry!.length
    const elements: Record<string, Element> = { node: { ...lotNode(100, [mean('lon'), mean('lat')]), tags: { amenity: 'parking', capacity: '5' } } as Element, way }
    const bare = sectorOf(MID, 'Milieu', THEN)
    const withLots = (kinds: string[]) => addContext(bare.network, answerFor(box(MID), kinds.map((k) => elements[k])))
    const sector = { ...bare, network: withLots(inSector) }
    expect(sector.network.parkingLots).toHaveLength(inSector.length)
    correctLot(sector, sector.network.parkingLots!.findIndex((l) => l.osmType === 'way'), 42)
    const notice = `Secteur Milieu : « Capacité de 42 places du stationnement hors rue ${mean('lat').toFixed(5)}, ${mean('lon').toFixed(5)} » non reportée dans le groupe`
    return { sector, group: withLots(inGroup), notice }
  }

  it.each([
    ['au secteur et au groupe', ['node', 'way'], ['node', 'way']],
    ['au secteur seulement', ['node', 'way'], ['node']],
    ['au groupe seulement', ['way'], ['node', 'way']],
    ['du chemin au secteur et du nœud au groupe', ['way'], ['node']],
  ])('stationnement : même identifiant et même centre %s, la correction du chemin ne va pas au nœud', (_, inSector, inGroup) => {
    const { sector, group, notice } = twins(inSector, inGroup)

    const { network, unmapped } = carryParking([sector], group)

    const carried = inGroup.includes('way')
    expect(network.parkingLots).toEqual(group.parkingLots!.map((l) => (l.osmType === 'way' ? { ...l, capacity: 42, capacityEstimated: false, edited: true } : l)))
    expect(network.parkingLots!.find((l) => l.osmType === 'node')!.capacity).toBe(5)
    expect(unmapped).toEqual(carried ? [] : [`${notice}.`])
  })

  it.each([
    ['au secteur et au groupe', ['node', 'way'], ['node', 'way']],
    ['au secteur seulement', ['node', 'way'], ['node']],
    ['au groupe seulement', ['way'], ['node', 'way']],
  ])('stationnement : sans type, même identifiant et même centre %s, la correction n’est pas reportée', (_, inSector, inGroup) => {
    const typed = twins(inSector, inGroup)
    const untyped = (network: Network): Network => ({ ...network, parkingLots: network.parkingLots!.map((lot) => ({ ...lot, osmType: undefined })) })
    const sector = { ...typed.sector, network: untyped(typed.sector.network) }
    const group = untyped(typed.group)

    const { network, unmapped } = carryParking([sector], group)

    expect(network.parkingLots).toEqual(group.parkingLots)
    expect(unmapped).toEqual([`${typed.notice} : ${AMBIGUOUS}.`])

    const [long] = carryParking([{ ...sector, name: 'x'.repeat(600) }], group).unmapped
    expect(long.length).toBeLessThanOrEqual(MAX_NOTICE_LENGTH)
    expect(long.endsWith(`non reportée dans le groupe : ${AMBIGUOUS}.`)).toBe(true)
  })

  it('propriété stationnement : nœuds et chemins de même identifiant et même centre, avec et sans type', async () => {
    // `access` names the car park behind an entry, type included, even in a network that did not keep it.
    const park = fc.record({ pair: fc.nat(1), osmType: fc.constantFrom('node' as const, 'way' as const) })
    const entry = ({ pair, osmType }: { pair: number; osmType: 'node' | 'way' }, typed: boolean): ParkingLot => ({ id: 100, center: [-73.6 + pair * 1e-3, 45.5], kind: 'other', capacity: 5, capacityEstimated: false, access: `${pair}-${osmType}`, ...(typed ? { osmType } : {}) })
    const network = fc.record({ typed: fc.boolean(), lots: fc.array(fc.record({ park, correction: fc.option(capacity) }), { maxLength: 4 }) })
    const matches = (a: ParkingLot, b: ParkingLot) => a.id === b.id && a.center[0] === b.center[0] && (!a.osmType || !b.osmType || a.osmType === b.osmType)
    await fc.assert(
      fc.property(network, fc.array(network, { minLength: 1, maxLength: 3 }), (inGroup, inSectors) => {
        const groupLots = inGroup.lots.map((l) => entry(l.park, inGroup.typed))
        const sectors = inSectors.map(({ typed, lots }, k) => ({
          name: `S${k}`,
          network: { segments: [], parkingLots: lots.map((l) => ({ ...entry(l.park, typed), ...(l.correction === null ? {} : { capacity: l.correction, edited: true }) })) },
        })) as unknown as Sector[]
        const group = { segments: [], parkingLots: groupLots } as unknown as Network

        const { network: carried, unmapped } = carryParking(sectors, group)

        const first = new Map<ParkingLot, number>()
        const lost: string[] = []
        for (const sector of sectors) {
          for (const lot of sector.network.parkingLots!.filter((l) => l.edited)) {
            const own = sector.network.parkingLots!.filter((l) => matches(l, lot))
            const there = groupLots.filter((l) => matches(l, lot))
            const target = own.length === 1 && there.length === 1 ? there[0] : undefined
            // Both types known: never another car park than the corrected one.
            if (target?.osmType && lot.osmType) expect(target.access).toBe(lot.access)
            if (target && !first.has(target)) first.set(target, lot.capacity)
            if (!target || first.get(target) !== lot.capacity) lost.push(`Secteur ${sector.name} : « Capacité de ${spaces(lot.capacity)} du stationnement`)
          }
        }
        expect(unmapped.map((n) => n.slice(0, n.indexOf(' hors rue'))).sort()).toEqual(lost.sort())
        expect(carried.parkingLots).toEqual(groupLots.map((l) => (first.has(l) ? { ...l, capacity: first.get(l), capacityEstimated: false, edited: true } : l)))
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété stationnement : avec des entrées de même identifiant et même centre, chaque correction arrive sur son stationnement ou est nommée', async () => {
    // `access` names the car park behind an entry: `carryParking` does not read it. Car parks of one pair share `id` and center.
    const parks = fc.uniqueArray(fc.record({ pair: fc.nat(2), twin: fc.nat(2) }), { selector: (p) => `${p.pair}-${p.twin}`, maxLength: 6 })
    const jitter = fc.constantFrom(0, 1e-10)
    const entry = ({ pair, twin }: { pair: number; twin: number }, shift: number): ParkingLot => ({ id: 100 + (pair % 2), center: [-73.6 + pair * 1e-3 + shift, 45.5], kind: 'other', capacity: 5, capacityEstimated: false, access: `${pair}-${twin}` })
    const held = fc.array(fc.record({ park: fc.nat(8), shift: jitter, correction: fc.option(capacity) }), { maxLength: 6 })
    const samePair = (a: ParkingLot, b: ParkingLot) => a.id === b.id && Math.abs(a.center[0] - b.center[0]) < 1e-9 && a.center[1] === b.center[1]
    await fc.assert(
      fc.property(parks, fc.array(fc.nat(5), { maxLength: 6 }), fc.array(held, { minLength: 1, maxLength: 3 }), (pool, inGroup, inSectors) => {
        fc.pre(pool.length > 0)
        const groupLots = inGroup.map((i) => entry(pool[i % pool.length], 0))
        const sectors = inSectors.map((lots, k) => ({
          name: `S${k}`,
          network: { segments: [], parkingLots: lots.map((l) => {
            const lot = entry(pool[l.park % pool.length], l.shift)
            return l.correction === null ? lot : { ...lot, capacity: l.correction, edited: true }
          }) },
        })) as unknown as Sector[]
        // Alone on both sides, a pair must be the same car park: `id` and center cannot tell two such sectors apart.
        for (const sector of sectors) {
          for (const lot of sector.network.parkingLots!) {
            const own = sector.network.parkingLots!.filter((l) => samePair(l, lot))
            const there = groupLots.filter((l) => samePair(l, lot))
            fc.pre(own.length > 1 || there.length !== 1 || there[0].access === lot.access)
          }
        }
        const group = { segments: [], parkingLots: groupLots } as unknown as Network
        const before = structuredClone({ sectors, group })

        const { network, unmapped } = carryParking(sectors, group)

        const first = new Map<string, number>()
        const lost: string[] = []
        for (const sector of sectors) {
          for (const lot of sector.network.parkingLots!.filter((l) => l.edited)) {
            const alone = sector.network.parkingLots!.filter((l) => samePair(l, lot)).length === 1 && groupLots.filter((l) => samePair(l, lot)).length === 1
            if (alone && !first.has(lot.access)) first.set(lot.access, lot.capacity)
            if (!alone || first.get(lot.access) !== lot.capacity) lost.push(`Secteur ${sector.name} : « Capacité de ${spaces(lot.capacity)} du stationnement`)
          }
        }
        expect(unmapped.map((n) => n.slice(0, n.indexOf(' hors rue'))).sort()).toEqual(lost.sort())
        for (const notice of unmapped) expect(notice.length).toBeLessThanOrEqual(MAX_NOTICE_LENGTH)
        expect(network.parkingLots).toEqual(groupLots.map((l) => (first.has(l.access) ? { ...l, capacity: first.get(l.access), capacityEstimated: false, edited: true } : l)))
        expect({ sectors, group }).toEqual(before)
      }),
      { numRuns: 1000 },
    )
  })

  /** A car park capacity, often 0, 1 or 2: where the agreement of « place » changes. */
  const capacity = fc.oneof(fc.constantFrom(0, 1, 2), fc.constantFrom(5, 9), fc.nat())
  const spaces = (n: number) => `${n} ${n > 1 ? 'places' : 'place'}`

  /** Corrections drawn for each sector, over its street pieces and car parks (modulo their count). */
  const side = fc.constantFrom<ParkingSide>('none', 'diagonal')
  const corrections = fc.array(
    fc.record({
      streets: fc.array(fc.record({ index: fc.nat(30), left: side, right: side }), { maxLength: 6 }),
      lots: fc.array(fc.record({ index: fc.nat(10), capacity }), { maxLength: 4 }),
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
      fc.property(corrections, async (drawn) => {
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
            if (!held) lost.push(`Secteur ${sector.name} : « Capacité de ${spaces(lot.capacity)} du stationnement hors rue ${lot.center[1].toFixed(5)}, ${lot.center[0].toFixed(5)} »`)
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

  it('propriété stationnement : l’avis accorde « place » avec la capacité et tient en 500 caractères, quel que soit le nom du secteur', async () => {
    const lot = { id: 1, center: [-73.5, 45.5] as LngLat, capacityEstimated: false, edited: true }
    const unit = (name: string, capacity: number) => ({ name, network: { segments: [], parkingLots: [{ ...lot, capacity }] } }) as unknown as Sector
    const name = fc.oneof(fc.string(), fc.string({ minLength: 400, maxLength: 1000 }))
    await fc.assert(
      fc.property(name, capacity, fc.boolean(), (sectorName, n, conflict) => {
        // In conflict, a first sector gives the same car park another value; otherwise the group does not have it.
        const sectors = [...(conflict ? [unit('Est', n + 1)] : []), unit(sectorName, n)]
        const group = { segments: [], parkingLots: conflict ? [{ ...lot, capacity: 0 }] : [] } as unknown as Network
        const reason = conflict ? ' : le secteur Est donne une autre valeur à ce stationnement' : ''
        const { unmapped } = carryParking(sectors, group)
        expect(unmapped).toHaveLength(1)
        expectNotice(unmapped[0], ['Secteur ', { name: sectorName }, ` : « Capacité de ${spaces(n)} du stationnement hors rue 45.50000, -73.50000 » non reportée dans le groupe${reason}.`])
      }),
      { examples: [0, 1, 2].flatMap((n): [string, number, boolean][] => [['Milieu', n, false], ['Milieu', n, true]]) },
    )
  })

  it('propriété stationnement : l’ordre des clics ne change ni les valeurs ni les avis', async () => {
    const orders = fc.constantFrom<string[]>([west, mid, east], [mid, west, east], [mid, east, west], [east, mid, west])
    const values = (g: SectorGroup) => [g.network.segments.map((s) => s.parking), g.network.parkingLots, g.notices]
    await fc.assert(
      fc.property(corrections, orders, orders, async (drawn, first, second) => {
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
    setGtfsSource(null)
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
    'plans de feux': () => state().addEdits(state().activeId!, [{ kind: 'signal', node: 0, cycleS: 90, mainGreenShare: 0.6 }]),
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
    else if (kind === 'addEdits') state().addEdits(state().activeId!, [edit])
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

  /** Preloaded timetables for any cell, one exo line across its boulevard. Held: each answer waits in the list returned until let through. */
  const preloading = (held: boolean) => {
    const waiting: (() => void)[] = []
    const cell = (tile: Tile): GtfsCell => ({
      format: 1,
      cell: tileKey(tile),
      agencies: [{ id: 'exo-mrclm', name: 'exo Terrebonne-Mascouche', attribution: 'Données ouvertes d’exo.', fileDate: '2026-11-03', serviceDate: '2026-11-04', routes: [{ id: '25', shortName: '25', longName: '', passagesByHour: new Array(24).fill(3), minPerKm: null, stops: [at(tile, 0.3, 0.5), at(tile, 0.7, 0.5)] }] }],
    })
    vi.stubEnv('VITE_GTFS_PRELOAD', '1')
    setGtfsSource({
      label: 'source d’essai',
      cell: async (tile) => {
        if (held) await new Promise<void>((resolve) => waiting.push(resolve))
        return cell(tile)
      },
    })
    return waiting
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  it.each([
    ['sans préchargement', false],
    ['préchargement actif, horaires arrivés', true],
  ])('propriété intermédiaire : après des Ctrl + clic seuls, chaque groupe présent est actif ou a été quitté pour un seul secteur (%s)', async (_name, preload) => {
    if (preload) preloading(false)
    await fc.assert(
      fc.property(fc.array(clicks, { maxLength: 8 }), async (sequence) => {
        reset()
        /** Groups last left for a single sector. */
        const keptBySingle = new Set<string>()
        for (const id of sequence) {
          const before = state().activeId!
          const message = await toggleGroupTile(id)
          if (preload) await settle()
          useStore.setState({ job: { kind: 'idle' } })
          const after = state().activeId!
          if (message === null && after !== before && before.startsWith('groupe:')) {
            if (after.startsWith('groupe:')) keptBySingle.delete(before)
            else keptBySingle.add(before)
          }
          checkProject()
          for (const g of state().groups) {
            expect(g.id === after || keptBySingle.has(g.id)).toBe(true)
            if (preload) expect(g.network.gtfs?.origin).toBe('preload')
          }
        }
      }),
      { numRuns: 60 },
    )
  })

  it('propriété intermédiaire : aucun groupe travaillé n’est perdu ni changé, et chaque écriture remplace son objet', async () => {
    const step = fc.oneof(
      { weight: 3, arbitrary: clicks.map((id) => ({ click: id })) },
      { weight: 2, arbitrary: fc.record({ write: writes, n: fc.nat(3) }) },
    )
    await fc.assert(
      fc.property(fc.array(step, { maxLength: 10 }), async (sequence) => {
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
  })

  it('propriété intermédiaire : des horaires préchargés arrivés à tout moment ne font perdre aucun groupe travaillé ni son travail', async () => {
    const waiting = preloading(true)
    const step = fc.oneof(
      { weight: 3, arbitrary: clicks.map((id) => ({ click: id })) },
      { weight: 2, arbitrary: fc.record({ write: writes, n: fc.nat(3) }) },
      { weight: 2, arbitrary: fc.constant({ arrive: true }) },
    )
    /** A group but its network, which only the timetables change. */
    const workOf = (g: SectorGroup) => JSON.stringify({ ...g, network: undefined })
    /** Lets every answer through, those asked meanwhile too, so no request outlives its run. */
    const drain = async () => {
      await settle()
      while (waiting.length > 0) {
        for (const go of waiting.splice(0)) go()
        await settle()
      }
    }
    await fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), async (sequence) => {
        reset()
        const worked = new Map<string, string>()
        const check = () => {
          for (const [id, copy] of worked) {
            const now = state().groups.find((g) => g.id === id)
            expect(now).toBeDefined()
            expect(workOf(now!)).toBe(copy)
          }
        }
        try {
          for (const action of sequence) {
            if ('click' in action) {
              await toggleGroupTile(action.click)
              useStore.setState({ job: { kind: 'idle' } })
              checkProject()
            } else if ('arrive' in action) {
              waiting.shift()?.()
              await settle()
            } else {
              if (!active()) continue
              apply(action.write, action.n)
              worked.set(active().id, workOf(active()))
            }
            check()
          }
        } finally {
          await drain()
        }
        check()
      }),
      { numRuns: 60 },
    )
  })
})

describe('voies d’une modification reportée', () => {
  /** Lane counts on both sides of the bounds: the widest class, and the widest street of each network. */
  const count = fc.oneof(fc.constantFrom(1, 1.5, 5, 5.5, 6, 6.5, 7, 8), fc.integer({ min: 1, max: 20 }), fc.double({ min: 0.1, max: 20, noNaN: true }))
  const widths = fc.record({ 1: count, 2: count, 3: count })
  const WAYS = [MID, EAST]
  const unit = (net: Network, name: string, k: number, edits: Edit[]): Sector => ({ ...sectorOf(WAYS[k], name), network: net, edits })
  const asGroup = (network: Network, edits: Edit[]): SectorGroup => {
    const members = WAYS.map(tileKey).sort()
    return { id: groupId(members), name: 'Groupe', tile: MID, network, edits, sites: [], members, notices: [] }
  }
  const save = (group: SectorGroup, sectors = [sectorOf(MID, 'Milieu'), sectorOf(EAST, 'Est')]) =>
    serializeProject({ sectors, groups: [group], activeId: group.id, params: useStore.getState().params, calibrate: true })
  /** The reading itself says what it accepts: the test holds no copy of the rule. */
  const accepts = (text: string) => {
    try {
      parseProject(text)
      return true
    } catch (error) {
      expect(String(error)).toContain('modification illisible')
      return false
    }
  }
  const readable = (network: Network, edit: Edit) => accepts(save(asGroup(network, [edit])))
  const readableAlone = (sector: Sector) => accepts(serializeProject({ sectors: [sector], groups: [], activeId: sector.id, params: useStore.getState().params, calibrate: true }))
  const newRoad = (lanes: number, segId = 1_000_002): Edit => ({ kind: 'add', segId, from: 1_000_000, to: 1_000_001, via: [], roadClass: 'residential', lanes, speedKmh: 40 })
  const points: Edit[] = [1_000_000, 1_000_001].map((ref, i) => ({ kind: 'node', ref, lon: B[0], lat: B[1] + (i + 1) * 1e-4, onSeg: null }))

  /** A change of one sector: lanes on one of its pieces, or a new road followed by a closure of it. */
  const change = fc.oneof(fc.record({ on: fc.nat(20), lanes: count }), fc.record({ on: fc.constant(null), lanes: count }))
  const editsOf = (net: Network, drawn: { on: number | null; lanes: number }[]): Edit[] =>
    drawn.flatMap(({ on, lanes }, i): Edit[] => {
      if (on !== null) return [{ kind: 'lanes', segId: on % net.segments.length, lanes }]
      const segId = 1_000_010 + 2 * i
      return [newRoad(lanes, segId), { kind: 'close', segId }]
    })
  const side = fc.record({ widths, changes: fc.array(change, { maxLength: 5 }) })
  /** The two sectors, with only the changes their own reading accepts. */
  const sectorsOf = (sides: { widths: Record<number, number>; changes: { on: number | null; lanes: number }[] }[]) =>
    sides.map(({ widths, changes }, k) => {
      const net = widened(sectorOf(WAYS[k], '').network, widths)
      const edits = [...points, ...editsOf(net, changes)].filter((e) => readableAlone(unit(net, 'Seul', k, [e])))
      // A closure of a new road the sector never got goes too.
      const added = new Set(edits.flatMap((e) => (e.kind === 'add' ? [e.segId] : [])))
      return unit(net, ['Milieu', 'Est'][k], k, edits.filter((e) => e.kind !== 'close' || added.has(e.segId)))
    })

  it('propriété : le groupe reçu s’ouvre, et la reprise de la sauvegarde du navigateur n’y change rien', async () => {
    await fc.assert(
      fc.property(side, side, widths, (mid, east, groupWidths) => {
        const sectors = sectorsOf([mid, east])
        const group = asGroup(widened(groupNetwork(WAYS), groupWidths), [])
        group.edits = remapEdits(sectors, group.network).edits
        expect(parseProject(save(group, sectors)).groups[0].edits).toEqual(group.edits)
        const repaired = structuredClone(group)
        repairSavedSpeeds(repaired)
        expect(repaired.edits).toEqual(group.edits)
      }),
      { numRuns: 60 },
    )
  })

  it('propriété : une modification que la lecture du groupe accepte est reprise avec la même valeur, les autres sont décrites', async () => {
    await fc.assert(
      fc.property(widths, widths, count, fc.boolean(), (own, groupWidths, lanes, added) => {
        const net = widened(sectorOf(MID, '').network, own)
        const edit: Edit = added ? newRoad(lanes) : { kind: 'lanes', segId: borderPiece(net), lanes }
        const group = widened(groupNetwork(WAYS), groupWidths)
        const moved = remapEdits([unit(net, 'Milieu', 0, added ? [...points, edit] : [edit])], group)
        const carried = moved.edits.filter((e) => e.kind === 'lanes' || e.kind === 'add')
        const accepted = readable(group, edit)
        expect(carried.map((e) => e.lanes)).toEqual(accepted ? [lanes] : [])
        expect(moved.unmapped).toHaveLength(accepted ? 0 : 1)
      }),
      { numRuns: 200 },
    )
  })

  it('propriété : chaque modification est reprise ou décrite une fois, dans l’ordre, sans toucher aux entrées', async () => {
    const lanesOnly = fc.record({ widths, changes: fc.array(fc.record({ on: fc.nat(20), lanes: count }), { maxLength: 6 }) })
    await fc.assert(
      fc.property(lanesOnly, lanesOnly, widths, (mid, east, groupWidths) => {
        const sectors = sectorsOf([mid, east])
        const group = widened(groupNetwork(WAYS), groupWidths)
        const before = JSON.stringify([sectors, group])
        const moved = remapEdits(sectors, group)
        expect(JSON.stringify([sectors, group])).toBe(before)
        const all = sectors.flatMap((s) => s.edits.map((edit) => ({ sector: s.name, edit })))
        expect(moved.edits.length + moved.unmapped.length).toBe(all.length)
        // A value the group cannot read is always among the notices, in the order of sectors and edits.
        const refused = all.flatMap(({ sector, edit }) => (edit.kind === 'lanes' && !readable(group, edit) ? [`${sector} ${edit.lanes}`] : []))
        const said = moved.unmapped.flatMap((n) => {
          const found = /^Secteur (\S+) : « .* : (\S+) voies? par sens » non reportée dans le groupe : aucune rue/.exec(n)
          return found ? [`${found[1]} ${found[2]}`] : []
        })
        expect(said).toEqual(refused)
        // Every notice, whatever its reason, comes after that of the edit before it.
        let at = 0
        for (const notice of moved.unmapped) {
          at = all.findIndex(({ sector, edit }, i) => i >= at && edit.kind === 'lanes' && notice.startsWith(`Secteur ${sector} :`) && notice.includes(` : ${edit.lanes} voie`)) + 1
          expect(at).toBeGreaterThan(0)
        }
      }),
      { numRuns: 100 },
    )
  })

  it('propriété : une modification écartée ne réserve pas son tronçon', async () => {
    await fc.assert(
      fc.property(count, count, widths, (first, second, groupWidths) => {
        const sectors = [first, second].map((lanes, k) => {
          const net = widened(sectorOf(WAYS[k], '').network, { 1: 20 })
          return unit(net, ['Milieu', 'Est'][k], k, [{ kind: 'lanes', segId: borderPiece(net), lanes }])
        })
        const group = widened(groupNetwork(WAYS), groupWidths)
        const [a, b] = sectors.map((s) => readable(group, s.edits[0]))
        // Both pieces are one in the group: the second value stays out only behind a first one that was kept.
        const expected = [...(a ? [first] : []), ...(b && (!a || second === first) ? [second] : [])]
        expect(remapEdits(sectors, group).edits.map((e) => e.kind === 'lanes' && e.lanes)).toEqual(expected)
      }),
      { numRuns: 100 },
    )
  })

  it('propriété : les rues créées restent distinctes d’un secteur à l’autre, et rien ne nomme une création écartée', async () => {
    const roads = fc.record({ widths, changes: fc.array(fc.record({ on: fc.constant(null), lanes: count }), { maxLength: 4 }) })
    /** The first end of the sector's roads as a cut of a street the group no longer has: that intersection is left out. */
    const onGoneStreet = (sector: Sector, k: number): Sector => {
      const net = widened(sectorOf(WAYS[k], '', [...ELEMENTS, GONE]).network, { 1: 20 })
      const [lon, lat] = at(MID, 0.5, 0.3)
      const cut: Edit = { kind: 'node', ref: 1_000_000, lon: k ? box(EAST)[0] + 1e-4 : lon, lat, onSeg: net.segments.findIndex((s) => s.wayId === GONE.id) }
      return { ...sector, network: net, edits: [cut, ...sector.edits.slice(1)] }
    }
    await fc.assert(
      fc.property(roads, roads, widths, fc.tuple(fc.boolean(), fc.boolean()), (mid, east, groupWidths, gone) => {
        const sectors = sectorsOf([mid, east]).map((s, k) => (gone[k] ? onGoneStreet(s, k) : s))
        const group = widened(groupNetwork(WAYS), groupWidths)
        const { edits, unmapped } = remapEdits(sectors, group)
        const nodes = edits.flatMap((e) => (e.kind === 'node' ? [e.ref] : []))
        const added = edits.flatMap((e) => (e.kind === 'add' ? [e.segId] : []))
        expect(new Set([...nodes, ...added]).size).toBe(nodes.length + added.length)
        for (const e of edits) {
          if (e.kind === 'add') for (const r of [e.from, e.to]) expect(nodes).toContain(r)
          if (e.kind === 'close') expect(added).toContain(e.segId)
        }
        // A road left out takes its closure with it; an intersection left out takes every road that ends on it.
        const lost = sectors.map((s, k) => (gone[k] ? 1 : 0) + 2 * s.edits.filter((e) => e.kind === 'add' && (gone[k] || !readable(group, e))).length)
        expect(unmapped).toHaveLength(lost[0] + lost[1])
      }),
      { numRuns: 60 },
    )
  })
})

describe('horaires préchargés du groupe', () => {
  const tiles = [WEST, MID, EAST, SOUTH]
  const ids = tiles.map(tileKey).sort()
  const three = ids.filter((id) => id !== tileKey(SOUTH))
  // Bus 25 of exo runs on the boulevard. In its feed it has one stop in the middle cell and one in the east cell.
  const LINE_25: Element = { type: 'relation', id: 25, members: [{ type: 'way', ref: 1, role: '' }], tags: { route: 'bus', ref: '25', network: 'exo-Terrebonne-Mascouche' } }
  const stop25 = new Map([
    [tileKey(MID), at(MID, 0.6, 0.5)],
    [tileKey(EAST), at(EAST, 0.4, 0.5)],
  ])
  const route = (id: string, shortName: string, stops: LngLat[]) => ({ id, shortName, longName: '', passagesByHour: new Array(24).fill(3), minPerKm: null, stops })
  /** What the source answers for a cell: the stop of bus 25 there, and in the west cell a line of two stops on no street of the group. */
  const cellOf = (tile: Tile): GtfsCell => {
    const key = tileKey(tile)
    const routes = [...(stop25.has(key) ? [route('25', '25', [stop25.get(key)!])] : []), ...(key === tileKey(WEST) ? [route('8', '8', [at(WEST, 0.2, 0.9), at(WEST, 0.8, 0.9)])] : [])]
    return { format: 1, cell: key, agencies: routes.length ? [{ id: 'exo-mrclm', name: 'exo Terrebonne-Mascouche', attribution: 'Données ouvertes d’exo.', fileDate: '2026-11-03', serviceDate: '2026-11-04', routes }] : [] }
  }
  const source = { label: 'source d’essai', cell: vi.fn(async (tile: Tile) => cellOf(tile)) }
  const sectors = () => tiles.map((t, i) => sectorOf(t, ['Ouest', 'Milieu', 'Est', 'Sud'][i], [...ELEMENTS, LINE_25]))

  beforeEach(() => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    vi.stubEnv('VITE_GTFS_PRELOAD', '1')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: { records: [] } }) })))
    setGtfsSource(source)
    source.cell.mockClear()
    cache.clear()
    fetchCell.mockReset()
    fetchCell.mockImplementation(async (kind: string, bbox: Bbox) => (kind === 'streets' ? answerFor(bbox, ELEMENTS) : { elements: [LINE_25] }))
    useStore.setState({ sectors: sectors(), groups: [], groupSelection: three, activeId: groupId(three), runs: {}, job: { kind: 'idle' } })
  })

  afterEach(() => {
    setGtfsSource(null)
    vi.unstubAllEnvs()
    vi.stubGlobal('fetch', globalThis.fetch)
  })

  it('reçoit les horaires de toutes ses cases, chaque ligne une fois avec ses arrêts des deux cases, reliée dans le groupe', async () => {
    expect(await toggleGroupTile(tileKey(SOUTH))).toBeNull()
    const group = () => useStore.getState().groups[0]
    await vi.waitFor(() => expect(group().network.gtfs?.origin).toBe('preload'))
    expect(source.cell.mock.calls.map(([t]) => tileKey(t)).sort()).toEqual(ids)
    const { gtfs, transitLines } = group().network
    const line = transitLines.find((l) => l.id === 25)!
    expect(line.gtfs?.routeId).toBe('exo-mrclm:25')
    expect(line.gtfs?.stops).toEqual([stop25.get(tileKey(EAST)), stop25.get(tileKey(MID))])
    expect(transitLines.filter((l) => l.gtfs?.routeId === 'exo-mrclm:25')).toHaveLength(1)
    expect(gtfs!.agencies).toEqual([expect.objectContaining({ id: 'exo-mrclm', matched: 1, created: 0 })])
    // The line of the west cell has no street in the group.
    expect(gtfs!.unmatched).toEqual(['8'])
    expect(group().notices).toEqual([])

    // Alone, each cell holds one stop of bus 25: too few to link it.
    const { applyGtfsFeeds } = await import('../engine/gtfs')
    const mid = useStore.getState().sectors.find((s) => s.id === tileKey(MID))!
    const alone = applyGtfsFeeds(addContext(mid.network, { elements: [LINE_25] }), cellOf(MID).agencies)
    expect(alone.transitLines.find((l) => l.id === 25)?.gtfs).toBeUndefined()
    expect(alone.gtfs!.unmatched).toEqual(['25'])
  })

  it('ne se précharge pas quand un membre a retiré ses horaires ; un membre à zip garde son avis', async () => {
    const preloaded = { source: 'Préchargé', importedAt: '2026-12-07T00:00:00.000Z', serviceDate: '2026-11-04', matched: 1, created: 0, unmatched: [], origin: 'preload' as const }
    const zip = { ...preloaded, source: 'exo.zip', origin: undefined }
    const [west, mid, east, south] = sectors()
    const withGtfs = (s: Sector, gtfs: typeof preloaded | typeof zip) => ({ ...s, network: { ...s.network, gtfs } })

    // Preloaded member: its timetables follow through the group's own. Zip member: its notice stays.
    useStore.setState({ sectors: [west, withGtfs(mid, preloaded), withGtfs(east, zip), south] })
    expect(await toggleGroupTile(tileKey(SOUTH))).toBeNull()
    await vi.waitFor(() => expect(useStore.getState().groups[0].network.gtfs?.origin).toBe('preload'))
    expect(useStore.getState().groups[0].notices).toEqual([expect.stringContaining('Secteur Est : ses horaires GTFS ne suivent pas dans le groupe')])

    removeGroup(useStore.getState().groups[0].id)
    source.cell.mockClear()
    useStore.setState({ sectors: [west, withGtfs(mid, preloaded), east, { ...south, gtfsRemoved: true }], groupSelection: three, activeId: groupId(three) })
    expect(await toggleGroupTile(tileKey(SOUTH))).toBeNull()
    await new Promise((r) => setTimeout(r, 0))
    expect(source.cell).not.toHaveBeenCalled()
    expect(useStore.getState().groups[0].network.gtfs).toBeUndefined()
    expect(useStore.getState().groups[0].notices).toEqual([expect.stringContaining('Secteur Milieu : ses horaires GTFS ne suivent pas dans le groupe')])
  })

  describe('groupe formé en passant', () => {
    const [west, mid, east] = [WEST, MID, EAST].map(tileKey)
    const pair = [mid, east].sort()
    const groupIds = () => useStore.getState().groups.map((g) => g.id).sort()
    const pairGroup = () => useStore.getState().groups.find((g) => g.id === groupId(pair))
    const click = async (id: string) => expect(await toggleGroupTile(id)).toBeNull()
    beforeEach(() => useStore.setState({ groupSelection: [mid], activeId: mid }))

    it('un groupe qui n’a reçu que ses horaires reste formé en passant : deux Ctrl + clic de 2 puis 3 cases ne laissent que le groupe de 3', async () => {
      await click(east)
      await vi.waitFor(() => expect(pairGroup()?.network.gtfs?.origin).toBe('preload'))
      await click(west)
      expect(groupIds()).toEqual([groupId(three)])
      await vi.waitFor(() => expect(useStore.getState().groups[0].network.gtfs?.origin).toBe('preload'))
    })

    const zip = async () => {
      Object.assign(simulationClient, { gtfs: vi.fn(async () => ({ serviceDate: '2026-11-04', routes: [route('25', '25', [stop25.get(mid)!, stop25.get(east)!])] })) })
      await loadGtfsFile({ name: 'exo.zip', arrayBuffer: async () => new ArrayBuffer(0) } as File)
    }
    it.each([
      ['horaires retirés', async () => removeGtfs(groupId(pair))],
      ['zip importé', zip],
    ])('un groupe travaillé après ses horaires reste au Ctrl + clic suivant (%s)', async (_name, gesture) => {
      await click(east)
      await vi.waitFor(() => expect(pairGroup()?.network.gtfs?.origin).toBe('preload'))
      await gesture()
      const worked = pairGroup()
      await click(west)
      expect(groupIds()).toEqual([groupId(pair), groupId(three)].sort())
      expect(pairGroup()).toBe(worked)
    })

    it('une modification faite avant l’arrivée des horaires garde le groupe, qui reçoit quand même ses horaires', async () => {
      let open = () => {}
      const gate = new Promise<void>((resolve) => (open = resolve))
      source.cell.mockImplementationOnce(async (tile: Tile) => {
        await gate
        return cellOf(tile)
      })
      await click(east)
      await vi.waitFor(() => expect(source.cell).toHaveBeenCalledTimes(1))
      const edit: Edit = { kind: 'speed', segId: 0, speedKmh: 30 }
      useStore.getState().addEdit(edit)
      open()
      await vi.waitFor(() => expect(pairGroup()?.network.gtfs?.origin).toBe('preload'))
      expect(pairGroup()!.edits).toEqual([edit])
      await click(west)
      expect(groupIds()).toEqual([groupId(pair), groupId(three)].sort())
      expect(pairGroup()!.edits).toEqual([edit])
    })
  })
})
