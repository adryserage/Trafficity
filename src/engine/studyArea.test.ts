import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { Bbox } from './overpassQueries'
import { boxAround } from './studyArea'

const span = (limit: number) =>
  fc.tuple(fc.double({ min: -limit, max: limit, noNaN: true }), fc.double({ min: -limit, max: limit, noNaN: true })).map(([a, b]) => (a <= b ? [a, b] : [b, a]))
const cell = fc.tuple(span(180), span(90)).map(([[w, e], [s, n]]): Bbox => [w, s, e, n])
const cellsAndShuffle = fc
  .array(cell, { minLength: 1, maxLength: 12 })
  .chain((cells) => fc.tuple(fc.constant(cells), fc.shuffledSubarray(cells, { minLength: cells.length })))

describe('boxAround', () => {
  it('contient chaque case, touche une case par chacun de ses bords et ne dépend pas de l’ordre', async () => {
    await fc.assert(
      fc.property(cellsAndShuffle, ([cells, shuffled]) => {
        const box = boxAround(cells)
        const [w, s, e, n] = box
        for (const c of cells) {
          expect(c[0]).toBeGreaterThanOrEqual(w)
          expect(c[1]).toBeGreaterThanOrEqual(s)
          expect(c[2]).toBeLessThanOrEqual(e)
          expect(c[3]).toBeLessThanOrEqual(n)
        }
        for (const side of [0, 1, 2, 3]) expect(cells.some((c) => Object.is(c[side], box[side]))).toBe(true)
        expect(boxAround(shuffled)).toEqual(box)
      }),
    )
  })
})
