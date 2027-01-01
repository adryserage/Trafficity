import { get, set as idbSet } from 'idb-keyval'
import { MONTREAL_COUNTS_URL, keepRingSites, mtmdUrl, parseGenericCounts, parseMontrealCounts, parseMtmdEdgeSections, parseMtmdSections, replaceSourceSites } from '../engine/counts'
import { communitySitesIn } from '../engine/communityCounts'
import { applyGtfs, applyGtfsFeeds, withoutGtfs } from '../engine/gtfs'
import type { GtfsCell } from '../engine/gtfsCell'
import { applyEdits } from '../engine/graph'
import { inBox, polylineLengthM } from '../engine/geo'
import { messageOf } from '../engine/messageOf'
import { queryHash } from '../engine/queryHash'
import { planSignalEdits } from '../engine/signalPlans'
import { calibrateModeConstants, simulatedShares, surveyFor, surveyTarget } from '../engine/modalSplit'
import { clipOdMatrix, OD_MAX_TEXT_BYTES, OD_TOO_LARGE, parseOdFile } from '../engine/od'
import { boxAround, studyCells } from '../engine/studyArea'
import { addContext, buildGroupNetwork, buildNetwork, EXPECTED_BYTES, holdBackground, mergeResponses, waitMessage, type OverpassResponse } from '../engine/osm'
import { MONTREAL_SIGNALS_URL, parseMontrealSignals, touchesMontreal } from '../engine/montrealSignals'
import type { CountSite, EdgeSection, LngLat, Network } from '../engine/types'
import { simulationClient } from '../sim/client'
import { communitySites } from './communityData'
import { DEMO_LIMIT_MESSAGE, DEMO_MAX_SECTORS, isDemo } from './demo'
import { activeIdOf, dropNegativeCounts, repairBuildings, repairCrossings, repairImportDate, repairParkingLots, repairSignals, repairSavedCalming, repairSavedLanduse, repairSavedLimits, repairSavedNetwork, repairSavedSpeeds, repairGtfs, upgradeActivityPoints, withDefaultParams, repairTransitLines } from './projectFile'
import { confirmReplace, confirmReset, openProjectFile, saveProjectFile, saveUnreadableFile } from './files'
import { capNotices, carryParking, checkSelection, fitNotice, groupId, groupsEnabled, groupTiles, isGroup, MAX_NOTICE_LENGTH, remapEdits, unionById } from './group'
import { gtfsSource, mergeCells } from './gtfsPreload'
import { cachedOverpass } from './overpassCache'
import { activeSector, EMPTY_RUN, NO_DRAWING, useStore, type Job, type Project, type Sector, type SectorGroup, type SectorRun } from './store'
import { inQuebec, neighborTiles, ringBbox, tileBbox, tileKey, type Tile } from './tiles'

const PROJECT_KEY = 'trafficity:project:v2'
/** Copy of the last saved project that could not be read. Only another one replaces it. */
const UNREADABLE_KEY = 'trafficity:project:unreadable'
const store = useStore.getState

function busy(label: string, share: number | null = null) {
  store().set({ job: { kind: 'busy', label, share } })
}

/**
 * Whether a job is running. One runs at a time: every action that starts one, or that writes `job` on its own, is refused
 * without any effect while this is true. Checked before the first `await`, and again after one that precedes such a write.
 */
const working = () => store().job.kind === 'busy'

/** Notices written while a job ran. They are shown when it ends, so the busy job stays in place until then. */
let held: string[] = []

/** The job that ends a job: the held notices if there are any, else idle. */
function finished(): Job {
  const message = held.join(' ')
  held = []
  return message ? { kind: 'failed', message } : { kind: 'idle' }
}

/** Ends the job in progress, or an action that starts none, with its error. */
function fail(error: unknown) {
  const message = [messageOf(error), ...held].join(' ')
  held = []
  store().set({ job: { kind: 'failed', message } })
}

/** A message from an action other than the job in progress. A busy job keeps its place and the message waits for its end. Returns what to write in the store. */
function aside(error: unknown): { job?: Job } {
  const message = messageOf(error)
  if (!working()) return { job: { kind: 'failed', message } }
  held.push(message)
  return {}
}

/** Names a sector after its two longest streets. */
function sectorName(network: Network): string {
  const length = new Map<string, number>()
  for (const sg of network.segments) {
    if (!sg.name || sg.roadClass === 'cycleway') continue
    length.set(sg.name, (length.get(sg.name) ?? 0) + polylineLengthM(sg.coords))
  }
  const names = [...length.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n)
  return names.length >= 2 ? `${names[0]} et ${names[1]}` : (names[0] ?? 'Secteur sans nom')
}

const share = (bytes: number, expected: number) => Math.min(0.97, bytes / expected)

/** While the OSM servers are busy, shows the wait in place of `label`; puts `label` back with `progress()` when the new attempt starts. */
const waitOr = (label: string, progress: () => number) => (seconds: number | null) =>
  seconds === null ? busy(label, progress()) : busy(waitMessage(seconds), null)

/**
 * Imports a sector in two steps. Streets, signals, stop signs and turn restrictions come first, so the map
 * and a first simulation appear quickly; buildings, shops and bus routes follow in the background and refine it,
 * then the timetables of the cell when the preload is on.
 */
