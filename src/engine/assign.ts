import { MONTREAL_GRID_ROTATION_DEG } from './counts'
import { CAR_OCCUPANCY, halfGravityPersons, hourShare, type Demand, type Zone } from './demand'
import { haversineM } from './geo'
import { copyTree, Router, type Graph } from './graph'
import { createKernel, loadTree, type AssignKernel } from './kernel'
import { TURN_SUFFIX, type CalibrationFactors, type DemandParams, type HourStats, type PersonMode, type TurnResult } from './types'
import { carRouteCosts, treeSeconds } from './valueOfTime'

/** A bus line as the assignment sees it: the car slots it runs on and, with a GTFS import, its own timetable. */
export interface BusLine {
  slots: number[]
  /** Departures per hour in one direction; the default of `DemandParams.busesPerHour` applies when missing. */
  passagesByHour?: number[]
  /** Scheduled minutes per kilometre; the car-time factor applies when missing. */
  minPerKm?: number | null
  /** Feed route the timetable comes from; lines sharing it are counted once on a street. */
  timetable?: string
  /** Number of that feed route, or the group of a lettered pair (`timetableGroups`); routes sharing it on a street give it their mean. */
  group?: string
  /** Agency and number of an OSM line without timetable; relations sharing them are counted once on a street. */
  osmLine?: string
}

/** Road distance over straight-line distance, for a bus timed by its scheduled pace. */
export const DETOUR = 1.3

/** Average bus wait in minutes is this value divided by the line's passages per hour: half of a 60-minute interval. */
export const BUS_WAIT_HALF_INTERVAL_MIN = 30
/** A longer transit trip counts as none: with a time weight of 0 it was still taken, and the sum of its minutes became infinite. */
const MAX_TRANSIT_MIN = 1e200

/** The assignment stops iterating once no link has a volume/capacity ratio at or above this. */
export const CONVERGENCE_VC = 0.6

/**
 * An hour also stops iterating once the averaged volumes of the cars, buses and trucks on all links, taken together,
 * moved by less than this share of their sum since the last iteration. With successive averages that change is the
 * gap between the new loading and the average divided by the iteration number, so 1 % is about a 5 % gap at the fifth.
 */
export const CONVERGENCE_CHANGE = 0.01

/** BPR volume-delay function coefficients: time = free time × (1 + alpha × (v/c)^beta). */
export const BPR_ALPHA = 0.15
export const BPR_BETA = 4

/** BPR volume-delay function with the usual coefficients. The factor stays finite so that a free time of 0 gives 0, not 0 × Infinity. */
export function bprTime(freeTime: number, volume: number, capacity: number): number {
  return freeTime * Math.min(Number.MAX_VALUE, 1 + BPR_ALPHA * (volume / capacity) ** BPR_BETA)
}

/** Webster's uniform delay per vehicle at a fixed-time signal, seconds. */
export function signalDelay(cycle: number, green: number, vc: number): number {
  if (cycle <= 0) return 0
  return (0.5 * cycle * (1 - green) ** 2) / (1 - Math.min(1, vc) * green)
}

/** Critical gap and follow-up time for a minor-street vehicle at a stop sign (HCM values, seconds), for every movement unless `HcmParams.adjust` gives each its own. */
export const STOP_CRITICAL_GAP_S = 6.5
export const STOP_FOLLOW_UP_S = 3.5
/** At a yield sign the driver slows and takes a gap without stopping: shorter gap, no full-stop penalty. */
const YIELD_CRITICAL_GAP_S = 5.5
const FULL_STOP_PENALTY_S = 5
/** Analysis period for the HCM delay formula, hours. */
export const ANALYSIS_PERIOD_H = 0.25

/** Hypothèse du modèle : capacité minimale d'une approche à l'arrêt, uvp/h. Évite qu'un débit conflictuel très élevé la ramène à zéro. */
export const STOP_MIN_CAPACITY = 60
/** Hypothèse du modèle : délai maximal à un arrêt, secondes par véhicule. */
export const STOP_MAX_DELAY_S = 300

/** Capacity of a stop-controlled minor approach given the flow on the main street it must cross (Harders), never below STOP_MIN_CAPACITY. */
export function stopCapacity(conflictingPcu: number, criticalGapS = STOP_CRITICAL_GAP_S, followUpS = STOP_FOLLOW_UP_S): number {
  if (conflictingPcu < 1) return 3600 / followUpS
  return Math.max(STOP_MIN_CAPACITY, gapCapacity(conflictingPcu, criticalGapS, followUpS))
}

/** Harders' formula, vehicles per hour. A sum of flows that overflowed to Infinity counts as the largest finite flow, or Infinity × 0 would give NaN. */
function gapCapacity(flowPcu: number, criticalGapS: number, followUpS: number): number {
  const q = Math.min(Number.MAX_VALUE, flowPcu)
  const v = q / 3600
  return (q * Math.exp(-v * criticalGapS)) / (1 - Math.exp(-v * followUpS))
}

/** HCM control delay at a stop sign, seconds per vehicle, including the full stop the Code de la sécurité routière requires. */
export function stopDelay(capacity: number, pcu: number): number {
  return Math.min(STOP_MAX_DELAY_S, rawStopDelay(capacity, pcu))
}

