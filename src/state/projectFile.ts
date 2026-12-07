import { DEFAULT_DEMAND } from '../engine/demand'
import { readSavedOd } from '../engine/od'
import type { Bbox } from '../engine/overpassQueries'
import type { ActivityPoint, CountSite, DemandParams } from '../engine/types'
import { contiguous, groupId, groupsEnabled, MAX_GROUP_TILES, MAX_NOTICE_LENGTH, MAX_NOTICES, unionById } from './group'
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

const NOT_A_PROJECT = 'Ce fichier n’est pas un projet Trafficity.'
const NETWORK_LISTS = ['nodes', 'signals', 'stops', 'turnBans', 'segments', 'buildings', 'activityPoints', 'transitLines']

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNumber = (v: unknown) => typeof v === 'number' && Number.isFinite(v)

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

/** MTMD sections saved with a sector: a DJMA and lines of `[lon, lat]` points. A file without them opens and keeps the class volumes. */
const edgeSectionsReadable = (sections: unknown) =>
  Array.isArray(sections) &&
  sections.every(
    (sec) =>
      isObject(sec) &&
      isNumber(sec.daily) &&
      Array.isArray(sec.lines) &&
      sec.lines.every((line) => Array.isArray(line) && line.every((p) => Array.isArray(p) && p.length >= 2 && isNumber(p[0]) && isNumber(p[1]))),
  )

/** Returns what is wrong with a sector or a group, or null. `label` names it in the file. Keeps one count site per id and rebuilds its Origin-Destination matrix field by field. */
function sectorProblem(sector: unknown, label: string): string | null {
  if (!isObject(sector)) return `${label} : illisible`
  if (typeof sector.id !== 'string' || typeof sector.name !== 'string') return `${label} : identifiant ou nom manquant`
  const tile = sector.tile
  if (!isObject(tile) || !isNumber(tile.x) || !isNumber(tile.y)) return `${label} : tuile illisible`
  if (!Array.isArray(sector.edits)) return `${label} : modifications illisibles`
  if (!Array.isArray(sector.sites) || !sector.sites.every((s) => isObject(s) && typeof s.id === 'string')) return `${label} : sites de comptage illisibles`
  sector.sites = unionById(sector.sites as CountSite[])
  const network = sector.network
  if (!isObject(network)) return `${label} : réseau illisible`
  const list = NETWORK_LISTS.find((key) => !Array.isArray(network[key]))
  if (list) return `${label} : réseau illisible (${list})`
  if (!Array.isArray(network.bbox) || network.bbox.length !== 4 || !network.bbox.every(isNumber)) return `${label} : zone du réseau illisible`
  if (network.edgeSections !== undefined && !edgeSectionsReadable(network.edgeSections)) return `${label} : débits du MTMD illisibles`
  if (sector.od === undefined || sector.od === null) {
    delete sector.od
    return null
  }
  try {
    sector.od = readSavedOd(sector.od)
  } catch (error) {
    return `${label} : matrice Origine-Destination illisible (${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')})`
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
  const badParam = paramMismatch(withDefaults, DEFAULT_DEMAND, '')
  if (badParam !== null) throw new Error(`Paramètres du projet illisibles${badParam ? ` (${badParam})` : ''}.`)
  return { sectors, groups, activeId: activeIdOf(activeId, sectors, groups), params: withDefaults, calibrate: Boolean(calibrate) }
}
