import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyEdits } from '../engine/graph'
import { buildNetwork, type OverpassResponse } from '../engine/osm'
import type { Edit, Network, ParkingSide } from '../engine/types'
import { carryParking, remapEdits } from './group'
import type { Sector } from './store'
import { tileBbox } from './tiles'

// A sector saved when its import cut a street more often than the import of its group does now.

type Element = OverpassResponse['elements'][number]

const TILE = { x: -5738, y: 5086 }
const [west, south, east, north] = tileBbox(TILE)
const at = (u: number, v: number) => ({ lon: west + u * (east - west), lat: south + v * (north - south) })
/** Street 1, west to east, through nodes 1 to 5. */
const STREET: Element = { type: 'way', id: 1, nodes: [1, 2, 3, 4, 5], geometry: [1, 2, 3, 4, 5].map((n) => at(n / 6, 0.5)), tags: { highway: 'residential' } }
/** A way from a node of the street: it cuts the street there, as a footway did before. */
const cutter = (node: number): Element => ({ type: 'way', id: 10 + node, nodes: [node, 100 + node], geometry: [at(node / 6, 0.5), at(node / 6, 0.7)], tags: { highway: 'residential' } })

const sectorOf = (name: string, cuts: number[]): Sector => ({
  id: name,
  name,
  tile: TILE,
  network: buildNetwork({ elements: [STREET, ...cuts.map(cutter)] }, tileBbox(TILE)),
  edits: [],
} as unknown as Sector)
const piecesOf = (net: Network) => net.segments.filter((s) => s.wayId === 1)
const group = buildNetwork({ elements: [STREET] }, tileBbox(TILE))

const cuts = fc.subarray([2, 3, 4], { minLength: 1 })

describe('carrying onto a street the group no longer cuts', () => {
  it('keeps the first parking correction and reports each one that differs', async () => {
    const side = fc.constantFrom<ParkingSide>('none', 'parallel', 'diagonal')
    const correction = fc.option(fc.record({ left: side, right: side }))
    const saved = fc.record({ cuts, corrections: fc.array(correction, { minLength: 4, maxLength: 4 }) })
    await fc.assert(
      fc.property(fc.array(saved, { minLength: 1, maxLength: 3 }), (list) => {
        const sectors = list.map(({ cuts, corrections }, k) => {
          const sector = sectorOf(`S${k}`, cuts)
          piecesOf(sector.network).forEach((piece, i) => {
            const set = corrections[i]
            if (set) piece.parking = { ...set, source: 'edited' }
          })
          return sector
        })
        const made = sectors.flatMap((s) => piecesOf(s.network).flatMap((p) => (p.parking?.source === 'edited' ? [`${p.parking.left},${p.parking.right}`] : [])))
        const { network, unmapped } = carryParking(sectors, group)
        const [target, ...rest] = piecesOf(network)
        expect(rest).toEqual([])
        if (made.length) expect(`${target.parking!.left},${target.parking!.right}`).toBe(made[0])
        else expect(target.parking).toEqual(piecesOf(group)[0].parking)
        expect(unmapped).toHaveLength(made.filter((value) => value !== made[0]).length)
      }),
      { numRuns: 300 },
    )
  })

  it('reports the second speed when one sector set two different ones on pieces now reunited', async () => {
    const speed = fc.constantFrom(20, 30, 40)
    await fc.assert(
      fc.property(cuts, fc.nat(3), fc.nat(2), speed, speed, (cutAt, first, step, a, b) => {
        const sector = sectorOf('S', cutAt)
        const pieces = piecesOf(sector.network)
        // Two distinct pieces: at least one cut gives two or more.
        const i = first % pieces.length
        const j = (i + 1 + (step % (pieces.length - 1))) % pieces.length
        const edits: Edit[] = [
          { kind: 'speed', segId: pieces[i].id, speedKmh: a },
          { kind: 'speed', segId: pieces[j].id, speedKmh: b },
        ]
        const carried = remapEdits([{ ...sector, edits }], group)
        expect(applyEdits(group, carried.edits).segments.find((s) => s.wayId === 1)!.speedKmh).toBe(a)
        expect(carried.unmapped).toHaveLength(a === b ? 0 : 1)
      }),
      { numRuns: 300 },
    )
  })

  it('reports the speed of a second sector that differs from the first on the reunited street', async () => {
    const saved = fc.record({ cuts, piece: fc.nat(3), speedKmh: fc.constantFrom(20, 30, 40) })
    await fc.assert(
      fc.property(saved, saved, (a, b) => {
        const sectors = [a, b].map(({ cuts, piece, speedKmh }, k) => {
          const sector = sectorOf(`S${k}`, cuts)
          const pieces = piecesOf(sector.network)
          const edit: Edit = { kind: 'speed', segId: pieces[piece % pieces.length].id, speedKmh }
          return { ...sector, edits: [edit] }
        })
        const { edits, unmapped } = remapEdits(sectors, group)
        const street = applyEdits(group, edits).segments.find((s) => s.wayId === 1)!
        expect(street.speedKmh).toBe(a.speedKmh)
        expect(unmapped).toHaveLength(a.speedKmh === b.speedKmh ? 0 : 1)
      }),
      { numRuns: 300 },
    )
  })
})
