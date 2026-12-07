import { addZoneAccess } from './access'
import { assignDaySteps, runAssignment, type AssignStep, type BusLine, type OriginSums, BUS_PCE, BUS_TIME_FACTOR, controlDelay, truckLinkCosts } from './assign'
import type { AssignPool } from './assignPool'
import { calibrationFactors, fitSites, fitTurns, matchEdgeSection, matchSites } from './counts'
import { workTripDistance } from './commute'
import { activityAtHour, buildDemand, buildZones, CAR_OCCUPANCY, hourShare, type Demand, type GatewayDaily, type Zone } from './demand'
import { applyEdits, buildGraph, connectivity, hubNode, nodeDistanceM, pathTo, Router, type Graph, type ScenarioNetwork } from './graph'
import { odOverride, type OdMatrix } from './od'
import { studyCells } from './studyArea'
import { ROAD_CLASSES } from './roadClasses'
import type { CalibrationFactors, CountSite, DemandParams, Edit, EdgeSection, LngLat, Network, RunResult } from './types'
import { carRouteCosts } from './valueOfTime'

export interface SimulationInput {
  scenarioKey: string
  network: Network
  edits: Edit[]
  params: DemandParams
  sites: CountSite[]
  /** Factors from a calibrated reference run, reused so scenarios compare on the same demand. */
  factors: CalibrationFactors | null
  calibrate: boolean
  /** Survey matrix of the sector, if one was imported: it replaces the gravity trips of the pairs it covers. */
  od?: OdMatrix | null
}

export interface Simulation {
  net: ScenarioNetwork
  car: Graph
  bike: Graph
  demand: Demand
  result: RunResult
  carLinkTimes: Float32Array[]
  moveExtras: Float32Array[]
  routeTimes: Float32Array[]
}

/** Cars per day and direction crossing the sector edge at a gateway, and the MTMD section it comes from (null: class volume). */
export interface EdgeVolume {
  daily: number
  section: EdgeSection | null
}

/**
 * Typical cars per day and direction crossing the sector edge at each gateway. A gateway on a numbered road matched to an MTMD section
 * takes half its DJMA. Elsewhere the class volume per lane, with lanes capped at the class default (one on a ramp: turn lanes and
 * auxiliary lanes at the cut do not carry through traffic) and ramps scaled by `rampEdgeFactor`.
 */
export function edgeVolumes(net: ScenarioNetwork, params: DemandParams): Map<number, EdgeVolume> {
  const volumes = new Map<number, EdgeVolume>()
  for (const sg of net.segments) {
    const spec = ROAD_CLASSES[sg.roadClass]
    if (sg.status !== 'open' || !spec.cars) continue
    // A ramp's default is one lane, as at import (`buildNetwork`).
    const lanes = Math.min(Math.max(sg.lanesForward, sg.lanesBackward), sg.ramp ? 1 : spec.lanesPerDirection)
    const classDaily = lanes * spec.edgeDailyPerLane * (sg.ramp ? params.rampEdgeFactor : 1)
    for (const node of [sg.from, sg.to]) {
      if (!net.nodes[node].gateway) continue
      const section = !sg.ramp && net.edgeSections?.length ? matchEdgeSection(net.edgeSections, [net.nodes[node].lon, net.nodes[node].lat], headingAt(sg.coords, node === sg.from)) : null
      const volume = { daily: section ? section.daily / 2 : classDaily, section }
      const known = volumes.get(node)
      // A matched section outranks the class volume of another road meeting at the same gateway.
      if (!known || (!!section && !known.section) || (!!section === !!known.section && volume.daily > known.daily)) volumes.set(node, volume)
    }
  }
  return volumes
}

/** Heading of a polyline at its start (or end), degrees from east, counter-clockwise, in local metres. */
function headingAt(coords: LngLat[], atStart: boolean): number {
  const [a, b] = atStart ? [coords[0], coords[1]] : [coords[coords.length - 2], coords[coords.length - 1]]
  return (Math.atan2(b[1] - a[1], (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180)) * 180) / Math.PI
}

