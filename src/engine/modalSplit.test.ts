import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parseProject, serializeProject } from '../state/projectFile'
import type { Project } from '../state/store'
import { modeShares } from './assign'
import { DEFAULT_DEMAND } from './demand'
import { calibrateModeConstants, MODAL_SURVEYS, simulatedShares, surveyFor, surveyTarget, type ModeShares } from './modalSplit'
import { inLimits, PARAM_LIMITS } from './paramLimits'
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

  it('propriété : les constantes appliquées restent dans les bornes, et le projet calé s’ouvre', async () => {
    const { min, max } = PARAM_LIMITS.modeConstants
    // JSON writes -0 as 0: not a change of the constant.
    const constant = fc.oneof(fc.constantFrom(min, max), fc.double({ min, max, noNaN: true }).map((v) => v || 0))
    const part = fc.oneof(fc.constantFrom(0, 1e-12, 1), fc.double({ min: 0, max: 1, noNaN: true }))
    const share = fc.record({ car: part, bike: part, transit: part })
    const network = { nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [], bbox: [0, 0, 1, 1], importedAt: '2026-01-01', contextLoaded: true }
    const sector = { id: '1:2', name: 'Rue A', tile: { x: 1, y: 2 }, edits: [], sites: [], network }
    await fc.assert(
      fc.asyncProperty(fc.record({ car: constant, bike: constant, transit: constant }), share, fc.array(share, { minLength: 9, maxLength: 9 }), async (start, target, answers) => {
        let call = 0
        const tried: number[] = []
        const { constants } = await calibrateModeConstants(target, start, async (c) => {
          tried.push(...Object.values(c))
          return answers[call++]
        })
        expect(tried.every((v) => inLimits(v, PARAM_LIMITS.modeConstants))).toBe(true)
        const params = { ...DEFAULT_DEMAND, modeConstants: constants }
        const project = { sectors: [sector], groups: [], activeId: '1:2', params, calibrate: false } as unknown as Project
        expect(parseProject(serializeProject(project)).params.modeConstants).toEqual(constants)
      }),
      // At the maximum, a mode far short of its target is pushed further.
      {
        examples: [
          [{ car: 0, bike: max, transit: min }, { car: 0.5, bike: 0.4, transit: 0.1 }, Array.from({ length: 9 }, () => ({ car: 0.5, bike: 0.01, transit: 0.49 }))],
          // Shares so close to 0 that the ratio of the target to them overflows.
          [{ car: 0, bike: min, transit: min }, { car: 1, bike: 0, transit: 1e-15 }, Array.from({ length: 9 }, () => ({ car: 5e-324, bike: 0, transit: 5e-324 }))],
        ],
      },
    )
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
