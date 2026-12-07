import type { HcmParams, StopMovement } from './types'

export type { HcmParams, StopMovement }

/**
 * Where the HCM values come from: Highway Capacity Manual 2000, metric units. Chapter 16 gives the saturation flow of a
 * signalized lane group, `s = s0 × N × fw × fHV × fp…` (equation 16-4), and its factors (exhibit 16-7). Chapter 17 gives
 * the base critical gaps and follow-up times of a two-way stop on a two-lane main street (exhibit 17-5).
 */
export const HCM_SOURCE = {
  manual: 'Highway Capacity Manual 2000, Transportation Research Board',
  edition: 'HCM 2000, unités métriques',
  saturation: 'Chapitre 16 · Carrefours à feux, équation 16-4 et tableau 16-7 (facteurs de largeur fw, de véhicules lourds fHV et de stationnement fp)',
  stopGaps: 'Chapitre 17 · Carrefours sans feux, tableau 17-5 (créneaux critiques et temps de suite de base, rue principale à deux voies)',
  parking: 'Chapitre 16 · exemple de calcul 1, 20 manœuvres de stationnement par heure (valeur par défaut du tableau 10-12)',
}

/** Metres of lane width that move the width factor by 1 (HCM 2000 exhibit 16-7, metric: `fw = 1 + (W − 3,6) / 9`). */
export const LANE_WIDTH_FACTOR_M = 9
/** Seconds a parking maneuver blocks the lane next to it, and the most maneuvers per hour the formula takes (exhibit 16-7). */
export const PARKING_BLOCK_S = 18
export const MAX_PARKING_MANEUVERS = 180
/** Lowest parking factor (exhibit 16-7). */
export const MIN_PARKING_FACTOR = 0.05

/** Lane width factor `fw`: 1 without adjustment or without a known width. */
export function laneWidthFactor(laneWidthM: number | undefined, hcm: HcmParams): number {
  if (!hcm.adjust || laneWidthM === undefined) return 1
  return 1 + (laneWidthM - hcm.referenceLaneWidthM) / LANE_WIDTH_FACTOR_M
}

/** Parking factor `fp` of a lane group with parking along its curb: 1 without adjustment or without parking. */
export function parkingFactor(lanes: number, curbParking: boolean, hcm: HcmParams): number {
  if (!hcm.adjust || !curbParking || lanes <= 0) return 1
  const maneuvers = Math.min(MAX_PARKING_MANEUVERS, Math.max(0, hcm.parkingManeuversPerHour))
  return Math.max(MIN_PARKING_FACTOR, (lanes - 0.1 - (PARKING_BLOCK_S * maneuvers) / 3600) / lanes)
}

/** Saturation flow of an approach at a green light, passenger cars per hour, before the share of green. */
export function saturationFlow(lanes: number, laneWidthM: number | undefined, curbParking: boolean, hcm: HcmParams): number {
  return hcm.baseSaturation * lanes * laneWidthFactor(laneWidthM, hcm) * parkingFactor(lanes, curbParking, hcm)
}

/**
 * A capacity in passenger cars per hour, as vehicles per hour when a share of them are trucks worth `truckPce` cars:
 * the heavy-vehicle factor `fHV = 1 / (1 + share × (ET − 1))` with ET = `truckPce`. For display only: the engine counts
 * trucks in its volumes, so applying it to a capacity as well would count them twice.
 */
export function vehicleCapacity(pcuPerHour: number, truckShare: number, truckPce: number): number {
  const share = Math.min(1, Math.max(0, truckShare))
  return pcuPerHour / (1 + share * (truckPce - 1))
}