/**
 * Which gateways cars can use, from the routable core around `hubNode` and from the gateways themselves: a road with no link to the
 * local streets inside the sector (an autoroute without an interchange in it) still carries the traffic that crosses it.
 * `exits` lists, for each gateway, the other gateways a car entering there can drive to. `isolated` lists the nodes outside that core
 * which cars can both drive to from a gateway and leave by one (an industrial park reached only from outside the sector), with
 * those gateways.
 */
export function gatewayAccess(net: ScenarioNetwork, g: Graph) {
  const { reached, reaching } = connectivity(g, hubNode(g))
  const entry = reaching.slice()
  const exit = reached.slice()
  const exits = new Map<number, number[]>()
  const gateways = net.nodes.flatMap((node, i) => (node.gateway && i < g.nNodes ? [i] : []))
  const isGateway = new Uint8Array(g.nNodes)
  for (const node of gateways) isGateway[node] = 1
  const outside = (node: number) => !(reached[node] && reaching[node]) && !isGateway[node]
  const entries = new Map<number, number[]>()
  const leaves = new Map<number, number[]>()
  const inStart = new Int32Array(g.nNodes + 1)
  for (let l = 0; l < g.nLinks; l++) inStart[g.to[l] + 1]++
  for (let i = 0; i < g.nNodes; i++) inStart[i + 1] += inStart[i]
  const inFrom = new Int32Array(g.nLinks)
  const fill = inStart.slice(0, g.nNodes)
  for (let l = 0; l < g.nLinks; l++) inFrom[fill[g.to[l]]++] = g.from[l]
  const seen = new Int32Array(g.nNodes).fill(-1)
  const seenBack = new Int32Array(g.nNodes).fill(-1)
  for (const start of gateways) {
    const found: number[] = []
    const stack = [start]
    seen[start] = start
    while (stack.length) {
      const node = stack.pop()!
      for (let k = g.outStart[node]; k < g.outStart[node + 1]; k++) {
        const next = g.to[g.outLinks[k]]
        if (seen[next] === start) continue
        seen[next] = start
        if (isGateway[next]) found.push(next)
        else if (outside(next)) entries.set(next, entries.get(next)?.concat(start) ?? [start])
        stack.push(next)
      }
    }
    exits.set(start, found)
    if (found.length) entry[start] = 1
    for (const node of found) exit[node] = 1
    stack.push(start)
    seenBack[start] = start
    while (stack.length) {
      const node = stack.pop()!
      for (let k = inStart[node]; k < inStart[node + 1]; k++) {
        const prev = inFrom[k]
        if (seenBack[prev] === start) continue
        seenBack[prev] = start
        if (outside(prev)) leaves.set(prev, leaves.get(prev)?.concat(start) ?? [start])
        stack.push(prev)
      }
    }
  }
  const isolated = new Map<number, { entries: number[]; leaves: number[] }>()
  for (const [node, from] of entries) {
    const to = leaves.get(node)
    if (!to) continue
    isolated.set(node, { entries: from, leaves: to })
    // A dead end cut by the sector edge is entered and left by the same gateway.
    for (const gate of from) entry[gate] = 1
    for (const gate of to) exit[gate] = 1
  }
  return { reached, reaching, entry, exit, exits, isolated }
}

/** Slots each line's buses drive on: every car direction of every segment on a mapped line, once per line. */
export function busLines(net: ScenarioNetwork): BusLine[] {
  const byWay = new Map<number, number[]>()
  for (const sg of net.segments) {
    if (sg.status !== 'open') continue
    byWay.set(sg.wayId, [...(byWay.get(sg.wayId) ?? []), sg.id])
  }
  return net.transitLines.map((line) => {
    const slots: number[] = []
    for (const way of new Set(line.wayIds)) {
      for (const id of byWay.get(way) ?? []) {
        const sg = net.segments[id]
        if (sg.lanesForward > 0) slots.push(id * 2)
        if (sg.lanesBackward > 0) slots.push(id * 2 + 1)
      }
    }
    return { slots, passagesByHour: line.gtfs?.passagesByHour, minPerKm: line.gtfs?.minPerKm, timetable: line.gtfs?.routeId }
  })
}

