import * as fc from 'fast-check'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_DEMAND } from '../engine/demand'
import { buildNetwork } from '../engine/osm'
import type { RunResult } from '../engine/types'
import { fmt } from './format'

vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
// Importing the panel loads the store, which starts the simulation worker: a stub is enough, nothing is simulated here.
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { Inspector } = await import('./Inspector')
const { roadTip } = await import('./roadTip')
const { applyTraffic } = await import('./roadLayer')
const { approachService } = await import('../engine/service')
const { useStore } = await import('../state/store')

const network = buildNetwork(
  { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lon: -73.6, lat: 45.5 }, { lon: -73.599, lat: 45.5 }], tags: { highway: 'primary' } }] },
  [-73.601, 45.499, -73.598, 45.501],
)

interface Street {
  car: number
  bus: number
  truck: number
  cap: number
}

/** A run of the two directions of the street, with the same traffic at every hour in both directions but `slot`'s. */
function runOf(hour: number, slot: number, { car, bus, truck, cap }: Street): RunResult {
  const volumes = (v: number) => Array.from({ length: 24 }, (_, h) => Float32Array.from([0, 1], (_, k) => (h === hour && k === slot ? v : 0)))
  return { nSlots: 2, car: volumes(car), bus: volumes(bus), bike: volumes(0), truck: volumes(truck), carCapacity: Float32Array.from([0, 1], (_, k) => (k === slot ? cap : 1)) } as RunResult
}

/** The card of the street and the map tooltip of one of its directions. */
function shown(hour: number, slot: number, truckPce: number, base: RunResult, scenario: RunResult | null = null) {
  // A server render reads the store's initial state (zustand's getServerSnapshot); `roadTip` reads the same object.
  Object.assign(useStore.getInitialState(), {
    activeId: 's',
    hour,
    selection: { kind: 'segment', id: 0 },
    params: { ...DEFAULT_DEMAND, truckPce },
    runs: { s: { base, scenario } },
    sectors: [{ id: 's', name: 'Secteur', tile: { x: 0, y: 0 }, network, edits: [], sites: [] }],
  })
  const label = slot === 0 ? 'Sens du tracé' : 'Sens inverse'
  const card = renderToStaticMarkup(<Inspector />).match(new RegExp(`<th scope="row">${label}</th><td>.*?</td><td>(.*?)</td>`))![1]
  const tip = roadTip(slot).match(/<div>([^<]*) de la capacité/)?.[1] ?? null
  return { card, tip }
}

const volume = fc.double({ min: 0, max: 3000, noNaN: true })
const street = (truck: fc.Arbitrary<number>) =>
  fc.record({
    car: volume,
    bus: fc.double({ min: 0, max: 100, noNaN: true }),
    truck,
    // Small capacities make the rounding of the volumes visible, and give percentages of 1000 and more.
    cap: fc.oneof(fc.double({ min: 1, max: 20, noNaN: true }), fc.double({ min: 20, max: 8000, noNaN: true })),
  })

describe('taux d’utilisation de la capacité', () => {
  it.each([
    ['avec camions', fc.double({ min: 0.001, max: 500, noNaN: true })],
    ['sans camions', fc.constant(0)],
  ])('propriété : la fiche et l’infobulle donnent le même pourcentage, %s', async (_, truck) => {
    let thousands = 0
    await fc.assert(
      fc.property(street(truck), fc.nat({ max: 23 }), fc.constantFrom(0, 1), fc.double({ min: 1, max: 100, noNaN: true }), (traffic, hour, slot, truckPce) => {
        const run = runOf(hour, slot, traffic)
        const use = (run.car[hour][slot] + 2 * run.bus[hour][slot] + truckPce * run.truck[hour][slot]) / run.carCapacity[slot]
        const expected = `${fmt(use * 100)} %`
        if (use >= 10) thousands++
        expect(shown(hour, slot, truckPce, run)).toEqual({ card: expected, tip: expected })
      }),
      { numRuns: 500 },
    )
    expect(thousands).toBeGreaterThan(0)
  })

  it('propriété : la couleur de la rue et le v/c de l’approche suivent le même taux, avec et sans camions', async () => {
    const trucks = fc.oneof(fc.constant(0), fc.double({ min: 0.001, max: 500, noNaN: true }))
    await fc.assert(
      fc.property(street(trucks), fc.nat({ max: 23 }), fc.constantFrom(0, 1), fc.double({ min: 1, max: 100, noNaN: true }), (traffic, hour, slot, truckPce) => {
        const run = { ...runOf(hour, slot, traffic), carControl: Uint8Array.of(1, 1), carControlDelay: Array.from({ length: 24 }, () => new Float32Array(2)) } as unknown as RunResult
        const use = (run.car[hour][slot] + 2 * run.bus[hour][slot] + truckPce * run.truck[hour][slot]) / run.carCapacity[slot]
        const color = (view: 'car' | 'los') => {
          const lines: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: { slot } }] }
          applyTraffic(lines, run, null, hour, view, truckPce)
          return lines.features[0].properties!.c
        }
        expect(color('car')).toBeCloseTo(use, 9)
        expect(approachService(run, hour, slot, truckPce)!.vc).toBeCloseTo(use, 9)
        // Without delay, the level is A up to the capacity and F above it.
        expect(color('los')).toBe(use > 1 ? 5 : 0)
      }),
      { numRuns: 500 },
    )
  })

  it.each([
    [57, '78 %'],
    [0, '71 %'],
  ])('boulevard Saint-Laurent avec %i camions : %s aux deux endroits', (truck, expected) => {
    const run = runOf(8, 0, { car: 1123, bus: 8, truck, cap: 1600 })
    expect(shown(8, 0, 2, run)).toEqual({ card: expected, tip: expected })
  })

  it('sans capacité : la fiche dit n/d, l’infobulle n’a pas de ligne de capacité', () => {
    const run = runOf(8, 0, { car: 100, bus: 1, truck: 1, cap: 0 })
    expect(shown(8, 0, 2, run)).toEqual({ card: 'n/d', tip: null })
  })

  it('avec un scénario calculé, les deux lisent le scénario', () => {
    const base = runOf(8, 0, { car: 100, bus: 0, truck: 0, cap: 1000 })
    const scenario = runOf(8, 0, { car: 200, bus: 0, truck: 50, cap: 1000 })
    expect(shown(8, 0, 2, base, scenario)).toEqual({ card: '30 %', tip: '30 %' })
  })
})
