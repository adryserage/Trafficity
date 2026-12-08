import type { Crossing, Segment } from '../engine/types'
import { escapeHtml } from './format'

/** OSM `crossing` values, in French. Anything else is shown as mapped. */
const KIND_LABELS: Record<string, string> = {
  traffic_signals: 'Avec feux',
  uncontrolled: 'Sans feux',
  marked: 'Marqué',
  unmarked: 'Non marqué',
  zebra: 'Zébra',
}

export function crossingKindLabel(kind: string | undefined): string {
  if (!kind) return 'non précisé'
  return Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind] : kind
}

export function crossingTip(c: Crossing, segments: Pick<Segment, 'name'>[]): string {
  const street = c.segId >= 0 ? segments[c.segId]?.name : ''
  return (
    `<strong>Passage piétons</strong><div>Type : ${escapeHtml(crossingKindLabel(c.kind))}</div>` +
    `<div>Signalisé : ${c.signalised ? 'oui' : 'non'}</div>` +
    (street ? `<div>Rue la plus proche : ${escapeHtml(street)}</div>` : '')
  )
}

export function crossingFeatures(crossings: Crossing[] | undefined, segments: Pick<Segment, 'name'>[]) {
  return (crossings ?? []).map((c) => ({
    type: 'Feature' as const,
    geometry: { type: 'Point' as const, coordinates: [c.at[0], c.at[1]] },
    properties: { signalised: c.signalised, tip: crossingTip(c, segments) },
  }))
}

/** Count line for the sidebar. The model does not use crossings. */
export function crossingSummary(crossings: Crossing[] | undefined): string {
  if (!crossings) return 'Réimporter pour lire les passages piétons.'
  const signalised = crossings.filter((c) => c.signalised).length
  return `${crossings.length} passages piétons, dont ${signalised} signalisés. Le modèle ne s’en sert pas.`
}
