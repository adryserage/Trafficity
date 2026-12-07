/**
 * Intelligent Driver Model (IDM) for the vehicle animation. Pure, no DOM, nothing from the engine:
 * the model only shapes how the animated vehicles speed up and brake, never the computed volumes or times.
 */

export interface IdmParams {
  /** Off by default: the animation then keeps its constant speed per street. */
  enabled: boolean
  /** Safe time headway T, in seconds. */
  timeHeadwayS: number
  /** Maximum acceleration a, in m/s². */
  maxAccel: number
  /** Comfortable deceleration b, in m/s². */
  comfortDecel: number
  /** Minimum gap s0 at standstill, bumper to bumper, in metres. */
  minGapM: number
  /** Acceleration exponent. */
  delta: number
}

export const IDM_SOURCE = 'Treiber, Hennecke et Helbing (2000), « Congested traffic states in empirical observations and microscopic simulations », Physical Review E 62, tableau 1 (T = 1,6 s, a = 0,73 m/s², b = 1,67 m/s², s0 = 2 m, exposant 4).'

export const DEFAULT_IDM: IdmParams = {
  enabled: false,
  timeHeadwayS: 1.6,
  maxAccel: 0.73,
  comfortDecel: 1.67,
  minGapM: 2,
  delta: 4,
}

/** Smallest gap used in the formula, so a vehicle pressed against its leader brakes hard instead of dividing by zero. */
const MIN_GAP_USED_M = 0.1
/** Smallest desired speed used in the formula, in m/s. */
const MIN_V0 = 0.1

/**
 * Acceleration in m/s² of a vehicle moving at `v` with `gap` metres (bumper to bumper) to its leader,
 * which moves at `vLeader`. `v0` is the desired speed. An infinite gap is a free road.
 */
export function idmAccel(v: number, gap: number, vLeader: number, v0: number, p: IdmParams): number {
  const desired = Math.max(v0, MIN_V0)
  const wanted = p.minGapM + Math.max(0, v * p.timeHeadwayS + (v * (v - vLeader)) / (2 * Math.sqrt(p.maxAccel * p.comfortDecel)))
  const closing = Number.isFinite(gap) ? (wanted / Math.max(gap, MIN_GAP_USED_M)) ** 2 : 0
  return p.maxAccel * (1 - (v / desired) ** p.delta - closing)
}
