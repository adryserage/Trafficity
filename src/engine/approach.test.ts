import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { isApproach } from './approach'

describe('approche d’un nœud', () => {
  it('propriété : vraie exactement quand une voie va vers le nœud, boucles comprises', async () => {
    // Few node numbers, so that loops come up often.
    const node = fc.nat({ max: 2 })
    const lanes = fc.nat({ max: 3 })
    const segment = fc.record({ from: node, to: node, lanesForward: lanes, lanesBackward: lanes })
    await fc.assert(
      fc.property(segment, fc.boolean(), (sg, atTo) => {
        const at = atTo ? sg.to : sg.from
        // Forward lanes end at `to`, backward lanes at `from`; a loop is judged by its forward lanes alone.
        const toward = sg.to === at ? sg.lanesForward : sg.from === at ? sg.lanesBackward : NaN
        expect(isApproach(sg, at)).toBe(toward > 0)
        if (sg.from === sg.to) expect(isApproach(sg, at)).toBe(sg.lanesForward > 0)
      }),
      { numRuns: 1000 },
    )
  })
})