function rawStopDelay(capacity: number, pcu: number): number {
  const x = pcu / capacity
  const service = 3600 / capacity
  const T = ANALYSIS_PERIOD_H
  return service + 900 * T * (x - 1 + Math.sqrt((x - 1) ** 2 + (service * x) / (450 * T))) + FULL_STOP_PENALTY_S
}

/** Main-street flow a minor approach must cross, passenger cars per hour. */
function conflictingFlow(g: Graph, l: number, pcu: ArrayLike<number>): number {
  let conflict = 0
  for (let k = g.majorStart[l]; k < g.majorStart[l + 1]; k++) conflict += pcu[g.majors[k]]
  return conflict
}

/**
 * Control delay of a movement of kind `kind` (0 straight, 1 left, 2 right) from minor stop approach `l`, seconds per car:
 * the stop delay of the approach with the movement's own critical gap and follow-up time when the graph has them.
 */
function stopMovementDelay(g: Graph, l: number, kind: number, pcu: ArrayLike<number>): number {
  const own = g.stopGapS.length > 0
  const capacity = stopCapacity(conflictingFlow(g, l, pcu), own ? g.stopGapS[kind] : STOP_CRITICAL_GAP_S, own ? g.stopFollowUpS[kind] : STOP_FOLLOW_UP_S)
  return stopDelay(capacity * Math.max(1, g.lanes[l]), pcu[l])
}

/** Seconds lost at the end of a car link: red light, stop sign, or nothing. `pcu` holds every link's volume. A minor stop approach counts its straight movement. */
export function controlDelay(g: Graph, l: number, pcu: ArrayLike<number>): number {
  if (g.cycle[l] > 0) return signalDelay(g.cycle[l], g.green[l], pcu[l] / g.capacity[l])
  if (g.stop[l] === 2) return stopDelay(g.capacity[l], pcu[l])
  if (g.stop[l] === 3) return Math.max(0, stopDelay(stopCapacity(conflictingFlow(g, l, pcu), YIELD_CRITICAL_GAP_S) * Math.max(1, g.lanes[l]), pcu[l]) - FULL_STOP_PENALTY_S)
  if (g.stop[l] === 1) return stopMovementDelay(g, l, 0, pcu)
  return 0
}

/** Whether the control delay at the end of link `l` rides on each movement (`moveExtras`) rather than on the link: at a signal, and at a minor stop whose movements have their own gaps. */
export function delayOnMovements(g: Graph, l: number): boolean {
  return g.cycle[l] > 0 || (g.stop[l] === 1 && g.stopGapS.length > 0)
}

/** Gap a left-turning driver needs in the opposing flow, and the time each following driver adds (HCM values, seconds). */
export const LEFT_CRITICAL_GAP_S = 4.5
export const LEFT_FOLLOW_UP_S = 2.5
/** Share of the red a right turn on red can use, once the driver has stopped and found a gap. */
export const RIGHT_ON_RED_RED_SHARE = 0.3

/** Vehicles per hour that can turn left across an opposing flow of `opposingPcu` per hour while it is green. */
export function leftGapCapacity(opposingPcu: number): number {
  if (opposingPcu < 1) return 3600 / LEFT_FOLLOW_UP_S
  return gapCapacity(opposingPcu, LEFT_CRITICAL_GAP_S, LEFT_FOLLOW_UP_S)
}

/**
 * Control delay of one movement at the end of car link `l`, seconds per car. `kind` is 0 straight, 1 left, 2 right.
 * Straight is the delay of the approach. A left turn without a protected phase yields to the opposing flow: the
 * vehicles it can pass in the green are the gaps in that flow (HCM), whatever the saturation flow. Only the protected
 * phase discharges at the saturation flow, with nothing to yield to. A right turn on red, where
 * allowed, can also use part of the red; it does not depend on the right-turn lanes, which the approach delay already
 * covers. The left turn has `g.leftLanes[l]` lanes. `leftPcu` is the left-turning flow on the link, per hour.
 */
export function movementDelay(g: Graph, l: number, kind: number, pcu: ArrayLike<number>, leftPcu = 0): number {
  const through = controlDelay(g, l, pcu)
  const cycle = g.cycle[l]
  if (cycle <= 0 || kind === 0) return through
  const green = g.green[l]
  const vc = pcu[l] / g.capacity[l]
  if (kind === 2) {
    if (!g.rightOnRed[l]) return through
    const effective = Math.min(1, green + RIGHT_ON_RED_RED_SHARE * (1 - green))
    return signalDelay(cycle, effective, Math.min(1, (vc * green) / effective))
  }
  let opposing = 0
  for (let k = g.oppStart[l]; k < g.oppStart[l + 1]; k++) opposing += pcu[g.opposing[k]]
  const protectedShare = g.leftProtected[l]
  const capacity = Math.max(1, g.leftLanes[l]) * (g.baseSaturation * protectedShare + green * Math.min(leftGapCapacity(opposing), g.baseSaturation))
  // With no car turning left the ratio is 0, whatever the capacity: a huge opposing flow brings it to 0, and 0 / 0 is NaN.
  return signalDelay(cycle, Math.min(1, protectedShare + green), leftPcu === 0 ? 0 : Math.min(1, leftPcu / capacity))
}

