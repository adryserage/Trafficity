import { COUNT_METHODS } from '../engine/communityCounts'
import { BUILDING_KIND_LABELS, DEFAULT_DEMAND } from '../engine/demand'
import { MAX_LEFT_PHASE } from '../engine/graph'
import { CREATED_ID } from '../engine/gtfs'
import { isCount } from '../engine/gtfsCell'
import { messageOf } from '../engine/messageOf'
import { readSavedOd } from '../engine/od'
import { MAX_LANE_WIDTH_M, MAX_MAXSPEED_KMH, MIN_LANE_WIDTH_M, MIN_MAXSPEED_KMH } from '../engine/osm'
import { inLimits, PARAM_LIMITS, type Limits } from '../engine/paramLimits'
import type { Bbox } from '../engine/overpassQueries'
import { BIKE_INFRA, defaultSpeedKmh, ROAD_CLASSES } from '../engine/roadClasses'
import { CYCLE_RANGE_S, MAIN_GREEN_RANGE_PCT } from '../engine/signalPlans'
import { DEFAULT_CYCLE_S, DEFAULT_MAIN_GREEN, type ActivityPoint, type BikeInfra, type BuildingKind, type CountSite, type DemandParams, type Edit, type LineTimetable, type ParkingKind, type ParkingLot, type ParkingSide, type ParkingSource, type RoadClass, type WaitingRoute } from '../engine/types'
import { contiguous, groupId, groupsEnabled, isLaneCount, MAX_GROUP_TILES, MAX_NOTICE_LENGTH, MAX_NOTICES, unionById, widestStreet } from './group'
import type { Project, Sector, SectorGroup } from './store'
import { tileBbox } from './tiles'

/**
 * Highest version of the `.trafficity` file format this app reads. Raise it when the saved shape changes.
 * Version 2 adds the groups of sectors; a project without groups is still written in version 1, which older apps open.
 */
export const PROJECT_FILE_VERSION = 2

export const PROJECT_FILE_EXTENSION = 'trafficity'

interface ProjectFile {
  format: 'trafficity'
  version: number
  project: Omit<Project, 'groups'> & { groups?: SectorGroup[] }
}

/** The content written to disk: the fields the browser keeps in IndexedDB, wrapped with a version. Groups only appear, in version 2, when there are some. */
export function serializeProject(project: Project): string {
  const { sectors, groups = [], activeId, params, calibrate } = project
  const file: ProjectFile = groups.length
    ? { format: 'trafficity', version: 2, project: { sectors, groups, activeId, params, calibrate } }
    : { format: 'trafficity', version: 1, project: { sectors, activeId, params, calibrate } }
  return JSON.stringify(file)
}

/** A saved project that could not be read, wrapped as a file. Kept whole: `serializeProject` would drop damaged fields. */
export function serializeUnreadable(project: unknown): string {
  return JSON.stringify({ format: 'trafficity', version: PROJECT_FILE_VERSION, project })
}

const NOT_A_PROJECT = 'Ce fichier n’est pas un projet Trafficity.'
const NETWORK_LISTS = ['nodes', 'signals', 'stops', 'turnBans', 'segments', 'buildings', 'activityPoints', 'transitLines']

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNumber = (v: unknown) => typeof v === 'number' && Number.isFinite(v)

/** Most arrays and objects one inside another that a file may hold, far under what overflows `structuredClone` (about 3,000). */
const MAX_DEPTH = 64

/**
 * What a parsed file holds that the app could not keep, or null: a number too large for JavaScript (`1e999`), written
 * back as `null`, or a nesting past `MAX_DEPTH`, which could then be neither copied nor saved. Walks level by level
 * without recursion, so a deeply nested file cannot overflow the call stack.
 */
function unusableContent(data: unknown): string | null {
  let level: object[] = [[data]]
  // Level 0 is the wrapper above, so `depth` counts the arrays and objects of the file itself.
  for (let depth = 0; level.length; depth++) {
    if (depth > MAX_DEPTH) return `Ce fichier imbrique ses données sur plus de ${MAX_DEPTH} niveaux.`
    const next: object[] = []
    for (const container of level) {
      // An array is read as it is: copying it, as `Object.values` does, made the walk of a large project 2 to 3 times slower.
      const values: unknown[] = Array.isArray(container) ? container : Object.values(container)
      for (const value of values) {
        if (typeof value === 'number') {
          if (!Number.isFinite(value)) return 'Ce fichier contient un nombre hors limites.'
        } else if (typeof value === 'object' && value !== null) next.push(value)
      }
    }
    level = next
  }
  return null
}

/** Checks `value` against the shape of a reference value: finite numbers, arrays of numbers of the same length, and objects of both. Returns the path of the first mismatch. */
function paramMismatch(value: unknown, reference: unknown, path: string): string | null {
  if (typeof reference === 'number') return isNumber(value) ? null : path
  if (typeof reference === 'string') return typeof value === 'string' ? null : path
  if (Array.isArray(reference)) return Array.isArray(value) && value.length === reference.length && value.every(isNumber) ? null : path
  if (!isObject(value)) return path
  for (const [key, ref] of Object.entries(reference as Record<string, unknown>)) {
    const bad = paramMismatch(value[key], ref, path ? `${path}.${key}` : key)
    if (bad) return bad
  }
  return null
}

const isContainer = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** The value at a dotted path such as `hcm.baseSaturation` or `hourlyProfile.8`, or undefined. */
const valueAt = (params: unknown, path: string) => path.split('.').reduce<unknown>((o, key) => (isContainer(o) ? o[key] : undefined), params)

/** The path of every number under `value`: one per key of a table, one per hour of a series. */
const numberPaths = (value: unknown, path: string): string[] =>
  isContainer(value) ? Object.entries(value).flatMap(([key, v]) => numberPaths(v, `${path}.${key}`)) : [path]

/** Each bounded number by its own path. The keys and the hours are those of the defaults. */
const BOUNDED = Object.entries(PARAM_LIMITS).flatMap(([path, limits]) => numberPaths(valueAt(DEFAULT_DEMAND, path), path).map((p): [string, Limits] => [p, limits]))

