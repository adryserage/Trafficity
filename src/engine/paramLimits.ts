import { MAX_PARKING_MANEUVERS } from './hcm'

export interface Limits {
  min: number
  max: number
}

const CRITICAL_GAP: Limits = { min: 1, max: 15 }
const FOLLOW_UP: Limits = { min: 1, max: 10 }
const SHARE: Limits = { min: 0, max: 1 }
const NOT_NEGATIVE: Limits = { min: 0, max: Infinity }
// Far above any real place, and low enough for the products and sums of the zones to stay finite.
const UP_TO_A_MILLION: Limits = { min: 0, max: 1e6 }

/**
 * Bounds of assumptions one types, by their path in `DemandParams`. The panel and the project loader both read them.
 * On a table or a series of hours, they hold for each of its numbers.
 */
export const PARAM_LIMITS = {
  'hcm.baseSaturation': { min: 100, max: 3000 },
  'hcm.allWayStopFlow': { min: 100, max: 4000 },
  'hcm.referenceLaneWidthM': { min: 2.4, max: 4.8 },
  'hcm.parkingManeuversPerHour': { min: 0, max: MAX_PARKING_MANEUVERS },
  'hcm.stopGaps.right.criticalGapS': CRITICAL_GAP,
  'hcm.stopGaps.right.followUpS': FOLLOW_UP,
  'hcm.stopGaps.through.criticalGapS': CRITICAL_GAP,
  'hcm.stopGaps.through.followUpS': FOLLOW_UP,
  'hcm.stopGaps.left.criticalGapS': CRITICAL_GAP,
  'hcm.stopGaps.left.followUpS': FOLLOW_UP,
  levelCrossingDelayS: { min: 0, max: 3600 },
  tripsPer100m2Home: UP_TO_A_MILLION,
  maxBuildingFloorM2: { min: 0, max: 1e9 },
  edgeTrafficFactor: UP_TO_A_MILLION,
  rampEdgeFactor: UP_TO_A_MILLION,
  throughShare: SHARE,
  odWholeZoneShare: SHARE,
  otherHomeShare: SHARE,
  outlierRatio: { min: 1, max: Infinity },
  distanceDecayPerKm: NOT_NEGATIVE,
  zoneSizeM: { min: 10, max: Infinity },
  attraction: UP_TO_A_MILLION,
  poleProfiles: NOT_NEGATIVE,
  truckShare: { min: 0, max: 0.5 },
  truckHourly: NOT_NEGATIVE,
  hourlyProfile: NOT_NEGATIVE,
  outboundShare: SHARE,
  // Holds for the timetable of a line too. A frequency of 1e308 gave infinite bus volumes.
  busesPerHour: UP_TO_A_MILLION,
  valueOfTime: NOT_NEGATIVE,
  // Below 1 km/h, nobody rides; a negative speed gave links a negative cost.
  bikeSpeedKmh: { min: 1, max: 100 },
  // A negative weight would prefer the longer trip.
  timeWeightPerMin: { min: 0, max: 100 },
  // Wide and symmetric: the calibration writes them too, and holds them here.
  modeConstants: { min: -1000, max: 1000 },
  walkAccessM: NOT_NEGATIVE,
  // A truck takes at least the room of a car.
  truckPce: { min: 1, max: 100 },
  'countConfidence.halfLifeYears': { min: 0.1, max: 100 },
  'countConfidence.undatedFactor': SHARE,
  'countConfidence.source': SHARE,
  'countConfidence.method': SHARE,
  'countConfidence.high': SHARE,
  'countConfidence.medium': SHARE,
} satisfies Record<string, Limits>

export const inLimits = (v: unknown, { min, max }: Limits) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