/**
 * Control delay of every movement at a signal, and at a minor stop whose movements have their own gaps, seconds per car.
 * Routing counts this delay on the movement, not on the link (see `routeTimes`), so no arc the router relaxes costs
 * less than 0, nor less than its running time minus the 32-bit rounding of the link time (at most `times[l] * 2 ** -24`
 * seconds). Movements elsewhere are 0.
 */
export function moveExtras(g: Graph, pcu: ArrayLike<number>, leftPcu: ArrayLike<number>, out: Float32Array = new Float32Array(g.moveKind.length)): Float32Array {
  for (let l = 0; l < g.nLinks; l++) {
    if (g.cycle[l] > 0) for (let m = g.moveStart[l]; m < g.moveStart[l + 1]; m++) out[m] = movementDelay(g, l, g.moveKind[m], pcu, leftPcu[l])
    else if (delayOnMovements(g, l)) for (let m = g.moveStart[l]; m < g.moveStart[l + 1]; m++) out[m] = stopMovementDelay(g, l, g.moveKind[m], pcu)
  }
  return out
}

/**
 * Link costs for the router: `times` without the control delay that `moveExtras` carries (see `delayOnMovements`).
 * `times` is rounded to 32 bits and can fall just under that delay when the running time is 0 or nearly so: the cost stays 0.
 */
export function routeTimes(g: Graph, times: ArrayLike<number>, pcu: ArrayLike<number>, out: Float64Array = new Float64Array(g.nLinks)): Float64Array {
  for (let l = 0; l < g.nLinks; l++) out[l] = delayOnMovements(g, l) ? Math.max(0, times[l] - controlDelay(g, l, pcu)) : times[l]
  return out
}

/** Largest finite value of a Float32Array. A numerical guard, not a hypothesis of the model: only a time that would be stored as Infinity is cut to it. */
const FLOAT32_MAX = 3.4028234663852886e38

/** Travel time on every car link: running time from BPR, plus the control delay at its end. */
export function carTimes(g: Graph, pcu: ArrayLike<number>): Float32Array {
  const out = new Float32Array(g.nLinks)
  for (let l = 0; l < g.nLinks; l++) out[l] = Math.min(FLOAT32_MAX, bprTime(g.freeTime[l], pcu[l], g.capacity[l]) + controlDelay(g, l, pcu))
  return out
}

/** Trucks prefer a designated truck route: it costs this much of its time to a truck. */
export const TRUCK_ROUTE_FACTOR = 0.8

/** Link costs for a truck: banned links cannot be used, truck routes look shorter than they are. */
export function truckLinkCosts(g: Graph, times: ArrayLike<number>, out: Float64Array = new Float64Array(g.nLinks)): Float64Array {
  for (let l = 0; l < g.nLinks; l++) out[l] = g.truck[l] === 1 ? Infinity : g.truck[l] === 2 ? times[l] * TRUCK_ROUTE_FACTOR : times[l]
  return out
}

/** Heavy trucks as a share of all vehicles for a trip between two zones, at this hour. */
export function truckFraction(params: DemandParams, from: number, to: number, hour: number): number {
  return Math.min(0.5, Math.max(0, ((from + to) / 2) * params.truckHourly[hour]))
}

/** Name of a movement: the direction of travel on arrival, `headIn` degrees clockwise from the north of the grid read, then `LT`, `T` or `RT`. */
export function movementCode(headIn: number, kind: 0 | 1 | 2): string {
  const dir = ['NB', 'EB', 'SB', 'WB'][Math.round(headIn / 90) % 4]
  return dir + TURN_SUFFIX[kind]
}

export const CONGESTED_VC = 0.9
/** Passenger-car equivalents of one bus. */
export const BUS_PCE = 2
/** Minutes spent parking and walking to and from the car. */
export const CAR_ACCESS_MIN = 2
export const WALK_TO_STOP_MIN = 5
/** Buses run slower than cars on the same street: stops and boarding. */
export const BUS_TIME_FACTOR = 1.4
export const MAX_ITERATIONS = 5

export interface DayAssignment {
  /** Per hour, volumes per slot. */
  car: Float32Array[]
  /** Part of `car` that crosses the sector from edge to edge. */
  carThrough: Float32Array[]
  bike: Float32Array[]
  bus: Float32Array[]
  truck: Float32Array[]
  carTime: Float32Array[]
  /** Per hour, control delay per slot in seconds per vehicle (the part of `carTime` spent at the signal or stop sign). */
  carControlDelay: Float32Array[]
  hours: HourStats[]
  /** Final car link times per hour, indexed by car graph link, for routing vehicles on the map. */
  carLinkTimes: Float32Array[]
  /** Movements at controlled intersections. */
  turns: TurnResult[]
  /** Final control delay of each signal movement per hour, for routing vehicles on the map. */
  moveExtras: Float32Array[]
  /** Final routing cost of each car link per hour: link times without the delay `moveExtras` carries. */
  routeTimes: Float32Array[]
}