/** A copy of `target` with `value` at the path `keys`. Nothing is changed in place: filled parameters share tables with the defaults. */
const withValueAt = (target: unknown, [key, ...rest]: string[], value: unknown): unknown => {
  if (!isContainer(target)) return target
  const copy = (Array.isArray(target) ? [...target] : { ...target }) as Record<string, unknown>
  copy[key] = rest.length ? withValueAt(copy[key], rest, value) : value
  return copy
}

/** The parameters saved in the browser, each one outside its limits back to its default: nobody can correct that save by hand. */
export function repairSavedLimits(params: DemandParams): DemandParams {
  let repaired: unknown = params
  for (const [path, limits] of BOUNDED) {
    if (!inLimits(valueAt(repaired, path), limits)) repaired = withValueAt(repaired, path.split('.'), valueAt(DEFAULT_DEMAND, path))
  }
  return repaired as DemandParams
}

/** A saved DJMA: above 0 and at most `Number.MAX_SAFE_INTEGER`. A DJMA of 1e308 left the simulation without a car. */
const isDailyVolume = (v: unknown) => typeof v === 'number' && v > 0 && v <= Number.MAX_SAFE_INTEGER

/** Highest entry of a saved count series. The app adds rows up past `Number.MAX_SAFE_INTEGER`; this leaves room for 2³² of them and keeps GEH finite. */
const MAX_SERIES_VALUE = Number.MAX_SAFE_INTEGER * 2 ** 32

/** The `hourly`, `approaches` or `turns` of a count site: series of 24 hours, each null where nobody counted. A negative entry is readable: `dropNegativeCounts` makes it null. */
const seriesReadable = (byKey: unknown) =>
  isObject(byKey) &&
  Object.values(byKey).every(
    (series) => Array.isArray(series) && series.length === 24 && series.every((v) => v === null || (typeof v === 'number' && v <= MAX_SERIES_VALUE)),
  )

/**
 * Versions 0.1.0 and 0.1.1 could save a negative count, so the project must still open: that hour was not counted. In
 * place. Takes any value, since the browser save is not checked: what is not a series of a site stays as it is.
 */
export function dropNegativeCounts(sites: unknown) {
  if (!Array.isArray(sites)) return
  for (const site of sites.filter(isObject)) {
    for (const series of [site.hourly, site.approaches, site.turns].filter(isObject).flatMap((byKey) => Object.values(byKey))) {
      if (!Array.isArray(series)) continue
      for (const [hour, v] of series.entries()) if (typeof v === 'number' && v < 0) series[hour] = null
    }
  }
}

const SITE_SOURCES: unknown[] = ['montreal', 'mtmd', 'csv', 'communaute'] satisfies CountSite['source'][]
const SITE_TARGETS: unknown[] = ['node', 'segment'] satisfies CountSite['target'][]

const provenanceReadable = (p: unknown) =>
  isObject(p) && [p.reference, p.licence, p.date, p.author].every((v) => typeof v === 'string') && (COUNT_METHODS as unknown[]).includes(p.method)

/** The display and the report print these fields and the matching computes with them: another type threw there. */
const siteReadable = (site: unknown) =>
  isObject(site) &&
  typeof site.id === 'string' &&
  typeof site.name === 'string' &&
  SITE_SOURCES.includes(site.source) &&
  isNumber(site.lon) &&
  isNumber(site.lat) &&
  SITE_TARGETS.includes(site.target) &&
  (site.year === null || isNumber(site.year)) &&
  (site.date === undefined || typeof site.date === 'string') &&
  (site.provenance === undefined || provenanceReadable(site.provenance)) &&
  (site.daily === null || isDailyVolume(site.daily)) &&
  seriesReadable(site.hourly) &&
  [site.approaches, site.turns].every((byKey) => byKey === undefined || seriesReadable(byKey))

/** MTMD sections saved with a sector: a DJMA and lines of `[lon, lat]` points. A file without them opens and keeps the class volumes. */
const edgeSectionsReadable = (sections: unknown) =>
  Array.isArray(sections) &&
  sections.every(
    (sec) =>
      isObject(sec) &&
      isDailyVolume(sec.daily) &&
      Array.isArray(sec.lines) &&
      sec.lines.every((line) => Array.isArray(line) && line.every((p) => Array.isArray(p) && p.length >= 2 && isNumber(p[0]) && isNumber(p[1]))),
  )

/** A speed the app can use: the range the import keeps. At 0 or outside numbers, the travel time of a street is not usable. */
const isSpeed = (v: unknown) => typeof v === 'number' && v >= MIN_MAXSPEED_KMH && v <= MAX_MAXSPEED_KMH

/** The lowest calming speed one can enter. No highest one: the street keeps its own speed when it is lower. */
const isCalmingSpeed = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= MIN_MAXSPEED_KMH

const isRoadClass = (v: unknown): v is RoadClass => typeof v === 'string' && Object.hasOwn(ROAD_CLASSES, v)

const isBikeInfra = (v: unknown): v is BikeInfra => typeof v === 'string' && Object.hasOwn(BIKE_INFRA, v)

const hasBadSpeed = (edit: unknown): edit is Record<string, unknown> => isObject(edit) && (edit.kind === 'speed' || edit.kind === 'add') && !isSpeed(edit.speedKmh)

const hasBadClass = (edit: unknown): edit is Record<string, unknown> => isObject(edit) && edit.kind === 'add' && !isRoadClass(edit.roadClass)

const hasBadBike = (edit: unknown) => isObject(edit) && edit.kind === 'bike' && !isBikeInfra(edit.bike)

const isText = (v: unknown) => typeof v === 'string'
const isFlag = (v: unknown) => typeof v === 'boolean'

/** A longitude or a latitude. Far larger numbers gave infinite coordinates once a path was smoothed. */
const isDegrees = (v: unknown) => typeof v === 'number' && Math.abs(v) <= 360

const isPath = (v: unknown) => Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length === 2 && p.every(isDegrees))
const isRefs = (v: unknown) => Array.isArray(v) && v.every(isNumber)
const optional = (check: (v: unknown) => boolean) => (v: unknown) => v === undefined || v === null || check(v)

