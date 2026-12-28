import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { Edit } from '../engine/types'
import { inQuebec, tileAt } from '../state/tiles'
import { nextAction } from './nextAction'

const montreal = tileAt(-73.58, 45.52)
const toronto = tileAt(-79.9, 43.65)
const edit: Edit = { kind: 'close', segId: 0 }

describe('action suivante du panneau', () => {
  it.each([
    ['rien', null, null, null],
    ['case au Québec', montreal, null, 'import'],
    ['case hors du Québec', toronto, null, null],
    ['case au Québec, secteur déjà actif', montreal, { edits: [edit] }, 'import'],
    ['case hors du Québec, secteur actif', toronto, { edits: [] }, 'change'],
    ['secteur sans changement', null, { edits: [] }, 'change'],
    ['secteur avec un changement', null, { edits: [edit] }, 'report'],
  ] as const)('%s', (_, picked, sector, expected) => {
    expect(nextAction(picked, sector && { edits: [...sector.edits] })).toBe(expected)
  })

  it('n’offre l’import que s’il est permis, et revient à « change » quand le dernier changement est annulé', async () => {
    const tile = fc.record({ x: fc.integer({ min: -7000, max: -4000 }), y: fc.integer({ min: 4500, max: 7000 }) })
    await fc.assert(
      fc.property(fc.option(tile), fc.option(fc.nat(5)), (picked, count) => {
        const action = nextAction(picked, count === null ? null : { edits: Array.from({ length: count }, () => edit) })
        if (picked && inQuebec(picked)) return action === 'import'
        if (count === null) return action === null
        return action === (count === 0 ? 'change' : 'report')
      }),
    )
  })
})