/** Logit shares of car, bike and transit for one trip given each mode's minutes (Infinity = unavailable). */
export function modeShares(params: DemandParams, minutes: Record<PersonMode, number>): Record<PersonMode, number> {
  // A time cost that overflows is held at the largest number: -Infinity minus -Infinity would be NaN.
  const utility = (m: PersonMode) =>
    Number.isFinite(minutes[m]) ? params.modeConstants[m] - Math.min(Number.MAX_VALUE, params.timeWeightPerMin * minutes[m]) : -Infinity
  const [uCar, uBike, uTransit] = [utility('car'), utility('bike'), utility('transit')]
  const best = Math.max(uCar, uBike, uTransit)
  if (best === -Infinity) return { car: 0, bike: 0, transit: 0 }
  // Only the gaps between utilities set the shares. Counted from the best one, the exponentials neither all vanish nor overflow.
  const car = Math.exp(uCar - best)
  const bike = Math.exp(uBike - best)
  const transit = Math.exp(uTransit - best)
  const total = car + bike + transit
  return { car: car / total, bike: bike / total, transit: transit / total }
}

function scatter(g: Graph, values: ArrayLike<number>, nSlots: number, empty = 0): Float32Array {
  const out = new Float32Array(nSlots).fill(empty)
  for (let l = 0; l < g.nLinks; l++) out[g.slot[l]] = values[l]
  return out
}

type Counts = { car: number; bike: number; transit: number; truck: number }

/** What the trips of every origin need and the day does not change. */
export interface OriginContext {
  car: Graph
  zones: Zone[]
  demand: Pick<Demand, 'outbound' | 'inbound' | 'external' | 'through' | 'od'>
  params: DemandParams
  /** Bike minutes between zones, row-major, zones x zones. */
  bikeMin: Float64Array
}

/** What one hour of the day adds to an `OriginContext`. */
export interface HourContext {
  hour: number
  /** Hourly share of the day's trips, with the calibration factor of local trips and of crossing trips. */
  share: number
  throughShare: number
  /** Calibration factor of local trips alone, which a survey matrix still takes. */
  local: number
  /** Share of the hour's trips that leave their home zone. */
  out: number
  /** Transit minutes between zones, row-major; Infinity where the pair has no service. */
  transit: Float64Array
}

/** What the origins of one share of the zones load onto the network in one iteration, added up across shares. */
export interface OriginSums {
  aux: Float64Array
  throughAux: Float64Array
  moveAux: Float64Array
  truckAux: Float64Array
  /** Bike persons per hour between zones, row-major; only the rows of the loaded origins are filled. */
  bikeOd: Float64Array
  modeTrips: Counts
  residentTrips: Omit<Counts, 'truck'>
  modeMinutes: Counts
  unserved: number
}

export function newSums(ctx: OriginContext): OriginSums {
  const n = ctx.zones.length
  return {
    aux: new Float64Array(ctx.car.nLinks),
    throughAux: new Float64Array(ctx.car.nLinks),
    moveAux: new Float64Array(ctx.car.moveKind.length),
    truckAux: new Float64Array(ctx.car.nLinks),
    bikeOd: new Float64Array(n * n),
    modeTrips: { car: 0, bike: 0, transit: 0, truck: 0 },
    residentTrips: { car: 0, bike: 0, transit: 0 },
    modeMinutes: { car: 0, bike: 0, transit: 0, truck: 0 },
    unserved: 0,
  }
}

function clearSums(s: OriginSums) {
  s.aux.fill(0)
  s.throughAux.fill(0)
  s.moveAux.fill(0)
  s.truckAux.fill(0)
  s.bikeOd.fill(0)
  s.modeTrips.car = s.modeTrips.bike = s.modeTrips.transit = s.modeTrips.truck = 0
  s.residentTrips.car = s.residentTrips.bike = s.residentTrips.transit = 0
  s.modeMinutes.car = s.modeMinutes.bike = s.modeMinutes.transit = s.modeMinutes.truck = 0
  s.unserved = 0
}

/** Adds the loads of other origins to `into`. The bike rows of different origins never overlap. */
export function addSums(into: OriginSums, other: OriginSums) {
  for (const key of ['aux', 'throughAux', 'moveAux', 'truckAux', 'bikeOd'] as const) {
    const a = into[key]
    const b = other[key]
    for (let k = 0; k < a.length; k++) a[k] += b[k]
  }
  for (const m of ['car', 'bike', 'transit', 'truck'] as const) {
    into.modeTrips[m] += other.modeTrips[m]
    into.modeMinutes[m] += other.modeMinutes[m]
    if (m !== 'truck') into.residentTrips[m] += other.residentTrips[m]
  }
  into.unserved += other.unserved
}

/**
 * Loads the trips of a share of the origin zones onto the car network, for one iteration of one hour: a shortest-path
 * tree per origin, then its trips pushed back up the tree. Origins are independent of each other within an iteration,
 * so shares can run on different threads and their sums add up to the whole.
 */
