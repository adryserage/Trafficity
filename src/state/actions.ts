import { get, set as idbSet } from 'idb-keyval'
import { MONTREAL_COUNTS_URL, keepRingSites, mtmdUrl, parseGenericCounts, parseMontrealCounts, parseMtmdEdgeSections, parseMtmdSections, replaceSourceSites } from '../engine/counts'
import { communitySitesIn } from '../engine/communityCounts'
import { applyGtfs } from '../engine/gtfs'
import { applyEdits } from '../engine/graph'
import { planSignalEdits } from '../engine/signalPlans'
import { calibrateModeConstants, simulatedShares, surveyFor, surveyTarget } from '../engine/modalSplit'
import { clipOdMatrix, OD_MAX_TEXT_BYTES, OD_TOO_LARGE, parseOdFile } from '../engine/od'
import { boxAround, studyCells } from '../engine/studyArea'
import { addContext, buildGroupNetwork, buildNetwork, EXPECTED_BYTES, mergeResponses, type OverpassResponse } from '../engine/osm'
import { MONTREAL_SIGNALS_URL, parseMontrealSignals, touchesMontreal } from '../engine/montrealSignals'
import type { CountSite, EdgeSection, LngLat, Network } from '../engine/types'
import { simulationClient } from '../sim/client'
import { communitySites } from './communityData'
import { DEMO_LIMIT_MESSAGE, DEMO_MAX_SECTORS, isDemo } from './demo'
import { activeIdOf, upgradeActivityPoints, withDefaultParams } from './projectFile'
import { confirmReplace, confirmReset, openProjectFile, saveProjectFile } from './files'
import { capNotices, carryParking, checkSelection, groupId, groupsEnabled, groupTiles, MAX_NOTICE_LENGTH, remapEdits, unionById } from './group'
import { cachedOverpass } from './overpassCache'
import { activeSector, EMPTY_RUN, useStore, type Project, type Sector, type SectorGroup, type SectorRun } from './store'
import { inQuebec, neighborTiles, ringBbox, tileBbox, tileKey, type Tile } from './tiles'

const PROJECT_KEY = 'trafficity:project:v2'
const store = useStore.getState

function busy(label: string, share: number | null = null) {
  store().set({ job: { kind: 'busy', label, share } })
}

function fail(error: unknown) {
  store().set({ job: { kind: 'failed', message: error instanceof Error ? error.message : String(error) } })
}

/** Names a sector after its two longest streets. */
function sectorName(network: Network): string {
  const length = new Map<string, number>()
  for (const sg of network.segments) {
    if (!sg.name || sg.roadClass === 'cycleway') continue
    length.set(sg.name, (length.get(sg.name) ?? 0) + sg.coords.length)
  }
  const names = [...length.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n)
  return names.length >= 2 ? `${names[0]} et ${names[1]}` : (names[0] ?? 'Secteur sans nom')
}

const share = (bytes: number, expected: number) => Math.min(0.97, bytes / expected)

/**
 * Imports a sector in two steps. Streets, signals, stop signs and turn restrictions come first, so the map
 * and a first simulation appear quickly; buildings, shops and bus routes follow in the background and refine it.
 */
