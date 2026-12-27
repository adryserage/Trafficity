import type { SidebarTab } from '../state/store'

/** The tabs of the left panel, in the order of the work. */
export const TABS: { id: SidebarTab; label: string }[] = [
  { id: 'secteur', label: 'Secteur' },
  { id: 'scenario', label: 'Scénario' },
  { id: 'resultats', label: 'Résultats' },
  { id: 'donnees', label: 'Données' },
]

/** The tab a key leads to from `current`, or null when the key does not move between tabs. The arrows wrap around. */
export function nextTab(current: SidebarTab, key: string): SidebarTab | null {
  const at = TABS.findIndex((t) => t.id === current)
  const moves = new Map([
    ['ArrowRight', at + 1],
    ['ArrowLeft', at - 1],
    ['Home', 0],
    ['End', TABS.length - 1],
  ])
  const to = moves.get(key)
  return to === undefined ? null : TABS[(to + TABS.length) % TABS.length].id
}
