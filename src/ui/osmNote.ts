/** OpenStreetMap note for a wrong street or intersection: where to open it and what to paste in it. */
import { polylineMidpoint } from '../engine/geo'
import type { ScenarioNetwork } from '../engine/graph'
import type { LngLat, Network, Segment } from '../engine/types'
import type { Selection } from '../state/store'

/** Longest text the note page of openstreetmap.org takes. */
export const NOTE_MAX = 2000

export interface NoteTarget {
  at: LngLat
  names: string[]
  links: string[]
}

/**
 * Position, street names and OSM links of the selection, all read from the imported network: a change of the scenario
 * must not end up in a public note. Null when OpenStreetMap has no element for it.
 */
export function noteTarget(network: Network, net: ScenarioNetwork, selection: Selection): NoteTarget | null {
  let at: LngLat | undefined
  let streets: (Segment | undefined)[] = []
  if (selection?.kind === 'segment') {
    const imported = net.segments[selection.id]?.importedId
    const sg = imported === undefined ? undefined : network.segments[imported]
    streets = [sg]
    if (sg) at = polylineMidpoint(sg.coords)
  } else if (selection?.kind === 'node') {
    const ref = net.nodeRefs[selection.id]
    const node = network.nodes[ref]
    streets = network.segments.filter((sg) => sg.from === ref || sg.to === ref)
    if (node) at = [node.lon, node.lat]
  }
  const mapped = streets.filter((sg) => sg !== undefined && sg.wayId > 0) as Segment[]
  if (!at || mapped.length === 0) return null
  return {
    at,
    names: [...new Set(mapped.map((sg) => sg.name).filter(Boolean))],
    links: [...new Set(mapped.map((sg) => `https://www.openstreetmap.org/way/${sg.wayId}`))],
  }
}

/** New note page with its marker at `at`. The page takes no text: the user pastes it. */
export function noteUrl([lon, lat]: LngLat): string {
  const [y, x] = [lat.toFixed(6), lon.toFixed(6)]
  return `https://www.openstreetmap.org/note/new?lat=${y}&lon=${x}#map=19/${y}/${x}`
}

/** Text of the note, at most `NOTE_MAX` long: the description is cut first, the links never. */
export function noteText(description: string, { names, links }: NoteTarget): string {
  const named = names.length ? [`${names.length > 1 ? 'Rues' : 'Rue'} : ${names.join(', ')}`, ...links].join('\n') : ''
  const footer = named && named.length <= NOTE_MAX ? named : links.join('\n')
  // Two characters for the blank line. A cut must not leave half of a surrogate pair.
  const body = description.trim().slice(0, Math.max(0, NOTE_MAX - footer.length - 2)).replace(/[\uD800-\uDBFF]$/, '')
  return body ? `${body}\n\n${footer}` : footer
}
