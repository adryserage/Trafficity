import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { CALIBRATION_SIDE_KM, calibrateDecay, COMMUTE_TARGETS, DECAY_SOURCE, decayDefaultNote, decaySource, QUEBEC_AT_DEFAULT, workTripDistance } from './commute'
import { decimalComma } from './report'
import { buildDemand, DEFAULT_DEMAND, type Zone } from './demand'
import { haversineM } from './geo'

/** Eight zones on a line, 1 km apart, each with homes and activity. */
const zones: Zone[] = Array.from({ length: 8 }, (_, i) => ({
  kind: 'internal',
  node: i,
  center: [-73.5 + i * 0.0127, 45.5],
  homes: 100,
  activity: 100,
  throughDaily: 0,
  exitDaily: 0,
  servedByTransit: false,
  truckShare: 0,
  open: true,
  hourly: null,
  lines: [],
}))

describe('work trip distance', () => {
  it('shortens as the decay rises', () => {
    const at = (d: number) => workTripDistance(zones, buildDemand(zones, { ...DEFAULT_DEMAND, distanceDecayPerKm: d }).outbound)!
    expect(at(0).medianKm).toBeGreaterThan(at(0.6).medianKm)
    expect(at(0.6).medianKm).toBeGreaterThan(at(3).medianKm)
  })

  it('is null without trips', () => {
    expect(workTripDistance(zones, new Float64Array(64))).toBeNull()
  })
})

describe('decay calibration', () => {
  it('finds the decay that gives a known median', () => {
    const reference = workTripDistance(zones, buildDemand(zones, { ...DEFAULT_DEMAND, distanceDecayPerKm: 0.9 }).outbound)!.medianKm
    const fit = calibrateDecay(zones, DEFAULT_DEMAND, reference)!
    expect(fit.converged).toBe(true)
    expect(Math.abs(fit.medianKm - reference)).toBeLessThanOrEqual(0.05 * reference)
  })

  it('reports a target the zones cannot reach', () => {
    const fit = calibrateDecay(zones, DEFAULT_DEMAND, 50)!
    expect(fit.converged).toBe(false)
    expect(fit.distanceDecayPerKm).toBe(0)
  })
})

/** Small seeded generator (mulberry32), so a failing case can be replayed. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const zone = (center: [number, number], homes: number, activity: number): Zone => ({ ...zones[0], center, homes, activity })

/** 3 to 15 zones scattered over up to 8 km, some without homes or activity. */
function randomZones(next: () => number): Zone[] {
  const span = 0.01 + next() * 0.1
  return Array.from({ length: 3 + Math.floor(next() * 13) }, () =>
    zone([-73.6 + next() * span, 45.5 + next() * span * 0.7], next() < 0.2 ? 0 : next() * 500, next() < 0.2 ? 0 : next() * 500),
  )
}

const CASES = 200

describe('work trip distance properties', () => {
  it('the median never grows with the decay', () => {
    const next = rng(98)
    for (let c = 0; c < CASES; c++) {
      const zs = randomZones(next)
      // Five usual decays, then five up to 1e308, spread over their orders of magnitude.
      const decays = Array.from({ length: 10 }, (_, k) => (k < 5 ? next() * 5 : 10 ** (next() * 308))).sort((a, b) => a - b)
      const medians = decays.map((d) => workTripDistance(zs, buildDemand(zs, { ...DEFAULT_DEMAND, distanceDecayPerKm: d }).outbound)?.medianKm)
      if (medians[0] === undefined) continue
      for (let k = 1; k < medians.length; k++) expect(medians[k]!, `case ${c}, decay ${decays[k]}`).toBeLessThanOrEqual(medians[k - 1]! + 1e-9)
    }
  })

  it('the median lies between the shortest and the longest distance that carries trips', () => {
    const next = rng(198)
    for (let c = 0; c < CASES; c++) {
      const zs = randomZones(next)
      const outbound = buildDemand(zs, { ...DEFAULT_DEMAND, distanceDecayPerKm: next() * 5 }).outbound
      const fit = workTripDistance(zs, outbound)
      if (!fit) continue
      const n = zs.length
      const kms: number[] = []
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (outbound[i * n + j] > 0) kms.push(haversineM(zs[i].center, zs[j].center) / 1000)
      expect(fit.medianKm, `case ${c}`).toBeGreaterThanOrEqual(Math.min(...kms))
      expect(fit.medianKm, `case ${c}`).toBeLessThanOrEqual(Math.max(...kms))
    }
  })

  it('calibration converges exactly when the median is within the tolerance, with a decay in [0, 10]', () => {
    const next = rng(298)
    for (let c = 0; c < CASES; c++) {
      const zs = randomZones(next)
      const target = 0.1 + next() * 8
      const tolerance = 0.01 + next() * 0.1
      const fit = calibrateDecay(zs, DEFAULT_DEMAND, target, tolerance)
      if (!fit) continue
      expect(fit.converged, `case ${c}`).toBe(Math.abs(fit.medianKm - target) <= tolerance * target)
      expect(fit.distanceDecayPerKm, `case ${c}`).toBeGreaterThanOrEqual(0)
      expect(fit.distanceDecayPerKm, `case ${c}`).toBeLessThanOrEqual(10)
    }
  })
})

