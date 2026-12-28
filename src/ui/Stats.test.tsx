import * as fc from 'fast-check'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MODES, type HourStats, type Mode, type ModeHourStats } from '../engine/types'
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })

const { Stats, StatsPanel } = await import('./Stats')
const { EMPTY_RUN, useStore } = await import('../state/store')

/** Figures with a change in comparison mode: trips and duration per mode, delay, congested segments, car-km, truck-km. */
const FIGURES = MODES.length * 2 + 4

const num = (max: number) => fc.double({ min: 0, max, noNaN: true })
const modeStats: fc.Arbitrary<ModeHourStats> = fc.record({ trips: num(1e5), avgMinutes: num(120), vehKm: num(1e6) })
const hourStats: fc.Arbitrary<HourStats> = fc.record({
  hour: fc.constant(8),
  modes: fc.record(Object.fromEntries(MODES.map((m) => [m, modeStats])) as Record<Mode, fc.Arbitrary<ModeHourStats>>),
  residentTrips: fc.record({ car: num(1e5), bike: num(1e5), transit: num(1e5) }),
  unservedTrips: num(100),
  carDelayHours: num(1e4),
  congestedSlots: fc.nat(5000),
  buses: num(500),
})

const deltas = (html: string) => [...html.matchAll(/<span class="delta[^"]*">([^<]*)<\/span>/g)].map((m) => m[1])
const render = (base: HourStats, scenario?: HourStats) => renderToStaticMarkup(<StatsPanel hour={8} base={base} scenario={scenario} />)

describe('panneau des chiffres', () => {
  it('affiche l’écart signé des voitures-km avec un scénario', async () => {
    const base = (await fc.sample(hourStats, { numRuns: 1, seed: 1 }))[0]
    const scenario: HourStats = { ...base, modes: { ...base.modes, car: { ...base.modes.car, vehKm: 5748 } } }
    base.modes.car.vehKm = 5702
    const html = render(base, scenario)
    expect(html).toMatch(/<dt>Voitures-km<\/dt><dd>[^<]*<span class="delta[^"]*">\+46<\/span><\/dd>/)
  })

  it('n’affiche aucun écart sans scénario', async () => {
    await fc.assert(fc.property(hourStats, (base) => deltas(render(base)).length === 0))
  })

  it('donne exactement un écart par chiffre en mode comparaison', async () => {
    await fc.assert(fc.property(hourStats, hourStats, (base, scenario) => deltas(render(base, scenario)).length === FIGURES))
  })

  it('donne « sans changement » partout quand le scénario égale le réseau actuel', async () => {
    await fc.assert(
      fc.property(hourStats, (base) => {
        const found = deltas(render(base, structuredClone(base)))
        return found.length === FIGURES && found.every((d) => d === 'sans changement')
      }),
    )
  })
})

describe('chiffres d’un groupe', () => {
  // A server render reads the store's initial state (zustand's getServerSnapshot).
  const state = useStore.getInitialState()
  const initial = { ...state }
  afterEach(() => {
    Object.assign(state, initial)
    vi.unstubAllEnvs()
  })

  it('montre les résultats du groupe actif et dit « groupe »', async () => {
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    const [one, both] = await fc.sample(hourStats, { numRuns: 2, seed: 2 })
    one.congestedSlots = 11
    both.congestedSlots = 4321
    const runOf = (h: HourStats) => ({ ...EMPTY_RUN, base: { hours: Array(24).fill(h) } as never })
    Object.assign(state, {
      sectors: [{ id: 'a' }],
      groups: [{ id: 'g', members: ['a', 'b'] }],
      activeId: 'g',
      runs: { a: runOf(one), g: runOf(both) },
    })
    const html = renderToStaticMarkup(<Stats />)
    expect(html).toMatch(/<dt>Tronçons saturés<\/dt><dd>4\s321<\/dd>/)
    expect(html).toContain('dans le groupe')
  })
})
