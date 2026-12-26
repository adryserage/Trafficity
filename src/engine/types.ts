export type RoadClass =
  | 'motorway'
  | 'trunk'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'unclassified'
  | 'residential'
  | 'living_street'
  | 'cycleway'

export type Mode = 'car' | 'bike' | 'transit' | 'truck'
export const MODES: Mode[] = ['car', 'bike', 'transit', 'truck']

/** The modes people choose between. Trucks carry goods, so they follow their own demand and are not part of the choice. */
export type PersonMode = Exclude<Mode, 'truck'>
export const PERSON_MODES: PersonMode[] = ['car', 'bike', 'transit']

/** Heavy trucks on a segment: `banned` (hgv=no or a weight limit), `route` (a designated truck route, preferred), or `allowed`. */
export type TruckAccess = 'allowed' | 'banned' | 'route'

/** Cycling facility along a segment. `path` is a separate cycleway with no cars. */
export type BikeInfra = 'none' | 'lane' | 'track' | 'path'

/** Traffic-calming device on a street, from OSM `traffic_calming`. `other` covers any value we do not tell apart. */
export type CalmingKind = 'bump' | 'table' | 'cushion' | 'chicane' | 'other'

export const CALMING_KINDS: { kind: CalmingKind; label: string }[] = [
  { kind: 'bump', label: 'Dos d’âne' },
  { kind: 'table', label: 'Table de ralentissement' },
  { kind: 'cushion', label: 'Coussin' },
  { kind: 'chicane', label: 'Chicane ou saillie' },
  { kind: 'other', label: 'Autre apaisement' },
]

export type BuildingKind = 'residential' | 'commercial' | 'industrial' | 'other'

/** Mapped places whose trips follow their own daily rhythm. */
export type PoleKind = 'school' | 'college' | 'university' | 'hospital'

export const POLES: { kind: PoleKind; label: string }[] = [
  { kind: 'school', label: 'École' },
  { kind: 'college', label: 'Cégep ou collège' },
  { kind: 'university', label: 'Université' },
  { kind: 'hospital', label: 'Hôpital' },
]
/** What OpenStreetMap says a point is: one of the poles, or any other shop, office or service. */
export type ActivityKind = PoleKind | 'other'

export interface ActivityPoint {
  at: LngLat
  kind: ActivityKind
}

export type LngLat = [number, number]

/** A road section of the Ministère des Transports et de la Mobilité durable with its DJMA (both directions, cars per day). */
export interface EdgeSection {
  id: string
  name: string
  daily: number
  year: number | null
  lines: LngLat[][]
}

export interface RoadNode {
  lon: number
  lat: number
  /** True where a road leaves the sector: traffic enters and exits the study area here. */
  gateway: boolean
}

/** Lanes of one direction that allow each movement at the next intersection. A lane may count for several. */
export interface TurnLanes {
  left: number
  through: number
  right: number
  /** `osm` read from `turn:lanes`, `default` Highway Code assumption, `edit` set in the scenario. */
  source: 'osm' | 'default' | 'edit'
}

/** Parking along one side of a street. `none` means no parking allowed or mapped. */
export type ParkingSide = 'none' | 'parallel' | 'diagonal' | 'perpendicular'

/** Where a parking value comes from: read from OSM, the default for the street class, or changed by the user. */
export type ParkingSource = 'osm' | 'default' | 'edited'

/** On-street parking of a segment. `left` and `right` follow the direction the way is drawn. */
export interface StreetParking {
  left: ParkingSide
  right: ParkingSide
  source: ParkingSource
}

export type ParkingKind = 'surface' | 'multi-storey' | 'underground' | 'other'

/** An off-street car park (`amenity=parking`), as a polygon centre or a mapped point. */
export interface ParkingLot {
  id: number
  /** Whether `id` is that of an OSM node or way, numbered apart. Absent from networks saved before this field. */
  osmType?: 'node' | 'way'
  center: LngLat
  kind: ParkingKind
  /** Number of spaces: from OSM `capacity`, or estimated from the polygon area when `capacityEstimated`. */
  capacity: number
  capacityEstimated: boolean
  /** OSM `access` tag, empty when absent. */
  access: string
  /** True once the user changed the capacity. */
  edited?: boolean
}