/**
 * Edge traffic comes from the network as imported: a gateway's entering volume belongs to the gateways cars can enter in the imported network, its leaving volume to those they can leave by.
 * Changing a street's direction or closing it does not make its traffic vanish or appear. A volume whose gateway the scenario no longer opens to cars in that direction detours outside the sector to the nearest gateway that is,
 * in the same part of the network: a gateway linked to the routable core hands it to another gateway linked to the core, a gateway of a road with no link to the core
 * (an autoroute without an interchange in the sector) to a gateway of that same road. The volume vanishes when that part has no gateway left open to it.
 */
function edgeDemand(network: Network, net: ScenarioNetwork, entry: Uint8Array, exit: Uint8Array, params: DemandParams): GatewayDaily {
  const importedNet = applyEdits(network, [])
  const imported = edgeVolumes(importedNet, params)
  const importedCar = buildGraph(importedNet, 'car')
  const empty = new Uint8Array(importedCar.nNodes)
  const base = importedCar.nLinks > 0 ? gatewayAccess(importedNet, importedCar) : { entry: empty, exit: empty, reaching: empty, reached: empty, exits: new Map<number, number[]>() }
  const entering = new Map<number, number>()
  const leaving = new Map<number, number>()
  const add = (map: Map<number, number>, node: number, daily: number) => map.set(node, (map.get(node) ?? 0) + daily)
  // Two gateways belong to the same part of the network when the imported network leads cars from one to the other, or both to the routable core.
  const linked = (a: number, b: number, toCore: Uint8Array) =>
    toCore[a] ? !!toCore[b] : !toCore[b] && (!!base.exits.get(a)?.includes(b) || !!base.exits.get(b)?.includes(a))
  const nearest = (node: number, open: number[], toCore: Uint8Array) => {
    let target = -1
    let best = Infinity
    for (const candidate of open) {
      if (!linked(node, candidate, toCore)) continue
      const d = nodeDistanceM(net.nodes[node], net.nodes[candidate])
      if (d < best) {
        best = d
        target = candidate
      }
    }
    return target
  }
  const nodes = [...imported.keys()]
  const canEnter = nodes.filter((node) => entry[node])
  const canLeave = nodes.filter((node) => exit[node])
  for (const [node, { daily }] of imported) {
    if (base.entry[node]) {
      const target = entry[node] ? node : nearest(node, canEnter, base.reaching)
      if (target >= 0) add(entering, target, daily)
    }
    if (base.exit[node]) {
      const target = exit[node] ? node : nearest(node, canLeave, base.reached)
      if (target >= 0) add(leaving, target, daily)
    }
  }
  return { entering, leaving }
}

/** Demand zones of a network: cells weighted by their buildings, and the gateways cars can reach the sector from. */
function demandZones(network: Network, net: ScenarioNetwork, car: Graph, params: DemandParams): Zone[] {
  const access = gatewayAccess(net, car)
  const routable = access.reached.map((f, i) => f & access.reaching[i])
  // A gateway cars can only enter feeds the sector; one they can only leave receives its traffic.
  const zones = buildZones(net, routable, access, params, edgeDemand(network, net, access.entry, access.exit, params))
  addZoneAccess(car, net, zones)
  return zones
}

/** The zones a reference run of this network builds, without computing the day: what the Origin-Destination panel counts on. */
export function referenceZones(network: Network, params: DemandParams): Zone[] {
  const net = applyEdits(network, [])
  const car = buildGraph(net, 'car', undefined, params, params.hcm)
  return car.nLinks === 0 ? [] : demandZones(network, net, car, params)
}