const isBetween = (min: number, max: number) => (v: unknown) => typeof v === 'number' && v >= min && v <= max
const isCycle = isBetween(...CYCLE_RANGE_S)
const isMainGreen = isBetween(MAIN_GREEN_RANGE_PCT[0] / 100, MAIN_GREEN_RANGE_PCT[1] / 100)
const isLeftPhase = isBetween(0, MAX_LEFT_PHASE)
const isLaneWidth = isBetween(MIN_LANE_WIDTH_M, MAX_LANE_WIDTH_M)

/** `widest` is the highest lane count of the network the change applies to. */
type FieldCheck = (v: unknown, widest: number) => boolean

type EditFields = { [K in Edit['kind']]: Record<Exclude<keyof Extract<Edit, { kind: K }>, 'kind'>, FieldCheck> }

/** What each field of each kind of change must hold. The type asks for every field of `Edit`. */
const EDIT_FIELDS: EditFields = {
  close: { segId: isNumber },
  delete: { segId: isNumber },
  direction: { segId: isNumber, direction: (v) => v === 'both' || v === 'forward' || v === 'backward' },
  lanes: { segId: isNumber, lanes: isLaneCount },
  turnLanes: { segId: isNumber, forward: isFlag, left: isNumber, through: isNumber, right: isNumber },
  speed: { segId: isNumber, speedKmh: isSpeed },
  bike: { segId: isNumber, bike: isBikeInfra },
  rename: { segId: isNumber, name: isText },
  reshape: { segId: isNumber, via: isPath },
  node: { ref: isNumber, lon: isDegrees, lat: isDegrees, onSeg: (v) => v === null || isNumber(v) },
  // Roads added before they could bend have no `via`.
  add: { segId: isNumber, from: isNumber, to: isNumber, via: optional(isPath), roadClass: isRoadClass, lanes: isLaneCount, speedKmh: isSpeed },
  moveNode: { node: isNumber, lon: isDegrees, lat: isDegrees },
  deleteNode: { node: isNumber },
  removeBuilding: { buildingId: isNumber },
  // The ranges of the sliders and of the imported signal plans.
  signal: {
    node: isNumber,
    cycleS: isCycle,
    mainGreenShare: isMainGreen,
    leftPhaseShare: optional(isLeftPhase),
  },
  rightOnRed: { node: isNumber, allowed: isFlag },
  removeSignal: { node: isNumber },
  stops: { node: isNumber, segIds: isRefs, yield: optional(isFlag), yieldSegIds: optional(isRefs) },
  turn: { node: isNumber, fromSeg: isNumber, toSeg: isNumber, allowed: isFlag },
}

/** A change of a known kind whose fields all have their type and bounds: the calculation, the report and the groups read them as they are. */
const editReadable = (edit: unknown, widest: number) =>
  isObject(edit) &&
  typeof edit.kind === 'string' &&
  Object.hasOwn(EDIT_FIELDS, edit.kind) &&
  Object.entries(EDIT_FIELDS[edit.kind as Edit['kind']]).every(([field, check]) => check(edit[field], widest))

const PARKING_SIDES: unknown[] = ['none', 'parallel', 'diagonal', 'perpendicular'] satisfies ParkingSide[]
const PARKING_SOURCES: unknown[] = ['osm', 'default', 'edited'] satisfies ParkingSource[]

/**
 * Makes each street an `unclassified` one when its class is unknown, then gives it the default speed of its class when
 * its own is unusable, in place. Versions 0.1.0 and 0.1.1 could save either from OpenStreetMap, so the project must still open.
 * An unknown cycling facility becomes that of a new street of this class, and a lane count that is not a finite number
 * of 0 or more becomes 0. A street of a class closed to cars has 0 car lanes, no turn lanes and no bus lanes.
 * Elsewhere, a bus lane count that is not a finite number of 0 or more is removed.
 * Each street takes its place in the list as id: the engine and the changes read an id as a place.
 * A name that is not a text becomes the `''` of an unnamed street: the map tips and the inspector print it.
 * An entry that is not an object is left where it is. A lane width outside the range the import keeps is removed: the
 * street then has none. So is on-street parking unless both its sides are known: any other value counted as parked cars.
 * An unknown source of parking with two known sides becomes `default`, which a group never carries as a hand correction.
 */
function repairSegments(segments: unknown) {
  if (!Array.isArray(segments)) return
  for (const [i, sg] of segments.entries()) {
    if (!isObject(sg)) continue
    sg.id = i
    if (!isText(sg.name)) sg.name = ''
    const roadClass = isRoadClass(sg.roadClass) ? sg.roadClass : 'unclassified'
    sg.roadClass = roadClass
    if (!isSpeed(sg.speedKmh)) sg.speedKmh = defaultSpeedKmh(roadClass, Boolean(sg.ramp))
    if (!isBikeInfra(sg.bike)) sg.bike = roadClass === 'cycleway' ? 'path' : 'none'
    const { cars } = ROAD_CLASSES[roadClass]
    if (!cars || !isCount(sg.lanesForward)) sg.lanesForward = 0
    if (!cars || !isCount(sg.lanesBackward)) sg.lanesBackward = 0
    if (!cars) {
      delete sg.turnLanesForward
      delete sg.turnLanesBackward
    }
    if (!cars || !isCount(sg.busLanesForward)) delete sg.busLanesForward
    if (!cars || !isCount(sg.busLanesBackward)) delete sg.busLanesBackward
    if (!isLaneWidth(sg.laneWidthM)) delete sg.laneWidthM
    const { parking } = sg
    if (!isObject(parking) || ![parking.left, parking.right].every((side) => PARKING_SIDES.includes(side))) delete sg.parking
    else if (!PARKING_SOURCES.includes(parking.source)) parking.source = 'default'
  }
}

/**
 * The streets of a sector or a group saved in the browser, repaired in place: nobody can correct that save by hand, so
 * where a file is refused, a new street takes the `residential` class, the default speed of its class or 1 lane, and any
 * other change that cannot be read is dropped.
 */
