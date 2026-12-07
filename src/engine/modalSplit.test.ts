import { describe, expect, it } from 'vitest'
import { modeShares } from './assign'
import { DEFAULT_DEMAND } from './demand'
import { calibrateModeConstants, MODAL_SURVEYS, simulatedShares, surveyFor, surveyTarget, type ModeShares } from './modalSplit'
import type { HourStats } from './types'

describe('surveyFor', () => {
  it('picks the Montréal survey downtown and the Québec one in Québec city', () => {
    expect(surveyFor(-73.57, 45.51)).toEqual({ survey: MODAL_SURVEYS.montreal, inside: true })
    expect(surveyFor(-71.21, 46.81)).toEqual({ survey: MODAL_SURVEYS.quebec, inside: true })
  })
  it('falls back to Québec-Lévis elsewhere in Québec', () => {
    expect(surveyFor(-72.5, 48.4)).toEqual({ survey: MODAL_SURVEYS.quebec, inside: false })
  })
})

describe('surveyTarget', () => {
  it('adds up to 1 and keeps the published ratios', () => {
    for (const survey of Object.values(MODAL_SURVEYS)) {
      const t = surveyTarget(survey)
      expect(t.car + t.bike + t.transit).toBeCloseTo(1, 10)
      expect(t.transit / t.car).toBeCloseTo(survey.published.transit / survey.published.car, 10)
    }
  })
})

describe('calibrateModeConstants', () => {
  // Three trip types with fixed minutes by mode, summed like the day's hourly totals.
  const trips: Record<'car' | 'bike' | 'transit', number>[] = [
    { car: 10, bike: 18, transit: 25 },
    { car: 20, bike: 40, transit: 30 },
    { car: 35, bike: 25, transit: 50 },
  ]
  const simulate = async (constants: typeof DEFAULT_DEMAND.modeConstants): Promise<ModeShares> => {
    const sum = { car: 0, bike: 0, transit: 0 }
    for (const minutes of trips) {
      const p = modeShares({ ...DEFAULT_DEMAND, modeConstants: constants }, minutes)
      sum.car += p.car
      sum.bike += p.bike
      sum.transit += p.transit
    }
    return { car: sum.car / 3, bike: sum.bike / 3, transit: sum.transit / 3 }
  }

  it.each(Object.values(MODAL_SURVEYS))('meets the $name survey within 1 point', async (survey) => {
    const target = surveyTarget(survey)
    const result = await calibrateModeConstants(target, DEFAULT_DEMAND.modeConstants, simulate)
    expect(result.converged).toBe(true)
    for (const m of ['car', 'bike', 'transit'] as const) expect(Math.abs(result.shares[m] - target[m])).toBeLessThan(0.01)
    expect(result.constants.car).toBe(DEFAULT_DEMAND.modeConstants.car)
  })

  it('ignores fixed car trips outside the logit when `simulate` reports residents only', async () => {
    const edgeCars = 1000
    // A simulator that mixed the edge cars into its shares cannot reach the target: the floor stays above it.
    const withEdge = async (constants: typeof DEFAULT_DEMAND.modeConstants): Promise<ModeShares> => {
      const s = await simulate(constants)
      const total = 1 + edgeCars
      return { car: (s.car + edgeCars) / total, bike: s.bike / total, transit: s.transit / total }
    }
    const target = surveyTarget(MODAL_SURVEYS.montreal)
    const mixed = await calibrateModeConstants(target, DEFAULT_DEMAND.modeConstants, withEdge)
    expect(mixed.converged).toBe(false)
    expect(mixed.maxGap).toBeGreaterThan(0.1)
    const residents = await calibrateModeConstants(target, DEFAULT_DEMAND.modeConstants, simulate)
    expect(residents.converged).toBe(true)
  })
})

describe('simulatedShares', () => {
  const hour = (residentTrips: ModeShares, carTrips: number) =>
    ({ modes: { car: { trips: carTrips }, bike: { trips: 0 }, transit: { trips: 0 }, truck: { trips: 0 } }, residentTrips }) as unknown as HourStats

  it('counts residents only, not edge or through cars', () => {
    const shares = simulatedShares([hour({ car: 40, bike: 10, transit: 50 }, 5000)])
    expect(shares).toEqual({ car: 0.4, bike: 0.1, transit: 0.5 })
  })
})