function* simulateSteps(input: SimulationInput, onProgress: (share: number) => void): Generator<AssignStep, Simulation, OriginSums> {
  const started = performance.now()
  const net = applyEdits(input.network, input.edits)
  const car = buildGraph(net, 'car', undefined, input.params, input.params.hcm)
  const bike = buildGraph(net, 'bike', input.params.bikeSpeedKmh)
  if (car.nLinks === 0) throw new Error('Ce secteur n’a aucune rue ouverte aux voitures.')
  const zones = demandZones(input.network, net, car, input.params)
  const demand = buildDemand(zones, input.params)
  if (input.od) demand.od = odOverride(zones, input.od, studyCells(net), input.params.odWholeZoneShare)
  const nSlots = net.segments.length * 2
  const buses = busLines(net)
  const matches = matchSites(net, input.sites)

  const passes = input.calibrate && input.sites.length > 0 ? 2 : 1
  let factors: CalibrationFactors = input.factors ?? { through: new Array(24).fill(1), local: new Array(24).fill(1) }
  const run = (pass: number) =>
    assignDaySteps(car, bike, demand, input.params, buses, nSlots, factors, (share) => onProgress((pass + share) / passes))
  let day = yield* run(0)
  const fit = () =>
    fitSites(input.sites, matches, { car: day.car, bike: day.bike, transit: day.bus, truck: day.truck, through: day.carThrough })
  let fits = fit()
  if (passes === 2) {
    const next = calibrationFactors(input.sites, fits, input.params.outlierRatio)
    factors = { through: next.through.map((f, h) => f * factors.through[h]), local: next.local.map((f, h) => f * factors.local[h]) }
    day = yield* run(1)
    fits = fit()
  }

  fits.forEach((fit, i) => {
    const turnFits = fitTurns(input.sites[i], matches[i], day.turns)
    if (turnFits.length > 0) fit.turnFits = turnFits
  })

  const carFreeTime = new Float32Array(nSlots).fill(NaN)
  const carCapacity = new Float32Array(nSlots)
  const carControl = new Uint8Array(nSlots)
  const carEndNode = new Int32Array(nSlots).fill(-1)
  for (let l = 0; l < car.nLinks; l++) {
    carFreeTime[car.slot[l]] = car.freeTime[l]
    carCapacity[car.slot[l]] = car.capacity[l]
    carControl[car.slot[l]] = car.cycle[l] > 0 ? 1 : car.stop[l] > 0 ? 2 : 0
    carEndNode[car.slot[l]] = car.to[l]
  }

  return {
    net,
    car,
    bike,
    demand,
    carLinkTimes: day.carLinkTimes,
    moveExtras: day.moveExtras,
    routeTimes: day.routeTimes,
    result: {
      scenarioKey: input.scenarioKey,
      nSlots,
      car: day.car,
      carThrough: day.carThrough,
      bike: day.bike,
      bus: day.bus,
      truck: day.truck,
      carTime: day.carTime,
      carControlDelay: day.carControlDelay,
      carControl,
      carEndNode,
      carFreeTime,
      carCapacity,
      turns: day.turns,
      hours: day.hours,
      calibrationFactors: factors,
      fits,
      workDistance: workTripDistance(zones, demand.outbound),
      elapsedMs: performance.now() - started,
    },
  }
}

/** The whole run on the calling thread. */
export function simulate(input: SimulationInput, onProgress: (share: number) => void = () => {}): Simulation {
  return runAssignment(simulateSteps(input, onProgress))
}

/** The same run with the origin zones of the assignment shared among the workers of `pool`. */
export function simulateWith(pool: AssignPool, input: SimulationInput, onProgress: (share: number) => void = () => {}): Promise<Simulation> {
  return pool.run(simulateSteps(input, onProgress))
}

/** Deterministic pseudo-random numbers so the same hour always shows the same vehicles. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface SampledTrip {
  mode: 'car' | 'bike' | 'bus' | 'truck'
  /** Result slots travelled, in order. */
  slots: number[]
  /** Seconds to drive each slot, not counting the wait at its end. */
  seconds: number[]
}

/** What a vehicle meets at the end of each slot, for the animation. Arrays are indexed by slot. */
export interface SlotControls {
  /** Signal cycle in seconds, 0 where there is no signal. */
  cycle: Float32Array
  /** Green window as shares of the cycle: from `greenStart` for `green`. */
  greenStart: Float32Array
  green: Float32Array
  /** Control type at the end of the slot, as in `Graph.stop`: 1 or 2 stop, 3 yield (no full stop). */
  stop: Uint8Array
  lanes: Uint8Array
}

export interface AnimationSample {
  trips: SampledTrip[]
  controls: SlotControls
}

/** Whether a car comes to a full stop on a link with this control type: stop signs (1, 2) only, a yield (3) is not a stop. */
export function holdsAtStop(type: number): boolean {
  return type === 1 || type === 2
}

