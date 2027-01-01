import { ANALYSIS_PERIOD_H, BPR_ALPHA, BPR_BETA, BUS_PCE, BUS_WAIT_HALF_INTERVAL_MIN, CONVERGENCE_VC, BUS_TIME_FACTOR, CAR_ACCESS_MIN, CONGESTED_VC, DETOUR, MAX_ITERATIONS, STOP_CRITICAL_GAP_S, STOP_FOLLOW_UP_S, TRUCK_ROUTE_FACTOR, WALK_TO_STOP_MIN } from './assign'
import { decayDefaultNote } from './commute'
import { decimalComma } from './decimal'
import { BUILDING_KIND_LABELS, CAR_OCCUPANCY } from './demand'
import { provenanceLabel } from './communityCounts'
import { CONFIDENCE_FORMULA, CONFIDENCE_LABELS, countConfidence, countDate } from './countConfidence'
import { CALIBRATION_FACTOR_MAX, CALIBRATION_FACTOR_MIN, EDGE_SECTION_MAX_ANGLE_DEG, EDGE_SECTION_MAX_M, MONTREAL_GRID_ROTATION_DEG, NODE_RADIUS_M, SEGMENT_RADIUS_M } from './counts'
import { SHARE_NEAR_STOPS, STOP_SNAP_M } from './gtfs'
import { odTotals, type OdMatrix } from './od'
import { studyCells } from './studyArea'
import { edgeVolumes, referenceZones } from './simulate'
import { applyEdits, SIGNAL_LOST_S } from './graph'
import { localDate, localDateOf } from './localDate'
import { BIKE_INFRA, RAMP_CAPACITY_FACTOR, ROAD_CLASSES, TRUCK_MIN_WEIGHT_T } from './roadClasses'
import {
  CALMING_KINDS,
  DEFAULT_CYCLE_S,
  DEFAULT_MAIN_GREEN,
  MODES,
  POLES,
  type BuildingKind,
  type CountSite,
  type DemandParams,
  type Edit,
  type HcmParams,
  type HourStats,
  type Mode,
  type Network,
  type RoadClass,
  type RunResult,
} from './types'

export type Cell = string | number | null

/** How the screen rounds a column. The CSV always keeps the full value. */
export type CellFormat = 'text' | 'int' | 'dec1'

export interface ReportColumn {
  label: string
  format: CellFormat
}

/** One table of the report. `id` names the CSV file. */
export interface ReportTable {
  id: string
  title: string
  columns: ReportColumn[]
  rows: Cell[][]
}

export interface ReportSector {
  name: string
  tile: { x: number; y: number }
  network: Network
  edits: Edit[]
  sites: CountSite[]
  /** Survey matrix of the sector, when one is imported. */
  od?: OdMatrix
}

export interface ReportInput {
  sector: ReportSector
  base: RunResult
  /** Null when the sector has no edit, or the scenario is not computed. */
  scenario: RunResult | null
  params: DemandParams
  calibrate: boolean
  now: Date
}

export interface Report {
  header: {
    sectorName: string
    tile: string
    importedAt: string // local date of the OSM import, YYYY-MM-DD
    reportDate: string
    countYears: number[]
    /** At least one count has no year. */
    undatedCounts: boolean
    /** One line per community count: name and provenance, keyed by the site id. */
    communityCounts: { id: string; text: string }[]
  }
  assumptions: ReportTable
  /** Readable list of the scenario's edits; null when there is no scenario. */
  changes: string[] | null
  /** 24 hours and the day total of the scenario, preceded by the current network's when there is a scenario. */
  hourly: ReportTable
  /** Scenario against the current network; null when there is no scenario. */
  comparison: ReportTable | null
  /** GEH per site and hour; null when the sector has no count. */
  validation: {
    table: ReportTable
    hoursUnder5: number
    hoursCompared: number
    unmatchedSites: string[]
  } | null
  /** Tables offered as CSV files. */
  csvTables: ReportTable[]
}

export const MODE_LABEL: Record<Mode, string> = { car: 'Voiture', bike: 'Vélo', transit: 'Autobus', truck: 'Camion' }

const col = (label: string, format: CellFormat = 'text'): ReportColumn => ({ label, format })

/** Name of a street by segment index, for edits that name a street of the imported network. */
function streetName(n: Network, segId: number): string {
  return (segId < n.segments.length ? n.segments[segId]?.name : '') || 'rue sans nom'
}