export async function importTile(tile: Tile) {
  const id = tileKey(tile)
  if (store().sectors.some((s) => s.id === id)) {
    store().set({ activeId: id, pickedTile: null, selection: null })
    return
  }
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
  try {
    const bbox = tileBbox(tile)
    const city = loadCitySignals(bbox)
    const edge = loadEdgeSections(bbox)
    const response = await cachedOverpass(id, 'streets', bbox, (b) => busy(label, share(b, EXPECTED_BYTES.streets)))
    const { points, warning } = await city
    const { sections, warning: edgeWarning } = await edge
    const network: Network = { ...buildNetwork(response, bbox, points), ...(sections ? { edgeSections: sections } : {}) }
    if (network.segments.length === 0) throw new Error('Aucune rue dans cette case. Choisissez une case bâtie.')
    const sector: Sector = { id, name: sectorName(network), tile, network, edits: [], sites: [] }
    store().set({ sectors: [...store().sectors, sector], activeId: id, pickedTile: null, selection: null, job: { kind: 'idle' } })
    const warnings = [warning, edgeWarning].filter(Boolean)
    if (warnings.length) setRun(id, { warning: warnings.join(' ') })
    void loadContext(id).then(() => loadNeighbors(id))
  } catch (error) {
    fail(error)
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

/** Signals of the city's open list inside a sector. A failure never blocks the import: the sector keeps its OSM signals and says so. */
export async function loadCitySignals(
  bbox: [number, number, number, number],
  timeoutMs: number = SERVICE_TIMEOUT_MS,
): Promise<{ points: LngLat[]; warning: string | null }> {
  if (!touchesMontreal(bbox)) return { points: [], warning: null }
  try {
    const points = await withinDeadline(timeoutMs, async (signal) => {
      const r = await fetch(MONTREAL_SIGNALS_URL, { signal })
      if (!r.ok) throw new Error(`Données Montréal a répondu ${r.status}.`)
      return parseMontrealSignals(await r.json(), bbox)
    })
    return { points, warning: null }
  } catch (error) {
    return { points: [], warning: `Feux de la Ville de Montréal non chargés, le secteur garde ceux d’OpenStreetMap : ${error instanceof Error ? error.message : String(error)}` }
  }
}

/** DJMA of the MTMD sections across a sector, for the volume entering at its edges. A failure never blocks the import: the gateways keep the volume of their class and the sector says so. */
export async function loadEdgeSections(
  bbox: [number, number, number, number],
  timeoutMs: number = SERVICE_TIMEOUT_MS,
): Promise<{ sections: EdgeSection[] | null; warning: string | null }> {
  try {
    const sections = await withinDeadline(timeoutMs, async (signal) => {
      const r = await fetch(mtmdUrl(bbox), { signal })
      if (!r.ok) throw new Error(`Le service du Ministère a répondu ${r.status}.`)
      return parseMtmdEdgeSections(await r.json())
    })
    return { sections, warning: null }
  } catch (error) {
    return { sections: null, warning: `Débits du MTMD non chargés, les entrées du secteur gardent le volume de leur classe : ${error instanceof Error ? error.message : String(error)}` }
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
    const response = await cachedOverpass(id, 'context', first.network.bbox, (b) => setRun(id, { context: share(b, EXPECTED_BYTES.context) }))
    const sector = store().sectors.find((s) => s.id === id)
    if (!sector) return
    store().updateSector(id, { network: addContext(sector.network, response), contextFailed: false })
    setRun(id, { context: null })
  } catch (error) {
    store().updateSector(id, { contextFailed: true })
    setRun(id, { context: null, error: `Immeubles et lignes d’autobus non chargés : ${error instanceof Error ? error.message : String(error)}` })
  } finally {
    contextLoads.delete(id)
  }
}

const neighborLoads = new Set<string>()

/**
 * Downloads the streets (no buildings) of the up to 8 cells around a sector, one after the other and after its own context,
 * so the interface stays free. A cell already imported as a sector is not fetched again, and the OSM cache serves the rest.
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
        await cachedOverpass(tileKey(t), 'streets', tileBbox(t))
      } catch {
        failed++
      }
      if (!store().sectors.some((s) => s.id === id)) break
      setRun(id, { neighbors: { done: i + 1, total: wanted.length } })
    }
    if (failed > 0 && store().sectors.some((s) => s.id === id)) {
      const notice = `${failed} case${failed > 1 ? 's' : ''} voisine${failed > 1 ? 's' : ''} non chargée${failed > 1 ? 's' : ''} : le secteur n’en dépend pas.`
      const previous = store().runs[id]?.warning
      setRun(id, { warning: previous ? `${previous} ${notice}` : notice })
    }
  } finally {
    neighborLoads.delete(id)
    if (store().runs[id]) setRun(id, { neighbors: null })
  }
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
  s.set({ sectors, groups: s.groups.filter((g) => !dropped.includes(g)), runs, activeId, selection: null, groupSelection: [], ...(dropped.length ? { job: { kind: 'failed', message: notice } } : {}) })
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
 * Groups formed since the app opened and not written to since. Every write replaces the object of a group, and a group read
 * from a file or from the browser's save is a new object: neither is in here. Never saved.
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
  try {
    const sectors = members.map((m) => store().sectors.find((s) => s.id === m)!)
    const cells = sectors.map((s) => tileBbox(s.tile))
    const city = loadCitySignals(boxAround(cells))
    const fetchAll = async (kind: 'streets' | 'context', done: number) => {
      const responses: OverpassResponse[] = []
      for (const [i, sector] of sectors.entries()) {
        responses.push(await cachedOverpass(sector.id, kind, cells[i]))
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
    for (const sector of sectors) {
      if (sector.od) notices.push(`Secteur ${sector.name} : sa matrice Origine-Destination ne suit pas dans le groupe, importez-la pour le groupe.`)
      if (sector.network.gtfs) notices.push(`Secteur ${sector.name} : ses horaires GTFS ne suivent pas dans le groupe, importez-les pour le groupe.`)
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
    store().set({ groups: [...store().groups.filter((g) => g.id !== id), group], activeId: id, groupSelection: members, selection: null, job: { kind: 'idle' } })
    return null
  } catch (error) {
    fail(error)
    return error instanceof Error ? error.message : String(error)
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
 * Ctrl + click on an imported sector: adds it to the selection, or takes it out. Two to four contiguous cells make the
 * active group, formed the first time; one cell is the active sector. A refused selection stays as it was and its message
 * is shown and returned. Does nothing while groups are disabled.
 */
export async function toggleGroupTile(sectorId: string): Promise<string | null> {
  if (!groupsEnabled()) return null
  const s = store()
  if (s.job.kind === 'busy') return 'Un calcul est en cours : attendez qu’il finisse pour changer la sélection.'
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
  if (!(await confirmReset())) return
  const { mapReady } = store()
  useStore.setState({ ...useStore.getInitialState(), mapReady })
}

/** Writes the current project to a file chosen by the user. */
export async function saveProject() {
  try {
    const { sectors, groups, activeId, params, calibrate } = store()
    await saveProjectFile({ sectors, groups, activeId, params, calibrate })
  } catch (e) {
    fail(e)
  }
}

/** Replaces the current project with one read from a file. */
export async function openProject() {
  try {
    const project = await openProjectFile()
    if (!project) return
    if (isDemo() && project.sectors.length > DEMO_MAX_SECTORS) throw new Error(DEMO_LIMIT_MESSAGE)
    if (store().sectors.length > 0 && !(await confirmReplace())) return
    store().set({ ...project, runs: {}, selection: null, pickedTile: null, groupSelection: [] })
    for (const sector of project.sectors) if (!sector.network.contextLoaded && !sector.contextFailed) void loadContext(sector.id)
  } catch (e) {
    fail(e)
  }
}

function mergeSites(sectorId: string, incoming: CountSite[], source: CountSite['source']) {
  const sector = unitById(sectorId)
  if (!sector) return
  store().updateSector(sectorId, { sites: replaceSourceSites(sector.sites, source, source === 'csv' ? incoming : keepRingSites(applyEdits(sector.network, []), incoming)) })
}

let montrealCache: Promise<string> | null = null

export async function loadMontrealCounts(timeoutMs: number = SERVICE_TIMEOUT_MS) {
  const sector = activeSector(store())
  if (!sector) return
  busy('Téléchargement des comptages de la Ville de Montréal (8 Mo)')
  try {
    montrealCache ??= withinDeadline(timeoutMs, async (signal) => {
      const r = await fetch(MONTREAL_COUNTS_URL, { signal })
      if (!r.ok) throw new Error(`Données Montréal a répondu ${r.status}.`)
      return r.text()
    })
    const sites = parseMontrealCounts(await montrealCache, countsBbox(sector))
    mergeSites(sector.id, sites, 'montreal')
    if (sites.length === 0) fail(new Error('La Ville de Montréal n’a compté aucune intersection dans ce secteur pour 2026 à 2028.'))
    else store().set({ job: { kind: 'idle' } })
  } catch (error) {
    montrealCache = null
    fail(error)
  }
}

export async function loadMtmdVolumes(timeoutMs: number = SERVICE_TIMEOUT_MS) {
  const sector = activeSector(store())
  if (!sector) return
  busy('Téléchargement des débits du ministère des Transports')
  try {
    const body = await withinDeadline(timeoutMs, async (signal) => {
      const response = await fetch(mtmdUrl(countsBbox(sector)), { signal })
      if (!response.ok) throw new Error(`Le service du Ministère a répondu ${response.status}. Réessayez plus tard.`)
      return response.json()
    })
    const sites = parseMtmdSections(body)
    mergeSites(sector.id, sites, 'mtmd')
    if (sites.length === 0) fail(new Error('Aucune route du Ministère avec un débit publié dans ce secteur. Le MTMD couvre les autoroutes et routes numérotées.'))
    else store().set({ job: { kind: 'idle' } })
  } catch (error) {
    fail(error)
  }
}

/** Counts proposed by the community and accepted by review, bundled with the app. */
export function loadCommunityCounts() {
  const sector = activeSector(store())
  if (!sector) return
  try {
    const sites = communitySitesIn(communitySites(), countsBbox(sector))
    mergeSites(sector.id, sites, 'communaute')
    if (sites.length === 0) fail(new Error('La communauté n’a encore proposé aucun comptage dans ce secteur.'))
    else store().set({ job: { kind: 'idle' } })
  } catch (error) {
    fail(error)
  }
}

export async function loadCsvCounts(file: File) {
  const sector = activeSector(store())
  if (!sector) return
  busy('Lecture du fichier de comptages')
  try {
    const text = await file.text()
    const isMontreal = text.slice(0, 400).includes('Id_Intersection')
    const sites = isMontreal ? parseMontrealCounts(text, countsBbox(sector)) : parseGenericCounts(text)
    mergeSites(sector.id, sites, isMontreal ? 'montreal' : 'csv')
    store().set({ job: { kind: 'idle' } })
  } catch (error) {
    fail(error)
  }
}

/** Applies a signal plan CSV to the active sector as one `signal` edit per signal, each undone from the scenario list. The summary stays in the sector's notice. */
export async function loadSignalPlans(file: File) {
  const sector = activeSector(store())
  if (!sector) return
  try {
    const result = planSignalEdits(applyEdits(sector.network, sector.edits), await file.text())
    store().addEdits(result.edits)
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
    fail(error)
  }
}

/** Puts the timetables of a GTFS zip on the active sector's bus lines. */
export async function loadGtfsFile(file: File) {
  const sector = activeSector(store())
  if (!sector) return
  busy('Lecture des horaires GTFS')
  try {
    const feed = await simulationClient.gtfs(await file.arrayBuffer())
    const network = applyGtfs(sector.network, feed, file.name)
    store().updateSector(sector.id, { network })
    store().set({ job: { kind: 'idle' } })
  } catch (error) {
    fail(error)
  }
}

/** Puts an Origin-Destination matrix on the active sector, cut to it. A refused file leaves the sector as it was. */
export async function loadOdFile(file: File) {
  const sector = activeSector(store())
  if (!sector) return
  busy('Lecture de la matrice Origine-Destination')
  try {
    if (file.size > OD_MAX_TEXT_BYTES) throw new Error(OD_TOO_LARGE)
    const od = clipOdMatrix(parseOdFile(await file.text()), studyCells(sector.network))
    store().updateSector(sector.id, { od })
    store().set({ job: { kind: 'idle' } })
  } catch (error) {
    fail(error)
  }
}

/** Drops the sector's matrix: the gravity model makes all its demand again. */
export function removeOd(sectorId: string) {
  store().updateSector(sectorId, { od: undefined })
}

export const baseInputs = (sector: Sector, p: Pick<Project, 'params' | 'calibrate'>) =>
  JSON.stringify([sector.network.importedAt, sector.network.gtfs?.importedAt, sector.od?.importedAt, sector.sites.map((s) => s.id), p.params, p.calibrate])
export const scenarioInputs = (sector: Sector, p: Pick<Project, 'params' | 'calibrate'>) => baseInputs(sector, p) + JSON.stringify(sector.edits)

function setRun(id: string, patch: Partial<SectorRun>) {
  // A calculation that ends after its sector or group was removed leaves no result behind.
  if (!unitById(id)) return
  const runs = store().runs
  store().set({ runs: { ...runs, [id]: { ...(runs[id] ?? EMPTY_RUN), ...patch } } })
}

/** Brings one sector's results up to date: the reference network first, then the scenario on the same demand. */
async function refreshSector(sector: Sector) {
  const s = store()
  const run = s.runs[sector.id] ?? EMPTY_RUN
  const wantBase = baseInputs(sector, s)
  const wantScenario = scenarioInputs(sector, s)
  if (run.baseInputs === wantBase && run.scenarioInputs === wantScenario) return
  setRun(sector.id, { running: true, progress: 0, error: null })
  try {
    const common = { network: sector.network, params: s.params, sites: sector.sites, od: sector.od ?? null }
    let base = run.base
    if (run.baseInputs !== wantBase || !base) {
      const half = sector.edits.length > 0 ? 0.5 : 1
      base = await simulationClient.simulate(
        { ...common, scenarioKey: `${sector.id}:base`, edits: [], factors: null, calibrate: s.calibrate },
        (p) => setRun(sector.id, { progress: p * half }),
      )
      setRun(sector.id, { base, baseInputs: wantBase })
    }
    let scenario = null
    if (sector.edits.length > 0) {
      const start = run.baseInputs !== wantBase ? 0.5 : 0
      scenario = await simulationClient.simulate(
        { ...common, scenarioKey: `${sector.id}:scenario`, edits: sector.edits, factors: base.calibrationFactors, calibrate: false },
        (p) => setRun(sector.id, { progress: start + p * (1 - start) }),
      )
    }
    setRun(sector.id, { scenario, scenarioInputs: wantScenario, running: false })
  } catch (error) {
    setRun(sector.id, { running: false, error: error instanceof Error ? error.message : String(error) })
  }
}

let refreshing = false

/** Recomputes the active sector whenever its inputs change. Runs one simulation at a time and catches up after. */
async function refreshActive() {
  if (refreshing) return
  refreshing = true
  try {
    // Stops once the active unit and its inputs are those just tried: a failed calculation is not run again on its own.
    let tried = ''
    for (;;) {
      const sector = activeSector(store())
      if (!sector) break
      const wanted = sector.id + scenarioInputs(sector, store())
      if (wanted === tried) break
      tried = wanted
      await refreshSector(sector)
    }
  } finally {
    refreshing = false
  }
}

/** Moves the bike and transit constants until the active sector's simulated modal shares meet its region's survey. */
export async function calibrateModalSplit() {
  const sector = activeSector(store())
  if (!sector) return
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
      store().set({
        job: {
          kind: 'failed',
          message: `Calage non appliqué : après ${result.iterations} essais, l’écart restant est de ${(result.maxGap * 100).toFixed(1).replace('.', ',')} points. Les préférences actuelles sont conservées.`,
        },
      })
      return
    }
    // Hypotheses edited during the simulations stay: only the constants change.
    store().set({ params: { ...store().params, modeConstants: result.constants }, job: { kind: 'idle' } })
  } catch (error) {
    fail(error)
  }
}