function slotControls(sim: Simulation): SlotControls {
  const { car, result } = sim
  const c: SlotControls = {
    cycle: new Float32Array(result.nSlots),
    greenStart: new Float32Array(result.nSlots),
    green: new Float32Array(result.nSlots).fill(1),
    stop: new Uint8Array(result.nSlots),
    lanes: new Uint8Array(result.nSlots).fill(1),
  }
  for (let l = 0; l < car.nLinks; l++) {
    const slot = car.slot[l]
    c.cycle[slot] = car.cycle[l]
    c.greenStart[slot] = car.greenStart[l]
    c.green[slot] = car.green[l]
    c.stop[slot] = car.stop[l]
    c.lanes[slot] = Math.max(1, Math.round(car.lanes[l]))
  }
  return c
}

/** Driving time on each car link, without the control delay: the animation makes vehicles wait at lights and stops itself. */
function driveSeconds(sim: Simulation, params: DemandParams, hour: number, links: number[], speedFactor = 1): number[] {
  const { car, result } = sim
  const pcu = new Float64Array(car.nLinks)
  for (let l = 0; l < car.nLinks; l++) pcu[l] =
      (result.car[hour][car.slot[l]] ?? 0) + BUS_PCE * (result.bus[hour][car.slot[l]] ?? 0) + params.truckPce * (result.truck[hour][car.slot[l]] ?? 0)
  return links.map((l) => Math.max(0.5, (sim.carLinkTimes[hour][l] - controlDelay(car, l, pcu)) * speedFactor))
}

/** Each line runs end to end and back, on its own streets wherever it can. */
function busTrips(sim: Simulation, params: DemandParams, hour: number): SampledTrip[] {
  const { car, net } = sim
  const router = new Router(car)
  const segmentsByWay = new Map<number, number[]>()
  for (const sg of net.segments) if (sg.status === 'open') segmentsByWay.set(sg.wayId, [...(segmentsByWay.get(sg.wayId) ?? []), sg.id])
  const trips: SampledTrip[] = []
  for (const line of net.transitLines) {
    const perHour = line.gtfs?.passagesByHour[hour] ?? params.busesPerHour[hour]
    if (perHour <= 0) continue
    const segIds = new Set(line.wayIds.flatMap((w) => segmentsByWay.get(w) ?? []))
    if (segIds.size === 0) continue
    const nodes = [...new Set([...segIds].flatMap((id) => [net.segments[id].from, net.segments[id].to]))]
    let a = nodes[0]
    let b = nodes[0]
    let far = -1
    for (const x of nodes) for (const y of nodes) {
      const d = nodeDistanceM(net.nodes[x], net.nodes[y])
      if (d > far) {
        far = d
        a = x
        b = y
      }
    }
    // Streets off the line cost 30 times more, so the route sticks to the line.
    const costs = Float64Array.from({ length: car.nLinks }, (_, l) => car.freeTime[l] * (segIds.has(car.slot[l] >> 1) ? 1 : 30))
    const loop = [...(pathTo(router.run(a, costs), car, b) ?? []), ...(pathTo(router.run(b, costs), car, a) ?? [])]
    if (loop.length === 0) continue
    const seconds = driveSeconds(sim, params, hour, loop, BUS_TIME_FACTOR)
    const roundTrip = seconds.reduce((x, y) => x + y, 0)
    const shown = Math.max(1, Math.min(12, Math.round((perHour * roundTrip) / 3600)))
    for (let k = 0; k < shown; k++) trips.push({ mode: 'bus', slots: loop.map((l) => car.slot[l]), seconds })
  }
  return trips
}

/**
 * Vehicles on the road at once in this hour: hourly vehicles times their minutes on the road.
 * The animation then shows queues of roughly the right length.
 */
export function vehiclesOnRoad(result: RunResult, hour: number, max: number): number {
  const m = result.hours[hour].modes
  const cars = (m.car.trips / CAR_OCCUPANCY) * (m.car.avgMinutes / 60)
  const bikes = m.bike.trips * (m.bike.avgMinutes / 60)
  const trucks = m.truck.trips * (m.truck.avgMinutes / 60)
  return Math.max(20, Math.min(max, Math.round(cars + bikes + trucks)))
}

