import { CAR_OCCUPANCY } from './demand'
import type { Graph, ShortestPathTree } from './graph'
import type { HourStats, ValueOfTimeParams } from './types'

export type { ValueOfTimeParams }

/**
 * Where the default hourly values come from: Ministère des Transports et de la Mobilité durable du Québec,
 * Guide de l'analyse avantages-coûts des projets publics en transport routier, édition 2023, partie 2 « Paramètres »,
 * section 2 « Valeur horaire du temps », tableau « Déplacements – Véhicules légers » (page 4), en dollars canadiens de 2019.
 * Ce tableau donne 30,27 $ (affaires), 15,95 $ (autres, conducteur) et 15,95 $ (autres, passagers). Faute de motif connu,
 * le guide prescrit 5 % de déplacements d'affaires et 95 % d'autres : 0,05 × 30,27 + 0,95 × 15,95 = 16,67 $ pour le conducteur.
 */
export const VOT_SOURCE = {
  guide: "Guide de l'analyse avantages-coûts des projets publics en transport routier, ministère des Transports et de la Mobilité durable du Québec",
  edition: 'Guide 2023, partie 2 · Paramètres (valeurs de 2019)',
  table: 'Section 2 · Valeur horaire du temps, Déplacements – Véhicules légers',
  dollarsOf: 2019,
}

/** Value of one vehicle-hour: the driver, plus the other occupants of an average car. */
export function vehicleValuePerHour(v: ValueOfTimeParams): number {
  return v.driverPerHour + (CAR_OCCUPANCY - 1) * v.passengerPerHour
}

/**
 * Link costs a car routes on, in seconds-equivalent: the time plus the cost of the distance expressed as time
 * at the value of a vehicle-hour. Without a cost per kilometre, or when a vehicle-hour is worth nothing (the cost of the
 * distance then has no time to be expressed in), it returns `times` itself, so routes do not move.
 */
export function carRouteCosts(g: Graph, times: ArrayLike<number>, v: ValueOfTimeParams, out?: Float64Array): ArrayLike<number> {
  const perHour = vehicleValuePerHour(v)
  if (!(v.carCostPerKm > 0) || !(perHour > 0)) return times
  const secondsPerKm = (v.carCostPerKm / perHour) * 3600
  const costs = out ?? new Float64Array(g.nLinks)
  for (let l = 0; l < g.nLinks; l++) costs[l] = times[l] + (secondsPerKm * g.lengthM[l]) / 1000
  return costs
}

let linkSeconds = new Float64Array(0)

/**
 * Real seconds to reach each node on a tree built from generalized costs: the sum of `times` along its route,
 * plus `moveExtra` (seconds per movement, as given to `Router.run`) when the tree was built with it.
 * Unreachable nodes get Infinity.
 */
export function treeSeconds(tree: ShortestPathTree, g: Graph, times: ArrayLike<number>, out: Float64Array, moveExtra?: ArrayLike<number>): Float64Array {
  if (linkSeconds.length < g.nLinks) linkSeconds = new Float64Array(g.nLinks)
  for (let k = 0; k < tree.settled; k++) {
    const link = tree.order[k]
    const before = tree.linkPred[link]
    linkSeconds[link] = before === -1 ? times[link] : linkSeconds[before] + times[link] + (moveExtra ? moveExtra[g.moveStart[before] + g.outPos[link]] : 0)
  }
  for (let node = 0; node < g.nNodes; node++) {
    const link = tree.predLink[node]
    out[node] = link !== -1 ? linkSeconds[link] : tree.cost[node] === 0 ? 0 : Infinity
  }
  return out
}

/** What the delay of the cars costs, by hour and for the day: vehicle-hours of delay times the value of a vehicle-hour. */
export function lostTimeCost(hours: HourStats[], v: ValueOfTimeParams): { byHour: number[]; day: number } {
  const perHour = vehicleValuePerHour(v)
  const byHour = hours.map((h) => h.carDelayHours * perHour)
  return { byHour, day: byHour.reduce((a, b) => a + b, 0) }
}
