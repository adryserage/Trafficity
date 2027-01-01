import { create } from 'zustand'
import { DEFAULT_DEMAND } from '../engine/demand'
import { applyEdits, type ScenarioNetwork } from '../engine/graph'
import type { OdMatrix } from '../engine/od'
import type { CountSite, DemandParams, Edit, LngLat, Network, RunResult } from '../engine/types'
import { DEFAULT_IDM, type IdmParams } from '../ui/idm'
import { groupsEnabled } from './group'
import { sameTarget } from './sameTarget'
import type { Tile } from './tiles'

/** What the app is busy with. Imports and downloads run one at a time. */
export type Job =
  | { kind: 'idle' }
  | { kind: 'busy'; label: string; share: number | null }
  | { kind: 'failed'; message: string }

/** What the road colours show. Statistics always cover all three modes. */
export type MapView = 'car' | 'bike' | 'bus' | 'delta' | 'los'
export type Tool = 'select' | 'addRoad' | 'addSignal' | 'addStop' | 'moveNode' | 'reshape'

/** The tabs of the left panel, one per step of the work. */
export type SidebarTab = 'secteur' | 'scenario' | 'resultats' | 'donnees'

/** Where a road being drawn starts or ends: an existing node, a cut in a street, or a new dead end. */
export type Anchor =
  | { kind: 'node'; ref: number; at: LngLat }
  | { kind: 'cut'; segRef: number; at: LngLat }
  | { kind: 'free'; at: LngLat }

export interface RoadDraft {
  start: Anchor
  via: LngLat[]
}

export type Selection =
  | { kind: 'segment'; id: number }
  | { kind: 'node'; id: number }
  | { kind: 'building'; id: number }
  | null

export interface Sector {
  id: string
  name: string
  tile: Tile
  network: Network
  edits: Edit[]
  sites: CountSite[]
  /** Le téléchargement des immeubles a échoué : on ne le relance pas seul au prochain démarrage. */
  contextFailed?: boolean
  /** Imported Origin-Destination matrix, cut to the sector; without it the gravity model makes all the demand. */
  od?: OdMatrix
  /** Its timetables were removed by hand: no preload puts them back. A zip imported afterwards clears it. */
  gtfsRemoved?: true
}

/** Contiguous sectors studied as one network, with one simulation. Its id is `groupId(members)` and its tile that of its first member. */
export interface SectorGroup extends Sector {
  /** Ids of the member sectors, sorted, 2 to 10. */
  members: string[]
  /** What the group did not take from its sectors: edits with no match, matrices and timetables to import again, the city's signals when they failed. */
  notices: string[]
}

export interface SectorRun {
  base: RunResult | null
  scenario: RunResult | null
  /** Inputs each result was computed from; a mismatch means it is out of date. */
  baseInputs: string
  scenarioInputs: string
  running: boolean
  /** Share of the day computed so far while running, 0 to 1. */
  progress: number
  error: string | null
  /** Notice about a partial import (for example the city's signals missing); a recalculation never clears it. */
  warning: string | null
  /** Download of buildings, shops and bus routes: share received, or null when not loading. */
  context: number | null
  /** Wait message while the OSM servers are busy during that download, shown in place of its label; null otherwise. */
  contextWait: string | null
  /** Streets of the neighbouring cells: cells loaded out of those to load, or null when not loading. */
  neighbors: { done: number; total: number } | null
}

export interface Project {
  sectors: Sector[]
  groups: SectorGroup[]
  activeId: string | null
  params: DemandParams
  calibrate: boolean
}

interface State extends Project {
  runs: Record<string, SectorRun>
  job: Job
  /** Open tab of the left panel. Never saved. */
  tab: SidebarTab
  hour: number
  view: MapView
  /** Pedestrian crossings layer on the map. */
  showCrossings: boolean
  tool: Tool
  selection: Selection
  /** The intersection being moved. */
  pendingNode: number | null
  /** The road being drawn, from its first click. */
  draft: RoadDraft | null
  /** Reference of the street whose shape is being redrawn. */
  reshapeSeg: number | null
  /** Animation speed: simulated seconds per real second. */
  speed: number
  /** Car-following model of the animation. Not saved with the project and never a reason to recompute. */
  idm: IdmParams
  pickedTile: Tile | null
  /** Sectors picked to study together, in id order. Never saved. */
  groupSelection: string[]
  playing: boolean
  mapReady: boolean
  /** The project saved in the browser could not be read at startup and its notice is open. Never saved. */
  unreadable: boolean
  /** The vehicle paths of the result shown could not be read, so the map has no vehicles. Never saved. */
  animationFailed: boolean
  /** When the report was opened (ISO date); null while it is closed. */
  reportAt: string | null
  /** Load the 8 neighbouring cells in the background and read their counts for calibration. Not saved in the project file. */
  neighborRing: boolean
  set: (patch: Partial<State>) => void
  updateSector: (id: string, patch: Partial<Sector>) => void
  addEdit: (edit: Edit) => void
  addEdits: (id: string | null, edits: Edit[]) => void
  removeEdit: (index: number) => void
}

export const EMPTY_RUN: SectorRun = { base: null, scenario: null, baseInputs: '', scenarioInputs: '', running: false, progress: 0, error: null, warning: null, context: null, contextWait: null, neighbors: null }

/** No road, new shape or move in progress. */
export const NO_DRAWING = { tool: 'select', draft: null, pendingNode: null, reshapeSeg: null } as const