describe('calibration on a city-sized square', () => {
  /** Zones every kilometre over 12 km, the size of the square the calibration script loads. */
  const city: Zone[] = []
  for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) city.push(zone([-73.7 + x * 0.0128, 45.45 + y * 0.009], 100, 100))

  it.each(COMMUTE_TARGETS)('reaches the census median of $city', (target) => {
    const fit = calibrateDecay(city, DEFAULT_DEMAND, target.medianKm)!
    expect(fit.converged).toBe(true)
    expect(Math.abs(fit.medianKm - target.medianKm)).toBeLessThanOrEqual(0.05 * target.medianKm)
  })
})

describe('DECAY_SOURCE', () => {
  it('cites the default decay and the calibration square, so the panel and the report never show a stale source', () => {
    expect(DECAY_SOURCE).toBe(decaySource(DEFAULT_DEMAND.distanceDecayPerKm, CALIBRATION_SIDE_KM))
    expect(DECAY_SOURCE).toContain(`(${decimalComma(DEFAULT_DEMAND.distanceDecayPerKm)})`)
    expect(DECAY_SOURCE).toContain(`carré de ${CALIBRATION_SIDE_KM} km`)
  })

  it('states how far Québec stays from its census median at the default decay', () => {
    const quebec = COMMUTE_TARGETS.find((t) => t.city === 'Québec')!
    expect(DECAY_SOURCE).toContain(`Québec a une médiane simulée de ${decimalComma(QUEBEC_AT_DEFAULT.medianKm)} km pour une cible de ${decimalComma(quebec.medianKm)} km`)
    expect(DECAY_SOURCE).toContain('(16 % sous la cible)')
  })

  it('measured the Québec median at the current default decay (rerun npm run calibrate when the default changes)', () => {
    expect(QUEBEC_AT_DEFAULT.decayPerKm).toBe(DEFAULT_DEMAND.distanceDecayPerKm)
  })

  it('cites any decay and any square side it is built from, at their place, and that decay only once', async () => {
    await fc.assert(
      fc.property(fc.double({ min: Number.MIN_VALUE, max: 10, noNaN: true }), fc.integer({ min: 11, max: 200 }), (decay, side) => {
        const text = decaySource(decay, side)
        const cited = /carré de (\d+) km centré sur Montréal \(([^)]+)\)/.exec(text)
        expect(cited?.[1]).toBe(String(side))
        expect(cited?.[2]).toBe(decimalComma(decay))
        expect(text.split(`(${decimalComma(decay)})`).length - 1).toBe(1)
        expect(text.includes('Québec')).toBe(decay === QUEBEC_AT_DEFAULT.decayPerKm)
        expect(decayDefaultNote(decay, text)).toBe(`Valeur par défaut ${decimalComma(decay)} : ${text}`)
      }),
      { numRuns: 2000, examples: [[10, 11], [1, 11], [2, 16], [5.77, 16], [QUEBEC_AT_DEFAULT.decayPerKm, 16]] },
    )
  })
})