export function repairSavedSpeeds(unit: Sector) {
  repairSegments(unit.network.segments)
  if (!Array.isArray(unit.edits)) return
  const widest = widestStreet(unit.network)
  for (const edit of unit.edits as unknown[]) {
    if (hasBadClass(edit)) edit.roadClass = 'residential'
    if (hasBadSpeed(edit) && edit.kind === 'add') edit.speedKmh = defaultSpeedKmh(edit.roadClass as RoadClass, false)
    if (isObject(edit) && edit.kind === 'add' && !isLaneCount(edit.lanes, widest)) edit.lanes = 1
  }
  unit.edits = unit.edits.filter((edit) => editReadable(edit, widest))
}

/** The parameters saved in the browser, each unusable calming speed back to its default. */
export function repairSavedCalming(params: DemandParams): DemandParams {
  if (!isObject(params)) return params
  const saved: Record<string, unknown> = isObject(params.calmingSpeedKmh) ? params.calmingSpeedKmh : {}
  const calmingSpeedKmh = Object.fromEntries(
    Object.entries(DEFAULT_DEMAND.calmingSpeedKmh).map(([kind, fallback]) => [kind, isCalmingSpeed(saved[kind]) ? saved[kind] : fallback]),
  ) as DemandParams['calmingSpeedKmh']
  return { ...params, calmingSpeedKmh }
}

const isIndex = (v: unknown) => Number.isInteger(v) && (v as number) >= 0

const timetableReadable = (t: unknown) =>
  isObject(t) &&
  typeof t.routeId === 'string' &&
  (t.shortName === undefined || isText(t.shortName)) &&
  Array.isArray(t.passagesByHour) &&
  t.passagesByHour.length === 24 &&
  t.passagesByHour.every((v) => inLimits(v, PARAM_LIMITS.busesPerHour)) &&
  (t.minPerKm === null || isCount(t.minPerKm)) &&
  Array.isArray(t.stops) &&
  t.stops.every((p) => Array.isArray(p) && p.length === 2 && p.every(isNumber))

/** Each kept route has its own place in the `unmatched` list, of length `places`: the context drops one that has not, without a word. */
const waitingReadable = (waiting: unknown, places: number) =>
  Array.isArray(waiting) &&
  waiting.every(
    (w) => isObject(w) && isIndex(w.unmatchedAt) && (w.unmatchedAt as number) < places && isIndex(w.createdBefore) && typeof w.ref === 'string' && typeof w.name === 'string' && timetableReadable(w.gtfs),
  ) &&
  new Set(waiting.map((w) => (w as WaitingRoute).unmatchedAt)).size === waiting.length

/** The timetable panel prints these fields and the arrival of the context reads `unmatched`: another shape threw there. */
const gtfsImportReadable = (gtfs: unknown): gtfs is Record<string, unknown> & { matched: number; created: number; unmatched: string[] } =>
  isObject(gtfs) && [gtfs.source, gtfs.importedAt, gtfs.serviceDate].every(isText) && isIndex(gtfs.matched) && isIndex(gtfs.created) && Array.isArray(gtfs.unmatched) && gtfs.unmatched.every(isText)

/** The agencies of a preload, each with the fields the timetable panel and the report print. */
const agenciesReadable = (agencies: unknown) =>
  Array.isArray(agencies) && agencies.every((a) => isObject(a) && [a.id, a.name, a.attribution, a.fileDate, a.serviceDate].every(isText) && isIndex(a.matched) && isIndex(a.created))

const isBusLine = (v: unknown): v is Record<string, unknown> => isObject(v) && isNumber(v.id) && Array.isArray(v.wayIds) && v.wayIds.every(isNumber)

/**
 * Keeps, in place, each bus line with a numeric id and a list of way numbers, then the first of each id: the panel keys
 * a line by it. A `ref` or a `name` that is not a text takes the default of the import. A list that is not one becomes
 * empty. Until the context arrives, every line comes from the GTFS import, so a route kept for it counts one line less
 * before it for each of those removed.
 */
export function repairTransitLines(network: object) {
  const holder = network as { transitLines?: unknown; gtfs?: unknown }
  const ids = new Set<unknown>()
  const removed: number[] = []
  holder.transitLines = (Array.isArray(holder.transitLines) ? holder.transitLines : []).filter((line: unknown, i) => {
    if (!isBusLine(line) || ids.has(line.id)) {
      removed.push(i)
      return false
    }
    ids.add(line.id)
    if (!isText(line.ref)) line.ref = ''
    if (!isText(line.name)) line.name = 'Ligne'
    return true
  })
  const waiting = isObject(holder.gtfs) ? holder.gtfs.waiting : undefined
  if (!Array.isArray(waiting)) return
  for (const route of waiting) {
    if (!isObject(route) || !isIndex(route.createdBefore)) continue
    const before = route.createdBefore as number
    route.createdBefore = before - removed.filter((i) => i < before).length
  }
}

/**
 * Drops, in place, what cannot be read of the GTFS import of a network, so the project still opens: the timetable of a
 * line, which then takes the default frequency, a `network` or `operator` tag that is not a text, the whole import, or
 * only the routes kept for the context, which then stay listed as unmatched, an unknown origin or the list of the
 * agencies of a preload. Importing the feed again brings them back. The counts of created lines and of matched routes are
 * held to what is left.
 */
export function repairGtfs(network: object) {
  // Runs after `repairTransitLines`: the list holds only objects.
  const holder = network as { gtfs?: unknown; transitLines: Record<string, unknown>[] }
  for (const line of holder.transitLines) {
    if (!timetableReadable(line.gtfs)) delete line.gtfs
    for (const tag of ['network', 'operator']) if (line[tag] !== undefined && typeof line[tag] !== 'string') delete line[tag]
  }
  const gtfs = holder.gtfs
  if (!gtfsImportReadable(gtfs)) {
    delete holder.gtfs
    return
  }
  // A bound rather than a subtraction of the lines just removed: a save may already lack a line and keep the old count.
  gtfs.created = Math.min(gtfs.created, holder.transitLines.filter((line) => (line.id as number) <= CREATED_ID).length)
  // `matched` counts routes, and one route may be on several OpenStreetMap lines.
  const onOsm = holder.transitLines.filter((line) => (line.id as number) > CREATED_ID && line.gtfs)
  gtfs.matched = Math.min(gtfs.matched, new Set(onOsm.map((line) => (line.gtfs as LineTimetable).routeId)).size)
  if (gtfs.waiting !== undefined && !waitingReadable(gtfs.waiting, gtfs.unmatched.length)) delete gtfs.waiting
  if (gtfs.directionNumbers !== undefined && !(Array.isArray(gtfs.directionNumbers) && gtfs.directionNumbers.every(isText))) delete gtfs.directionNumbers
  if (gtfs.origin !== undefined && gtfs.origin !== 'file' && gtfs.origin !== 'preload') delete gtfs.origin
  if (gtfs.agencies !== undefined && !agenciesReadable(gtfs.agencies)) delete gtfs.agencies
}