/**
 * A piece of street between two intersections. Directions are lanes counts:
 * `lanesForward` runs from `from` to `to`, 0 means cars cannot travel that way.
 */
export interface Segment {
  id: number
  from: number
  to: number
  coords: LngLat[]
  wayId: number
  name: string
  roadClass: RoadClass
  ramp: boolean
  lanesForward: number
  lanesBackward: number
  /** Absent in networks imported before turn lanes were read: treated as the default. */
  turnLanesForward?: TurnLanes
  turnLanesBackward?: TurnLanes
  speedKmh: number
  bike: BikeInfra
  /** Bikes may ride against a one-way street. */
  bikeContraflow: boolean
  /** Absent in networks imported before trucks were modelled: treated as `allowed`. */
  trucks?: TruckAccess
  /** Lanes reserved for buses (`busway*`, `lanes:bus*`), already taken out of `lanesForward`. Absent: none, or the network predates this field. */
  busLanesForward?: number
  busLanesBackward?: number
  /** Traffic-calming device on this street: cars slow down to `DemandParams.calmingSpeedKmh`. Absent when none is mapped. */
  calming?: CalmingKind
  /** Railway level crossings on this street, each adding `DemandParams.levelCrossingDelayS` to the trip. */
  levelCrossings?: number
  /** Absent in networks imported before parking was read. */
  parking?: StreetParking
  /** Mean lane width in metres, from OSM `width:lanes` or `width`, between 2.4 and 4.8. Absent when unknown: the width factor is then 1. */
  laneWidthM?: number
}

/** A pedestrian crossing (`highway=crossing`). Not a trip generator. */
export interface Crossing {
  at: LngLat
  /** OSM `crossing` value (`traffic_signals`, `uncontrolled`, `marked`…), when mapped. */
  kind?: string
  /** Signalised crossing (`crossing=traffic_signals` or `crossing:signals=yes`). */
  signalised: boolean
  /** Nearest car segment, or -1. */
  segId: number
}

export interface Building {
  id: number
  kind: BuildingKind
  /** `landuse` tag of the zone a `building=yes` sits in; `kind` is then resolved through `DemandParams.landuseKinds`. */
  landuse?: string
  center: LngLat
  floorM2: number
  /** Outer ring, closed. */
  ring: LngLat[]
}

export interface TransitLine {
  id: number
  ref: string
  name: string
  /** OSM ways the line runs on; matched to segments through `Segment.wayId`. */
  wayIds: number[]
  /** `network` and `operator` tags of the OSM relation, when it has them: they tell which agency runs the line. */
  network?: string
  operator?: string
  /** Real timetable from a GTFS import. A line without it uses `DemandParams.busesPerHour`. */
  gtfs?: LineTimetable
}

/** What a GTFS feed says about one line on a typical weekday. */
export interface LineTimetable {
  routeId: string
  /** `route_short_name` of the feed line, when it has one. The `ref` of an OpenStreetMap line may differ. */
  shortName?: string
  /** Departures per hour in one direction (mean of the two directions), 24 values. */
  passagesByHour: number[]
  /** Scheduled minutes per kilometre between stops, or null when the feed has too few stops to tell. */
  minPerKm: number | null
  /** Real stops of the line. */
  stops: LngLat[]
}

/** Where the timetables of a sector come from. */
export interface GtfsImport {
  /** Name of the zip, or for a preload a summary an older version of the app can show: agencies and dates of their files. */
  source: string
  importedAt: string
  /** Weekday the timetable describes (YYYY-MM-DD). A preload gives the distinct days of its agencies, separated by commas. */
  serviceDate: string
  matched: number
  /** Lines the feed has and OSM did not know, built from the streets their stops sit on. */
  created: number
  /** Feed lines with no street in this sector (name and number). */
  unmatched: string[]
  /** Kept only while the context is missing: the unmatched lines OpenStreetMap may still know by their number. */
  waiting?: WaitingRoute[]
  /** `preload` when the app asked the timetables of the cells itself; absent or `file` for a zip imported by hand. */
  origin?: 'file' | 'preload'
  /** For a preload, each agency of the cells, with what its lines gave. */
  agencies?: GtfsAgencyInfo[]
  /** Kept only while the context is missing: the numbers of the feed that end like a direction (`34E`), and those they extend (`34`). */
  directionNumbers?: string[]
}

