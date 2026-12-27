import type { ScenarioNetwork } from '../engine/graph'
import { ROAD_CLASSES } from '../engine/roadClasses'
import { shownSignals } from './controlHandles'
import { streetName } from './format'

/** A street segment or an intersection to select, named as its card is. */
export interface ListEntry {
  /** Index in the scenario network, as in the store's selection. */
  id: number
  /** Stable reference, for React keys. */
  ref: number
  name: string
  detail: string
}

/** Entries shown per list; the filter reaches the others. */
export const LIST_ROWS = 50

/** Text compared by the filter: without accents, capitals or punctuation, so "sacre coeur" finds "Sacré-Cœur". */
export const searchKey = (text: string) =>
  text
    .toLowerCase()
    .replaceAll('œ', 'oe')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

const collator = new Intl.Collator('fr', { numeric: true })
const byName = (a: ListEntry, b: ListEntry) => collator.compare(a.name, b.name) || collator.compare(a.detail, b.detail)

/** Everything a click on the map can select, buildings aside: each street segment, and each intersection of 3 car segments or more, or with a signal or a sign. */
export function streetList(net: ScenarioNetwork): { streets: ListEntry[]; crossings: ListEntry[] } {
  const live = net.segments.filter((sg) => sg.status !== 'deleted')
  const at = new Map<number, typeof live>()
  for (const sg of live) {
    for (const node of new Set([sg.from, sg.to])) at.set(node, [...(at.get(node) ?? []), sg])
  }
  const names = (node: number, except = '') => [...new Set((at.get(node) ?? []).map((sg) => sg.name))].filter((name) => name && name !== except).join(' / ')

  const streets = live.map((sg): ListEntry => {
    const ends = [...new Set([names(sg.from, sg.name), names(sg.to, sg.name)])].filter(Boolean)
    const where = ends.length === 2 ? `, entre ${ends[0]} et ${ends[1]}` : ends.length === 1 ? `, à ${ends[0]}` : ''
    return { id: sg.id, ref: sg.ref, name: streetName(sg), detail: `${ROAD_CLASSES[sg.roadClass].label}${where}${sg.status === 'closed' ? ', fermée' : ''}` }
  })

  const signals = new Set(shownSignals(net).map((sp) => sp.node))
  const signs = new Set(net.stops.filter((st) => st.segIds.length > 0).map((st) => st.node))
  const crossings: ListEntry[] = []
  for (const [node, segments] of at) {
    const cars = segments.filter((sg) => ROAD_CLASSES[sg.roadClass].cars).length
    if (cars < 3 && !signals.has(node) && !signs.has(node)) continue
    const control = signals.has(node) ? 'Feu de circulation' : signs.has(node) ? 'Arrêt ou cédez le passage' : 'Sans feu ni panneau'
    crossings.push({ id: node, ref: net.nodeRefs[node], name: names(node) || 'Intersection', detail: `${control}, ${segments.length} tronçons` })
  }
  return { streets: streets.sort(byName), crossings: crossings.sort(byName) }
}

export function filterList(entries: ListEntry[], query: string): ListEntry[] {
  const key = searchKey(query)
  return entries.filter((entry) => searchKey(entry.name).includes(key))
}