/** The report reads the import date of a network as a text: any other value becomes an empty one, in place. The calculation does not use it. */
export function repairImportDate(network: object) {
  const holder = network as { importedAt?: unknown }
  if (!isText(holder.importedAt)) holder.importedAt = ''
}

const PARKING_LOT_KINDS: unknown[] = ['surface', 'multi-storey', 'underground', 'other'] satisfies ParkingKind[]
const PARKING_LOT_OSM_TYPES: unknown[] = ['node', 'way'] satisfies NonNullable<ParkingLot['osmType']>[]

const isPoint = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(isNumber)

/** A car park or a building the app can place and name: an OSM id and a `[lon, lat]` center. Neither has a fallback value. */
const isLocated = (v: unknown): v is Record<string, unknown> => isObject(v) && Number.isSafeInteger(v.id) && isPoint(v.center)

/** The `parkingLots` of a network that a file may hold: absent, null, or a list of car parks with an id and a center. */
const parkingLotsReadable = (lots: unknown) => lots === undefined || lots === null || (Array.isArray(lots) && lots.every(isLocated))

/**
 * Makes each car park a `ParkingLot`, in place. An unknown kind becomes `other`, an unreadable access is emptied and an
 * unreadable OSM type or `edited` mark is removed; an unreadable estimate mark is then that of an edit or of an import. Each capacity
 * becomes a whole number of 0 or more: a decimal one is rounded, any other unusable one becomes the 0 flagged as
 * estimated of a mapped point without capacity, no longer an edit. Versions 0.1.0 and 0.1.1 could save an infinite
 * capacity, written `null`, or a kind that is not a text. Drops a list that cannot be read, and each car park without a
 * readable id or center.
 */
export function repairParkingLots(network: object) {
  const holder = network as { parkingLots?: unknown }
  if (holder.parkingLots === undefined || holder.parkingLots === null) return
  if (!Array.isArray(holder.parkingLots)) {
    delete holder.parkingLots
    return
  }
  const lots = holder.parkingLots.filter(isLocated)
  for (const lot of lots) {
    if (!PARKING_LOT_KINDS.includes(lot.kind)) lot.kind = 'other'
    if (!isText(lot.access)) lot.access = ''
    if (!PARKING_LOT_OSM_TYPES.includes(lot.osmType)) delete lot.osmType
    if (!isFlag(lot.edited)) delete lot.edited
    if (!isFlag(lot.capacityEstimated)) lot.capacityEstimated = lot.edited !== true
    const { capacity } = lot
    if (isCount(capacity)) lot.capacity = Math.round(capacity)
    else {
      lot.capacity = 0
      lot.capacityEstimated = true
      delete lot.edited
    }
  }
  holder.parkingLots = lots
}

const isBuildingKind = (v: unknown): v is BuildingKind => typeof v === 'string' && Object.hasOwn(BUILDING_KIND_LABELS, v)

/**
 * Makes each entry a `Building`, in place. Drops each one without a readable id or center, then keeps the first of each
 * id: removing a building by its id would remove them all. An unknown kind becomes `other`, a `landuse` that is not a
 * text is removed, a ring that is not a list of points is emptied (the building counts but is not drawn) and a floor area
 * that is not a finite number of 0 or more becomes 0: versions 0.1.0 and 0.1.1 could save an infinite one, written
 * `null`.
 */
export function repairBuildings(network: object) {
  const holder = network as { buildings?: unknown }
  if (!Array.isArray(holder.buildings)) return
  const ids = new Set<unknown>()
  const buildings = holder.buildings.filter(isLocated).filter(({ id }) => !ids.has(id) && ids.add(id))
  for (const building of buildings) {
    if (!isBuildingKind(building.kind)) building.kind = 'other'
    if (building.landuse !== undefined && !isText(building.landuse)) delete building.landuse
    if (!(Array.isArray(building.ring) && building.ring.every(isPoint))) building.ring = []
    if (!isCount(building.floorM2)) building.floorM2 = 0
  }
  holder.buildings = buildings
}

/**
 * Drops, in place, each signal that is not an object with a numeric node. A cycle or a main street share outside the
 * ranges of the sliders goes back to its default, and such a left phase share is removed.
 */
export function repairSignals(network: object) {
  const holder = network as { signals?: unknown }
  if (!Array.isArray(holder.signals)) return
  const signals = holder.signals.filter((signal): signal is Record<string, unknown> => isObject(signal) && isNumber(signal.node))
  for (const signal of signals) {
    if (!isCycle(signal.cycleS)) signal.cycleS = DEFAULT_CYCLE_S
    if (!isMainGreen(signal.mainGreenShare)) signal.mainGreenShare = DEFAULT_MAIN_GREEN
    if (signal.leftPhaseShare !== undefined && !isLeftPhase(signal.leftPhaseShare)) delete signal.leftPhaseShare
  }
  holder.signals = signals
}

const isPosition = (v: unknown) => isPath([v])

/**
 * Gives each node without a readable position that of a street ending there, else the centre of the zone, else `[0, 0]`.
 * No node moves in the list: the streets and the changes refer to a node by its place.
 */