/** An agency whose timetables a preload put on the sector. */
export interface GtfsAgencyInfo {
  id: string
  name: string
  /** Notice its licence asks for, shown as text. */
  attribution: string
  /** Date of its file (YYYY-MM-DD). */
  fileDate: string
  /** Typical weekday read in its file (YYYY-MM-DD). */
  serviceDate: string
  matched: number
  created: number
}

/** A feed line with a number, two stops or more in the sector and no street near any of them. */
export interface WaitingRoute {
  /** Its index in `unmatched`. */
  unmatchedAt: number
  /** Lines created from the feed rows before it: with `unmatchedAt`, its place in the feed. */
  createdBefore: number
  ref: string
  /** Long name in the feed, possibly empty. */
  name: string
  gtfs: LineTimetable
}

export interface BusStop {
  at: LngLat
  name: string
}

export interface BikeStation {
  at: LngLat
  name: string
  /** Docks, when OSM gives `capacity`. */
  capacity?: number
}

export interface LanduseZone {
  landuse: string
  ring: LngLat[]
}

export type SignalSource = 'osm' | 'montreal' | 'manual'

/**
 * Fixed-time signal at an intersection, two phases. Timings are not published as open data in Quebec,
 * so imported signals start from a default plan the user adjusts.
 */
export interface SignalPlan {
  node: number
  /** Where the signal comes from. Absent in sectors imported before the field existed: those came from OSM. */
  source?: SignalSource
  cycleS: number
  /** Share of usable green given to the main axis (the approaches of the highest road class). */
  mainGreenShare: number
  /** Share of the cycle reserved to protected left turns on every approach; 0 or absent means permitted lefts only. */
  leftPhaseShare?: number
}

/** Whether a right turn on red is allowed at `node`, overriding the default for its location. */
export interface RightOnRedRule {
  node: number
  allowed: boolean
}

/** Stop signs at an intersection: the approaches (segments arriving at `node`) that must stop. All approaches means an all-way stop. */
export interface StopControl {
  node: number
  segIds: number[]
  /** The approaches yield (cédez le passage): they slow down and take a gap, with no full stop. */
  yield?: boolean
  /** Approaches of `segIds` that yield while the others stop, where a stop and a yield sign meet at one intersection. Ignored when `yield` is set. */
  yieldSegIds?: number[]
}

/** A turn cars may not make at `node`, from one segment onto another. */
export interface TurnBan {
  node: number
  fromSeg: number
  toSeg: number
}

export const DEFAULT_CYCLE_S = 90
export const DEFAULT_MAIN_GREEN = 0.6

export interface Network {
  nodes: RoadNode[]
  signals: SignalPlan[]
  stops: StopControl[]
  turnBans: TurnBan[]
  rightOnRed?: RightOnRedRule[]
  segments: Segment[]
  buildings: Building[]
  /** Shops, offices and services mapped as points, with the kind of place when OpenStreetMap names it. Each adds activity to its area. */
  activityPoints: ActivityPoint[]
  /** Pedestrian crossings near intersections. Absent in networks imported before they were read. */
  crossings?: Crossing[]
  /** Off-street car parks. Absent in networks imported before parking was read. */
  parkingLots?: ParkingLot[]
  transitLines: TransitLine[]
  gtfs?: GtfsImport
  /** OSM bus stops, bike-share stations and land-use zones. Absent in sectors imported before they were read. */
  busStops?: BusStop[]
  bikeStations?: BikeStation[]
  landuseZones?: LanduseZone[]
  /** MTMD road sections with a published DJMA, read at import: a gateway on one of them takes half its DJMA per direction. Absent when the service failed or in sectors imported before: gateways keep the class volume. */
  edgeSections?: EdgeSection[]
  bbox: [number, number, number, number]
  /** Cells of a group, each [w, s, e, n], with `bbox` around them. Absent: one cell equal to `bbox`. */
  cells?: [number, number, number, number][]
  importedAt: string
  /** False until the second download (buildings, shops, bus routes) has arrived. */
  contextLoaded: boolean
}

export type Direction = 'both' | 'forward' | 'backward'