/** `cut` shortens each name the text holds: a street's, or the one a renaming gives. */
export function describeEdit(edit: Edit, n: Network, cut: (name: string) => string = (name) => name): string {
  const street = (segId: number) => cut(streetName(n, segId))
  switch (edit.kind) {
    case 'close':
      return `Fermer ${street(edit.segId)}`
    case 'delete':
      return `Supprimer ${street(edit.segId)}`
    case 'direction':
      return `${street(edit.segId)} : ${edit.direction === 'both' ? 'double sens' : 'sens unique'}`
    case 'lanes':
      return `${street(edit.segId)} : ${edit.lanes} voie${edit.lanes > 1 ? 's' : ''} par sens`
    case 'turnLanes':
      return `${street(edit.segId)} : voies de virage ${edit.forward ? 'du tracé' : 'inverses'} (${edit.left} gauche, ${edit.through} tout droit, ${edit.right} droite)`
    case 'speed':
      return `${street(edit.segId)} : ${edit.speedKmh} km/h`
    case 'bike':
      return `${street(edit.segId)} : ${edit.bike === 'none' ? 'sans aménagement cyclable' : BIKE_INFRA[edit.bike].label.toLowerCase()}`
    case 'add':
      return `Nouvelle rue (${ROAD_CLASSES[edit.roadClass].label.toLowerCase()})`
    case 'node':
      return edit.onSeg === null ? 'Nouveau point de rue' : `Nouvelle intersection sur ${street(edit.onSeg)}`
    case 'rename':
      return `Renommer une rue : ${cut(edit.name || 'sans nom')}`
    case 'reshape':
      return `Nouveau tracé pour ${street(edit.segId)}`
    case 'moveNode':
      return 'Déplacer une intersection'
    case 'deleteNode':
      return 'Supprimer une intersection'
    case 'removeBuilding':
      return 'Retirer un immeuble'
    case 'signal':
      return `Feu : cycle ${edit.cycleS} s, ${Math.round(edit.mainGreenShare * 100)} % à l’axe principal${edit.leftPhaseShare ? `, ${Math.round(edit.leftPhaseShare * 100)} % du cycle pour la gauche protégée` : ''}`
    case 'removeSignal':
      return 'Retirer un feu'
    case 'rightOnRed':
      return edit.allowed ? 'Permettre le virage à droite au feu rouge' : 'Interdire le virage à droite au feu rouge'
    case 'stops':
      if (!edit.yield && edit.yieldSegIds?.length && edit.segIds.length > 0) return `Arrêt ou cédez le passage sur ${edit.segIds.length} approche${edit.segIds.length > 1 ? 's' : ''}`
      if (edit.yield && edit.segIds.length > 0) return `Cédez le passage sur ${edit.segIds.length} approche${edit.segIds.length > 1 ? 's' : ''}`
      return edit.segIds.length === 0 ? 'Retirer les arrêts d’une intersection' : `Arrêt obligatoire sur ${edit.segIds.length} approche${edit.segIds.length > 1 ? 's' : ''}`
    case 'turn':
      return `${edit.allowed ? 'Permettre' : 'Interdire'} un virage de ${street(edit.fromSeg)} vers ${street(edit.toSeg)}`
  }
}

/** "Rue A / Rue B": the names of the streets meeting at a node, three at most, each through `cut`; '' when none is named. */
export function streetsAt(net: Network, node: number, cut: (name: string) => string = (name) => name): string {
  const names = new Set<string>()
  for (const s of net.segments) if ((s.from === node || s.to === node) && s.name) names.add(s.name)
  return [...names].slice(0, 3).map(cut).join(' / ')
}