export class OriginLoader {
  private readonly kernel: AssignKernel
  private readonly truckCosts: Float64Array
  // With a cost per kilometre, cars route on `generalized` and the tree's own costs stop being minutes: `treeReal` holds those.
  private readonly realRouting: boolean
  private readonly generalized: Float64Array
  private readonly treeReal: Float64Array
  // Cars and trucks leaving and reaching each zone in this iteration, spread over its access routes once the origins are loaded.
  private readonly leaving: Float64Array
  private readonly arriving: Float64Array
  private readonly trucksLeaving: Float64Array
  private readonly trucksArriving: Float64Array
  // The trips of the current origin to each zone, and the nodes of the zones it has trips to: all its trees must reach.
  private readonly external: Float64Array
  private readonly crossing: Float64Array
  private readonly persons: Float64Array
  private readonly targets: number[] = []
  /** Per zone, the zones it can have trips to at some hour, in index order. */
  private readonly destinations: number[][]

  private readonly ctx: OriginContext
  private readonly origins: number[]

  constructor(ctx: OriginContext, origins: number[]) {
    this.ctx = ctx
    this.origins = origins
    const car = ctx.car
    this.kernel = createKernel(car)
    this.truckCosts = new Float64Array(car.nLinks)
    this.realRouting = ctx.params.valueOfTime.carCostPerKm > 0
    this.generalized = new Float64Array(this.realRouting ? car.nLinks : 0)
    this.treeReal = new Float64Array(this.realRouting ? car.nNodes : 0)
    const n = ctx.zones.length
    this.leaving = new Float64Array(n)
    this.arriving = new Float64Array(n)
    this.trucksLeaving = new Float64Array(n)
    this.trucksArriving = new Float64Array(n)
    this.external = new Float64Array(n)
    this.crossing = new Float64Array(n)
    this.persons = new Float64Array(n)
    const { outbound, inbound, external, through, od } = ctx.demand
    this.destinations = ctx.zones.map((_, i) =>
      [...ctx.zones.keys()].filter((j) => {
        const k = i * n + j
        return i !== j && (outbound[k] > 0 || inbound[k] > 0 || external[k] > 0 || through[k] > 0 || od?.covered[k])
      }),
    )
  }

  /** `routing` and `extras` are the car link costs and movement delays this iteration routes on. */
  run(h: HourContext, routing: ArrayLike<number>, extras: ArrayLike<number>, sums: OriginSums) {
    const { car, zones, demand, params, bikeMin } = this.ctx
    const { kernel, truckCosts, leaving, arriving, trucksLeaving, trucksArriving, targets } = this
    const { hour, share, throughShare, out } = h
    const n = zones.length
    const od = demand.od
    clearSums(sums)
    leaving.fill(0)
    arriving.fill(0)
    trucksLeaving.fill(0)
    trucksArriving.fill(0)
    const { bikeOd, modeTrips, residentTrips, modeMinutes } = sums
    // A pair the survey matrix covers takes its trips of this hour; the calibration factor still applies.
    const person = (i: number, j: number) =>
      od?.covered[i * n + j]
        ? h.local * od.person[hour][i * n + j]
        : 2 * halfGravityPersons(zones, demand, i, j, hour, share, out)
    const externalCars = (i: number, j: number) => (od?.covered[i * n + j] ? h.local * od.external[hour][i * n + j] : share * demand.external[i * n + j])

    truckLinkCosts(car, routing, truckCosts)
    kernel.begin()
    kernel.setCosts(0, carRouteCosts(car, routing, params.valueOfTime, this.generalized))
    kernel.setCosts(1, truckCosts)
    kernel.setExtras(extras)
    for (const i of this.origins) {
      const destinations = this.destinations[i]
      targets.length = 0
      for (const j of destinations) {
        this.external[j] = externalCars(i, j)
        this.crossing[j] = throughShare * demand.through[i * n + j]
        this.persons[j] = person(i, j)
        if (this.external[j] > 0 || this.crossing[j] > 0 || this.persons[j] > 0) targets.push(zones[j].node)
      }
      // No trip from here: nothing to route. An empty list would ask the kernel for a complete tree.
      if (targets.length === 0) continue
      kernel.setTargets(targets)
      const tree = kernel.run(zones[i].node, 0)
      // The kernel's arrays can move when its memory grows, so they are read after each tree.
      const { nodeFlow, throughNodeFlow } = kernel
      // The tree weighs distance when it has a cost; the mode choice and the reported minutes stay in real time.
      const realSeconds = this.realRouting ? treeSeconds(tree, car, routing, this.treeReal, extras) : tree.cost
      for (const j of destinations) {
        const carMin = realSeconds[zones[j].node] / 60
        const carOk = Number.isFinite(carMin)
        const external = this.external[j]
        const crossing = this.crossing[j]
        if (external > 0 || crossing > 0) {
          if (carOk) {
            nodeFlow[zones[j].node] += external
            leaving[i] += external
            arriving[j] += external
            throughNodeFlow[zones[j].node] += crossing
            modeTrips.car += (external + crossing) * CAR_OCCUPANCY
            modeMinutes.car += (external + crossing) * CAR_OCCUPANCY * carMin
          } else sums.unserved += external + crossing
        }
        const persons = this.persons[j]
        if (persons <= 0) continue
        const minutes = { car: carMin + CAR_ACCESS_MIN, bike: bikeMin[i * n + j], transit: h.transit[i * n + j] }
        const p = modeShares(params, minutes)
        if (p.car + p.bike + p.transit === 0) {
          sums.unserved += persons
          continue
        }
        if (p.car > 0) {
          const cars = (persons * p.car) / CAR_OCCUPANCY
          nodeFlow[zones[j].node] += cars
          leaving[i] += cars
          arriving[j] += cars
        }
        bikeOd[i * n + j] = persons * p.bike
        for (const m of ['car', 'bike', 'transit'] as PersonMode[]) {
          modeTrips[m] += persons * p[m]
          residentTrips[m] += persons * p[m]
          if (p[m] > 0) modeMinutes[m] += persons * p[m] * minutes[m]
        }
      }
      kernel.load(0)
      kernel.load(1)

      // Trucks follow the same trips in proportion to the truck share of both ends, on streets open to them.
      let truckTree: ReturnType<AssignKernel['run']> | null = null
      for (const j of destinations) {
        const q = truckFraction(params, zones[i].truckShare, zones[j].truckShare, hour)
        if (q <= 0) continue
        const vehicles = this.persons[j] / CAR_OCCUPANCY + this.external[j] + this.crossing[j]
        if (vehicles <= 0) continue
        truckTree ??= kernel.run(zones[i].node, 1)
        const truckMin = truckTree.cost[zones[j].node] / 60
        if (!Number.isFinite(truckMin)) continue
        const trucks = (vehicles * q) / (1 - q)
        kernel.nodeFlow[zones[j].node] += trucks
        trucksLeaving[i] += trucks
        trucksArriving[j] += trucks
        modeTrips.truck += trucks
        modeMinutes.truck += trucks * truckMin
      }
      if (truckTree) kernel.load(2)
    }
    kernel.collect(sums)
    const spread = (links: number[], shares: number[], cars: number, trucks: number) => {
      for (let k = 0; k < links.length; k++) {
        const l = links[k]
        sums.aux[l] += cars * shares[k]
        if (car.truck[l] !== 1) sums.truckAux[l] += trucks * shares[k]
      }
    }
    for (let z = 0; z < n; z++) {
      const access = zones[z].access
      if (!access) continue
      spread(access.outLinks, access.outShares, leaving[z], trucksLeaving[z])
      spread(access.inLinks, access.inShares, arriving[z], trucksArriving[z])
    }
  }
}