/**
 * Edits name nodes and segments by reference. A reference below the imported count is an imported index;
 * any other value names a node or segment the scenario created, so undoing one edit never renumbers another.
 * A `node` edit with `onSeg` cuts that segment in two: the first half keeps the segment's reference,
 * the second half gets the new node's reference plus one.
 */
export type Edit =
  | { kind: 'close'; segId: number }
  | { kind: 'delete'; segId: number }
  | { kind: 'direction'; segId: number; direction: Direction }
  | { kind: 'lanes'; segId: number; lanes: number }
  | { kind: 'turnLanes'; segId: number; forward: boolean; left: number; through: number; right: number }
  | { kind: 'speed'; segId: number; speedKmh: number }
  | { kind: 'bike'; segId: number; bike: BikeInfra }
  | { kind: 'rename'; segId: number; name: string }
  | { kind: 'reshape'; segId: number; via: LngLat[] }
  | { kind: 'node'; ref: number; lon: number; lat: number; onSeg: number | null }
  | { kind: 'add'; segId: number; from: number; to: number; via: LngLat[]; roadClass: RoadClass; lanes: number; speedKmh: number }
  | { kind: 'moveNode'; node: number; lon: number; lat: number }
  | { kind: 'deleteNode'; node: number }
  | { kind: 'removeBuilding'; buildingId: number }
  | { kind: 'signal'; node: number; cycleS: number; mainGreenShare: number; leftPhaseShare?: number }
  | { kind: 'rightOnRed'; node: number; allowed: boolean }
  | { kind: 'removeSignal'; node: number }
  /** `yieldSegIds`: the approaches of `segIds` that yield while the others stop. Ignored when `yield` is set; without it, the intersection has one sign type. */
  | { kind: 'stops'; node: number; segIds: number[]; yield?: boolean; yieldSegIds?: number[] }
  | { kind: 'turn'; node: number; fromSeg: number; toSeg: number; allowed: boolean }

export interface DemandParams {
  /** Person trips per day per 100 m² of residential floor area. */
  tripsPer100m2Home: number
  /** Relative pull of 100 m² of each building kind, of one mapped shop or office (`point`), and of one school, college, university or hospital. */
  attraction: Record<BuildingKind, number> & { point: number } & Record<PoleKind, number>
  /** Relative weight of each hour of the day for the trips going to and from a school, college, university or hospital. Only the shape matters: each profile is scaled to a mean of 1. */
  poleProfiles: Record<PoleKind, number[]>
  /** Most floor area in m² the demand counts for one building: a huge `building:levels` of OpenStreetMap overflows the volumes. */
  maxBuildingFloorM2: number
  /** Share of a residential-equivalent weight that `other` buildings carry as homes. */
  otherHomeShare: number
  /** Building kind given to an untyped OSM building (`building=yes`) inside a zone of each `landuse` value. */
  landuseKinds: Record<string, BuildingKind>
  /** Multiplies each road class's typical edge traffic (cars per day per lane leaving the sector). */
  edgeTrafficFactor: number
  /** Multiplies the class volume of a gateway on a ramp (`_link`): a ramp carries a fraction of its road's traffic. */
  rampEdgeFactor: number
  /** Share of edge traffic that crosses the sector; the rest starts or ends inside it. */
  throughShare: number
  /** An Origin-Destination survey zone with cells and at least this share of its area in the sector counts as whole in it, with no gateway. */
  odWholeZoneShare: number
  /** Calibration leaves out a count site whose modelled volume is more than this many times its observed one (or less than its inverse). */
  outlierRatio: number
  /** Weight of a trip falls as exp(-decay × km). Calibrated on the census commuting distance (`calibrateDecay`). */
  distanceDecayPerKm: number
  zoneSizeM: number
  hourlyProfile: number[]
  outboundShare: number[]
  /** Mode choice constants: utility = constant - minutes * timeWeight. */
  modeConstants: Record<PersonMode, number>
  timeWeightPerMin: number
  bikeSpeedKmh: number
  /** Buses per hour on each line, by hour. */
  busesPerHour: number[]
  walkAccessM: number
  /** Share of vehicles that are heavy trucks, by the class of street they load onto (0 to 0.5). */
  truckShare: Record<RoadClass, number>
  /** Multiplies the truck share at each hour of the day. */
  truckHourly: number[]
  /** Passenger-car equivalents of one truck. */
  truckPce: number
  /** Speed cars hold on a street with a calming device, by device (km/h). Never raises a lower posted speed. */
  calmingSpeedKmh: Record<CalmingKind, number>
  /** Average wait added by a railway level crossing (seconds). */
  levelCrossingDelayS: number
  /** What an hour of a car's time is worth, and what a kilometre costs. Routes weigh both. */
  valueOfTime: ValueOfTimeParams
  /** Saturation flows and stop-sign gaps of the Highway Capacity Manual. */
  hcm: HcmParams
  /** How far to trust each count. Shown next to the counts, never read by the calculation. */
  countConfidence: CountConfidenceParams
}

