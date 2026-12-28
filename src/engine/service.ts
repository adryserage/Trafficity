import { BUS_PCE } from './assign'
import type { RunResult } from './types'

export type ControlType = 'signal' | 'stop'
export type ServiceLevel = 'A' | 'B' | 'C' | 'D' | 'E' | 'F'

export const SERVICE_LEVELS: ServiceLevel[] = ['A', 'B', 'C', 'D', 'E', 'F']

/** HCM upper bounds of control delay per vehicle, seconds, for levels A to E. Above the last bound the level is F. */
export const DELAY_THRESHOLDS: Record<ControlType, number[]> = {
  signal: [10, 20, 35, 55, 80],
  stop: [10, 15, 25, 35, 50],
}

/** Values of `RunResult.carControl`. */
export const CONTROL_CODE = { none: 0, signal: 1, stop: 2 } as const

/** Level of service from the average control delay per vehicle; F as soon as demand exceeds capacity (v/c above 1). */
export function levelOfService(delayS: number, controlType: ControlType, vc = 0): ServiceLevel {
  if (!(vc <= 1) || !Number.isFinite(delayS)) return 'F'
  const k = DELAY_THRESHOLDS[controlType].findIndex((limit) => delayS <= limit)
  return SERVICE_LEVELS[k === -1 ? 5 : k]
}

export interface ApproachService {
  slot: number
  control: ControlType
  /** Vehicles per hour in passenger-car equivalents, buses and trucks included. */
  volume: number
  vc: number
  delayS: number
  level: ServiceLevel
}

export interface IntersectionService {
  approaches: ApproachService[]
  /** Signalized intersections only: volume-weighted mean of the approach delays. Null for stop control. */
  delayS: number | null
  vc: number | null
  level: ServiceLevel | null
}

/** Vehicles per hour of one car link in passenger-car equivalents, as the engine counts them. */
const pcuVolume = (run: RunResult, hour: number, slot: number, truckPce: number) =>
  (run.car[hour][slot] ?? 0) + BUS_PCE * (run.bus[hour][slot] ?? 0) + truckPce * (run.truck[hour][slot] ?? 0)

/** Volume over capacity of one car link; null without capacity. */
export function capacityUse(run: RunResult, hour: number, slot: number, truckPce: number): number | null {
  const cap = run.carCapacity[slot]
  if (!(cap > 0)) return null
  return pcuVolume(run, hour, slot, truckPce) / cap
}

/** Service of one controlled approach (the car link ending in a signal or a stop sign), or null where there is none. */
export function approachService(run: RunResult, hour: number, slot: number, truckPce: number): ApproachService | null {
  const code = run.carControl[slot]
  if (code === undefined || code === CONTROL_CODE.none) return null
  const control: ControlType = code === CONTROL_CODE.signal ? 'signal' : 'stop'
  const volume = pcuVolume(run, hour, slot, truckPce)
  const vc = capacityUse(run, hour, slot, truckPce) ?? 0
  const delayS = run.carControlDelay[hour][slot]
  return { slot, control, volume, vc, delayS, level: levelOfService(delayS, control, vc) }
}

/** Service of every controlled approach arriving at `node`, and of the intersection when it has signals. */
export function intersectionService(run: RunResult, hour: number, node: number, truckPce: number): IntersectionService {
  const approaches: ApproachService[] = []
  for (let slot = 0; slot < run.nSlots; slot++) {
    if (run.carEndNode[slot] !== node) continue
    const a = approachService(run, hour, slot, truckPce)
    if (a) approaches.push(a)
  }
  const signalized = approaches.length > 0 && approaches.every((a) => a.control === 'signal')
  if (!signalized) return { approaches, delayS: null, vc: null, level: null }
  const total = approaches.reduce((sum, a) => sum + a.volume, 0)
  const weighted = (pick: (a: ApproachService) => number) =>
    total > 0 ? approaches.reduce((sum, a) => sum + pick(a) * a.volume, 0) / total : approaches.reduce((sum, a) => sum + pick(a), 0) / approaches.length
  const delayS = weighted((a) => a.delayS)
  const vc = weighted((a) => a.vc)
  const overloaded = approaches.some((a) => a.vc > 1)
  return { approaches, delayS, vc, level: overloaded ? 'F' : levelOfService(delayS, 'signal', vc) }
}