/** The origins a thread loads when `parts` threads share the zones: every `parts`-th one, so that dense areas spread out. */
export function originsOfPart(n: number, part: number, parts: number): number[] {
  const out: number[] = []
  for (let i = part; i < n; i += parts) out.push(i)
  return out
}

/** One iteration for the driver to load: where `routing` and `extras` go, and with which hour. */
export interface AssignStep {
  ctx: OriginContext
  hour: HourContext
  routing: Float64Array
  extras: Float32Array
}

/** Runs an assignment on the calling thread. See `AssignPool` to share the origins among workers. */
export function runAssignment<T>(steps: Generator<AssignStep, T, OriginSums>): T {
  let ctx: OriginContext | null = null
  let loader!: OriginLoader
  let sums!: OriginSums
  let next = steps.next()
  while (!next.done) {
    const step = next.value
    if (step.ctx !== ctx) {
      ctx = step.ctx
      loader = new OriginLoader(ctx, originsOfPart(ctx.zones.length, 0, 1))
      sums = newSums(ctx)
    }
    loader.run(step.hour, step.routing, step.extras, sums)
    next = steps.next(sums)
  }
  return next.value
}

/**
 * One weekday, hour by hour. Within each hour, mode choice and car route choice reach
 * equilibrium together by successive averages: congestion pushes trips to other routes and other modes.
 * It yields each iteration's routing costs and takes back the loads of every origin (`OriginSums`); `runAssignment`
 * answers on the calling thread, `AssignPool.run` on several.
 */
