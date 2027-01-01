import { applyEdits, type ScenarioSegment } from '../engine/graph'
import { MAX_GROUP_CELLS } from '../engine/osm'
import { describeEdit, streetsAt } from '../engine/report'
import { ROAD_CLASSES } from '../engine/roadClasses'
import type { Edit, LngLat, Network, ParkingLot, Segment, StreetParking } from '../engine/types'
import type { Sector, SectorGroup } from './store'
import { tileAt, tileBbox, tileKey, type Tile } from './tiles'

/** Most cells a group of sectors holds. */
export const MAX_GROUP_TILES = MAX_GROUP_CELLS

/** Lines a group keeps in `notices`, and characters per line: a file with more is refused. */
export const MAX_NOTICES = 50
export const MAX_NOTICE_LENGTH = 500

const MAX_CLASS_LANES = Math.max(...Object.values(ROAD_CLASSES).map((c) => c.maxLanes))

const CLASSES_WITHOUT_CARS = new Set<unknown>(Object.entries(ROAD_CLASSES).flatMap(([roadClass, spec]) => (spec.cars ? [] : [roadClass])))

/**
 * The highest car lane count of the streets of a network, or 0. The network may come straight from a file: the lanes it
 * writes on a street closed to cars are not counted, since the reading removes them.
 */
export function widestStreet(network: unknown): number {
  const segments = (network as { segments?: unknown } | null | undefined)?.segments
  let widest = 0
  for (const sg of Array.isArray(segments) ? segments : []) {
    const { roadClass, lanesForward, lanesBackward } = (sg ?? {}) as { roadClass?: unknown; lanesForward?: unknown; lanesBackward?: unknown }
    if (CLASSES_WITHOUT_CARS.has(roadClass)) continue
    for (const lanes of [lanesForward, lanesBackward]) if (typeof lanes === 'number' && lanes > widest) widest = lanes
  }
  return widest
}

/**
 * A lane count the buttons can write: above 0, and at most the widest street of the network or under one lane past the
 * widest class. The latter is for a street imported with 1.5 lanes, which « + » takes up to 5.5 on a motorway.
 */
export const isLaneCount = (v: unknown, widest: number) => typeof v === 'number' && v > 0 && (v <= widest || v < MAX_CLASS_LANES + 1)

/** Groups of sectors are on in every build; `VITE_SECTOR_GROUPS=0` turns them off. */
export const groupsEnabled = (): boolean => import.meta.env.VITE_SECTOR_GROUPS !== '0'

/** Id of the group of these sectors, whatever their order. */
export const groupId = (members: readonly string[]): string => `groupe:${[...members].sort().join('+')}`

export const isGroup = (s: Sector): s is SectorGroup => Array.isArray((s as Partial<SectorGroup>).members)

/** Cells a sector or a group covers. A group reads them from `network.cells`, recomputed from its members when a project is read. */
export function groupTiles(s: Sector): Tile[] {
  const cells = isGroup(s) ? s.network.cells : undefined
  return cells?.length ? cells.map(([w, south, e, n]) => tileAt((w + e) / 2, (south + n) / 2)) : [s.tile]
}

/** Shortest common edge, in degrees, for two cells to touch: a corner alone does not count. */
const MIN_EDGE = 1e-9

/** Two cells of the same row side by side, or of neighbouring rows whose longitudes overlap (rows are staggered). */
function touch(a: Tile, b: Tile): boolean {
  if (a.y === b.y) return Math.abs(a.x - b.x) === 1
  if (Math.abs(a.y - b.y) !== 1) return false
  const [aw, , ae] = tileBbox(a)
  const [bw, , be] = tileBbox(b)
  return Math.min(ae, be) - Math.max(aw, bw) > MIN_EDGE
}

/** True when the cells are distinct and each reaches every other through common edges. */
export function contiguous(tiles: readonly Tile[]): boolean {
  if (tiles.length === 0 || new Set(tiles.map(tileKey)).size !== tiles.length) return false
  const reached = new Set([0])
  const queue = [0]
  while (queue.length) {
    const i = queue.pop()!
    tiles.forEach((t, j) => {
      if (!reached.has(j) && touch(tiles[i], t)) {
        reached.add(j)
        queue.push(j)
      }
    })
  }
  return reached.size === tiles.length
}

