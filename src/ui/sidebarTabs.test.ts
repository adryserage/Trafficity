import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { nextTab, TABS } from './sidebarTabs'

const ids = TABS.map((t) => t.id)
const tab = fc.constantFrom(...ids)

describe('navigation au clavier entre les onglets', () => {
  it('suit l’ordre des onglets et boucle aux deux bouts', () => {
    expect(ids.map((id) => nextTab(id, 'ArrowRight'))).toEqual(['scenario', 'resultats', 'donnees', 'secteur'])
    expect(ids.map((id) => nextTab(id, 'ArrowLeft'))).toEqual(['donnees', 'secteur', 'scenario', 'resultats'])
    for (const id of ids) expect([nextTab(id, 'Home'), nextTab(id, 'End')]).toEqual(['secteur', 'donnees'])
  })

  it('propriété : toute suite de touches laisse un onglet valide, et gauche défait droite', async () => {
    await fc.assert(
      fc.property(tab, fc.array(fc.constantFrom('ArrowLeft', 'ArrowRight', 'Home', 'End')), (start, keys) => {
        const end = keys.reduce((at, key) => nextTab(at, key)!, start)
        expect(ids).toContain(end)
        expect(nextTab(nextTab(end, 'ArrowRight')!, 'ArrowLeft')).toBe(end)
      }),
    )
  })

  it('propriété : une autre touche ne change pas d’onglet', async () => {
    await fc.assert(
      fc.property(tab, fc.oneof(fc.string(), fc.constantFrom('Tab', 'Enter', ' ', 'ArrowUp', 'ArrowDown', ...Object.getOwnPropertyNames(Object.prototype))), (at, key) => {
        fc.pre(!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key))
        expect(nextTab(at, key)).toBeNull()
      }),
    )
  })
})