function repairNodes(nodes: unknown[], segments: unknown[], bbox: unknown) {
  const ends = new Map<unknown, unknown>()
  for (const sg of segments) {
    if (!hasEnds(sg, nodes.length) || !Array.isArray(sg.coords) || sg.coords.length < 2) continue
    if (isPosition(sg.coords[0])) ends.set(sg.from, sg.coords[0])
    if (isPosition(sg.coords.at(-1))) ends.set(sg.to, sg.coords.at(-1))
  }
  const [west, south, east, north] = Array.isArray(bbox) && bbox.every(isDegrees) ? (bbox as number[]) : []
  const centre = north === undefined ? [0, 0] : [(west + east) / 2, (south + north) / 2]
  return nodes.map((node, i) => {
    if (isObject(node) && isDegrees(node.lon) && isDegrees(node.lat)) return node
    const [lon, lat] = (ends.get(i) ?? centre) as number[]
    return { ...(isObject(node) ? node : { gateway: false }), lon, lat }
  })
}

const isLonLat = (v: unknown) => Array.isArray(v) && v.length === 2 && isNumber(v[0]) && Math.abs(v[0]) <= 180 && isNumber(v[1]) && Math.abs(v[1]) <= 90

/**
 * Makes each entry a `Crossing`, in place. Drops a list that is not one, and each entry without a `[lon, lat]` point in
 * degrees. A kind that is not a text is removed, an unreadable signalised mark becomes false, and a segment that is not an
 * index becomes -1. The `node` that earlier versions wrote is removed. The layer is only drawn: nothing here is worth refusing a file.
 */
export function repairCrossings(network: object) {
  const holder = network as { crossings?: unknown }
  if (holder.crossings === undefined) return
  if (!Array.isArray(holder.crossings)) {
    delete holder.crossings
    return
  }
  const crossings = holder.crossings.filter((c): c is Record<string, unknown> => isObject(c) && isLonLat(c.at))
  for (const crossing of crossings) {
    if (crossing.kind !== undefined && !isText(crossing.kind)) delete crossing.kind
    if (!isFlag(crossing.signalised)) crossing.signalised = false
    delete crossing.node
    if (!isIndex(crossing.segId)) crossing.segId = -1
  }
  holder.crossings = crossings
}

/** A place in a list of `length` entries. */
const isPlace = (v: unknown, length: number) => isIndex(v) && (v as number) < length

const hasEnds = (sg: unknown, nodes: number): sg is Record<string, unknown> => isObject(sg) && isPlace(sg.from, nodes) && isPlace(sg.to, nodes)

/** The shape of a street: the changes cut and bend it from its own points, so it needs 2 of them. */
const isShape = (v: unknown) => isPath(v) && (v as unknown[]).length >= 2

/** A street the calculation and the changes can read: both ends are nodes of the network, and it has a shape. */
const isPlacedStreet = (sg: unknown, nodes: number) => hasEnds(sg, nodes) && isShape(sg.coords)

/**
 * Drops, in place, each signal, stop sign, turn ban and right-on-red rule that names a node or a street the network does
 * not have: past its end, such a place would name one that a change creates. A stop sign only loses the approaches that
 * are not streets of the network.
 */
function repairReferences(network: object) {
  const holder = network as Partial<Record<'nodes' | 'segments' | 'signals' | 'stops' | 'turnBans' | 'rightOnRed', unknown>>
  const { nodes, segments } = holder
  if (!Array.isArray(nodes) || !Array.isArray(segments)) return
  const atNode = (v: unknown): v is Record<string, unknown> => isObject(v) && isPlace(v.node, nodes.length)
  const isStreet = (v: unknown) => isPlace(v, segments.length)
  for (const key of ['signals', 'stops', 'turnBans', 'rightOnRed'] as const) {
    const list = holder[key]
    if (list === undefined) continue
    if (Array.isArray(list)) holder[key] = list.filter(atNode)
    else if (key === 'rightOnRed') delete holder.rightOnRed
    else holder[key] = []
  }
  if (holder.turnBans) holder.turnBans = (holder.turnBans as Record<string, unknown>[]).filter((ban) => isStreet(ban.fromSeg) && isStreet(ban.toSeg))
  if (!holder.stops) return
  const stops = (holder.stops as Record<string, unknown>[]).filter((stop) => Array.isArray(stop.segIds))
  for (const stop of stops) {
    stop.segIds = (stop.segIds as unknown[]).filter(isStreet)
    if (Array.isArray(stop.yieldSegIds)) stop.yieldSegIds = stop.yieldSegIds.filter(isStreet)
    else delete stop.yieldSegIds
  }
  holder.stops = stops
}

/**
 * The network of a sector or a group saved in the browser, repaired in place where a file is refused. No node and no
 * street moves in its list, since the changes and the rest of the network refer to them by their place. Nodes are
 * repaired first, as in a file, since the shapes below start from them. A street without both ends becomes a street
 * of no lane from the first node to itself, which carries no traffic, and one without a shape runs straight between its
 * ends. Without a single node, there is no street to keep. The references are then those a file keeps. Runs before
 * `repairSavedSpeeds`, which gives a replaced street its id, class and speed.
 */
export function repairSavedNetwork(network: object) {
  const holder = network as { nodes?: unknown; segments?: unknown; bbox?: unknown }
  const { segments } = holder
  if (!Array.isArray(holder.nodes) || !Array.isArray(segments)) return
  const nodes = repairNodes(holder.nodes, segments, holder.bbox)
  holder.nodes = nodes
  const pointAt = (i: number) => {
    const { lon, lat } = nodes[i] as Record<string, unknown>
    return [lon, lat]
  }
  holder.segments = nodes.length
    ? segments.map((sg: unknown) => {
        if (!hasEnds(sg, nodes.length)) return { from: 0, to: 0, coords: [pointAt(0), pointAt(0)], wayId: -1, name: '', ramp: false, lanesForward: 0, lanesBackward: 0, bike: 'none', bikeContraflow: false }
        if (!isShape(sg.coords)) sg.coords = [pointAt(sg.from as number), pointAt(sg.to as number)]
        return sg
      })
    : []
  repairReferences(network)
}