/** Why these cells cannot form a group, or null. One cell, or none, is a valid selection. */
export function checkSelection(tiles: readonly Tile[]): string | null {
  if (new Set(tiles.map(tileKey)).size !== tiles.length) return 'Une case ne compte qu’une fois dans un groupe.'
  if (tiles.length > MAX_GROUP_TILES) return `Un groupe compte ${MAX_GROUP_TILES} cases au plus.`
  if (tiles.length >= 2 && !contiguous(tiles)) return 'Les cases d’un groupe doivent se toucher par un bord : un coin ne suffit pas.'
  return null
}

/** Distance under which two points of one OSM way are the same, in degrees: the rounding of a cut at a cell edge. */
const SAME_POINT = 1e-9

/** `r` is an index of an array of `length` elements: an imported node or segment, not one a scenario created. */
const isIndex = (r: number, length: number) => Number.isInteger(r) && r >= 0 && r < length

const samePoint = (p: LngLat, q: LngLat) => Math.abs(p[0] - q[0]) <= SAME_POINT && Math.abs(p[1] - q[1]) <= SAME_POINT

/** A piece of no length: all its points are one. A cut at the end of a piece leaves one. */
const noLength = (line: readonly LngLat[]) => line.every((p) => samePoint(p, line[0]))

/** Where `p` lies on the polyline, as the index of the piece plus the share along it, at `from` or after; null when it is off the line. */
function positionOn(line: readonly LngLat[], p: LngLat, from: number): number | null {
  for (let k = Math.floor(from); k + 1 < line.length; k++) {
    const [ax, ay] = line[k]
    const dx = line[k + 1][0] - ax
    const dy = line[k + 1][1] - ay
    const len2 = dx * dx + dy * dy
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0
    if (k + t >= from && samePoint([ax + t * dx, ay + t * dy], p)) return k + t
  }
  return null
}

/** The polyline runs through every point of `piece`, in order: the piece of a street a sector cut at its edge lies on the longer street of the group. */
function covers(line: readonly LngLat[], piece: readonly LngLat[]): boolean {
  let at = 0
  for (const p of piece) {
    const next = positionOn(line, p, at)
    if (next === null) return false
    at = next
  }
  return true
}

/** A text that passes each name it holds through `cut`. */
type Named = (cut: (name: string) => string) => string

