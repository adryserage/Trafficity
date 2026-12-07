import fc from 'fast-check'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { applyEdits, nextRef } from '../engine/graph'
import { buildNetwork, type OverpassResponse } from '../engine/osm'
import type { Edit, LngLat, Network, ParkingSide } from '../engine/types'
import { PARKING_SIDE } from './format'
import { withParking } from './parkingEdit'

vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
// Importing the panel loads the store, which starts the simulation worker: a stub is enough, nothing is simulated here.
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { Inspector } = await import('./Inspector')
const { useStore } = await import('../state/store')

const VALUES = Object.keys(PARKING_SIDE) as ParkingSide[]
const LON0 = -73.6
const LAT0 = 45.5
const STEP = 0.0005
const bbox: [number, number, number, number] = [LON0 - STEP, LAT0 - STEP, LON0 + 5 * STEP, LAT0 + 5 * STEP]

/** Point of a 5 × 5 grid, so that generated ways share nodes and get split at them. */
const at = (n: number): LngLat => [LON0 + (n % 5) * STEP, LAT0 + Math.floor(n / 5) * STEP]

const wayArb = fc.record({
  nodes: fc.uniqueArray(fc.integer({ min: 0, max: 24 }), { minLength: 2, maxLength: 5 }),
  highway: fc.constantFrom('residential', 'primary', 'tertiary'),
  parking: fc.option(fc.constantFrom('parallel', 'diagonal', 'no_parking'), { nil: undefined }),
})

const networkArb: fc.Arbitrary<Network> = fc.array(wayArb, { minLength: 1, maxLength: 5 }).map((ways) => {
  const response: OverpassResponse = {
    elements: ways.map((w, i) => ({
      type: 'way',
      id: 100 + i,
      nodes: w.nodes.map((n) => n + 1),
      geometry: w.nodes.map((n) => ({ lon: at(n)[0], lat: at(n)[1] })),
      tags: { highway: w.highway, ...(w.parking ? { 'parking:lane:both': w.parking } : {}) },
    })),
  }
  return buildNetwork(response, bbox)
})

type Step = { cut: true; pick: number; t: number } | { cut: false; from: number; to: number }
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ cut: fc.constant(true as const), pick: fc.nat(), t: fc.double({ min: 0, max: 1, noNaN: true }) }) },
  { weight: 1, arbitrary: fc.record({ cut: fc.constant(false as const), from: fc.nat(), to: fc.nat() }) },
)

/** Cuts of any piece, halves and added roads included, mixed with new roads. */
function editsFor(network: Network, steps: Step[]): Edit[] {
  const edits: Edit[] = []
  for (const step of steps) {
    const net = applyEdits(network, edits)
    const ref = nextRef(edits)
    if (step.cut) {
      const piece = net.segments[step.pick % net.segments.length]
      const k = Math.floor(step.t * (piece.coords.length - 1.001))
      const [a, b] = [piece.coords[Math.max(0, k)], piece.coords[Math.max(0, k) + 1]]
      edits.push({ kind: 'node', ref, onSeg: piece.ref, lon: (a[0] + b[0]) / 2, lat: (a[1] + b[1]) / 2 })
    } else {
      edits.push({ kind: 'add', segId: ref, from: net.nodeRefs[step.from % net.nodes.length], to: net.nodeRefs[step.to % net.nodes.length], via: [], roadClass: 'residential', lanes: 1, speedKmh: 30 })
    }
  }
  return edits
}

const scenario = fc
  .record({ network: networkArb, steps: fc.array(stepArb, { minLength: 1, maxLength: 8 }) })
  .filter(({ network }) => network.segments.length > 0)
  .map(({ network, steps }) => ({ network, edits: editsFor(network, steps) }))

const change = { pick: fc.nat(), side: fc.constantFrom('left' as const, 'right' as const), value: fc.constantFrom(...VALUES) }

/** A piece whose card shows the parking fields: the condition of `Inspector.tsx`. */
function offered(network: Network, edits: Edit[], pick: number) {
  const list = applyEdits(network, edits).segments.filter((sg) => sg.parking && !sg.added)
  return list[pick % list.length]
}

describe('propriété stationnement', () => {
  it('un changement se relit sur le morceau choisi, après toute suite de coupes', () => {
    fc.assert(
      fc.property(scenario, change.pick, change.side, change.value, ({ network, edits }, pick, side, value) => {
        const piece = offered(network, edits, pick)
        const after = applyEdits(withParking(network, piece, side, value), edits).segments[piece.id]
        expect(after.ref).toBe(piece.ref)
        expect(after.parking).toEqual({ ...piece.parking, [side]: value, source: 'edited' })
      }),
      { numRuns: 300 },
    )
  })

  it('ne change que le côté choisi et la source, sur le seul tronçon importé du morceau', () => {
    fc.assert(
      fc.property(scenario, change.pick, change.side, change.value, ({ network, edits }, pick, side, value) => {
        const piece = offered(network, edits, pick)
        const next = withParking(network, piece, side, value)
        const origin = piece.importedId!
        expect(next).toEqual({ ...network, segments: next.segments })
        expect(next.segments).toHaveLength(network.segments.length)
        next.segments.forEach((sg, i) => {
          if (i !== origin) expect(sg).toBe(network.segments[i])
          else expect(sg).toEqual({ ...network.segments[i], parking: { ...network.segments[i].parking, [side]: value, source: 'edited' } })
        })
      }),
      { numRuns: 300 },
    )
  })

  it('chaque morceau vient d’un seul tronçon importé, de même way, et en a le stationnement', () => {
    fc.assert(
      fc.property(scenario, change.pick, change.side, change.value, ({ network, edits }, pick, side, value) => {
        network.segments.forEach((sg, i) => expect(sg.id).toBe(i))
        const piece = offered(network, edits, pick)
        for (const current of [network, withParking(network, piece, side, value)]) {
          for (const sg of applyEdits(current, edits).segments) {
            if (sg.added) {
              expect(sg.importedId).toBeUndefined()
              continue
            }
            const source = current.segments[sg.importedId!]
            expect(sg.wayId).toBe(source.wayId)
            expect(sg.parking).toEqual(source.parking)
          }
        }
      }),
      { numRuns: 300 },
    )
  })
})

describe('fiche d’une rue coupée', () => {
  it('affiche le stationnement changé sur la seconde moitié', () => {
    const network = buildNetwork(
      { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [0, 4].map((n) => ({ lon: at(n)[0], lat: at(n)[1] })), tags: { highway: 'residential', 'parking:lane:both': 'parallel' } }] },
      bbox,
    )
    const edits: Edit[] = [{ kind: 'node', ref: nextRef([]), onSeg: 0, lon: at(2)[0], lat: at(2)[1] }]
    const second = applyEdits(network, edits).segments[1]
    // A server render reads the store's initial state (zustand's getServerSnapshot).
    const state = useStore.getInitialState()
    Object.assign(state, { activeId: 's', selection: { kind: 'segment', id: second.id } })
    state.sectors = [{ id: 's', name: 'Secteur', tile: { x: 0, y: 0 }, network: withParking(network, second, 'right', 'diagonal'), edits, sites: [] }]

    const fieldset = renderToStaticMarkup(<Inspector />).match(/Stationnement sur rue<\/legend>(.*?)<\/fieldset>/s)![1]
    expect([...fieldset.matchAll(/<option value="([^"]*)" selected/g)].map((m) => m[1])).toEqual(['parallel', 'diagonal'])
  })
})
