import { decimalComma } from './decimal'
import { buildDemand, DEFAULT_DEMAND, type Zone } from './demand'
import { haversineM } from './geo'
import type { DemandParams } from './types'

/**
 * Motif « travail » du modèle : le moteur n'a pas de motif de déplacement, alors les déplacements de travail sont ceux du
 * matin, du domicile vers un lieu d'activité (matrice `outbound`). La distance se mesure en ligne droite entre les
 * centres des zones, comme celle du recensement.
 */
export const WORK_TRIP_RULE = 'Déplacements domicile vers lieux d’activité, distance en ligne droite entre les centres de zones.'

export interface TripDistance {
  /** Weighted median, km. */
  medianKm: number
  /** Weighted mean, km. */
  meanKm: number
  /** Person trips per day behind the figures. */
  trips: number
}

/** Distribution of the straight-line distance of work trips between internal zones. Null when there are none. */
export function workTripDistance(zones: Zone[], outbound: Float64Array): TripDistance | null {
  const n = zones.length
  const pairs: { km: number; w: number }[] = []
  let trips = 0
  let sum = 0
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const w = outbound[i * n + j]
      if (!(w > 0) || zones[i].kind !== 'internal' || zones[j].kind !== 'internal') continue
      const km = haversineM(zones[i].center, zones[j].center) / 1000
      pairs.push({ km, w })
      trips += w
      sum += w * km
    }
  }
  if (trips <= 0) return null
  pairs.sort((a, b) => a.km - b.km)
  let acc = 0
  let medianKm = pairs[pairs.length - 1].km
  for (const p of pairs) {
    acc += p.w
    if (acc >= trips / 2) {
      medianKm = p.km
      break
    }
  }
  return { medianKm, meanKm: sum / trips, trips }
}

export interface DecayFit {
  distanceDecayPerKm: number
  /** Simulated median at the fitted decay, km. */
  medianKm: number
  /** The simulated median is within the tolerance of the target. */
  converged: boolean
}

const MAX_DECAY = 10

/**
 * Finds the `distanceDecayPerKm` whose simulated median work-trip distance matches `targetKm`. The median falls as the
 * decay rises, so the search bisects. A target the zones cannot reach (farther than the zero-decay median, or nearer than
 * the median at the maximum decay) returns the closest decay with `converged: false`.
 */
export function calibrateDecay(zones: Zone[], params: DemandParams, targetKm: number, tolerance = 0.05): DecayFit | null {
  const median = (decay: number) => workTripDistance(zones, buildDemand(zones, { ...params, distanceDecayPerKm: decay }).outbound)?.medianKm ?? null
  const hi0 = median(0)
  const lo0 = median(MAX_DECAY)
  if (hi0 === null || lo0 === null) return null
  const within = (m: number) => Math.abs(m - targetKm) <= tolerance * targetKm
  if (targetKm >= hi0) return { distanceDecayPerKm: 0, medianKm: hi0, converged: within(hi0) }
  if (targetKm <= lo0) return { distanceDecayPerKm: MAX_DECAY, medianKm: lo0, converged: within(lo0) }
  let lo = 0
  let hi = MAX_DECAY
  let best = { distanceDecayPerKm: 0, medianKm: hi0 }
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2
    const m = median(mid) as number
    best = { distanceDecayPerKm: mid, medianKm: m }
    if (within(m) && Math.abs(m - targetKm) < 1e-6 * targetKm) break
    if (m > targetKm) lo = mid
    else hi = mid
  }
  return { ...best, converged: within(best.medianKm) }
}

export interface CommuteTarget {
  city: string
  /** Median straight-line commute distance, km. */
  medianKm: number
  /** Employed people with a usual place of work in the city (the 25 % sample), denominator of the median. */
  workers: number
  source: string
}

const SOURCE =
  'Statistique Canada, tableau 98-10-0461-01, Recensement de 2021 (échantillon de 25 %) : mode de navettage selon la durée, la distance en ligne droite du domicile au travail et l’heure de départ'

/**
 * Medians interpolated linearly inside the published distance band that holds the 50th percentile, for the census
 * subdivision of each city. The table gives bands only (5 to 6.9 km for both cities), not a median.
 */
export const COMMUTE_TARGETS: CommuteTarget[] = [
  { city: 'Montréal', medianKm: 5.55, workers: 515445, source: SOURCE },
  { city: 'Québec', medianKm: 5.77, workers: 175860, source: SOURCE },
]

/** Side, in km, of the square centred on each city where `npm run calibrate` fits the default decay. */
export const CALIBRATION_SIDE_KM = 16

/**
 * Québec median measured by `npm run calibrate` in the same square, at the decay it records (the default is fitted on
 * Montréal). A new default decay needs a new measure: `commute.test.ts` fails until `decayPerKm` matches it.
 */
export const QUEBEC_AT_DEFAULT = { decayPerKm: 0.095, medianKm: 4.83 }

const quebecTarget = COMMUTE_TARGETS.find((t) => t.city === 'Québec')!.medianKm

/**
 * Where a default `distanceDecayPerKm` comes from, built from the values so the text cannot go stale. The Québec
 * sentence appears only for the decay its median was measured at.
 */
export function decaySource(decay: number, sideKm: number, quebec = QUEBEC_AT_DEFAULT, quebecTargetKm = quebecTarget): string {
  const fit = `Calée par npm run calibrate sur la médiane du recensement 2021 (Statistique Canada, tableau 98-10-0461-01), dans un carré de ${sideKm} km centré sur Montréal (${decimalComma(decay)})`
  if (decay !== quebec.decayPerKm) return fit
  const gap = Math.round((1 - quebec.medianKm / quebecTargetKm) * 100)
  return `${fit}. Avec cette valeur, Québec a une médiane simulée de ${decimalComma(quebec.medianKm)} km pour une cible de ${decimalComma(quebecTargetKm)} km (${gap} % sous la cible)`
}

/** Where the default `distanceDecayPerKm` comes from. */
export const DECAY_SOURCE = decaySource(DEFAULT_DEMAND.distanceDecayPerKm, CALIBRATION_SIDE_KM)

/** « Valeur par défaut … : source », the same text in the assumptions panel and in the report. */
export function decayDefaultNote(decay = DEFAULT_DEMAND.distanceDecayPerKm, source = DECAY_SOURCE): string {
  return `Valeur par défaut ${decimalComma(decay)} : ${source}`
}
