import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tool } from './store'
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })

const { useStore } = await import('./store')
const { serializeProject } = await import('./projectFile')

const TILE = { x: 1, y: 2 }
const TOOLS: Exclude<Tool, 'select'>[] = ['addRoad', 'addSignal', 'addStop', 'moveNode', 'reshape']
const set = useStore.getState().set
const tab = () => useStore.getState().tab

beforeEach(() => {
  set({ pickedTile: null, tool: 'select' })
  set({ tab: 'donnees' })
})

describe('onglet ouvert du panneau de gauche', () => {
  it('commence par Secteur', () => {
    expect(useStore.getInitialState().tab).toBe('secteur')
  })

  it('passe à Secteur quand une case est choisie, encore quand une autre l’est, et ne bouge pas quand elle est désélectionnée', () => {
    set({ pickedTile: TILE })
    expect(tab()).toBe('secteur')
    set({ tab: 'resultats' })
    set({ pickedTile: { x: 3, y: 4 } })
    expect(tab()).toBe('secteur')
    set({ tab: 'resultats' })
    set({ pickedTile: null })
    expect(tab()).toBe('resultats')
  })

  it.each(TOOLS)('passe à Scénario avec l’outil %s, et ne bouge pas au retour à select', (tool) => {
    // As the map does, without the action of the store.
    useStore.setState({ tool })
    expect(tab()).toBe('scenario')
    set({ tab: 'donnees' })
    set({ tool: 'select' })
    expect(tab()).toBe('donnees')
  })

  it('laisse changer d’onglet pendant qu’une case est choisie ou qu’un outil est actif', () => {
    set({ pickedTile: TILE })
    set({ tool: 'addRoad' })
    set({ tab: 'resultats' })
    set({ hour: 9 })
    expect(tab()).toBe('resultats')
  })

  it('n’est pas enregistré avec le projet', () => {
    expect(serializeProject(useStore.getState())).not.toContain('"tab"')
  })
})