/**
 * Cumulative draw weights of the origin-destination pairs for one hour of the animation. A pair the survey matrix covers draws from the
 * matrix, as the assignment does; the other pairs keep the gravity weights, with the same activity factors as the assignment.
 */
export function tripWeights(demand: Simulation['demand'], params: DemandParams, hour: number): Float64Array {
  const n = demand.zones.length
  const weights = new Float64Array(n * n)
  const out = params.outboundShare[hour]
  const od = demand.od
  const share = hourShare(params, hour)
  if (share <= 0) return weights
  let total = 0
  for (let k = 0; k < weights.length; k++) {
    if (od?.covered[k]) {
      // La matrice est en trajets de l'heure ; le poids gravitaire est à l'échelle de la journée (2 * part pour les personnes, part pour l'externe).
      weights[k] = total += od.person[hour][k] / (2 * share) + od.external[hour][k] / share
      continue
    }
    const origin = demand.zones[Math.floor(k / n)]
    const destination = demand.zones[k % n]
    weights[k] = total +=
      out * demand.outbound[k] * activityAtHour(destination, hour) + (1 - out) * demand.inbound[k] * activityAtHour(origin, hour, 'from') + demand.external[k]
  }
  return weights
}

/** Draws trips for one hour in proportion to each mode's traffic and routes them, for the animation. */
export function sampleTrips(sim: Simulation, params: DemandParams, hour: number, max: number): AnimationSample {
  const { demand, result } = sim
  const controls = slotControls(sim)
  const n = demand.zones.length
  const stats = result.hours[hour].modes
  const truckShare = stats.truck.vehKm / Math.max(1e-9, stats.car.vehKm + stats.truck.vehKm)
  const carShare = stats.car.trips / CAR_OCCUPANCY / Math.max(1, stats.car.trips / CAR_OCCUPANCY + stats.bike.trips)
  const random = mulberry32(hour * 7919 + 17)
  const weights = tripWeights(demand, params, hour)
  const total = weights.length > 0 ? weights[weights.length - 1] : 0
  if (total <= 0 || hourShare(params, hour) <= 0) return { trips: [], controls }

  const trips: SampledTrip[] = busTrips(sim, params, hour)
  const count = vehiclesOnRoad(result, hour, max)
  const routers = { car: new Router(sim.car), bike: new Router(sim.bike), truck: new Router(sim.car) }
  const truckCosts = truckLinkCosts(sim.car, sim.routeTimes[hour])
  const carCosts = carRouteCosts(sim.car, sim.routeTimes[hour], params.valueOfTime)
  const requests: { mode: 'car' | 'bike' | 'truck'; origin: number; destination: number }[] = []
  for (let s = 0; s < count; s++) {
    const r = random() * total
    let lo = 0
    let hi = weights.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (weights[mid] < r) lo = mid + 1
      else hi = mid
    }
    const external = demand.zones[Math.floor(lo / n)].kind === 'gateway' || demand.zones[lo % n].kind === 'gateway'
    const car = external || random() < carShare
    requests.push({ mode: car ? (random() < truckShare ? 'truck' : 'car') : 'bike', origin: Math.floor(lo / n), destination: lo % n })
  }
  requests.sort((a, b) => a.origin - b.origin || a.mode.localeCompare(b.mode))
  let key = ''
  let tree = null
  for (const req of requests) {
    const g = req.mode === 'bike' ? sim.bike : sim.car
    const costs = req.mode === 'car' ? carCosts : req.mode === 'truck' ? truckCosts : sim.bike.freeTime
    if (`${req.mode}:${req.origin}` !== key) {
      key = `${req.mode}:${req.origin}`
      tree = routers[req.mode].run(demand.zones[req.origin].node, costs, req.mode === 'bike' ? undefined : sim.moveExtras[hour])
    }
    const path = pathTo(tree!, g, demand.zones[req.destination].node)
    if (!path || path.length === 0) continue
    const slots = path.map((l) => g.slot[l])
    trips.push({ mode: req.mode, slots, seconds: req.mode !== 'bike' ? driveSeconds(sim, params, hour, path) : path.map((l) => costs[l]) })
  }
  return { trips, controls }
}