export async function importTile(tile: Tile) {
  const id = tileKey(tile)
  if (store().sectors.some((s) => s.id === id)) {
    store().set({ activeId: id, pickedTile: null, selection: null })
    return
  }
  if (working()) return
  if (isDemo() && store().sectors.length >= DEMO_MAX_SECTORS) {
    fail(new Error(DEMO_LIMIT_MESSAGE))
    return
  }
  if (!inQuebec(tile)) {
    fail(new Error('La version 1 couvre le Québec. Choisissez une case dans la province.'))
    return
  }
  const label = 'Étape 1 sur 2 : rues, feux et panneaux d’arrêt'
  busy(label, 0)
  // Neighbouring cells already waiting go after both steps of this import.
  const release = holdBackground()
  let contextStarted = false
  try {
    const bbox = tileBbox(tile)
    const city = loadCitySignals(bbox)
    const edge = loadEdgeSections(bbox)
    const response = await cachedOverpass(id, 'streets', bbox, (b) => busy(label, share(b, EXPECTED_BYTES.streets)), { onWait: waitOr(label, () => 0) })
    const { points, warning } = await city
    const { sections, warning: edgeWarning } = await edge
    const network: Network = { ...buildNetwork(response, bbox, points), ...(sections ? { edgeSections: sections } : {}) }
    if (network.segments.length === 0) throw new Error('Aucune rue dans cette case. Choisissez une case bâtie.')
    const sector: Sector = { id, name: sectorName(network), tile, network, edits: [], sites: [] }
    store().set({ sectors: [...store().sectors, sector], activeId: id, pickedTile: null, selection: null, job: finished() })
    const warnings = [warning, edgeWarning].filter(Boolean)
    if (warnings.length) setRun(id, { warning: warnings.join(' ') })
    contextStarted = true
    void loadContext(id)
      .finally(release)
      .then(() => preloadGtfs(id))
      .then(() => loadNeighbors(id))
  } catch (error) {
    fail(error)
  } finally {
    if (!contextStarted) release()
  }
}

/** Longest wait for the city's and the MTMD services, at import and when loading counts, before giving up on them. */
export const SERVICE_TIMEOUT_MS = 15_000

/**
 * Runs `task` with a signal that aborts after `timeoutMs`, and rejects at that moment even if the task ignores the signal.
 * The signal reaches `fetch`, which also applies it to reading the body.
 */
