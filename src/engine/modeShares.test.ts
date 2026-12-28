import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { modeShares } from './assign'
import { DEFAULT_DEMAND } from './demand'
import { inLimits, PARAM_LIMITS, type Limits } from './paramLimits'
import type { DemandParams, PersonMode } from './types'

const modes: PersonMode[] = ['car', 'bike', 'transit']
const within = ({ min, max }: Limits) => fc.oneof(fc.constantFrom(min, max), fc.double({ min, max, noNaN: true }), fc.double({ min: Math.max(min, -10), max: Math.min(max, 10), noNaN: true }))
const mode = fc.constantFrom(...modes)
const perMode = <T>(value: fc.Arbitrary<T>) => fc.record({ car: value, bike: value, transit: value })
/** Any finite number of minutes, or Infinity for a mode that is not available. */
const anyMinutes = perMode(fc.oneof(fc.constantFrom(0, 5, Number.MAX_VALUE, Infinity), fc.double({ min: 0, max: 600, noNaN: true }), fc.double({ min: 0, noNaN: true })))
const shares = (modeConstants: DemandParams['modeConstants'], timeWeightPerMin: number, minutes: Record<PersonMode, number>) =>
  modeShares({ ...DEFAULT_DEMAND, modeConstants, timeWeightPerMin }, minutes)
const accepted = () => ({ constants: perMode(within(PARAM_LIMITS.modeConstants)), weight: within(PARAM_LIMITS.timeWeightPerMin) })

describe('modeShares', () => {
  it('propriété : chaque part est entre 0 et 1, un mode indisponible a 0 et la somme vaut 1 dès qu’un mode est disponible', async () => {
    const { constants, weight } = accepted()
    await fc.assert(
      fc.property(constants, weight, anyMinutes, (c, w, minutes) => {
        const p = shares(c, w, minutes)
        for (const m of modes) {
          expect(p[m] >= 0 && p[m] <= 1, `${m} ${p[m]}`).toBe(true)
          if (minutes[m] === Infinity) expect(p[m]).toBe(0)
        }
        expect(p.car + p.bike + p.transit).toBeCloseTo(modes.some((m) => Number.isFinite(minutes[m])) ? 1 : 0, 12)
      }),
      { numRuns: 2000 },
    )
  })

  const defaults = DEFAULT_DEMAND.modeConstants
  const weight = DEFAULT_DEMAND.timeWeightPerMin
  it.each([
    ['par défaut', defaults, weight, true],
    ['poids 1000', defaults, 1000, false],
    ['poids -1000', defaults, -1000, false],
    ['trois constantes à -1000', { car: -1000, bike: -1000, transit: -1000 }, weight, true],
    ['constante vélo à 1000', { ...defaults, bike: 1000 }, weight, true],
    ['poids au maximum', defaults, 100, true],
  ])('cas de l’issue, %s : refusé, ou des parts de somme 1', (_, modeConstants, timeWeightPerMin, isAccepted) => {
    const ok = Object.values(modeConstants).every((v) => inLimits(v, PARAM_LIMITS.modeConstants)) && inLimits(timeWeightPerMin, PARAM_LIMITS.timeWeightPerMin)
    expect(ok).toBe(isAccepted)
    if (!ok) return
    const p = shares(modeConstants, timeWeightPerMin, { car: 5, bike: 10, transit: 8 })
    expect(p.car + p.bike + p.transit).toBeCloseTo(1, 12)
  })

  it('propriété : monter la constante d’un mode ne baisse pas sa part', async () => {
    const { constants, weight } = accepted()
    await fc.assert(
      fc.property(constants, weight, anyMinutes, mode, within(PARAM_LIMITS.modeConstants), (c, w, minutes, m, other) => {
        const [low, high] = [Math.min(c[m], other), Math.max(c[m], other)]
        expect(shares({ ...c, [m]: high }, w, minutes)[m]).toBeGreaterThanOrEqual(shares({ ...c, [m]: low }, w, minutes)[m] - 1e-12)
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : allonger le trajet d’un mode ne monte pas sa part', async () => {
    const { constants, weight } = accepted()
    await fc.assert(
      fc.property(constants, weight, anyMinutes, mode, fc.double({ min: 0, noNaN: true }), (c, w, minutes, m, extra) => {
        const longer = { ...minutes, [m]: minutes[m] + extra }
        expect(shares(c, w, longer)[m]).toBeLessThanOrEqual(shares(c, w, minutes)[m] + 1e-12)
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : aux valeurs modérées, les parts sont celles de exp(constante - poids × minutes) normalisée', async () => {
    const constant = fc.double({ min: -10, max: 10, noNaN: true })
    const minute = fc.oneof(fc.constant(Infinity), fc.double({ min: 0, max: 120, noNaN: true }))
    await fc.assert(
      fc.property(perMode(constant), fc.double({ min: 0, max: 1, noNaN: true }), perMode(minute), (c, w, minutes) => {
        const u = modes.map((m) => (Number.isFinite(minutes[m]) ? Math.exp(c[m] - w * minutes[m]) : 0))
        const total = u[0] + u[1] + u[2]
        const p = shares(c, w, minutes)
        modes.forEach((m, i) => expect(p[m]).toBeCloseTo(total > 0 ? u[i] / total : 0, 12))
      }),
      { numRuns: 1000 },
    )
  })
})