/** Confidence in a count = source weight × method weight × age factor, from 0 to 1 (see `countConfidence`). */
export interface CountConfidenceParams {
  /** Years after which a count is worth half as much. */
  halfLifeYears: number
  /** Age factor of a count without a readable date or year. */
  undatedFactor: number
  source: Record<CountSite['source'], number>
  method: Record<CountMethod | 'inconnue', number>
  /** Lowest score of a high confidence, tested first. */
  high: number
  /** Lowest score of a medium confidence. */
  medium: number
}

/** A movement from a minor approach at a stop sign. */
export type StopMovement = 'right' | 'through' | 'left'

/**
 * Highway Capacity Manual values (see `HCM_SOURCE`). Volumes and capacities are in passenger-car units: trucks already
 * count for `DemandParams.truckPce` cars each, so no heavy-vehicle factor applies to a capacity.
 */
export interface HcmParams {
  /** 1 applies the lane width factor, the parking factor and a gap per movement at a stop; 0 keeps one gap and no factor. */
  adjust: number
  /** Saturation flow of one lane at a green light, passenger cars per hour. */
  baseSaturation: number
  /** Saturation flow of an all-way stop, shared by its approaches, passenger cars per hour per lane. */
  allWayStopFlow: number
  /** Lane width at which the width factor is 1, metres. */
  referenceLaneWidthM: number
  /** Cars parking or leaving a space per hour along the curb of an approach. */
  parkingManeuversPerHour: number
  /** Critical gap and follow-up time of each movement from a minor approach at a stop, seconds. */
  stopGaps: Record<StopMovement, { criticalGapS: number; followUpS: number }>
}

/** Dollars (CAD). `carCostPerKm` is 0 by default: routes then follow time alone. */
export interface ValueOfTimeParams {
  /** Per hour, the driver. */
  driverPerHour: number
  /** Per hour, each other person in the car. */
  passengerPerHour: number
  /** Per kilometre driven. */
  carCostPerKm: number
}

export type Compass = 'N' | 'S' | 'E' | 'W'

/** Direction of travel of the cars counted on an approach to an intersection. */
export const COMPASS: Compass[] = ['N', 'S', 'E', 'W']

/** Per-hour demand multipliers, one series per demand component. */
export interface CalibrationFactors {
  /** Cars crossing the sector from edge to edge. */
  through: number[]
  /** Everything else: trips that start or end inside the sector. */
  local: number[]
}

/** How a community count was taken. */
export type CountMethod = 'manuel' | 'tube' | 'camera'

/** Where a community count comes from. Every field is checked when the file is read. */
export interface CountProvenance {
  /** URL or document reference where the count can be checked. */
  reference: string
  licence: string
  /** Day of the count, AAAA-MM-JJ. */
  date: string
  method: CountMethod
  author: string
}

export interface CountSite {
  id: string
  source: 'montreal' | 'mtmd' | 'csv' | 'communaute'
  name: string
  lon: number
  lat: number
  /** `node`: vehicles entering an intersection. `segment`: both directions of a street segment. */
  target: 'node' | 'segment'
  /** Per mode, vehicles per hour; null where the source has no count for that hour. Trucks are counted apart from cars. */
  hourly: Partial<Record<Mode, (number | null)[]>>
  /** Cars per hour on each approach, by direction of travel, when the source splits them. */
  approaches?: Partial<Record<Compass, (number | null)[]>>
  /** Cars per day (both directions), for sources that publish daily volumes only. */
  daily: number | null
  year: number | null
  /** Day of the count, AAAA-MM-JJ, when the source gives it. A project file may hold any text here. */
  date?: string
  /** Cars per hour for each movement of the intersection (`NBLT`: northbound, left turn), where the source separates them. */
  turns?: Record<string, (number | null)[]>
  /** Only on `communaute` sites. */
  provenance?: CountProvenance
}

