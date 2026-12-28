import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyEdits, buildGraph } from '../engine/graph'
import { buildNetwork, type OverpassResponse } from '../engine/osm'
import type { StopControl } from '../engine/types'
import { ROAD_CLASSES } from '../engine/roadClasses'
import { approachSign, firstSignedApproach, removeLabel, stopControlKind } from './stopControl'

const LAT = 45.5
const LON = -73.6
const D = 0.001
const pt = (dx: number, dy: number) => ({ lon: LON + dx * D, lat: LAT + dy * D })
const bbox: [number, number, number, number] = [LON - 3 * D, LAT - 3 * D, LON + 3 * D, LAT + 3 * D]

/** A four-way crossing, each street drawn toward the centre with an optional stop or give_way sign 11 m before it (same network as `giveWay.test.ts`). */
const arms = [
  { name: 'N', end: pt(0, 2), sign: pt(0, 0.1) },
  { name: 'E', end: pt(2, 0), sign: pt(0.1, 0) },
  { name: 'S', end: pt(0, -2), sign: pt(0, -0.1) },
  { name: 'W', end: pt(-2, 0), sign: pt(-0.1, 0) },
]
type Sign = 'stop' | 'give_way' | undefined
function crossing(signs: Sign[]): OverpassResponse {
  const elements: unknown[] = []
  arms.forEach((a, i) => {
    elements.push({ type: 'way', id: 10 + i, nodes: [50 + i, 60 + i, 99], geometry: [a.end, a.sign, pt(0, 0)], tags: { highway: 'residential', name: a.name } })
    if (signs[i]) elements.push({ type: 'node', id: 60 + i, ...a.sign, tags: { highway: signs[i]! } })
  })
  return { elements } as OverpassResponse
}

describe('intersection fiche: sign per approach', () => {
  it('shows a stop and a yield at one intersection as mixed, with the sign of each approach', () => {
    const net = buildNetwork(crossing(['stop', 'give_way', undefined, undefined]), bbox)
    const [st] = net.stops
    const ids = arms.map((a) => net.segments.find((sg) => sg.name === a.name)!.id)
    expect(ids.map((id) => approachSign(st, id))).toEqual(['stop', 'yield', 'none', 'none'])
    expect(stopControlKind(st, ids)).toBe('mixed')
    expect(removeLabel(st)).toBe('les arrêts et cédez')
  })

  it('never calls a mixed intersection an all-way stop, even with every approach signed', () => {
    const net = buildNetwork(crossing(['stop', 'give_way', 'stop', 'stop']), bbox)
    const ids = arms.map((a) => net.segments.find((sg) => sg.name === a.name)!.id)
    expect(stopControlKind(net.stops[0], ids)).toBe('mixed')
    expect(removeLabel(net.stops[0])).toBe('les arrêts et cédez')
  })

  it('names what the remove button takes away', () => {
    expect(removeLabel({ node: 0, segIds: [1, 2], yield: true })).toBe('le cédez le passage')
    expect(removeLabel({ node: 0, segIds: [1, 2], yieldSegIds: [1, 2] })).toBe('le cédez le passage')
    expect(removeLabel({ node: 0, segIds: [1, 2] })).toBe('les arrêts')
    expect(removeLabel({ node: 0, segIds: [1] })).toBe('l’arrêt')
    expect(removeLabel({ node: 0, segIds: [1, 2], yieldSegIds: [2] })).toBe('les arrêts et cédez')
  })

  it('propriété : the fiche reads the same sign per approach as the engine', async () => {
    const base = buildNetwork(crossing([undefined, undefined, undefined, undefined]), bbox)
    const ids = arms.map((a) => base.segments.find((sg) => sg.name === a.name)!.id)
    const centre = base.segments[ids[0]].to
    const subset = fc.subarray(ids)
    await fc.assert(
      fc.property(subset, fc.option(fc.boolean(), { nil: undefined }), fc.option(subset, { nil: undefined }), (segIds, yieldAll, yieldSegIds) => {
        const st: StopControl = { node: centre, segIds, ...(yieldAll !== undefined ? { yield: yieldAll } : {}), ...(yieldSegIds ? { yieldSegIds } : {}) }
        const g = buildGraph(applyEdits({ ...base, stops: [st] }, []), 'car')
        for (const id of ids) {
          const l = [...Array(g.nLinks).keys()].find((k) => g.slot[k] >> 1 === id && g.to[k] === centre)!
          const engine = g.stop[l] === 3 ? 'yield' : g.stop[l] === 0 ? 'none' : 'stop'
          expect(approachSign(st, id)).toBe(engine)
        }
        const kind = stopControlKind(st, ids)
        const engineAllWay = ids.some((id) => g.stop[[...Array(g.nLinks).keys()].find((k) => g.slot[k] >> 1 === id && g.to[k] === centre)!] === 2)
        expect(kind === 'allStop').toBe(engineAllWay)
      }),
      { numRuns: 200 },
    )
  })
})

describe('fiche: first sign on one approach', () => {
  it('puts one stop on a crossing of four residential streets, shown as stops with per-approach boxes', () => {
    const net = buildNetwork(crossing([undefined, undefined, undefined, undefined]), bbox)
    const ids = arms.map((a) => net.segments.find((sg) => sg.name === a.name)!.id)
    const arriving = ids.map((id) => net.segments[id])
    const first = firstSignedApproach(arriving)!
    expect(first.id).toBe(ids[0])
    const st: StopControl = { node: net.segments[ids[0]].to, segIds: [first.id] }
    expect(stopControlKind(st, ids)).toBe('stops')
    expect(stopControlKind({ ...st, yield: true }, ids)).toBe('yield')
  })

  it('propriété : picks one approach of the lowest class', async () => {
    const classes = ['primary', 'secondary', 'tertiary', 'residential', 'living_street'] as const
    await fc.assert(
      fc.property(fc.array(fc.constantFrom(...classes), { minLength: 1, maxLength: 6 }), (cls) => {
        const arriving = cls.map((roadClass, id) => ({ id, roadClass }))
        const first = firstSignedApproach(arriving)!
        const rank = (c: (typeof classes)[number]) => ROAD_CLASSES[c].rank
        expect(cls.every((c) => rank(c) >= rank(first.roadClass))).toBe(true)
      }),
    )
    expect(firstSignedApproach([])).toBeUndefined()
  })
})