/** The streets meeting at a node with its coordinates, or the coordinates alone when none is named. */
function nodeLabel(n: Network, node: number): string {
  const names = streetsAt(n, node)
  const point = n.nodes[node]
  const where = point ? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}` : `nœud ${node}`
  return names ? `${names} (${where})` : where
}

const PARAM_LABEL: Record<string, string> = {
  tripsPer100m2Home: 'Déplacements par jour pour 100 m² de logement',
  'attraction.residential': 'Attraction : 100 m² de logement',
  'attraction.commercial': 'Attraction : 100 m² de commerce',
  'attraction.industrial': 'Attraction : 100 m² d’industrie',
  'attraction.other': 'Attraction : 100 m² d’autre usage',
  'attraction.point': 'Attraction : un commerce ou bureau cartographié',
  maxBuildingFloorM2: 'Surface de plancher maximale comptée par immeuble (m²)',
  otherHomeShare: 'Part de logement des immeubles « autre »',
  edgeTrafficFactor: 'Trafic qui entre par les bords (multiplicateur)',
  rampEdgeFactor: 'Trafic de bord d’une bretelle, part du volume de sa classe',
  odWholeZoneShare: 'Matrice O-D : part dans le secteur à partir de laquelle une zone compte entière',
  outlierRatio: 'Écart maximal d’un site au recalage (rapport modèle / comptage)',
  distanceDecayPerKm: 'Décroissance de la demande par km',
  zoneSizeM: 'Taille d’une zone de demande (m)',
  hourlyProfile: 'Profil horaire des déplacements (0 h à 23 h)',
  outboundShare: 'Part des départs du domicile par heure (0 h à 23 h)',
  'modeConstants.car': 'Constante du choix modal : voiture',
  'modeConstants.bike': 'Constante du choix modal : vélo',
  'modeConstants.transit': 'Constante du choix modal : autobus',
  truckHourly: 'Multiplicateur de la part de camions par heure (0 h à 23 h)',
  truckPce: 'Équivalent voiture d’un camion',
  timeWeightPerMin: 'Poids d’une minute de trajet',
  bikeSpeedKmh: 'Vitesse à vélo (km/h)',
  busesPerHour: 'Autobus par heure et par ligne (0 h à 23 h)',
  walkAccessM: 'Marche jusqu’à l’arrêt (m)',
  'hcm.adjust': 'HCM : ajustements actifs (1 oui, 0 non)',
  'hcm.baseSaturation': 'HCM : débit de saturation par voie à un feu (véh./h)',
  'hcm.allWayStopFlow': 'HCM : débit d’un arrêt toutes directions (véh./h par voie)',
  'hcm.referenceLaneWidthM': 'HCM : largeur de voie de référence (m)',
  'hcm.parkingManeuversPerHour': 'HCM : manœuvres de stationnement par heure',
  'hcm.stopGaps.right.criticalGapS': 'HCM : intervalle critique à un arrêt, virage à droite (s)',
  'hcm.stopGaps.right.followUpS': 'HCM : intervalle de suivi à un arrêt, virage à droite (s)',
  'hcm.stopGaps.through.criticalGapS': 'HCM : intervalle critique à un arrêt, tout droit (s)',
  'hcm.stopGaps.through.followUpS': 'HCM : intervalle de suivi à un arrêt, tout droit (s)',
  'hcm.stopGaps.left.criticalGapS': 'HCM : intervalle critique à un arrêt, virage à gauche (s)',
  'hcm.stopGaps.left.followUpS': 'HCM : intervalle de suivi à un arrêt, virage à gauche (s)',
  throughShare: 'Part du trafic de bord qui traverse le secteur (0 à 1)',
  levelCrossingDelayS: 'Attente à un passage à niveau (s)',
  'valueOfTime.driverPerHour': 'Valeur d’une heure de conducteur ($/h)',
  'valueOfTime.passengerPerHour': 'Valeur d’une heure de passager ($/h)',
  'valueOfTime.carCostPerKm': 'Coût par kilomètre d’une voiture ($/km)',
  ...Object.fromEntries(Object.entries(CONFIDENCE_LABELS).map(([path, label]) => [`countConfidence.${path}`, `Confiance d’un comptage : ${label.charAt(0).toLowerCase()}${label.slice(1)}`])),
}

const HCM_ADJUST_LABEL = 'HCM : ajustements actifs'
const lower = (label: string | undefined) => label?.toLowerCase()

/**
 * French label of a flattened parameter path. Fields keyed by pole, calming device, truck class or landuse
 * get theirs from that key; `landuseKinds` keys are free text from the panel. An unknown path still gets a
 * readable label, never the path alone.
 */
function paramLabel(path: string): string {
  if (Object.hasOwn(PARAM_LABEL, path)) return PARAM_LABEL[path]
  const dot = path.indexOf('.')
  const prefix = dot < 0 ? path : path.slice(0, dot)
  const key = path.slice(dot + 1)
  if (dot > 0) {
    if (prefix === 'truckShare') {
      const truckClass = ROAD_CLASSES[key as RoadClass]
      if (truckClass) return `Part de camions : ${truckClass.label.toLowerCase()}`
    }
    const pole = lower(POLES.find((p) => p.kind === key)?.label)
    if (prefix === 'attraction' && pole) return `Attraction d’un lieu : ${pole} (poids relatif)`
    if (prefix === 'poleProfiles' && pole) return `Rythme des déplacements : ${pole} (poids par heure, 0 h à 23 h)`
    const calming = lower(CALMING_KINDS.find((c) => c.kind === key)?.label)
    if (prefix === 'calmingSpeedKmh' && calming) return `Vitesse sur une rue apaisée : ${calming} (km/h)`
    if (prefix === 'landuseKinds') return `Type donné à un bâtiment sans type, landuse « ${key} »`
  }
  return `Autre paramètre : ${path.split('.').join(' › ')}`
}

/** The `hcm.*` fields that only count when `hcm.adjust` is 1: the width and parking factors and the gap of each stop movement. */
const HCM_ADJUSTED = (path: string) => path === 'hcm.referenceLaneWidthM' || path === 'hcm.parkingManeuversPerHour' || path.startsWith('hcm.stopGaps.')

/** Every field of the parameters, nested ones included, so a new field never goes missing from the report. */
function flatten(value: unknown, path: string, out: [string, unknown][]) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out)
  } else out.push([path, value])
}

const percent = (share: number) => `${Math.round(share * 100)} %`

export { decimalComma }

const SIGNAL_SOURCE_LABEL = { osm: 'OpenStreetMap', montreal: 'liste de Montréal', manual: 'modification ou import CSV' } as const
const series = (values: number[]) => values.map(decimalComma).join(' | ')

function assumptionRows(input: ReportInput): Cell[][] {
  const { sector, base, params, calibrate } = input
  const rows: Cell[][] = []
  const flat: [string, unknown][] = []
  flatten(params, '', flat)
  for (const [path, value] of flat) {
    const note =
      HCM_ADJUSTED(path) && !params.hcm.adjust
        ? `Sans effet tant que « ${HCM_ADJUST_LABEL} » vaut 0`
        : path === 'distanceDecayPerKm'
          ? decayDefaultNote()
          : path.startsWith('countConfidence.')
            ? `Sans effet sur le calcul du trafic. Confiance = ${CONFIDENCE_FORMULA}`
            : ''
    const shown = path.startsWith('landuseKinds.') ? (BUILDING_KIND_LABELS[value as BuildingKind] ?? (value as Cell)) : Array.isArray(value) ? series(value as number[]) : (value as Cell)
    rows.push(['Demande et choix modal', paramLabel(path), shown, note])
  }
  rows.push(['Demande et choix modal', 'Personnes par voiture', CAR_OCCUPANCY, 'Constante du modèle'])
  rows.push(...odRows(sector.network, sector.od, params))
  rows.push(...edgeRows(sector.network, params))
  rows.push(['Calibration', 'Recaler la demande sur les comptages', calibrate ? 'oui' : 'non', ''])
  const off = calibrate ? '' : 'Non appliqués'
  rows.push(['Calibration', 'Facteurs de calibration du trafic de transit (0 h à 23 h)', series(base.calibrationFactors.through), off])
  rows.push(['Calibration', 'Facteurs de calibration des déplacements locaux (0 h à 23 h)', series(base.calibrationFactors.local), off])

  const n = sector.network
  rows.push(['Feux', 'Valeurs par défaut', `cycle ${DEFAULT_CYCLE_S} s, ${percent(DEFAULT_MAIN_GREEN)} de vert à l’axe principal`, 'Utilisées quand la minuterie n’est pas connue'])
  for (const s of n.signals) {
    const isDefault = s.cycleS === DEFAULT_CYCLE_S && s.mainGreenShare === DEFAULT_MAIN_GREEN
    rows.push(['Feux', nodeLabel(n, s.node), `cycle ${s.cycleS} s, ${percent(s.mainGreenShare)} de vert à l’axe principal`, `${isDefault ? 'Valeur par défaut' : 'Valeur ajustée'}, source : ${SIGNAL_SOURCE_LABEL[s.source ?? 'osm']}`])
  }
  for (const s of n.stops ?? []) {
    const yields = s.yield ? s.segIds.length : (s.yieldSegIds?.length ?? 0)
    const approaches = (count: number, control: string) => (count > 0 ? [`${count} approche${count > 1 ? 's' : ''} ${control}`] : [])
    rows.push(['Arrêts', nodeLabel(n, s.node), [...approaches(s.segIds.length - yields, 'à l’arrêt'), ...approaches(yields, 'en cédez-le-passage')].join(', '), ''])
  }
  for (const b of n.turnBans ?? []) {
    rows.push(['Virages interdits', nodeLabel(n, b.node), `de ${streetName(n, b.fromSeg)} vers ${streetName(n, b.toSeg)}`, ''])
  }
  rows.push(...engineConstantRows(params.hcm))
  rows.push(['Sources', 'Réseau, immeubles et feux', '© les contributeurs d’OpenStreetMap', 'ODbL 1.0, openstreetmap.org/copyright'])
  for (const a of n.gtfs?.agencies ?? []) rows.push(['Sources', `Horaires d’autobus : ${a.name}`, `fichier du ${a.fileDate}, jour de service ${a.serviceDate}`, a.attribution])
  return rows
}

/** Where the demand comes from: the imported matrix with the totals the Origin-Destination panel shows, or the gravity model alone. */
function odRows(network: Network, od: OdMatrix | undefined, params: DemandParams): Cell[][] {
  const section = 'Demande'
  if (!od) return [[section, 'Matrice Origine-Destination', 'aucune', 'Toute la demande vient du modèle gravitaire, d’après les immeubles du secteur']]
  const totals = odTotals(referenceZones(network, params), od, studyCells(network), params.odWholeZoneShare)
  const day = 'Par jour, sur le réseau de référence'
  const rows: Cell[][] = [
    [section, 'Matrice Origine-Destination : source', od.source, ''],
    [section, 'Matrice Origine-Destination : année de l’enquête', od.year, ''],
    [section, 'Matrice Origine-Destination : date d’import', localDateOf(od.importedAt), ''],
    [section, 'Matrice Origine-Destination : zones', od.zones.length, ''],
    [section, 'Matrice Origine-Destination : lignes', od.rows.length, ''],
    [section, 'Déplacements entre cellules du secteur (personnes)', Math.round(totals.persons), day],
    [section, 'Voitures échangées avec l’extérieur', Math.round(totals.cars), day],
    [section, 'Déplacements écartés', Math.round(totals.ignored), 'Marche, autres modes, même cellule, échanges avec l’extérieur autrement qu’en voiture ou sans porte ouverte, zones sans immeuble'],
  ]
  if (totals.parts.length > 0) {
    rows.push([section, 'Zones coupées par le bord du secteur (part gardée)', totals.parts.map((p) => `${p.id} ${(p.part * 100).toFixed(1).replace('.', ',')} %`).join(' | '), 'Zones plus grandes que le secteur'])
  }
  return rows
}

/** Where the volume entering at each edge of the sector comes from: the MTMD DJMA of the section, or the class of the road. */
function edgeRows(network: Network, params: DemandParams): Cell[][] {
  const section = 'Volumes de bord'
  const volumes = [...edgeVolumes(applyEdits(network, []), params)]
  const mtmd = volumes.filter(([, v]) => v.section)
  const byClass = 'Voies de la classe au plus, multipliées par le trafic de bord par voie de la classe, et par le coefficient bretelle sur une bretelle'
  if (!network.edgeSections) return [[section, 'Source', 'calcul par classe', `Débits du MTMD non lus pour ce secteur. ${byClass}`]]
  const rows: Cell[][] = [
    [section, 'Source', `DJMA du MTMD : ${mtmd.length} entrée${mtmd.length > 1 ? 's' : ''} ; calcul par classe : ${volumes.length - mtmd.length}`, `Une entrée prend la moitié de la DJMA de la section la plus proche, à moins de ${EDGE_SECTION_MAX_M} m et à moins de ${EDGE_SECTION_MAX_ANGLE_DEG}° de sa direction. À distance égale : l’année la plus récente, puis la DJMA la plus élevée, puis le premier identifiant. Ailleurs : ${byClass.toLowerCase()}`],
  ]
  for (const [node, v] of mtmd) rows.push([section, nodeLabel(network, node), Math.round(v.daily), `Véhicules par jour et par sens, DJMA ${v.section!.year ?? ''} du MTMD / 2, section ${v.section!.name}`])
  return rows
}

/** Defaults and constants of the engine that shape the result, read from the engine itself so the report cannot drift from it. */
function engineConstantRows(hcm: HcmParams): Cell[][] {
  const note = 'Constante du modèle'
  const rows: Cell[][] = []
  for (const [key, spec] of Object.entries(ROAD_CLASSES)) {
    const value = [
      `vitesse par défaut ${spec.speedKmh} km/h`,
      `${spec.lanesPerDirection} voie${spec.lanesPerDirection > 1 ? 's' : ''} par sens par défaut`,
      `capacité ${spec.capacityPerLane} véh./h par voie`,
      `trafic d’entrée ${spec.edgeDailyPerLane} véh./j par voie`,
      Number.isFinite(spec.bikeStress) ? `effort à vélo en circulation mixte ×${decimalComma(spec.bikeStress)}` : 'vélo interdit',
    ].join(', ')
    rows.push(['Types de rue', `${spec.label} (${key})`, value, 'Valeurs utilisées quand OpenStreetMap ne donne pas l’information'])
  }
  for (const [key, spec] of Object.entries(BIKE_INFRA)) {
    rows.push(['Aménagements cyclables', `${spec.label} (${key})`, spec.stress === null ? 'effort du type de rue' : `effort ×${decimalComma(spec.stress)}`, note])
  }
  if (!hcm.adjust) {
    const fallback = `${note}, repli utilisé parce que « ${HCM_ADJUST_LABEL} » vaut 0`
    rows.push(['Arrêts', 'Intervalle critique (s)', STOP_CRITICAL_GAP_S, fallback], ['Arrêts', 'Intervalle de suivi (s)', STOP_FOLLOW_UP_S, fallback])
  }
  rows.push(
    ['Camions', 'Poids maximal en dessous duquel les camions sont exclus (t)', TRUCK_MIN_WEIGHT_T, note],
    ['Camions', 'Facteur de temps sur une route de camions', TRUCK_ROUTE_FACTOR, note],
    ['Feux', 'Temps perdu par cycle (s)', SIGNAL_LOST_S, note],
    ['Affectation', 'Période d’analyse du retard (h)', ANALYSIS_PERIOD_H, note],
    ['Affectation', 'Rapport débit/capacité d’un tronçon saturé', CONGESTED_VC, note],
    ['Affectation', 'Équivalent voiture d’un autobus', BUS_PCE, note],
    ['Affectation', 'Temps d’accès à la voiture (min)', CAR_ACCESS_MIN, note],
    ['Affectation', 'Temps de marche jusqu’à l’arrêt (min)', WALK_TO_STOP_MIN, note],
    ['Affectation', 'Facteur de temps d’un autobus', BUS_TIME_FACTOR, note],
    ['Affectation', 'Détour routier d’un autobus à horaire GTFS (distance routière sur distance à vol d’oiseau)', DETOUR, note],
    ['Affectation', 'Itérations de l’affectation', MAX_ITERATIONS, note],
    ['Affectation', 'Coefficient α de la fonction temps-débit BPR', BPR_ALPHA, note],
    ['Affectation', 'Exposant β de la fonction temps-débit BPR', BPR_BETA, note],
    ['Affectation', 'Seuil de convergence : rapport débit/capacité en dessous duquel l’affectation s’arrête', CONVERGENCE_VC, note],
    ['Affectation', 'Attente d’un autobus : demi-intervalle de 60 min (min, divisé par les passages par heure)', BUS_WAIT_HALF_INTERVAL_MIN, note],
    ['Affectation', 'Facteur de capacité d’une bretelle', RAMP_CAPACITY_FACTOR, note],
    ['Comptages', 'Borne inférieure des facteurs de calibration', CALIBRATION_FACTOR_MIN, note],
    ['Comptages', 'Borne supérieure des facteurs de calibration', CALIBRATION_FACTOR_MAX, note],
    ['Import GTFS', 'Distance d’accrochage d’un arrêt au réseau (m)', STOP_SNAP_M, `${note}, utilisée seulement à l’import`],
    ['Import GTFS', 'Part d’arrêts proches du réseau pour qu’une ligne s’y appuie', SHARE_NEAR_STOPS, `${note}, utilisée seulement à l’import`],
    ['Comptages', 'Rayon d’appariement à une intersection (m)', NODE_RADIUS_M, 'Au-delà, le site est non apparié'],
    ['Comptages', 'Rayon d’appariement à un tronçon (m)', SEGMENT_RADIUS_M, 'Au-delà, le site est non apparié'],
    ['Comptages', 'Rotation de la grille de rues (°)', MONTREAL_GRID_ROTATION_DEG, 'Décide la direction des approches des comptages de Montréal et des codes de mouvement dans l’agglomération de Montréal'],
  )
  return rows
}

const hourCols = (): ReportColumn[] => [
  col('Réseau'),
  col('Heure', 'int'),
  ...MODES.flatMap((m) => [col(`${MODE_LABEL[m]} : déplacements`, 'int'), col(`${MODE_LABEL[m]} : durée moyenne (min)`, 'dec1'), col(`${MODE_LABEL[m]} : véh.-km`, 'int')]),
  col('Retard des voitures (véh.-h)', 'dec1'),
  col('Tronçons saturés', 'int'),
  col('Déplacements impossibles', 'int'),
]

const hourRow = (label: string, h: HourStats): Cell[] => [
  label,
  h.hour,
  ...MODES.flatMap((m) => [h.modes[m].trips, h.modes[m].avgMinutes, h.modes[m].vehKm]),
  h.carDelayHours,
  h.congestedSlots,
  h.unservedTrips,
]

export interface DayTotals {
  trips: Record<Mode, number>
  /** Trip-weighted average minutes over the day. */
  avgMinutes: Record<Mode, number>
  vehKm: Record<Mode, number>
  carDelayHours: number
  congestedSlots: number
  unservedTrips: number
}

export function dayTotals(hours: HourStats[]): DayTotals {
  const total = (pick: (h: HourStats) => number) => hours.reduce((s, h) => s + pick(h), 0)
  const perMode = (pick: (h: HourStats, m: Mode) => number) =>
    Object.fromEntries(MODES.map((m) => [m, total((h) => pick(h, m))])) as Record<Mode, number>
  const trips = perMode((h, m) => h.modes[m].trips)
  const minutes = perMode((h, m) => h.modes[m].trips * h.modes[m].avgMinutes)
  return {
    trips,
    avgMinutes: Object.fromEntries(MODES.map((m) => [m, trips[m] > 0 ? minutes[m] / trips[m] : 0])) as Record<Mode, number>,
    vehKm: perMode((h, m) => h.modes[m].vehKm),
    carDelayHours: total((h) => h.carDelayHours),
    congestedSlots: total((h) => h.congestedSlots),
    unservedTrips: total((h) => h.unservedTrips),
  }
}

const totalsRow = (label: string, t: DayTotals): Cell[] => [
  label,
  'Journée',
  ...MODES.flatMap((m) => [t.trips[m], t.avgMinutes[m], t.vehKm[m]]),
  t.carDelayHours,
  t.congestedSlots,
  t.unservedTrips,
]

/** Relative change in percent; null when the base is 0 (nothing to divide by). */
export function relativeChange(base: number, value: number): number | null {
  return base === 0 ? null : ((value - base) / base) * 100
}

function comparisonTable(base: DayTotals, scenario: DayTotals): ReportTable {
  const metrics: { label: string; format: CellFormat; pick: (t: DayTotals) => number }[] = [
    ...MODES.flatMap((m) => [
      { label: `${MODE_LABEL[m]} : déplacements`, format: 'int' as const, pick: (t: DayTotals) => t.trips[m] },
      { label: `${MODE_LABEL[m]} : durée moyenne (min)`, format: 'dec1' as const, pick: (t: DayTotals) => t.avgMinutes[m] },
      { label: `${MODE_LABEL[m]} : véh.-km`, format: 'int' as const, pick: (t: DayTotals) => t.vehKm[m] },
    ]),
    { label: 'Retard des voitures (véh.-h)', format: 'dec1', pick: (t) => t.carDelayHours },
    { label: 'Tronçons saturés (tronçons-heures)', format: 'int', pick: (t) => t.congestedSlots },
    { label: 'Déplacements impossibles', format: 'int', pick: (t) => t.unservedTrips },
  ]
  return {
    id: 'comparaison',
    title: 'Scénario comparé au réseau actuel, journée complète',
    columns: [col('Indicateur'), col('Réseau actuel', 'dec1'), col('Scénario', 'dec1'), col('Écart', 'dec1'), col('Écart relatif (%)', 'dec1')],
    rows: metrics.map((m) => {
      const a = m.pick(base)
      const b = m.pick(scenario)
      return [m.label, a, b, b - a, relativeChange(a, b)]
    }),
  }
}

function validation(input: ReportInput): Report['validation'] {
  const { sector, base, params, now } = input
  if (sector.sites.length === 0) return null
  const fits = new Map(base.fits.map((f) => [f.siteId, f]))
  const hours = Array.from({ length: 24 }, (_, h) => h)
  let under = 0
  let compared = 0
  const unmatched: string[] = []
  const rows: Cell[][] = sector.sites.map((site) => {
    const fit = fits.get(site.id)
    const matched = Boolean(fit?.matched)
    if (!matched) unmatched.push(site.name)
    const geh = matched ? fit?.geh ?? null : null
    for (const g of geh ?? []) {
      if (g === null || g === undefined) continue
      compared++
      if (g < 5) under++
    }
    const c = countConfidence(site, params.countConfidence, now)
    return [site.name, c.source, c.date, c.method, c.text, matched ? 'oui' : 'non', matched && fit ? fit.distanceM : null, ...hours.map((h) => geh?.[h] ?? null)]
  })
  return {
    table: {
      id: 'geh',
      title: 'Validation contre les comptages : GEH des voitures par site et par heure',
      columns: [col('Site'), col('Source'), col('Date du comptage'), col('Méthode'), col('Confiance'), col('Apparié au réseau'), col('Distance (m)', 'int'), ...hours.map((h) => col(`${h} h`, 'dec1'))],
      rows,
    },
    hoursUnder5: under,
    hoursCompared: compared,
    unmatchedSites: unmatched,
  }
}

export function buildReport(input: ReportInput): Report {
  const { sector, base, scenario, now } = input
  const years = [...new Set(sector.sites.map((s) => countDate(s).year).filter((y): y is number => y !== null))].sort((a, b) => a - b)

  const hourly: ReportTable = {
    id: 'indicateurs',
    title: 'Indicateurs par heure et par mode, avec le total de la journée',
    columns: hourCols(),
    rows: [
      ...base.hours.map((h) => hourRow('Réseau actuel', h)),
      totalsRow('Réseau actuel', dayTotals(base.hours)),
      ...(scenario ? [...scenario.hours.map((h) => hourRow('Scénario', h)), totalsRow('Scénario', dayTotals(scenario.hours))] : []),
    ],
  }
  const baseTotals = dayTotals(base.hours)
  const val = validation(input)
  const assumptions: ReportTable = {
    id: 'hypotheses',
    title: 'Hypothèses du calcul',
    columns: [col('Section'), col('Paramètre'), col('Valeur'), col('Remarque')],
    rows: assumptionRows(input),
  }
  const comparison = scenario ? comparisonTable(baseTotals, dayTotals(scenario.hours)) : null

  return {
    header: {
      sectorName: sector.name,
      tile: `${sector.tile.x}:${sector.tile.y}`,
      importedAt: localDateOf(sector.network.importedAt),
      reportDate: localDate(now),
      countYears: years,
      undatedCounts: sector.sites.some((s) => countDate(s).year === null),
      communityCounts: sector.sites.flatMap((s) => (s.provenance ? [{ id: s.id, text: `${s.name}, ${provenanceLabel(s.provenance)}` }] : [])),
    },
    assumptions,
    changes: scenario ? sector.edits.map((e) => describeEdit(e, sector.network)) : null,
    hourly,
    comparison,
    validation: val,
    csvTables: [hourly, ...(comparison ? [comparison] : []), ...(val ? [val.table] : []), assumptions],
  }
}

// CSV for Excel in French: semicolon separator, decimal comma, UTF-8 with a byte order mark.

export const CSV_SEPARATOR = ';'
const BOM = '\uFEFF'

// Excel reads a cell that starts with one of these as a formula, and street or site names come from outside sources.
const FORMULA_START = /^[=+\-@\t\r\n]/

export function csvField(cell: Cell): string {
  if (cell === null) return ''
  const text = typeof cell === 'number' ? (Number.isFinite(cell) ? decimalComma(cell) : '') : cell.replace(FORMULA_START, "'$&")
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(table: ReportTable): string {
  const lines = [table.columns.map((c) => csvField(c.label)), ...table.rows.map((r) => r.map(csvField))]
  return BOM + lines.map((l) => l.join(CSV_SEPARATOR)).join('\r\n') + '\r\n'
}

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

/** `<secteur>-<tableau>-<date>.csv` */
export const csvFileName = (sectorName: string, tableId: string, date: string) => `${slug(sectorName) || 'secteur'}-${tableId}-${date}.csv`
