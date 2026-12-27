import { PARAM_LIMITS, type Limits } from '../engine/paramLimits'
import { BUILDING_KIND_LABELS, DEFAULT_DEMAND } from '../engine/demand'
import type { BuildingKind, CountConfidenceParams, DemandParams } from '../engine/types'

/** Every `DemandParams` key the « Hypothèses du modèle » panel shows. Keep in step with `Assumptions()` in AssumptionsPanel.tsx. */
export const ASSUMPTION_KEYS: (keyof DemandParams)[] = [
  'tripsPer100m2Home',
  'attraction',
  'poleProfiles',
  'maxBuildingFloorM2',
  'otherHomeShare',
  'landuseKinds',
  'edgeTrafficFactor',
  'rampEdgeFactor',
  'throughShare',
  'odWholeZoneShare',
  'outlierRatio',
  'distanceDecayPerKm',
  'zoneSizeM',
  'hourlyProfile',
  'outboundShare',
  'modeConstants',
  'timeWeightPerMin',
  'bikeSpeedKmh',
  'busesPerHour',
  'walkAccessM',
  'truckShare',
  'truckHourly',
  'truckPce',
  'calmingSpeedKmh',
  'levelCrossingDelayS',
]

export { BUILDING_KIND_LABELS } from '../engine/demand'

export const clamp = (v: number, { min, max }: Limits) => Math.min(max, Math.max(min, v))

/** Puts the given keys back to `DEFAULT_DEMAND`; every other key keeps its value. */
export function resetParams(params: DemandParams, keys: (keyof DemandParams)[]): DemandParams {
  const next = { ...params }
  for (const k of keys) (next as Record<string, unknown>)[k] = structuredClone(DEFAULT_DEMAND[k])
  return next
}

/** JavaScript lists these keys before all the others, whatever order they were written in. */
const isArrayIndex = (key: string) => /^(0|[1-9]\d*)$/.test(key) && Number(key) <= 4294967294

/** Replaces the `landuse` key of one row without moving the row. Returns the same table when the name is refused. */
export function renameLanduse(table: Record<string, BuildingKind>, from: string, to: string): Record<string, BuildingKind> {
  const key = to.trim()
  if (!key || isArrayIndex(key) || (key !== from && Object.hasOwn(table, key))) return table
  return Object.fromEntries(Object.entries(table).map(([k, v]) => [k === from ? key : k, v]))
}

export function setLanduseKind(table: Record<string, BuildingKind>, landuse: string, kind: BuildingKind): Record<string, BuildingKind> {
  return { ...table, [landuse]: kind }
}

export function removeLanduse(table: Record<string, BuildingKind>, landuse: string): Record<string, BuildingKind> {
  return Object.fromEntries(Object.entries(table).filter(([k]) => k !== landuse))
}

/** Adds a row with a free `landuse` name (`nouveau`, `nouveau2`…), typed `other` until the user picks a kind. */
export function addLanduse(table: Record<string, BuildingKind>): Record<string, BuildingKind> {
  let name = 'nouveau'
  for (let i = 2; name in table; i++) name = `nouveau${i}`
  return { ...table, [name]: 'other' }
}

/** Replaces one hour of a 24-value series. */
export function setHour(series: number[], hour: number, value: number): number[] {
  return series.map((v, h) => (h === hour ? value : v))
}

const defaultOf = (key: keyof DemandParams, sub?: string): unknown => (sub === undefined ? DEFAULT_DEMAND[key] : (DEFAULT_DEMAND[key] as unknown as Record<string, unknown>)[sub])
const valueOf = (params: DemandParams, key: keyof DemandParams, sub?: string): unknown =>
  sub === undefined ? params[key] : (params[key] as unknown as Record<string, unknown>)[sub]

/** Puts back one entry of a table (`modeConstants.bike`, `poleProfiles.school`…), or a whole key without `sub`. Every other entry keeps its value. */
export function resetField(params: DemandParams, key: keyof DemandParams, sub?: string): DemandParams {
  if (sub === undefined) return resetParams(params, [key])
  return {
    ...params,
    [key]: {
      ...(params[key] as object),
      [sub]: structuredClone(defaultOf(key, sub)),
    },
  }
}

export function differsFromDefault(params: DemandParams, key: keyof DemandParams, sub?: string): boolean {
  return JSON.stringify(valueOf(params, key, sub)) !== JSON.stringify(defaultOf(key, sub))
}

/** Default value as shown next to its field: a number, or the values of a series separated by spaces. Truck shares are shown in %. */
export function defaultText(key: keyof DemandParams, sub?: string): string {
  const v = defaultOf(key, sub)
  if (key === 'landuseKinds')
    return Object.entries(DEFAULT_DEMAND.landuseKinds)
      .map(([l, k]) => `${l} : ${BUILDING_KIND_LABELS[k].toLowerCase()}`)
      .join(', ')
  if (Array.isArray(v)) return v.join(' ')
  if (key === 'truckShare' && typeof v === 'number') return `${Math.round(v * 1000) / 10} %`
  return String(v)
}

/** The number at a path of `CONFIDENCE_LABELS`: `high`, or `source.mtmd`. */
export function confidenceValue(rule: CountConfidenceParams, path: string): number {
  const [group, key] = path.split('.')
  const value = rule[group as keyof CountConfidenceParams]
  return typeof value === 'number' ? value : (value as Record<string, number>)[key]
}

export const confidenceLimits = (path: string) => PARAM_LIMITS[`countConfidence.${path.split('.')[0] as keyof CountConfidenceParams}`]

/** A copy of the rule with one number changed, held within its limits. */
export function withConfidenceValue(rule: CountConfidenceParams, path: string, value: number): CountConfidenceParams {
  const [group, key] = path.split('.')
  const held = clamp(value, confidenceLimits(path))
  return { ...rule, [group]: key ? { ...(rule[group as 'source' | 'method'] as object), [key]: held } : held }
}