export async function simulateAllSectors() {
  const sectors = store().sectors
  for (let k = 0; k < sectors.length; k++) {
    busy(`Simulation des secteurs (${k + 1} sur ${sectors.length})`, k / sectors.length)
    await refreshSector(sectors[k])
  }
  store().set({ job: { kind: 'idle' } })
}

export function startApp() {
  void get<Project>(PROJECT_KEY).then((saved) => {
    if (!saved?.sectors?.length) return
    // Read like a file: no groups before they existed, and a group is never active while groups are disabled.
    const groups = Array.isArray(saved.groups) ? saved.groups : []
    // A project saved before an assumption existed has no value for it: the defaults fill the gaps.
    for (const sector of [...saved.sectors, ...groups]) sector.network.activityPoints = upgradeActivityPoints(sector.network.activityPoints)
    store().set({ ...saved, groups, params: withDefaultParams(saved.params), activeId: activeIdOf(saved.activeId, saved.sectors, groups) })
    for (const sector of saved.sectors) if (!sector.network.contextLoaded && !sector.contextFailed) void loadContext(sector.id)
  })
  let saveTimer: number | undefined
  let runTimer: number | undefined
  useStore.subscribe((s, prev) => {
    if (s.sectors === prev.sectors && s.groups === prev.groups && s.params === prev.params && s.calibrate === prev.calibrate && s.activeId === prev.activeId) return
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => {
      const { sectors, groups, activeId, params, calibrate } = store()
      void idbSet(PROJECT_KEY, { sectors, groups, activeId, params, calibrate })
    }, 800)
    window.clearTimeout(runTimer)
    runTimer = window.setTimeout(() => void refreshActive(), 250)
  })
}