/** The parameters saved in the browser, each unknown kind of the landuse table back to the default of its row, or `other` for an added row. */
export function repairSavedLanduse(params: DemandParams): DemandParams {
  if (!isObject(params) || !isObject(params.landuseKinds)) return params
  const defaults = DEFAULT_DEMAND.landuseKinds
  const landuseKinds = Object.fromEntries(
    Object.entries(params.landuseKinds).map(([name, kind]): [string, BuildingKind] => [name, isBuildingKind(kind) ? kind : Object.hasOwn(defaults, name) ? defaults[name] : 'other']),
  )
  return { ...params, landuseKinds }
}

/** Returns what is wrong with a sector or a group, or null. `label` names it in the file. Repairs the import date, the node positions, street ids, classes, speeds, cycling facilities, lane counts, references to nodes and streets, signals and pedestrian crossings, drops an unreadable or repeated bus line, repairs the number and name of the others, drops an unreadable line timetable, GTFS import or its unreadable waiting routes, origin or agencies, a removal of the timetables other than `true`, repairs the fields of its car parks and buildings, reads a negative count as not counted, keeps one count site per id and rebuilds its Origin-Destination matrix field by field. */
function sectorProblem(sector: unknown, label: string): string | null {
  if (!isObject(sector)) return `${label} : illisible`
  if (typeof sector.id !== 'string' || typeof sector.name !== 'string') return `${label} : identifiant ou nom manquant`
  const tile = sector.tile
  if (!isObject(tile) || !isNumber(tile.x) || !isNumber(tile.y)) return `${label} : tuile illisible`
  if (!Array.isArray(sector.edits)) return `${label} : modifications illisibles`
  if (sector.edits.some(hasBadSpeed)) return `${label} : vitesse d’une modification hors de ${MIN_MAXSPEED_KMH} à ${MAX_MAXSPEED_KMH} km/h`
  if (sector.edits.some(hasBadClass)) return `${label} : classe de rue d’une modification inconnue`
  if (sector.edits.some(hasBadBike)) return `${label} : aménagement cyclable d’une modification inconnu`
  const widest = widestStreet(sector.network)
  if (!sector.edits.every((edit) => editReadable(edit, widest))) return `${label} : modification illisible`
  if (!Array.isArray(sector.sites) || !sector.sites.every(siteReadable)) return `${label} : sites de comptage illisibles`
  dropNegativeCounts(sector.sites)
  sector.sites = unionById(sector.sites as CountSite[])
  const network = sector.network
  if (!isObject(network)) return `${label} : réseau illisible`
  const list = NETWORK_LISTS.find((key) => !Array.isArray(network[key]))
  if (list) return `${label} : réseau illisible (${list})`
  // A point in the old `[lon, lat]` form without both would get coordinates that change once written. An array or an
  // object as a coordinate would end one level deeper once upgraded, and so could pass `MAX_DEPTH`.
  if ((network.activityPoints as unknown[]).some((p) => Array.isArray(p) && (p.length < 2 || isContainer(p[0]) || isContainer(p[1])))) return `${label} : points d’activité illisibles`
  network.nodes = repairNodes(network.nodes as unknown[], network.segments as unknown[], network.bbox)
  const nodes = (network.nodes as unknown[]).length
  if (!(network.segments as unknown[]).every((sg) => isPlacedStreet(sg, nodes))) return `${label} : réseau illisible (segments)`
  repairSegments(network.segments)
  repairImportDate(network)
  repairTransitLines(network)
  repairGtfs(network)
  // Only `true` keeps the preload away: any other value is read as no removal.
  if (sector.gtfsRemoved !== true) delete sector.gtfsRemoved
  if (!parkingLotsReadable(network.parkingLots)) return `${label} : réseau illisible (parkingLots)`
  repairParkingLots(network)
  const buildings = network.buildings as unknown[]
  // A repeated id is refused before the repair, which would drop its building without a word.
  if (!(buildings.every(isLocated) && new Set(buildings.map((b) => b.id)).size === buildings.length)) return `${label} : réseau illisible (buildings)`
  repairBuildings(network)
  repairReferences(network)
  repairSignals(network)
  repairCrossings(network)
  if (!Array.isArray(network.bbox) || network.bbox.length !== 4 || !network.bbox.every(isNumber)) return `${label} : zone du réseau illisible`
  if (network.edgeSections !== undefined && !edgeSectionsReadable(network.edgeSections)) return `${label} : débits du MTMD illisibles`
  if (sector.od === undefined || sector.od === null) {
    delete sector.od
    return null
  }
  try {
    sector.od = readSavedOd(sector.od)
  } catch (error) {
    return `${label} : matrice Origine-Destination illisible (${messageOf(error).replace(/\.$/, '')})`
  }
  return null
}

/** Largest gap, in degrees, between a saved cell of a group and the cell its member covers. */
const CELL_ROUNDING = 1e-9

/**
 * Returns what is wrong with a group, or null. `n` is its 1-based position in the file. A file may come from anyone, so
 * the cells of its network are recomputed from its members, never taken as written.
 */
function groupProblem(group: unknown, n: number, sectors: ReadonlyMap<string, Sector>): string | null {
  const label = `Groupe ${n}`
  const problem = sectorProblem(group, label)
  if (problem) return problem
  const g = group as Record<string, unknown> & { network: Record<string, unknown> }
  const members = g.members
  if (!Array.isArray(members) || !members.every((m) => typeof m === 'string')) return `${label} : secteurs membres illisibles`
  if (members.length < 2 || members.length > MAX_GROUP_TILES || new Set(members).size !== members.length) return `${label} : il faut de 2 à ${MAX_GROUP_TILES} secteurs membres, chacun une fois`
  const missing = members.find((m) => !sectors.has(m))
  if (missing !== undefined) return `${label} : secteur membre absent du projet (${missing})`
  if (g.id !== groupId(members)) return `${label} : identifiant différent de ses secteurs membres`
  const tiles = members.map((m) => sectors.get(m)!.tile)
  if (!contiguous(tiles)) return `${label} : cases qui ne se touchent pas par un bord`
  const cells = tiles.map((t): Bbox => tileBbox(t)).sort((a, b) => a[1] - b[1] || a[0] - b[0])
  const saved = g.network.cells
  const readable = Array.isArray(saved) && saved.length === cells.length && saved.every((c) => Array.isArray(c) && c.length === 4 && c.every(isNumber))
  const sorted = readable ? (saved as Bbox[]).toSorted((a, b) => a[1] - b[1] || a[0] - b[0]) : []
  if (!readable || !sorted.every((c, i) => c.every((v, k) => Math.abs(v - cells[i][k]) <= CELL_ROUNDING))) return `${label} : cases du réseau différentes de ses secteurs membres`
  if (!Array.isArray(g.notices) || g.notices.length > MAX_NOTICES || !g.notices.every((t) => typeof t === 'string' && t.length <= MAX_NOTICE_LENGTH)) return `${label} : avis illisibles`
  g.network.cells = cells
  g.members = [...members].sort()
  return null
}