export function* assignDaySteps(
  car: Graph,
  bike: Graph,
  demand: Demand,
  params: DemandParams,
  buses: BusLine[],
  nSlots: number,
  factors: CalibrationFactors,
  onProgress: (done: number) => void,
): Generator<AssignStep, DayAssignment, OriginSums> {
  const zones = demand.zones
  const n = zones.length
  const zoneNodes = zones.map((z) => z.node)
  const carRouter = new Router(car)

  // Bike routes do not depend on traffic: one tree per origin for the whole day.
  const bikeRouter = new Router(bike)
  const bikeTrees = zones.map((z) => copyTree(bikeRouter.run(z.node, bike.freeTime)))
  const bikeMin = new Float64Array(n * n)
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) bikeMin[i * n + j] = bikeTrees[i].cost[zoneNodes[j]] / 60
  const ctx: OriginContext = { car, zones, demand, params, bikeMin }

  // Free-flow car minutes between zones, the base for bus travel times.
  const freeCarMin = new Float64Array(n * n)
  zones.forEach((_, i) => {
    const tree = carRouter.run(zoneNodes[i], car.freeTime)
    for (let j = 0; j < n; j++) freeCarMin[i * n + j] = tree.cost[zoneNodes[j]] / 60
  })

  // Buses take road space: a fixed preload on every car link a line uses.
  const busesOnLink = new Float64Array(car.nLinks)
  const slotToCar = new Map<number, number>()
  for (let l = 0; l < car.nLinks; l++) slotToCar.set(car.slot[l], l)

  // One timetable, or one OSM line without timetable, can sit on several relations (one per direction): it counts once
  // per slot. Feed routes of one group split the slot between them: one number (the STL publishes one route per direction)
  // or the two letters of a line (`34E` and `34O`).
  const counted = new Set<string>()
  const sharing = new Map<string, number>()
  const onLinks: { line: number; link: number; group?: string }[] = []
  buses.forEach((bus, line) => {
    for (const slot of bus.slots) {
      const link = slotToCar.get(slot)
      if (link === undefined) continue
      const own = bus.timetable !== undefined ? `gtfs:${bus.timetable}` : bus.osmLine !== undefined ? `osm:${bus.osmLine}` : undefined
      if (own !== undefined) {
        const key = `${own}:${slot}`
        if (counted.has(key)) continue
        counted.add(key)
      }
      const group = bus.group ? `${bus.group}:${slot}` : undefined
      if (group) sharing.set(group, (sharing.get(group) ?? 0) + 1)
      onLinks.push({ line, link, group })
    }
  })
  const busLoads = onLinks.map(({ line, link, group }) => ({ line, link, routes: group ? sharing.get(group)! : 1 }))

  const carLinkVolume = new Float64Array(car.nLinks)
  const throughVolume = new Float64Array(car.nLinks)
  const pcu = new Float64Array(car.nLinks)
  const truckLinkVolume = new Float64Array(car.nLinks)
  let times = carTimes(car, pcu)
  const routing = new Float64Array(car.nLinks)
  const nMoves = car.moveKind.length
  const moveVolume = new Float64Array(nMoves)
  const leftPcu = new Float64Array(car.nLinks)
  const extras = new Float32Array(nMoves)
  const result: DayAssignment = { car: [], carThrough: [], bike: [], bus: [], truck: [], carTime: [], carControlDelay: [], hours: [], carLinkTimes: [], turns: [], moveExtras: [], routeTimes: [] }
  const turnAt = new Map<number, TurnResult>()
  routeTimes(car, times, pcu, routing)
  moveExtras(car, pcu, leftPcu, extras)

  for (let hour = 0; hour < 24; hour++) {
    const base = hourShare(params, hour)
    const share = base * factors.local[hour]
    const throughShare = base * factors.through[hour]
    const out = params.outboundShare[hour]
    const lineFreq = buses.map((b) => b.passagesByHour?.[hour] ?? params.busesPerHour[hour])
    busesOnLink.fill(0)
    for (const { line, link, routes } of busLoads) busesOnLink[link] += lineFreq[line] / routes
    // Wait and pace come from the best line within walking distance of the origin.
    const bestLine = zones.map((z) => z.lines.reduce((best, k) => (best < 0 || lineFreq[k] > lineFreq[best] ? k : best), -1))
    const transit = new Float64Array(n * n)
    for (let i = 0; i < n; i++) {
      const k = bestLine[i]
      for (let j = 0; j < n; j++) {
        if (k < 0 || !zones[j].servedByTransit || lineFreq[k] <= 0) {
          transit[i * n + j] = Infinity
          continue
        }
        const pace = buses[k].minPerKm
        const ride = pace ? (haversineM(zones[i].center, zones[j].center) / 1000) * DETOUR * pace : freeCarMin[i * n + j] * BUS_TIME_FACTOR
        const minutes = ride + BUS_WAIT_HALF_INTERVAL_MIN / lineFreq[k] + 2 * WALK_TO_STOP_MIN
        transit[i * n + j] = minutes <= MAX_TRANSIT_MIN ? minutes : Infinity
      }
    }
    const hourContext: HourContext = { hour, share, throughShare, local: factors.local[hour], out, transit }

    let sums!: OriginSums
    for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
      sums = yield { ctx, hour: hourContext, routing, extras }
      let maxVc = 0
      let change = 0
      let total = 0
      for (let l = 0; l < car.nLinks; l++) {
        const flow = sums.aux[l] + sums.throughAux[l]
        carLinkVolume[l] = iteration === 1 ? flow : carLinkVolume[l] + (flow - carLinkVolume[l]) / iteration
        throughVolume[l] = iteration === 1 ? sums.throughAux[l] : throughVolume[l] + (sums.throughAux[l] - throughVolume[l]) / iteration
        truckLinkVolume[l] = iteration === 1 ? sums.truckAux[l] : truckLinkVolume[l] + (sums.truckAux[l] - truckLinkVolume[l]) / iteration
        const next = carLinkVolume[l] + BUS_PCE * busesOnLink[l] + params.truckPce * truckLinkVolume[l]
        change += Math.abs(next - pcu[l])
        total += next
        pcu[l] = next
        maxVc = Math.max(maxVc, pcu[l] / car.capacity[l])
      }
      leftPcu.fill(0)
      for (let m = 0; m < nMoves; m++) moveVolume[m] = iteration === 1 ? sums.moveAux[m] : moveVolume[m] + (sums.moveAux[m] - moveVolume[m]) / iteration
      for (let l = 0; l < car.nLinks; l++) {
        for (let m = car.moveStart[l]; m < car.moveStart[l + 1]; m++) if (car.moveKind[m] === 1) leftPcu[l] += moveVolume[m]
      }
      times = carTimes(car, pcu)
      routeTimes(car, times, pcu, routing)
      moveExtras(car, pcu, leftPcu, extras)
      if (maxVc < CONVERGENCE_VC) break
      // From the second iteration, the average moved by so little that another one would not change the routes.
      if (iteration > 1 && change <= CONVERGENCE_CHANGE * total) break
    }
    const { modeTrips, residentTrips, modeMinutes, unserved, bikeOd } = sums
    for (let l = 0; l < car.nLinks; l++) {
      if (car.cycle[l] <= 0 && car.stop[l] === 0) continue
      const node = car.to[l]
      for (let k = car.outStart[node]; k < car.outStart[node + 1]; k++) {
        const m = car.moveStart[l] + k - car.outStart[node]
        if (moveVolume[m] <= 0) continue
        const key = m
        let turn = turnAt.get(key)
        if (!turn) {
          const kind = car.moveKind[m] as 0 | 1 | 2
          turn = { node, inSlot: car.slot[l], outSlot: car.slot[car.outLinks[k]], kind, code: movementCode(car.headIn[l] + (car.montrealGrid[l] ? MONTREAL_GRID_ROTATION_DEG : 0), kind), vph: new Float32Array(24), delayS: new Float32Array(24) }
          turnAt.set(key, turn)
          result.turns.push(turn)
        }
        turn.vph[hour] = moveVolume[m]
        turn.delayS[hour] = delayOnMovements(car, l) ? extras[m] : controlDelay(car, l, pcu)
      }
    }
    result.moveExtras.push(extras.slice())
    result.routeTimes.push(Float32Array.from(routing))

    const bikeVolume = new Float64Array(bike.nLinks)
    const bikeFlow = new Float64Array(bike.nNodes)
    const bikeLinkFlow = new Float64Array(bike.nLinks)
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) if (bikeOd[i * n + j] > 0 && Number.isFinite(bikeTrees[i].cost[zoneNodes[j]])) bikeFlow[zoneNodes[j]] += bikeOd[i * n + j]
      loadTree(bike, bikeTrees[i], bikeFlow, bikeLinkFlow, bikeVolume)
    }

    let vehKm = 0
    let delay = 0
    let congested = 0
    for (let l = 0; l < car.nLinks; l++) {
      vehKm += (carLinkVolume[l] * car.lengthM[l]) / 1000
      delay += (carLinkVolume[l] * (times[l] - car.freeTime[l])) / 3600
      if (pcu[l] / car.capacity[l] >= CONGESTED_VC) congested++
    }
    let bikeKm = 0
    for (let l = 0; l < bike.nLinks; l++) bikeKm += (bikeVolume[l] * bike.lengthM[l]) / 1000
    let truckKm = 0
    for (let l = 0; l < car.nLinks; l++) truckKm += (truckLinkVolume[l] * car.lengthM[l]) / 1000
    let busKm = 0
    for (let l = 0; l < car.nLinks; l++) busKm += (busesOnLink[l] * car.lengthM[l]) / 1000

    const avg = (m: keyof typeof modeTrips) => (modeTrips[m] > 0 ? modeMinutes[m] / modeTrips[m] : 0)
    result.car.push(scatter(car, carLinkVolume, nSlots))
    result.carThrough.push(scatter(car, throughVolume, nSlots))
    result.bike.push(scatter(bike, bikeVolume, nSlots))
    result.bus.push(scatter(car, busesOnLink, nSlots))
    result.truck.push(scatter(car, truckLinkVolume, nSlots))
    result.carTime.push(scatter(car, times, nSlots, NaN))
    const controlDelays = new Float64Array(car.nLinks)
    for (let l = 0; l < car.nLinks; l++) controlDelays[l] = controlDelay(car, l, pcu)
    result.carControlDelay.push(scatter(car, controlDelays, nSlots))
    result.carLinkTimes.push(times)
    result.hours.push({
      hour,
      modes: {
        car: { trips: modeTrips.car, avgMinutes: avg('car'), vehKm },
        bike: { trips: modeTrips.bike, avgMinutes: avg('bike'), vehKm: bikeKm },
        transit: { trips: modeTrips.transit, avgMinutes: avg('transit'), vehKm: busKm },
        truck: { trips: modeTrips.truck, avgMinutes: avg('truck'), vehKm: truckKm },
      },
      residentTrips: { ...residentTrips },
      unservedTrips: unserved,
      carDelayHours: delay,
      congestedSlots: congested,
      buses: busKm,
    })
    onProgress((hour + 1) / 24)
  }
  return result
}

/** `assignDaySteps` on the calling thread. */
export function assignDay(...args: Parameters<typeof assignDaySteps>): DayAssignment {
  return runAssignment(assignDaySteps(...args))
}
