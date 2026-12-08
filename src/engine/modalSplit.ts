import { PARAM_LIMITS } from './paramLimits'
import type { DemandParams, HourStats, PersonMode } from './types'

/**
 * Modal shares published by the Origin-Destination household surveys, 24 hours.
 * The model has no walking mode: `active` (walking and cycling together) is compared to the simulated bike share.
 */
export interface ModalSurvey {
  id: 'montreal' | 'quebec'
  name: string
  year: number
  source: string
  /** Percent of trips, as published. `other` covers the modes the model does not simulate and is left out of the target. */
  published: { car: number; transit: number; active: number; other: number }
  /** Rough survey territory, [west, south, east, north]. */
  bbox: [number, number, number, number]
}

export const MODAL_SURVEYS: Record<ModalSurvey['id'], ModalSurvey> = {
  montreal: {
    id: 'montreal',
    name: 'Montréal',
    year: 2018,
    source:
      'ARTM, EOD 2018, « La mobilité des personnes dans la région métropolitaine de Montréal : tableaux par secteurs municipaux » (22 juin 2020), p. 40, secteur « 100 - Montréal », déplacements produits, 24 h, tous motifs sauf retour. Non motorisés : vélo et marche regroupés (la part du vélo seule n’est pas publiée). Autres motorisés : 2,5 %, chevauchement avec les trois autres parts dans le tableau (le total dépasse 100 %), donc hors cible.',
    published: { car: 56.3, transit: 25.3, active: 17.6, other: 2.5 },
    bbox: [-74.6, 45.1, -73.0, 46.2],
  },
  quebec: {
    id: 'quebec',
    name: 'Québec-Lévis',
    year: 2017,
    source:
      'CMQ et MTMD, EOD 2017, « Faits saillants », figure 8 et tableau 10, 24 h, territoire complet. Auto : conducteur 63,9 % et passager 14,6 %. Non motorisés : vélo 1,2 % et marche 9,2 %. Autres : 4,8 %.',
    published: { car: 78.5, transit: 7.0, active: 10.4, other: 4.8 },
    bbox: [-71.7, 46.5, -70.7, 47.1],
  },
}

export interface SurveyRegion {
  survey: ModalSurvey
  /** False when the position is outside both survey territories and the default region stands in. */
  inside: boolean
}

/** Survey for a position; the rest of Québec uses Québec-Lévis, the nearest smaller-city survey. */
export function surveyFor(lon: number, lat: number): SurveyRegion {
  for (const survey of [MODAL_SURVEYS.montreal, MODAL_SURVEYS.quebec]) {
    const [w, s, e, n] = survey.bbox
    if (lon >= w && lon <= e && lat >= s && lat <= n) return { survey, inside: true }
  }
  return { survey: MODAL_SURVEYS.quebec, inside: false }
}

export type ModeShares = Record<PersonMode, number>

/** Survey shares of car, transit and active trips, rescaled to add up to 1 over the modes the model simulates. */
export function surveyTarget(survey: ModalSurvey): ModeShares {
  const { car, transit, active } = survey.published
  const total = car + transit + active
  return { car: car / total, transit: transit / total, bike: active / total }
}

export interface Calibration {
  constants: DemandParams['modeConstants']
  shares: ModeShares
  iterations: number
  /** Largest gap between a simulated and an observed share, in share points (0 to 1). */
  maxGap: number
  converged: boolean
}

/** Day shares of car, bike and transit trips of residents (edge and through traffic left out, as in the survey). */
export function simulatedShares(hours: HourStats[]): ModeShares {
  const trips = { car: 0, bike: 0, transit: 0 }
  for (const h of hours) for (const m of ['car', 'bike', 'transit'] as const) trips[m] += h.residentTrips[m]
  const total = trips.car + trips.bike + trips.transit
  return total > 0 ? { car: trips.car / total, bike: trips.bike / total, transit: trips.transit / total } : { car: 0, bike: 0, transit: 0 }
}

const MAX_STEP = 3

function gap(a: ModeShares, b: ModeShares) {
  return Math.max(Math.abs(a.car - b.car), Math.abs(a.bike - b.bike), Math.abs(a.transit - b.transit))
}

/**
 * Moves the bike and transit constants until the simulated shares meet the target. The car constant stays at its
 * starting value as the reference. Each step adds ln(target / simulated), relative to the car gap, to a constant: the exact fix for a logit
 * whose utilities are only shifted. A moved constant stays within the limits the project loader accepts. `simulate` returns the shares for a set of constants.
 */
export async function calibrateModeConstants(
  target: ModeShares,
  start: DemandParams['modeConstants'],
  simulate: (constants: DemandParams['modeConstants']) => Promise<ModeShares>,
  toleranceShare = 0.005,
  maxIterations = 8,
): Promise<Calibration> {
  let constants = { ...start }
  let shares = await simulate(constants)
  let iterations = 0
  while (gap(shares, target) > toleranceShare && iterations < maxIterations) {
    // Two logarithms: the ratio to a share near 0 overflows, and Infinity minus Infinity would make a constant NaN.
    const logRatio = (mode: PersonMode) => (target[mode] > 0 && shares[mode] > 0 ? Math.log(target[mode]) - Math.log(shares[mode]) : 0)
    const carGap = logRatio('car')
    const step = (mode: 'bike' | 'transit') =>
      target[mode] > 0 && shares[mode] > 0 ? Math.max(-MAX_STEP, Math.min(MAX_STEP, logRatio(mode) - carGap)) : 0
    const { min, max } = PARAM_LIMITS.modeConstants
    const moved = (mode: 'bike' | 'transit') => Math.min(max, Math.max(min, constants[mode] + step(mode)))
    constants = { ...constants, bike: moved('bike'), transit: moved('transit') }
    shares = await simulate(constants)
    iterations++
  }
  const maxGap = gap(shares, target)
  return { constants, shares, iterations, maxGap, converged: maxGap <= toleranceShare }
}