/** Groups of a file in version 2. Throws a message that names the faulty group. */
function readGroups(groups: unknown, sectors: Sector[]): SectorGroup[] {
  if (!Array.isArray(groups)) throw new Error('Groupes de secteurs illisibles.')
  const byId = new Map(sectors.map((s) => [s.id, s]))
  const ids = new Set<string>(byId.keys())
  for (const [i, group] of groups.entries()) {
    const problem = groupProblem(group, i + 1, byId)
    if (problem) throw new Error(`${problem}.`)
    if (ids.has(group.id)) throw new Error(`Groupe ${i + 1} : identifiant en double.`)
    ids.add(group.id)
  }
  return groups
}

/** The saved active id when it names a sector, or a group while groups are enabled (else its first member); the first sector otherwise. */
export function activeIdOf(activeId: unknown, sectors: Sector[], groups: SectorGroup[]): string {
  if (typeof activeId === 'string') {
    if (sectors.some((s) => s.id === activeId)) return activeId
    const group = groups.find((g) => g.id === activeId)
    if (group) return groupsEnabled() ? activeId : group.members[0]
  }
  return sectors[0].id
}

/** Projects saved before the places were typed keep their points as `[lon, lat]`: they become points of kind `other`. */
export function upgradeActivityPoints(points: unknown[]): ActivityPoint[] {
  return points.map((p) => (Array.isArray(p) ? { at: [p[0], p[1]], kind: 'other' } : p) as ActivityPoint)
}

/** `saved` with every key it lacks taken from `defaults`, at any depth. Arrays and values already there are kept as they are. */
function fillDefaults(defaults: Record<string, unknown>, saved: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...defaults, ...saved }
  for (const [key, fallback] of Object.entries(defaults)) {
    if (isObject(fallback) && isObject(saved[key])) merged[key] = fillDefaults(fallback, saved[key])
  }
  return merged
}

/** A project saved before an assumption existed has no value for it: the defaults fill the gaps, in every table too. */
export function withDefaultParams(params: unknown): DemandParams {
  if (!isObject(params)) return params as DemandParams
  const merged = fillDefaults(DEFAULT_DEMAND as unknown as Record<string, unknown>, params)
  // The user adds and removes landuse rows: a row removed on purpose must not come back from the defaults.
  if (isObject(params.landuseKinds)) merged.landuseKinds = params.landuseKinds
  return merged as unknown as DemandParams
}

/** Reads a `.trafficity` file. Throws a message fit for the user when the file is not a usable project. */
export function parseProject(text: string): Project {
  let data: Partial<ProjectFile>
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(NOT_A_PROJECT)
  }
  const unusable = unusableContent(data)
  if (unusable) throw new Error(unusable)
  if (data?.format !== 'trafficity' || !Number.isInteger(data.version) || (data.version as number) < 1 || !isObject(data.project)) throw new Error(NOT_A_PROJECT)
  if ((data.version as number) > PROJECT_FILE_VERSION) throw new Error('Ce projet vient d’une version plus récente de Trafficity.')
  const { sectors, activeId, calibrate } = data.project
  if (!Array.isArray(sectors) || !sectors.length) throw new Error('Ce projet ne contient aucun secteur.')
  for (const [i, sector] of sectors.entries()) {
    const problem = sectorProblem(sector, `Secteur ${i + 1}`)
    if (problem) throw new Error(`${problem}.`)
  }
  const ids = new Set<string>()
  for (const [i, sector] of sectors.entries()) {
    if (ids.has(sector.id)) throw new Error(`Secteur ${i + 1} : identifiant en double.`)
    ids.add(sector.id)
  }
  // Version 1 had no groups. A group is kept even while groups are disabled, so saving the project writes it back.
  const groups = data.version === 1 || data.project.groups === undefined ? [] : readGroups(data.project.groups, sectors)
  const withDefaults = withDefaultParams(data.project.params)
  for (const sector of [...sectors, ...groups]) sector.network.activityPoints = upgradeActivityPoints(sector.network.activityPoints)
  // The user adds, renames and removes landuse rows: the table needs no row of the defaults, only known kinds.
  let badParam = paramMismatch(withDefaults, { ...DEFAULT_DEMAND, landuseKinds: {} }, '')
  if (badParam === null) {
    const row = Object.entries(withDefaults.landuseKinds).find(([, kind]) => !isBuildingKind(kind))
    if (row) badParam = `landuseKinds.${row[0]}`
  }
  if (badParam !== null) throw new Error(`Paramètres du projet illisibles${badParam ? ` (${badParam})` : ''}.`)
  const slow = Object.entries(withDefaults.calmingSpeedKmh).find(([, speed]) => !isCalmingSpeed(speed))
  if (slow) throw new Error(`Paramètres du projet : vitesse de rue apaisée sous ${MIN_MAXSPEED_KMH} km/h (calmingSpeedKmh.${slow[0]}).`)
  const outside = BOUNDED.find(([path, limits]) => !inLimits(valueAt(withDefaults, path), limits))
  if (outside) {
    const [path, { min, max }] = outside
    throw new Error(`Paramètres du projet : valeur hors bornes (${path} : ${Number.isFinite(max) ? `de ${min} à ${max}` : `au moins ${min}`}).`)
  }
  return { sectors, groups, activeId: activeIdOf(activeId, sectors, groups), params: withDefaults, calibrate: Boolean(calibrate) }
}