export const useStore = create<State>((set, get) => ({
  sectors: [],
  groups: [],
  activeId: null,
  params: DEFAULT_DEMAND,
  calibrate: true,
  runs: {},
  job: { kind: 'idle' },
  tab: 'secteur',
  hour: 8,
  view: 'car',
  showCrossings: true,
  tool: 'select',
  selection: null,
  pendingNode: null,
  draft: null,
  reshapeSeg: null,
  speed: 2,
  idm: DEFAULT_IDM,
  pickedTile: null,
  groupSelection: [],
  playing: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  mapReady: false,
  unreadable: false,
  animationFailed: false,
  reportAt: null,
  neighborRing: true,
  set: (patch) => set(patch),
  updateSector: (id, patch) => set((s) => patchUnit(s, id, () => patch)),
  addEdit: (edit) => get().addEdits(get().activeId, [edit]),
  addEdits: (id, edits) => set((s) => patchUnit(s, id, (u) => ({ edits: edits.reduce((list, edit) => [...list.filter((e) => !sameTarget(e, edit)), edit], u.edits) }))),
  removeEdit: (index) => set((s) => patchUnit(s, s.activeId, (u) => ({ edits: u.edits.filter((_, i) => i !== index) }))),
}))

// A square picked on the map is imported from one tab, and the instructions of a tool are in another: open the one needed.
useStore.subscribe((s, prev) => {
  if (s.pickedTile && s.pickedTile !== prev.pickedTile) s.set({ tab: 'secteur' })
  else if (s.tool !== 'select' && s.tool !== prev.tool) s.set({ tab: 'scenario' })
})

// The road, the new shape or the move in progress names elements of the sector under study: it ends with it. So does the message about its vehicle paths.
useStore.subscribe((s, prev) => {
  if (s.activeId === prev.activeId) return
  if (s.animationFailed) s.set({ animationFailed: false })
  if (s.draft || s.pendingNode !== null || s.reshapeSeg !== null) s.set(NO_DRAWING)
})

/** Changes the sector or the group `id`. */
function patchUnit(s: State, id: string | null, patch: (unit: Sector) => Partial<Sector>): Partial<State> {
  const units = patchUnits(s, id, patch)
  const [before, after] = [activeSector(s), activeSector({ ...s, ...units })]
  return before && after && before.edits !== after.edits ? { ...units, ...follow(s, before, after) } : units
}

/**
 * The selection and the drawing in progress, after a change of the edits. Both name elements by their number in the scenario
 * network, and a cut or a road undone shifts the next ones: each keeps its element, or goes with it.
 */
function follow(s: State, before: Sector, after: Sector): Partial<State> {
  const { selection, pendingNode, reshapeSeg, draft } = s
  if ((!selection || selection.kind === 'building') && pendingNode === null && reshapeSeg === null && !draft) return {}
  const old = scenarioNetwork(before)
  const net = scenarioNetwork(after)
  const node = (id: number) => net.nodeRefs.indexOf(old.nodeRefs[id])
  const segment = (ref: number | undefined) => net.segments.findIndex((sg) => sg.ref === ref)
  const patch: Partial<State> = {}
  if (selection && selection.kind !== 'building') {
    const id = selection.kind === 'node' ? node(selection.id) : segment(old.segments[selection.id]?.ref)
    // The same object when nothing moved: a new one would take the focus to the card.
    if (id !== selection.id) patch.selection = id === -1 ? null : { ...selection, id }
  }
  const start = draft?.start
  const lost =
    (reshapeSeg !== null && segment(reshapeSeg) === -1) ||
    (start?.kind === 'node' && !net.nodeRefs.includes(start.ref)) ||
    (start?.kind === 'cut' && segment(start.segRef) === -1) ||
    (pendingNode !== null && node(pendingNode) === -1)
  if (lost) return { ...patch, ...NO_DRAWING }
  return pendingNode === null ? patch : { ...patch, pendingNode: node(pendingNode) }
}

function patchUnits(s: Project, id: string | null, patch: (unit: Sector) => Partial<Sector>): Partial<Project> {
  if (s.groups.some((g) => g.id === id)) return { groups: s.groups.map((g) => (g.id === id ? { ...g, ...patch(g) } : g)) }
  return { sectors: s.sectors.map((sc) => (sc.id === id ? { ...sc, ...patch(sc) } : sc)) }
}

/** The sector or the group under study. A group counts only while groups are enabled. */
export const activeSector = (s: Pick<State, 'sectors' | 'groups' | 'activeId'>): Sector | null =>
  s.sectors.find((sc) => sc.id === s.activeId) ?? (groupsEnabled() ? s.groups.find((g) => g.id === s.activeId) : undefined) ?? null

let shown: { network: Network; edits: Edit[]; net: ScenarioNetwork } | null = null

/** The network of a sector with its edits, computed once for the map, the card, the list of streets and the tooltips. Read only. */
export function scenarioNetwork({ network, edits }: Pick<Sector, 'network' | 'edits'>): ScenarioNetwork {
  if (shown?.network !== network || shown.edits !== edits) shown = { network, edits, net: applyEdits(network, edits) }
  return shown.net
}

export const activeRun = (s: Pick<State, 'runs' | 'activeId'>) => (s.activeId ? s.runs[s.activeId] ?? EMPTY_RUN : EMPTY_RUN)