export interface ModeHourStats {
  trips: number
  /** Average door-to-door minutes for trips by this mode. */
  avgMinutes: number
  vehKm: number
}

/** Cars at one movement of a controlled intersection: arriving on `inSlot`, leaving on `outSlot`. */
/** Suffix of a movement code, by `TurnResult.kind`: straight, left, right. */
export const TURN_SUFFIX = ['T', 'LT', 'RT']

export interface TurnResult {
  node: number
  inSlot: number
  outSlot: number
  /** 0 straight, 1 left, 2 right. */
  kind: 0 | 1 | 2
  /** Direction of travel and turn, as Montréal counts name them: `NBLT`, `EBT`, `SBRT`… In the agglomeration of Montréal the direction is that of the street grid, elsewhere it is geographic. */
  code: string
  /** Cars per hour, by hour. */
  vph: Float32Array
  /** Control delay of the movement, seconds per car, by hour. */
  delayS: Float32Array
}

export interface HourStats {
  hour: number
  modes: Record<Mode, ModeHourStats>
  /** Person trips of residents by mode, those chosen by the logit: `modes` also counts edge and through traffic. */
  residentTrips: Record<PersonMode, number>
  unservedTrips: number
  carDelayHours: number
  congestedSlots: number
  buses: number
}

export interface ApproachFit {
  direction: Compass
  /** Modelled cars per hour entering the intersection on this approach. */
  model: number[]
  /** Counted cars per hour; null where the source has none. */
  observed: (number | null)[] | null
  geh: (number | null)[] | null
}

/** One movement's modelled cars per hour against the count, with GEH where the count has the hour. */
export interface TurnFit {
  code: string
  observed: (number | null)[]
  modeled: number[]
  geh: (number | null)[]
}

export interface SiteFit {
  siteId: string
  matched: boolean
  distanceM: number
  /** Modelled vehicles per hour per mode at the matched place. */
  model: Record<Mode, number[]> | null
  /** GEH of cars per hour where an observation exists. */
  geh: (number | null)[] | null
  /** The same for trucks, where the count source separates them. */
  gehTruck?: (number | null)[] | null
  /** Modelled cars per hour at the matched place that cross the sector edge to edge. */
  modelThrough: number[] | null
  /** Intersections only: modelled and counted cars per approach. */
  approaches: ApproachFit[]
  /** Per movement, for sites whose count separates them. */
  turnFits?: TurnFit[]
}

/**
 * Results are indexed by slot: `segId * 2` for travel from `from` to `to`, `segId * 2 + 1` for the reverse.
 * Slots line up across modes and scenarios, so they can be compared directly.
 */
export interface RunResult {
  scenarioKey: string
  nSlots: number
  car: Float32Array[]
  /** Part of `car` that crosses the sector from edge to edge. */
  carThrough: Float32Array[]
  bike: Float32Array[]
  bus: Float32Array[]
  /** Trucks per hour per slot. */
  truck: Float32Array[]
  /** Car travel time per slot and hour, seconds. NaN where cars cannot travel. */
  carTime: Float32Array[]
  /** Control delay per slot and hour, seconds per vehicle, separate from the running time in `carTime`. 0 without control. */
  carControlDelay: Float32Array[]
  /** Control at the end of each slot's link: 0 none, 1 signal, 2 stop sign. */
  carControl: Uint8Array
  /** Node at the end of each slot's link, -1 where cars cannot travel. */
  carEndNode: Int32Array
  carFreeTime: Float32Array
  carCapacity: Float32Array
  /** Movements at signals and stop signs. */
  turns: TurnResult[]
  hours: HourStats[]
  calibrationFactors: CalibrationFactors
  fits: SiteFit[]
  /** Distance of the simulated work trips, straight line; null when the sector has none. */
  workDistance: { medianKm: number; meanKm: number; trips: number } | null
  elapsedMs: number
}