async function withinDeadline<T>(timeoutMs: number, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error(`pas de réponse en ${timeoutMs / 1000} s.`))
    }, timeoutMs)
  })
  try {
    return await Promise.race([task(controller.signal), deadline])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Asks `url` of the city's or the MTMD service, named by `service`, and reads the body with `read`. The browser's own texts for a
 * network or format error are in English and name no service: each failure gets its message here.
 */
function askService<T>(service: string, url: string, timeoutMs: number, read: (response: Response) => Promise<T>): Promise<T> {
  return withinDeadline(timeoutMs, async (signal) => {
    const response = await fetch(url, { signal }).catch(() => {
      throw new Error(`${service} est injoignable. Vérifiez votre connexion.`)
    })
    if (!response.ok) throw new Error(`${service} a répondu ${response.status}. Réessayez plus tard.`)
    return read(response).catch(() => {
      throw new Error(`${service} a envoyé une réponse illisible. Réessayez plus tard.`)
    })
  })
}

const CITY = 'Le service Données Montréal'
const MINISTRY = 'Le service du Ministère'

/** Signals of the city's open list inside a sector. A failure never blocks the import: the sector keeps its OSM signals and says so. */
export async function loadCitySignals(
  bbox: [number, number, number, number],
  timeoutMs: number = SERVICE_TIMEOUT_MS,
): Promise<{ points: LngLat[]; warning: string | null }> {
  if (!touchesMontreal(bbox)) return { points: [], warning: null }
  try {
    return { points: parseMontrealSignals(await askService(CITY, MONTREAL_SIGNALS_URL, timeoutMs, (r) => r.json()), bbox), warning: null }
  } catch (error) {
    return { points: [], warning: `Feux de la Ville de Montréal non chargés, le secteur garde ceux d’OpenStreetMap : ${messageOf(error)}` }
  }
}

/** DJMA of the MTMD sections across a sector, for the volume entering at its edges. A failure never blocks the import: the gateways keep the volume of their class and the sector says so. */
export async function loadEdgeSections(
  bbox: [number, number, number, number],
  timeoutMs: number = SERVICE_TIMEOUT_MS,
): Promise<{ sections: EdgeSection[] | null; warning: string | null }> {
  try {
    return { sections: parseMtmdEdgeSections(await askService(MINISTRY, mtmdUrl(bbox), timeoutMs, (r) => r.json())), warning: null }
  } catch (error) {
    return { sections: null, warning: `Débits du MTMD non chargés, les entrées du secteur gardent le volume de leur classe : ${messageOf(error)}` }
  }
}

const contextLoads = new Set<string>()

/** Second step of an import, without blocking the user: the sector refines itself when the buildings arrive. */
export async function loadContext(id: string) {
  if (contextLoads.has(id)) return
  contextLoads.add(id)
  try {
    const first = store().sectors.find((s) => s.id === id)
    if (!first || first.network.contextLoaded) return
    setRun(id, { context: 0 })
    const response = await cachedOverpass(id, 'context', first.network.bbox, (b) => setRun(id, { context: share(b, EXPECTED_BYTES.context) }), {
      onWait: (seconds) => setRun(id, seconds === null ? { context: 0, contextWait: null } : { contextWait: waitMessage(seconds) }),
    })
    const sector = store().sectors.find((s) => s.id === id)
    if (!sector) return
    // A project opened during the download can hold this cell with its context: nothing to write over it.
    if (!sector.network.contextLoaded) store().updateSector(id, { network: addContext(sector.network, response), contextFailed: false })
    setRun(id, { context: null, contextWait: null })
  } catch (error) {
    const loaded = store().sectors.find((s) => s.id === id)?.network.contextLoaded
    if (!loaded) store().updateSector(id, { contextFailed: true })
    setRun(id, { context: null, contextWait: null, ...(!loaded && { error: `Immeubles et lignes d’autobus non chargés : ${messageOf(error)}` }) })
  } finally {
    contextLoads.delete(id)
  }
}

const neighborLoads = new Set<string>()

/**
 * Downloads the streets (no buildings) of the up to 8 cells around a sector, one after the other and after its own context,
 * so the interface stays free. In the OSM queue, they wait behind the imports requested meanwhile (both steps, or a group).
 * A cell already imported as a sector is not fetched again, and the OSM cache serves the rest.
 * The ring is context only: it never enters the simulation.
 */
async function loadNeighbors(id: string) {
  if (!store().neighborRing || neighborLoads.has(id)) return
  const sector = store().sectors.find((s) => s.id === id)
  if (!sector) return
  const wanted = neighborTiles(sector.tile).filter((t) => !store().sectors.some((s) => s.id === tileKey(t)))
  neighborLoads.add(id)
  let failed = 0
  try {
    setRun(id, { neighbors: { done: 0, total: wanted.length } })
    for (const [i, t] of wanted.entries()) {
      if (!store().sectors.some((s) => s.id === id) || !store().neighborRing) break
      try {
        await cachedOverpass(tileKey(t), 'streets', tileBbox(t), undefined, { background: true })
      } catch {
        failed++
      }
      if (!store().sectors.some((s) => s.id === id)) break
      setRun(id, { neighbors: { done: i + 1, total: wanted.length } })
    }
    if (failed > 0 && store().sectors.some((s) => s.id === id)) {
      addWarning(id, `${failed} case${failed > 1 ? 's' : ''} voisine${failed > 1 ? 's' : ''} non chargée${failed > 1 ? 's' : ''} : le secteur n’en dépend pas.`)
    }
  } finally {
    neighborLoads.delete(id)
    if (store().runs[id]) setRun(id, { neighbors: null })
  }
}

const gtfsLoads = new Set<string>()

/** Whether a sector or a group takes preloaded timetables: none removed by hand, none from a zip, and for a group none removed from a member. */
function takesPreload(unit: Sector): boolean {
  if (unit.gtfsRemoved || (unit.network.gtfs && unit.network.gtfs.origin !== 'preload')) return false
  return !isGroup(unit) || unit.members.every((m) => !store().sectors.find((s) => s.id === m)?.gtfsRemoved)
}

/**
 * Puts the timetables of the cells of a sector or a group on its bus lines, asked of `gtfsSource()` once the bus lines of
 * OpenStreetMap are there. One request per cell, one try each within `SERVICE_TIMEOUT_MS`, outside the OSM queue. Any
 * failure leaves the lines at the default frequency with a notice: the import itself never fails. Nothing is asked with
 * the preload off, without a source, or for a unit that does not take it. Never rejects.
 */
export async function preloadGtfs(id: string): Promise<void> {
  const source = gtfsSource()
  const unit = unitById(id)
  if (!source || !unit || gtfsLoads.has(id) || !takesPreload(unit)) return
  if (!unit.network.contextLoaded) {
    addWarning(id, 'Horaires d’autobus non préchargés : les lignes d’autobus d’OpenStreetMap n’ont pas été chargées.')
    return
  }
  const opening = openings
  gtfsLoads.add(id)
  try {
    const cells: GtfsCell[] = []
    for (const tile of groupTiles(unit)) cells.push(await withinDeadline(SERVICE_TIMEOUT_MS, (signal) => source.cell(tile, signal)))
    const agencies = mergeCells(cells)
    // Read again: meanwhile the unit can have been removed, got a zip or lost its timetables, and another project opened.
    // A sector removed and imported again has no context yet: its own request follows the context.
    const current = unitById(id)
    if (opening !== openings || !current || !current.network.contextLoaded || !takesPreload(current) || agencies.length === 0) return
    const formedInPassing = untouched.has(current)
    store().updateSector(id, { network: applyGtfsFeeds(current.network, agencies) })
    const updated = unitById(id)
    // Its timetables alone do not make a group worked on; a write made while they were asked for does.
    if (formedInPassing && updated) untouched.add(updated)
  } catch (error) {
    if (opening === openings) addWarning(id, `Horaires d’autobus non préchargés (${source.label}), les lignes gardent la fréquence par défaut : ${messageOf(error)}`)
  } finally {
    gtfsLoads.delete(id)
  }
}

/** Takes the timetables off a sector or a group for good: its lines go back to the default frequency, those created from stops go, and no preload brings them back. */
export function removeGtfs(id: string) {
  const unit = unitById(id)
  if (unit) store().updateSector(id, { network: withoutGtfs(unit.network), gtfsRemoved: true })
}

/** Box that counts are read from: the study cells, plus their neighbours when the ring is on. */
const countsBbox = (sector: Sector) => (store().neighborRing ? boxAround(groupTiles(sector).map(ringBbox)) : sector.network.bbox)

/** The sector or the group `id`. */
const unitById = (id: string): Sector | undefined => store().sectors.find((s) => s.id === id) ?? store().groups.find((g) => g.id === id)

/** Removes a sector, and the groups it belongs to with a notice. */
export function removeSector(id: string) {
  const s = store()
  const removed = s.sectors.find((sc) => sc.id === id)
  const sectors = s.sectors.filter((sc) => sc.id !== id)
  const dropped = s.groups.filter((g) => g.members.includes(id))
  const runs = { ...s.runs }
  for (const gone of [id, ...dropped.map((g) => g.id)]) delete runs[gone]
  const activeGroup = dropped.find((g) => g.id === s.activeId)
  const activeId = s.activeId === id || activeGroup ? ((activeGroup?.members.find((m) => m !== id) ?? sectors[0]?.id) ?? null) : s.activeId
  const notice = dropped.length === 1 ? `Groupe « ${dropped[0].name} » retiré avec son secteur « ${removed?.name} ».` : `${dropped.length} groupes retirés avec leur secteur « ${removed?.name} ».`
  s.set({ sectors, groups: s.groups.filter((g) => !dropped.includes(g)), runs, activeId, selection: null, groupSelection: [], ...(dropped.length > 0 ? aside(notice) : {}) })
}

/** Removes a group; its sectors stay. The first of them becomes active when the group was. */
export function removeGroup(id: string) {
  const s = store()
  const group = s.groups.find((g) => g.id === id)
  if (!group) return
  const runs = { ...s.runs }
  delete runs[id]
  const activeId = s.activeId === id ? (group.members.find((m) => s.sectors.some((sc) => sc.id === m)) ?? s.sectors[0]?.id ?? null) : s.activeId
  s.set({ groups: s.groups.filter((g) => g.id !== id), runs, activeId, selection: null, groupSelection: [] })
}

/**
 * Groups formed since the app opened and not written to since, except by their preloaded timetables. Every write replaces
 * the object of a group, and a group read from a file or from the browser's save is a new object: neither is in here. Never saved.
 */
const untouched = new WeakSet<Sector>()

/** Removes the group a Ctrl + click moves away from for another group, unless it was read or worked on. */
function dropUntouchedGroup(id: string | null) {
  const group = store().groups.find((g) => g.id === id)
  if (group && untouched.has(group)) removeGroup(group.id)
}

/**
 * Builds the group of `members` (ids sorted, already checked): streets and buildings of each cell from the OSM cache, one
 * request after the other, the city's signals again, then the counts, MTMD sections, parking corrections and edits of its sectors. A failure
 * leaves the project as it was and returns the message.
 */
async function formGroup(members: string[]): Promise<string | null> {
  const left = store().activeId
  const label = 'Formation du groupe : rues, immeubles et lignes d’autobus des cases'
  busy(label, 0)
  const release = holdBackground()
  try {
    const sectors = members.map((m) => store().sectors.find((s) => s.id === m)!)
    const cells = sectors.map((s) => tileBbox(s.tile))
    const city = loadCitySignals(boxAround(cells))
    const fetchAll = async (kind: 'streets' | 'context', done: number) => {
      const responses: OverpassResponse[] = []
      for (const [i, sector] of sectors.entries()) {
        responses.push(await cachedOverpass(sector.id, kind, cells[i], undefined, { onWait: waitOr(label, () => (done + i) / (2 * sectors.length)) }))
        busy(label, (done + i + 1) / (2 * sectors.length))
      }
      return responses
    }
    const streets = await fetchAll('streets', 0)
    const contexts = await fetchAll('context', sectors.length)
    const { points, warning } = await city
    const sections = sectors.flatMap((s) => s.network.edgeSections ?? [])
    const { network, unmapped: parkingNotices } = carryParking(sectors, {
      ...addContext(buildGroupNetwork(streets, cells, points), mergeResponses(contexts)),
      ...(sectors.some((s) => s.network.edgeSections) ? { edgeSections: unionById(sections) } : {}),
    })
    const { edits, unmapped } = remapEdits(sectors, network)
    const notices = [...unmapped, ...parkingNotices]
    // Preloaded timetables follow when the group gets its own; those of a zip never do.
    const preloads = gtfsSource() !== null && !sectors.some((s) => s.gtfsRemoved)
    for (const sector of sectors) {
      if (sector.od) notices.push(fitNotice((cut) => `Secteur ${cut(sector.name)} : sa matrice Origine-Destination ne suit pas dans le groupe, importez-la pour le groupe.`))
      const gtfs = sector.network.gtfs
      if (gtfs && !(preloads && gtfs.origin === 'preload')) notices.push(fitNotice((cut) => `Secteur ${cut(sector.name)} : ses horaires GTFS ne suivent pas dans le groupe, importez-les pour le groupe.`))
    }
    if (warning) notices.push(warning)
    if (!members.every((m) => store().sectors.some((s) => s.id === m))) throw new Error('Un secteur du groupe a été retiré pendant sa formation : le groupe n’est pas formé.')
    const id = groupId(members)
    const group: SectorGroup = {
      id,
      name: `Groupe de ${members.length} secteurs : ${sectorName(network)}`,
      tile: sectors[0].tile,
      network,
      edits,
      sites: unionById(sectors.flatMap((s) => s.sites)),
      members,
      notices: capNotices(notices.map((n) => n.slice(0, MAX_NOTICE_LENGTH))),
    }
    untouched.add(group)
    // Judged now, not at the click: work done on the group being left while this one formed keeps it.
    dropUntouchedGroup(left)
    store().set({ groups: [...store().groups.filter((g) => g.id !== id), group], activeId: id, groupSelection: members, selection: null, job: finished() })
    void preloadGtfs(id)
    return null
  } catch (error) {
    fail(error)
    return messageOf(error)
  } finally {
    release()
  }
}

/** The selection a Ctrl + click starts from: the one kept if it still matches what is active, else the active group or sector. */
function startingSelection(): string[] {
  const { groupSelection: kept, activeId, groups, sectors } = store()
  if (kept.length > 0 && (kept.length === 1 ? kept[0] : groupId(kept)) === activeId) return kept
  const group = groups.find((g) => g.id === activeId)
  if (group) return group.members
  return sectors.some((s) => s.id === activeId) ? [activeId as string] : []
}

/**
 * Ctrl + click on an imported sector: adds it to the selection, or takes it out. Two to ten contiguous cells make the
 * active group, formed the first time; one cell is the active sector. A refused selection stays as it was and its message
 * is shown and returned. Does nothing while groups are disabled.
 */
export async function toggleGroupTile(sectorId: string): Promise<string | null> {
  if (!groupsEnabled()) return null
  const s = store()
  if (working()) return 'Un calcul est en cours : attendez qu’il finisse pour changer la sélection.'
  if (!s.sectors.some((sc) => sc.id === sectorId)) return null
  const previous = startingSelection()
  const selection = previous.includes(sectorId) ? previous.filter((m) => m !== sectorId) : [...previous, sectorId].sort()
  if (selection.length >= 2) {
    const problem = checkSelection(selection.map((m) => s.sectors.find((sc) => sc.id === m)!.tile))
    if (problem) {
      fail(new Error(problem))
      return problem
    }
  }
  if (selection.length < 2) {
    s.set({ groupSelection: selection, ...(selection.length === 1 ? { activeId: selection[0], selection: null } : {}) })
    return null
  }
  const id = groupId(selection)
  if (s.groups.some((g) => g.id === id)) {
    dropUntouchedGroup(s.activeId)
    s.set({ groupSelection: selection, activeId: id, selection: null })
    return null
  }
  return formGroup(selection)
}

/**
 * Clears the whole project after a confirmation, back to a first launch: sectors, scenarios, results, assumptions,
 * driving settings and view options. The map stays loaded, and the autosave of `startApp` stores the empty project.
 */
export async function resetProject() {
  // Asked again after the dialog: a job can start while it is open.
  if (working() || !(await confirmReset()) || working()) return
  const { mapReady, unreadable } = store()
  useStore.setState({ ...useStore.getInitialState(), mapReady, unreadable })
}

/** Writes the current project to a file chosen by the user. */
export async function saveProject() {
  try {
    const { sectors, groups, activeId, params, calibrate } = store()
    await saveProjectFile({ sectors, groups, activeId, params, calibrate })
  } catch (e) {
    store().set(aside(e))
  }
}

/** Writes the saved project that could not be read to a file chosen by the user. */
export async function saveUnreadable() {
  try {
    await saveUnreadableFile(await get(uncopied ? PROJECT_KEY : UNREADABLE_KEY))
  } catch (e) {
    store().set(aside(e))
  }
}

/** How many projects were opened from a file. Tells an action that waited whether the project it started from is still there. */
let openings = 0

/** Replaces the current project with one read from a file. Refused while a job runs: it would write in the project opened. */
export async function openProject() {
  if (working()) return
  try {
    const project = await openProjectFile()
    if (!project) return
    if (isDemo() && project.sectors.length > DEMO_MAX_SECTORS) throw new Error(DEMO_LIMIT_MESSAGE)
    if (store().sectors.length > 0 && !(await confirmReplace())) return
    // Asked again after the dialogs: a job can start while they are open.
    if (working()) throw new Error('Projet non ouvert : un traitement a commencé entre-temps. Ouvrez-le de nouveau.')
    openings++
    store().set({ ...project, ...NO_DRAWING, runs: {}, selection: null, pickedTile: null, groupSelection: [] })
    for (const sector of project.sectors) if (!sector.network.contextLoaded && !sector.contextFailed) void loadContext(sector.id)
  } catch (e) {
    store().set(aside(e))
  }
}

function mergeSites(sectorId: string, incoming: CountSite[], source: CountSite['source']) {
  const sector = unitById(sectorId)
  if (!sector) return
  store().updateSector(sectorId, { sites: replaceSourceSites(sector.sites, source, source === 'csv' ? incoming : keepRingSites(applyEdits(sector.network, []), incoming)) })
}

/** Every intersection of the city's file, read once: another sector only picks its own. */
let montrealCache: Promise<CountSite[]> | null = null

export async function loadMontrealCounts(timeoutMs: number = SERVICE_TIMEOUT_MS) {
  const sector = activeSector(store())
  if (!sector || working()) return
  busy('Téléchargement des comptages de la Ville de Montréal (8 Mo)')
  try {
    montrealCache ??= askService(CITY, MONTREAL_COUNTS_URL, timeoutMs, (r) => r.text()).then((text) => parseMontrealCounts(text, null))
    const box = countsBbox(sector)
    const sites = (await montrealCache).filter((site) => inBox([site.lon, site.lat], box))
    mergeSites(sector.id, sites, 'montreal')
    if (sites.length === 0) fail(new Error('La Ville de Montréal n’a compté aucune intersection dans ce secteur pour 2026 à 2028.'))
    else store().set({ job: finished() })
  } catch (error) {
    montrealCache = null
    fail(error)
  }
}

export async function loadMtmdVolumes(timeoutMs: number = SERVICE_TIMEOUT_MS) {
  const sector = activeSector(store())
  if (!sector || working()) return
  busy('Téléchargement des débits du ministère des Transports')
  try {
    const sites = parseMtmdSections(await askService(MINISTRY, mtmdUrl(countsBbox(sector)), timeoutMs, (r) => r.json()))
    mergeSites(sector.id, sites, 'mtmd')
    if (sites.length === 0) fail(new Error('Aucune route du Ministère avec un débit publié dans ce secteur. Le MTMD couvre les autoroutes et routes numérotées.'))
    else store().set({ job: finished() })
  } catch (error) {
    fail(error)
  }
}

/** Counts proposed by the community and accepted by review, bundled with the app. */
export function loadCommunityCounts() {
  const sector = activeSector(store())
  if (!sector || working()) return
  try {
    const sites = communitySitesIn(communitySites(), countsBbox(sector))
    mergeSites(sector.id, sites, 'communaute')
    if (sites.length === 0) fail(new Error('La communauté n’a encore proposé aucun comptage dans ce secteur.'))
    else store().set({ job: finished() })
  } catch (error) {
    fail(error)
  }
}

/**
 * The text of a CSV file, in UTF-8 or in Windows-1252, as Excel saves it in French: none of its accents then reads as UTF-8.
 * A UTF-8 file with a damaged character keeps the others.
 */
async function csvText(file: File): Promise<string> {
  const bytes = await file.arrayBuffer()
  const text = new TextDecoder().decode(bytes)
  return text.includes('\uFFFD') && !/[\u0080-\uFFFC]/.test(text) ? new TextDecoder('windows-1252').decode(bytes) : text
}

export async function loadCsvCounts(file: File) {
  const sector = activeSector(store())
  if (!sector || working()) return
  busy('Lecture du fichier de comptages')
  try {
    const text = await csvText(file)
    const isMontreal = text.slice(0, 400).includes('Id_Intersection')
    const sites = isMontreal ? parseMontrealCounts(text, countsBbox(sector)) : parseGenericCounts(text)
    // Refused like any unreadable file: the counts already loaded stay.
    if (sites.length === 0) throw new Error(isMontreal ? 'Ce fichier ne compte aucune intersection dans ce secteur.' : 'Aucune ligne lisible dans ce fichier : vérifiez la latitude, la longitude, l’heure (0 à 23) et le nombre de véhicules.')
    mergeSites(sector.id, sites, isMontreal ? 'montreal' : 'csv')
    store().set({ job: finished() })
  } catch (error) {
    fail(error)
  }
}

/** Applies a signal plan CSV to the sector or group active at the call, as one `signal` edit per signal, each undone from the scenario list. The summary stays in its notice. */
export async function loadSignalPlans(file: File) {
  const sector = activeSector(store())
  if (!sector || working()) return
  const opening = openings
  try {
    const text = await file.text()
    // The same cell can be in the project opened meanwhile: the plans are not for it.
    if (opening !== openings) throw new Error('Plans de feux non appliqués : un autre projet a été ouvert pendant la lecture du fichier.')
    // Read again: the unit can have been changed or removed meanwhile.
    const unit = unitById(sector.id)
    if (!unit) throw new Error('Plans de feux non appliqués : le secteur ou le groupe visé a été retiré pendant la lecture du fichier.')
    const result = planSignalEdits(applyEdits(unit.network, unit.edits), text)
    store().addEdits(unit.id, result.edits)
    const skipped = [
      result.outOfRange && `${result.outOfRange} hors bornes`,
      result.unreadable && `${result.unreadable} illisible${result.unreadable > 1 ? 's' : ''}`,
      result.noSignal && `${result.noSignal} sans feu à moins de 30 m`,
    ].filter(Boolean)
    const ignored = result.outOfRange + result.unreadable + result.noSignal
    setRun(sector.id, {
      warning: `Plans de feux : ${result.updated} feu${result.updated > 1 ? 'x' : ''} mis à jour, ${ignored} ligne${ignored > 1 ? 's' : ''} ignorée${ignored > 1 ? 's' : ''}${skipped.length ? ` (${skipped.join(', ')})` : ''}.`,
    })
  } catch (error) {
    // A job started during the read keeps its place.
    store().set(aside(error))
  }
}

/** Puts the timetables of a GTFS zip on the bus lines of the sector or group active at the call, in place of preloaded ones. */
export async function loadGtfsFile(file: File) {
  const sector = activeSector(store())
  if (!sector || working()) return
  busy('Lecture des horaires GTFS')
  try {
    const feed = await simulationClient.gtfs(await file.arrayBuffer())
    // Read again: the network can have changed meanwhile (its context arrived), and the unit can have been removed.
    const unit = unitById(sector.id)
    if (unit) store().updateSector(unit.id, { network: applyGtfs(unit.network, feed, file.name), gtfsRemoved: undefined })
    store().set({ job: finished() })
  } catch (error) {
    fail(error)
  }
}

/** Puts an Origin-Destination matrix on the active sector, cut to it. A refused file leaves the sector as it was. */
export async function loadOdFile(file: File) {
  const sector = activeSector(store())
  if (!sector || working()) return
  busy('Lecture de la matrice Origine-Destination')
  try {
    if (file.size > OD_MAX_TEXT_BYTES) throw new Error(OD_TOO_LARGE)
    const od = clipOdMatrix(parseOdFile(await file.text()), studyCells(sector.network))
    store().updateSector(sector.id, { od })
    store().set({ job: finished() })
  } catch (error) {
    fail(error)
  }
}

/** Drops the sector's matrix: the gravity model makes all its demand again. */
export function removeOd(sectorId: string) {
  store().updateSector(sectorId, { od: undefined })
}

/** The parameters a result depends on. The confidence rule is left out: it only changes what is shown of the counts. */
const resultParams = (params: Project['params']) => ({ ...params, countConfidence: undefined })
/** `read` once per object: the store replaces an object it changes, and these are read at each change and each render. */
function once<K extends object>(read: (key: K) => string): (key: K) => string {
  const known = new WeakMap<K, string>()
  return (key) => {
    let text = known.get(key)
    if (text === undefined) known.set(key, (text = read(key)))
    return text
  }
}
/** Whole counts, not their ids: a corrected file keeps the ids of the first one. */
const sitesInputs = once((sites: CountSite[]) => queryHash(JSON.stringify(sites)))
/** Curb parking set by hand, which the HCM adjustments read. That of OpenStreetMap comes with `importedAt`. */
const parkingInputs = once((network: Network) => JSON.stringify(network.segments?.filter((sg) => sg.parking?.source === 'edited').map((sg) => [sg.id, sg.parking])))
export const baseInputs = (sector: Sector, p: Pick<Project, 'params' | 'calibrate'>) =>
  JSON.stringify([sector.network.importedAt, sector.network.gtfs?.importedAt, sector.od?.importedAt, sitesInputs(sector.sites), parkingInputs(sector.network), resultParams(p.params), p.calibrate])
export const scenarioInputs = (sector: Sector, p: Pick<Project, 'params' | 'calibrate'>) => baseInputs(sector, p) + JSON.stringify(sector.edits)

/** Adds a notice after those already shown for the sector or group. */
function addWarning(id: string, notice: string) {
  const previous = store().runs[id]?.warning
  setRun(id, { warning: previous ? `${previous} ${notice}` : notice })
}

function setRun(id: string, patch: Partial<SectorRun>) {
  // A calculation that ends after its sector or group was removed leaves no result behind.
  if (!unitById(id)) return
  const runs = store().runs
  store().set({ runs: { ...runs, [id]: { ...(runs[id] ?? EMPTY_RUN), ...patch } } })
}

/** Progress of each calculation in progress, by unit. Reopening or removing drops the unit's entry in `runs` while its calculation goes on. */
const calculating = new Map<string, number>()

function setProgress(id: string, progress: number) {
  calculating.set(id, progress)
  setRun(id, { progress })
}

/** Marks again as running a unit that is back, or still there, with no such mark. */
function restoreRunning() {
  for (const [id, progress] of calculating) if (!store().runs[id]?.running) setRun(id, { running: true, progress })
}

/** Brings one sector's results up to date: the reference network first, then the scenario on the same demand. */
async function refreshSector(sector: Sector) {
  const s = store()
  const run = s.runs[sector.id] ?? EMPTY_RUN
  const wantBase = baseInputs(sector, s)
  const wantScenario = scenarioInputs(sector, s)
  if (run.baseInputs === wantBase && run.scenarioInputs === wantScenario) {
    // The inputs of these results are back: the failure of other inputs goes. That of the buildings and bus lines stays.
    if (run.error && !run.error.startsWith('Immeubles')) setRun(sector.id, { error: null })
    return
  }
  calculating.set(sector.id, 0)
  setRun(sector.id, { running: true, progress: 0, error: null })
  try {
    const common = { network: sector.network, params: s.params, sites: sector.sites, od: sector.od ?? null }
    let base = run.base
    if (run.baseInputs !== wantBase || !base) {
      const half = sector.edits.length > 0 ? 0.5 : 1
      base = await simulationClient.simulate(
        { ...common, scenarioKey: `${sector.id}:base`, edits: [], factors: null, calibrate: s.calibrate },
        (p) => setProgress(sector.id, p * half),
      )
      // The scenario of the former reference goes with it: it must not be compared to the new one.
      setRun(sector.id, { base, baseInputs: wantBase, scenario: null, scenarioInputs: '' })
    }
    let scenario = null
    if (sector.edits.length > 0) {
      const start = run.baseInputs !== wantBase ? 0.5 : 0
      scenario = await simulationClient.simulate(
        { ...common, scenarioKey: `${sector.id}:scenario`, edits: sector.edits, factors: base.calibrationFactors, calibrate: false },
        (p) => setProgress(sector.id, start + p * (1 - start)),
      )
    }
    // The reference again: reopening the project during the scenario empties `runs`.
    setRun(sector.id, { base, baseInputs: wantBase, scenario, scenarioInputs: wantScenario, running: false })
  } catch (error) {
    // Beside an up-to-date reference, a scenario of former edits would pass for the current one. A failed reference keeps its former pair.
    const shown = store().runs[sector.id]
    const former = shown?.baseInputs === wantBase && shown.scenarioInputs !== wantBase + JSON.stringify(unitById(sector.id)?.edits)
    setRun(sector.id, { running: false, error: messageOf(error), ...(former && { scenario: null, scenarioInputs: '' }) })
  } finally {
    calculating.delete(sector.id)
  }
}

/** The last calculation asked for. The next one starts after it. */
let lastTurn: Promise<void> = Promise.resolve()

/** The only way to a unit's calculation: one at a time, the unit picked and read when its turn comes. */
function inTurn(pick: () => Sector | null | undefined) {
  const done = lastTurn.then(async () => {
    const unit = pick()
    if (unit) await refreshSector(unit)
  })
  lastTurn = done.catch(() => {})
  return done
}

let refreshing = false

/** Recomputes the active sector whenever its inputs change, then catches up. */
async function refreshActive() {
  if (refreshing) return
  refreshing = true
  try {
    // Stops once the active unit and its inputs are those just tried: a failed calculation is not run again on its own.
    let tried = ''
    const wanted = () => {
      const sector = activeSector(store())
      return sector ? sector.id + scenarioInputs(sector, store()) : tried
    }
    // Checked outside the queue: a change made while `refreshing` is held with nothing left to run would be lost.
    while (wanted() !== tried) {
      await inTurn(() => {
        tried = wanted()
        return activeSector(store())
      })
    }
  } finally {
    refreshing = false
  }
}

/** Moves the bike and transit constants until the active sector's simulated modal shares meet its region's survey. */
export async function calibrateModalSplit() {
  const sector = activeSector(store())
  if (!sector || working()) return
  const [w, s, e, n] = sector.network.bbox
  const target = surveyTarget(surveyFor((w + e) / 2, (s + n) / 2).survey)
  const params = store().params
  busy('Calage du choix modal sur l’enquête', 0)
  try {
    let run = 0
    const result = await calibrateModeConstants(target, params.modeConstants, async (modeConstants) => {
      busy(`Calage du choix modal (essai ${++run})`, null)
      const sim = await simulationClient.simulate(
        { network: sector.network, params: { ...params, modeConstants }, sites: sector.sites, od: sector.od ?? null, scenarioKey: 'calage', edits: [], factors: null, calibrate: false },
        () => {},
      )
      return simulatedShares(sim.hours)
    })
    if (!result.converged) {
      fail(new Error(`Calage non appliqué : après ${result.iterations} essais, l’écart restant est de ${(result.maxGap * 100).toFixed(1).replace('.', ',')} points. Les préférences actuelles sont conservées.`))
      return
    }
    // Hypotheses edited during the simulations stay: only the constants change.
    store().set({ params: { ...store().params, modeConstants: result.constants }, job: finished() })
  } catch (error) {
    fail(error)
  }
}

export async function simulateAllSectors() {
  if (working()) return
  // The sectors of the click. One removed before its turn is skipped.
  const ids = store().sectors.map((s) => s.id)
  for (let k = 0; k < ids.length; k++) {
    busy(`Simulation des secteurs (${k + 1} sur ${ids.length})`, k / ids.length)
    await inTurn(() => store().sectors.find((s) => s.id === ids[k]))
  }
  store().set({ job: finished() })
}

/** Whether the last automatic save failed: the notice shows once, not at each change. */
let unsaved = false

/** Whether the saved project could not be read and has no copy yet: nothing is saved over it until it has one. */
let uncopied = false

/** Reading of the saved project at startup, with the copy of an unreadable one. Never rejects. */
let loading: Promise<void> = Promise.resolve()

/** Read again from the browser: the repairs changed in place the object read at startup. */
async function keepCopy() {
  if (!uncopied) return
  await idbSet(UNREADABLE_KEY, await get(PROJECT_KEY))
  uncopied = false
}

/** Keeps the project in the browser. A refused or full storage would otherwise lose the work without a word. */
async function autosave() {
  try {
    await loading
    await keepCopy()
    // Read after the waits, so that the state saved is the current one.
    const { sectors, groups, activeId, params, calibrate } = store()
    await idbSet(PROJECT_KEY, { sectors, groups, activeId, params, calibrate })
    unsaved = false
  } catch {
    if (!unsaved) store().set(aside(new Error(`L’enregistrement automatique dans ce navigateur a échoué.${isDemo() ? '' : ' Pour garder votre travail, utilisez « Enregistrer sous… ».'}`)))
    unsaved = true
  }
}

/** Puts the saved project in the store, repaired. Throws when it cannot be. */
function restore(saved: Project) {
  // Read like a file: no groups before they existed, and a group is never active while groups are disabled.
  const groups = Array.isArray(saved.groups) ? saved.groups : []
  // A project saved before an assumption existed has no value for it: the defaults fill the gaps.
  for (const sector of [...saved.sectors, ...groups]) {
    sector.network.activityPoints = upgradeActivityPoints(sector.network.activityPoints)
    repairSavedNetwork(sector.network)
    repairSavedSpeeds(sector)
    repairImportDate(sector.network)
    repairTransitLines(sector.network)
    repairGtfs(sector.network)
    repairParkingLots(sector.network)
    repairBuildings(sector.network)
    repairSignals(sector.network)
    repairCrossings(sector.network)
    dropNegativeCounts(sector.sites)
  }
  store().set({ ...saved, groups, params: repairSavedLanduse(repairSavedLimits(repairSavedCalming(withDefaultParams(saved.params)))), activeId: activeIdOf(saved.activeId, saved.sectors, groups) })
  for (const sector of saved.sectors) if (!sector.network.contextLoaded && !sector.contextFailed) void loadContext(sector.id)
}

export function startApp() {
  loading = get<Project>(PROJECT_KEY).then(
    async (saved) => {
      if (!saved?.sectors?.length) return
      try {
        restore(saved)
      } catch {
        uncopied = true
        store().set({ unreadable: true })
        // A refused copy is tried again before the next save, which reports the failure.
        await keepCopy().catch(() => {})
      }
    },
    () => store().set(aside(new Error('Le projet enregistré dans ce navigateur n’a pas pu être lu.'))),
  )
  let saveTimer: number | undefined
  let runTimer: number | undefined
  useStore.subscribe((s, prev) => {
    if (s.sectors !== prev.sectors || s.groups !== prev.groups) restoreRunning()
    if (s.sectors === prev.sectors && s.groups === prev.groups && s.params === prev.params && s.calibrate === prev.calibrate && s.activeId === prev.activeId) return
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => void autosave(), 800)
    // Saved, but nothing to calculate: a failed calculation would start again. A calculation already due stays due.
    const ruleAlone =
      s.sectors === prev.sectors && s.groups === prev.groups && s.calibrate === prev.calibrate && s.activeId === prev.activeId &&
      s.params.countConfidence !== prev.params.countConfidence && JSON.stringify(resultParams(s.params)) === JSON.stringify(resultParams(prev.params))
    if (ruleAlone) return
    window.clearTimeout(runTimer)
    runTimer = window.setTimeout(() => void refreshActive(), 250)
  })
}