/** `name` in `max` UTF-16 units at most, ending in « … » when cut, never between the two halves of a character. */
function clip(name: string, max: number): string {
  if (name.length <= max) return name
  return `${name.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
}

/**
 * The notice with its names held to one length, the longest at which it fits in `MAX_NOTICE_LENGTH`: the fixed words stay,
 * short names stay whole, and a notice that already fits is unchanged.
 */
export function fitNotice(write: Named): string {
  const whole = write((name) => name)
  if (whole.length <= MAX_NOTICE_LENGTH) return whole
  const cutTo = (max: number) => write((name) => clip(name, max))
  let low = 1
  let high = MAX_NOTICE_LENGTH
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (cutTo(mid).length <= MAX_NOTICE_LENGTH) low = mid
    else high = mid - 1
  }
  return cutTo(low)
}

/** Notice of a correction of `sector` the group could not take over. */
function notCarried(sector: string, what: Named, reason: Named | null): string {
  return fitNotice((cut) => `Secteur ${cut(sector)} : « ${what(cut)} » non reportée dans le groupe${reason ? ` : ${reason(cut)}` : ''}.`)
}

/** Text of an edit the group could not take over, with the street it names. */
function unmappedNotice(sector: Sector, edit: Edit, reason: Named | null): string {
  const net = sector.network
  const node = 'node' in edit ? edit.node : edit.kind === 'add' ? edit.from : null
  const at = node !== null && edit.kind !== 'turn' && isIndex(node, net.nodes.length) ? node : null
  return notCarried(sector.name, (cut) => describeEdit(edit, net, cut) + (at === null ? '' : ` (${streetsAt(net, at, cut) || 'rue sans nom'})`), reason)
}

/** References an edit makes, by kind of element. The references an edit creates come first, as `defines`. */
function referencesOf(edit: Edit): { nodes: number[]; segments: number[]; defines: { nodes: number[]; segments: number[] } } {
  const none = { nodes: [], segments: [] }
  switch (edit.kind) {
    case 'node':
      return { nodes: [], segments: edit.onSeg === null ? [] : [edit.onSeg], defines: { nodes: [edit.ref], segments: [edit.ref + 1] } }
    case 'add':
      return { nodes: [edit.from, edit.to], segments: [], defines: { nodes: [], segments: [edit.segId] } }
    case 'removeBuilding':
      return { ...none, defines: none }
    case 'stops':
      return { nodes: [edit.node], segments: [...edit.segIds, ...(edit.yieldSegIds ?? [])], defines: none }
    case 'turn':
      return { nodes: [edit.node], segments: [edit.fromSeg, edit.toSeg], defines: none }
    case 'moveNode':
    case 'deleteNode':
    case 'signal':
    case 'rightOnRed':
    case 'removeSignal':
      return { nodes: [edit.node], segments: [], defines: none }
    default:
      return { nodes: [], segments: [edit.segId], defines: none }
  }
}

/** The edit with each reference passed through `node` and `seg`; null when one of them has no match. */
function rewrite(edit: Edit, node: (ref: number) => number | null, seg: (ref: number, samePoints?: boolean) => number | null, created: (ref: number) => number): Edit | null {
  const all = (refs: number[]) => {
    const out = refs.map((r) => seg(r))
    return out.includes(null) ? null : (out as number[])
  }
  switch (edit.kind) {
    case 'node': {
      const onSeg = edit.onSeg === null ? null : seg(edit.onSeg)
      return edit.onSeg !== null && onSeg === null ? null : { ...edit, ref: created(edit.ref), onSeg }
    }
    case 'add': {
      const from = node(edit.from)
      const to = node(edit.to)
      return from === null || to === null ? null : { ...edit, segId: created(edit.segId), from, to }
    }
    case 'removeBuilding':
      return edit
    case 'stops': {
      const at = node(edit.node)
      const segIds = all(edit.segIds)
      // A file may hold null for an optional field: it reads as absent. Only `all` returning null means no match.
      const yieldSegIds = edit.yieldSegIds ? all(edit.yieldSegIds) : undefined
      if (at === null || segIds === null || yieldSegIds === null) return null
      return { ...edit, node: at, segIds, ...(yieldSegIds ? { yieldSegIds } : {}) }
    }
    case 'turn': {
      const at = node(edit.node)
      const fromSeg = seg(edit.fromSeg)
      const toSeg = seg(edit.toSeg)
      return at === null || fromSeg === null || toSeg === null ? null : { ...edit, node: at, fromSeg, toSeg }
    }
    case 'moveNode':
    case 'deleteNode':
    case 'signal':
    case 'rightOnRed':
    case 'removeSignal': {
      const at = node(edit.node)
      return at === null ? null : { ...edit, node: at }
    }
    default: {
      const segId = seg(edit.segId, edit.kind === 'reshape')
      return segId === null ? null : { ...edit, segId }
    }
  }
}

/** A segment reference no edit creates and no network holds. */
const NOWHERE = -1

/** What the references of one edit name in its sector, at the time of the edit. */
interface Missing {
  /** The edit does nothing in the sector: it needs an element nothing created before it. */
  idle: boolean
  /** Segments nothing created before the edit. Stops and a new intersection act without them. */
  segments: Set<number>
}

/** `Missing` of each edit, in the order of the sector, creating elements as `applyEdits` does. */
function missingOf(net: Network, edits: Edit[]): Missing[] {
  const nodes = new Set<number>()
  const segments = new Set<number>()
  return edits.map((edit) => {
    const refs = referencesOf(edit)
    const noNode = refs.nodes.some((r) => !isIndex(r, net.nodes.length) && !nodes.has(r))
    const noSegment = new Set(refs.segments.filter((r) => !isIndex(r, net.segments.length) && !segments.has(r)))
    if (edit.kind === 'node') {
      nodes.add(edit.ref)
      if (edit.onSeg !== null && !noSegment.size) segments.add(edit.ref + 1)
    }
    if (edit.kind === 'add' && !noNode && edit.from !== edit.to) segments.add(edit.segId)
    return { idle: noNode || (noSegment.size > 0 && edit.kind !== 'node' && edit.kind !== 'stops'), segments: noSegment }
  })
}

const parity = (n: number) => ((n % 2) + 2) % 2

/**
 * Pieces of the streets of `net` once the cuts pushed so far are applied, recomputed only after a new cut. Only cuts of a
 * street change which piece a reference names: new roads keep the references the scenario gave them, and moved nodes or
 * new shapes are left out on both sides alike.
 */
function pieces(net: Network) {
  const cuts: Edit[] = []
  let built: { segments: ScenarioSegment[]; byRef: Map<number, number>; byWay: Map<number, number[]> } | null = null
  const current = () => {
    if (!built) {
      const { segments } = applyEdits(net, cuts)
      const byRef = new Map<number, number>()
      const byWay = new Map<number, number[]>()
      segments.forEach((s, i) => {
        byRef.set(s.ref, i)
        const same = byWay.get(s.wayId)
        if (same) same.push(i)
        else byWay.set(s.wayId, [i])
      })
      built = { segments, byRef, byWay }
    }
    return built
  }
  return {
    push(edit: Edit) {
      if (edit.kind !== 'node' || edit.onSeg === null) return
      cuts.push(edit)
      built = null
    },
    /** The piece of an imported street a reference names now; undefined for new roads and unknown references. */
    street(ref: number): ScenarioSegment | undefined {
      const { segments, byRef } = current()
      const i = byRef.get(ref)
      return i === undefined || segments[i].added ? undefined : segments[i]
    },
    /**
     * Reference of the one piece of the same way that runs through every point of `piece`, or has the very same points;
     * null when none or several do. A piece of no length only goes to another of no length: the pieces that end at its
     * point run through it too.
     */
    cover(piece: ScenarioSegment, samePoints: boolean): number | null {
      const { segments, byWay } = current()
      const point = noLength(piece.coords)
      const [i, other] = (byWay.get(piece.wayId) ?? []).filter((k) => {
        const line = segments[k].coords
        if (noLength(line) !== point) return false
        return samePoints ? line.length === piece.coords.length && line.every((p, j) => samePoint(p, piece.coords[j])) : covers(line, piece.coords)
      })
      return i === undefined || other !== undefined ? null : segments[i].ref
    },
  }
}

/** What an edit sets on its segment, as attribute and value, to spot two sectors that disagree; null for other edits. */
function settingOf(edit: Edit): [string, string] | null {
  switch (edit.kind) {
    case 'close':
    case 'delete':
      return ['status', edit.kind]
    case 'direction':
      return ['direction', edit.direction]
    case 'lanes':
      return ['lanes', String(edit.lanes)]
    case 'turnLanes':
      return [`turnLanes:${edit.forward}`, `${edit.left},${edit.through},${edit.right}`]
    case 'speed':
      return ['speed', String(edit.speedKmh)]
    case 'bike':
      return ['bike', edit.bike]
    case 'rename':
      return ['name', edit.name]
    case 'reshape':
      return ['shape', JSON.stringify(edit.via)]
    default:
      return null
  }
}

interface Plan {
  sector: Sector
  /** Block of the references the sector's scenario created. */
  shift: (ref: number) => number
  missing: Missing[]
  /** Indices of the cuts that go before every other edit of the group. */
  early: Set<number>
  lostNodes: Set<number>
  lostSegs: Set<number>
}

/**
 * Block of created references starting at `base`, and the cuts of the sector that may go first: a cut of a street the
 * sector did not touch before (other than by such cuts) nor moved an intersection of, with no intersection deleted before it.
 */
function planOf(sector: Sector, base: number): { plan: Plan; next: number } {
  const net = sector.network
  const createdRefs: number[] = []
  for (const edit of sector.edits) {
    const { defines } = referencesOf(edit)
    createdRefs.push(...defines.nodes, ...defines.segments)
  }
  const missing = missingOf(net, sector.edits)
  const low = createdRefs.length ? Math.min(...createdRefs) : 0
  const high = createdRefs.length ? Math.max(...createdRefs) : 0
  const start = parity(base) === parity(low) ? base : base + 1
  const shift = (r: number) => r - low + start

  const all = pieces(net)
  for (const edit of sector.edits) all.push(edit)
  const wayOf = (r: number) => all.street(r)?.wayId ?? null
  const early = new Set<number>()
  const touched = new Set<number>()
  /** Streets that meet at each intersection. */
  const waysAt = new Map<number, number[]>()
  const meet = (node: number, way: number) => waysAt.set(node, [...(waysAt.get(node) ?? []), way])
  for (const sg of net.segments) for (const node of [sg.from, sg.to]) meet(node, sg.wayId)
  let afterDelete = false
  sector.edits.forEach((edit, i) => {
    const { idle, segments } = missing[i]
    if (idle) return
    if (edit.kind === 'node' && edit.onSeg !== null && !segments.has(edit.onSeg) && !afterDelete) {
      const way = wayOf(edit.onSeg)
      if (way !== null) meet(edit.ref, way)
      if (way !== null && !touched.has(way)) {
        early.add(i)
        return
      }
    }
    if (edit.kind === 'deleteNode') afterDelete = true
    if (edit.kind === 'moveNode') for (const way of waysAt.get(edit.node) ?? []) touched.add(way)
    for (const r of referencesOf(edit).segments) {
      const way = segments.has(r) ? null : wayOf(r)
      if (way !== null) touched.add(way)
    }
  })
  return { plan: { sector, shift, missing, early, lostNodes: new Set(), lostSegs: new Set() }, next: createdRefs.length ? shift(high) + 1 : base }
}

/**
 * The edits of the sectors of a group, rewritten for its network, in this order of sectors.
 * - A street is found by its OSM way and position: the group piece of the same way that runs through all the points the
 *   sector's piece has at the time of the edit. A street the sector cut at a limit inside the group is longer there;
 *   `reshape` needs the very same points.
 *   A piece of no length goes to the group piece of no length at its point. An edit with a street that several group
 *   pieces match, or none, is left out.
 * - Cuts of a street go first, whatever the sector: an edit of another sector then lands on the piece that holds its own,
 *   on whichever side of the limit the cut is and whatever the direction of the way. A cut stays in its place when its
 *   sector touched that street before, or moved one of its intersections; it is left out when the piece it cuts holds an edit of another sector, which would
 *   spread to the far half.
 * - A lane count the reading of the group would refuse (`isLaneCount`) is left out: its streets may have fewer lanes than
 *   those of the sector.
 * - Two sectors that set different values on one piece: the first keeps it, the other is left out. Likewise for two pieces of
 *   one sector that are one piece in the group; successive edits of the same piece all pass.
 * - An imported node is found at the very same position, among the nodes a street ends at: a piece the import drops can
 *   leave a node without any.
 * - References a scenario created move to a block of the sector, above every imported index of the group and every block
 *   before, with the same gaps: a cut keeps its second half at `ref + 1`.
 * - An edit that does nothing in its sector, because nothing before it creates an element it needs, is left out: its
 *   reference may name a new element in the group. Stops and a new intersection act without a missing segment: they are
 *   carried over, with `NOWHERE` in its place.
 * An edit left out, or that names an element such an edit created, is described in `unmapped`, in the order of sectors
 * and edits.
 */
export function remapEdits(sectors: readonly Sector[], group: Network): { edits: Edit[]; unmapped: string[] } {
  let base = Math.max(group.nodes.length, group.segments.length)
  const plans = sectors.map((sector) => {
    const { plan, next } = planOf(sector, base)
    base = next
    return plan
  })

  const nodeAt = new Map<string, number>()
  const ends = new Set(group.segments.flatMap((s) => [s.from, s.to]))
  group.nodes.forEach((n, i) => {
    const key = `${n.lon},${n.lat}`
    if (ends.has(i) && !nodeAt.has(key)) nodeAt.set(key, i)
  })
  const merged = pieces(group)
  const widest = widestStreet(group)
  const tooWide = (edit: Edit): Named | null => ('lanes' in edit && !isLaneCount(edit.lanes, widest) ? () => 'aucune rue du groupe n’a autant de voies' : null)
  /** Who set what on each piece of the group, by attribute: sector index, value, and the sector's pieces that carry it. */
  const owners = new Map<number, Map<string, { sector: number; value: string; from: Set<number> }>>()
  const nameOf = (k: number) => plans[k].sector.name
  /** `edit` is written for the group; `source` is the same edit in its sector, whose pieces `own` holds. */
  const clash = (edit: Edit, source: Edit, k: number, own: ReturnType<typeof pieces>): Named | null => {
    if (edit.kind === 'node') {
      const foreign = edit.onSeg === null ? undefined : [...(owners.get(edit.onSeg)?.values() ?? [])].find((o) => o.sector !== k)
      return foreign ? (cut) => `ce tronçon porte une modification du secteur ${cut(nameOf(foreign.sector))}` : null
    }
    const setting = settingOf(edit)
    const held = setting && 'segId' in edit ? owners.get(edit.segId)?.get(setting[0]) : undefined
    if (!held || !setting || !('segId' in edit) || !('segId' in source) || held.value === setting[1]) return null
    if (held.sector !== k) return (cut) => `le secteur ${cut(nameOf(held.sector))} donne une autre valeur à ce tronçon`
    // A cut of another piece may leave the value on a group piece where the piece that set it does not lie.
    const elsewhere = [...held.from].some((r) => {
      const piece = r === source.segId ? undefined : own.street(r)
      return piece !== undefined && merged.cover(piece, false) === edit.segId
    })
    return elsewhere ? () => 'ce secteur donne une autre valeur à une autre partie de ce tronçon' : null
  }
  const claim = (edit: Edit, source: Edit, k: number) => {
    if (edit.kind === 'node') {
      const held = edit.onSeg === null ? undefined : owners.get(edit.onSeg)
      if (!held || source.kind !== 'node' || source.onSeg === null) return
      // The far half of a cut piece carries its values too.
      const far = [...held].map(([attribute, o]) => {
        const halved = o.sector === k && o.from.has(source.onSeg!)
        return [attribute, { ...o, from: new Set(halved ? [...o.from, source.ref + 1] : o.from) }] as const
      })
      owners.set(edit.ref + 1, new Map(far))
      return
    }
    const setting = settingOf(edit)
    if (!setting || !('segId' in edit) || !('segId' in source)) return
    const attributes = owners.get(edit.segId) ?? new Map()
    const held = attributes.get(setting[0])
    // Another sector gets here only by repeating the value: the first one stays its owner.
    if (held && held.sector !== k) return
    const from = held?.value === setting[1] ? held.from.add(source.segId) : new Set([source.segId])
    owners.set(edit.segId, attributes.set(setting[0], { sector: k, value: setting[1], from }))
  }

  const edits: Edit[] = []
  const notes: { sector: number; index: number; text: string }[] = []
  const place = (plan: Plan, k: number, own: ReturnType<typeof pieces>, edit: Edit, index: number) => {
    const net = plan.sector.network
    const missing = plan.missing[index]
    const node = (r: number) => {
      if (!isIndex(r, net.nodes.length)) return plan.lostNodes.has(r) ? null : plan.shift(r)
      const { lon, lat } = net.nodes[r]
      return nodeAt.get(`${lon},${lat}`) ?? null
    }
    const seg = (r: number, samePoints = false) => {
      if (missing.segments.has(r)) return NOWHERE
      if (plan.lostSegs.has(r)) return null
      const piece = own.street(r)
      if (piece) return merged.cover(piece, samePoints)
      return isIndex(r, net.segments.length) ? null : plan.shift(r)
    }
    const moved = missing.idle ? null : rewrite(edit, node, seg, plan.shift)
    const reason: Named | null = missing.idle ? () => 'sans effet dans le secteur, une rue ou une intersection qu’elle nomme n’y existe pas' : moved && (tooWide(moved) ?? clash(moved, edit, k, own))
    if (moved && !reason) {
      edits.push(moved)
      merged.push(moved)
      claim(moved, edit, k)
      return
    }
    // An idle edit creates nothing in its sector either: a later edit may take its reference.
    if (!missing.idle) {
      const { defines } = referencesOf(edit)
      for (const r of defines.nodes) plan.lostNodes.add(r)
      for (const r of defines.segments) plan.lostSegs.add(r)
    }
    notes.push({ sector: k, index, text: unmappedNotice(plan.sector, edit, reason) })
  }
  for (const early of [true, false]) {
    plans.forEach((plan, k) => {
      const own = pieces(plan.sector.network)
      plan.sector.edits.forEach((edit, i) => {
        if (plan.early.has(i) === early) place(plan, k, own, edit, i)
        own.push(edit)
      })
    })
  }
  notes.sort((a, b) => a.sector - b.sector || a.index - b.index)
  return { edits, unmapped: notes.map((n) => n.text) }
}

/**
 * The parking corrected by hand in the sectors of a group, which lives in their networks rather than in their edits, put on
 * the group's network, in this order of sectors.
 * - A street is found like for an edit: the group piece of the same way that runs through all the points of the sector's
 *   piece. The correction covers that whole piece, both sides together.
 * - A car park is found by its OSM id, its center and its OSM type: nodes and ways are numbered apart and can share both
 *   id and center. A network saved before the type was kept has none, and an entry without it matches either type. The
 *   correction is carried only when the sector and the group each hold one entry that matches.
 * - Two corrections that disagree on one element: the first stays.
 * A correction left out is described in `unmapped`.
 */
export function carryParking(sectors: readonly Sector[], group: Network): { network: Network; unmapped: string[] } {
  const streets = new Map<Segment, { sector: string; parking: StreetParking }>()
  const lots = new Map<ParkingLot, { sector: string; capacity: number }>()
  const unmapped: string[] = []
  const leftOut = (sector: Sector, what: Named, holder: string | undefined, element: string) => {
    const reason: Named | null = holder === undefined ? null : (cut) => `le secteur ${cut(holder)} donne une autre valeur à ce ${element}`
    unmapped.push(notCarried(sector.name, what, reason))
  }
  for (const sector of sectors) {
    for (const piece of sector.network.segments) {
      const parking = piece.parking
      if (parking?.source !== 'edited') continue
      const target = group.segments.find((s) => s.wayId === piece.wayId && covers(s.coords, piece.coords))
      const held = target && streets.get(target)
      if (target && (!held || (held.parking.left === parking.left && held.parking.right === parking.right))) streets.set(target, held ?? { sector: sector.name, parking })
      else leftOut(sector, (cut) => `Stationnement sur ${cut(piece.name || 'rue sans nom')}`, held?.sector, 'tronçon')
    }
    for (const lot of sector.network.parkingLots ?? []) {
      if (!lot.edited) continue
      const what = () => `Capacité de ${lot.capacity} place${lot.capacity > 1 ? 's' : ''} du stationnement hors rue ${lot.center[1].toFixed(5)}, ${lot.center[0].toFixed(5)}`
      const sameType = (l: ParkingLot) => !l.osmType || !lot.osmType || l.osmType === lot.osmType
      const samePair = (l: ParkingLot) => l.id === lot.id && samePoint(l.center, lot.center) && sameType(l)
      const [target, other] = group.parkingLots?.filter(samePair) ?? []
      if (other || sector.network.parkingLots!.filter(samePair).length > 1) {
        unmapped.push(notCarried(sector.name, what, () => 'plusieurs stationnements ont le même identifiant et le même centre'))
        continue
      }
      const held = target && lots.get(target)
      if (target && (!held || held.capacity === lot.capacity)) lots.set(target, held ?? { sector: sector.name, capacity: lot.capacity })
      else leftOut(sector, what, held?.sector, 'stationnement')
    }
  }
  const segments = group.segments.map((s) => {
    const held = streets.get(s)
    return held ? { ...s, parking: { ...held.parking } } : s
  })
  const parkingLots = group.parkingLots?.map((l) => {
    const held = lots.get(l)
    return held ? { ...l, capacity: held.capacity, capacityEstimated: false, edited: true } : l
  })
  return { network: { ...group, segments, ...(parkingLots ? { parkingLots } : {}) }, unmapped }
}

/** At most `MAX_NOTICES` lines, the last one counting those left out. */
export function capNotices(notices: string[]): string[] {
  if (notices.length <= MAX_NOTICES) return notices
  const kept = notices.slice(0, MAX_NOTICES - 1)
  return [...kept, `${notices.length - kept.length} autres avis non affichés.`]
}

/** Elements with an `id`, each once: the first copy is kept. */
export const unionById = <T extends { id: string }>(items: T[]): T[] => {
  const seen = new Set<string>()
  return items.filter((item) => !seen.has(item.id) && seen.add(item.id))
}
