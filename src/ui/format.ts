import { decimalComma, type Cell, type CellFormat } from '../engine/report'
import type { ParkingKind, ParkingSide, ParkingSource, RoadClass } from '../engine/types'

const integer = new Intl.NumberFormat('fr-CA', { maximumFractionDigits: 0 })
const oneDecimal = new Intl.NumberFormat('fr-CA', { maximumFractionDigits: 1, minimumFractionDigits: 1 })

/** Origin of a signal, as shown to the user. */
export const SIGNAL_SOURCE = { osm: 'Origine : OpenStreetMap', montreal: 'Origine : liste des feux de la Ville de Montréal', manual: 'Origine : ajouté à la main' } as const

export const fmt = (n: number) => integer.format(Math.round(n))
export const fmt1 = (n: number) => oneDecimal.format(n)

/** A report cell as shown on screen; a number in a text column keeps all its digits, with a decimal comma. */
export function showCell(cell: Cell, format: CellFormat): string {
  if (cell === null || (typeof cell === 'number' && !Number.isFinite(cell))) return ''
  if (typeof cell === 'string') return cell
  return format === 'int' ? fmt(cell) : format === 'dec1' ? fmt1(cell) : decimalComma(cell)
}

/** "+12" / "−4" with a real minus sign; empty when there is nothing to compare. */
export function signed(delta: number, digits = 0): string {
  const rounded = digits === 0 ? Math.round(delta) : Math.round(delta * 10) / 10
  if (rounded === 0) return '0'
  const text = digits === 0 ? integer.format(Math.abs(rounded)) : oneDecimal.format(Math.abs(rounded))
  return `${rounded > 0 ? '+' : '−'}${text}`
}

/** Name shown for a street; OpenStreetMap leaves some without one. */
export const streetName = (sg: { name: string; roadClass: RoadClass }) => sg.name || (sg.roadClass === 'cycleway' ? 'Piste cyclable' : 'Rue sans nom')

export const hourLabel = (h: number) => `${h} h`

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** Escapes text coming from OpenStreetMap or count files before it goes into popup HTML. */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c])

export const PARKING_SIDE: Record<ParkingSide, string> = {
  none: 'Aucun',
  parallel: 'Parallèle',
  diagonal: 'En angle',
  perpendicular: 'Perpendiculaire',
}

export const PARKING_SOURCE: Record<ParkingSource, string> = {
  osm: 'lu dans OpenStreetMap',
  default: 'valeur par défaut de la classe de rue',
  edited: 'modifié',
}

export const PARKING_KIND: Record<ParkingKind, string> = {
  surface: 'Surface',
  'multi-storey': 'Étagé',
  underground: 'Souterrain',
  other: 'Type inconnu',
}
