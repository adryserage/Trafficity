import type { ScenarioSegment } from '../engine/graph'
import type { Network, ParkingSide } from '../engine/types'

/**
 * `network` with one curb side set by hand on the imported street `piece` comes from. Every piece of a cut street reads its
 * parking from there. A road added by the scenario comes from none, so nothing changes.
 */
export function withParking(network: Network, piece: ScenarioSegment, side: 'left' | 'right', value: ParkingSide): Network {
  const segments = network.segments.map((x) => (x.id === piece.importedId && x.parking ? { ...x, parking: { ...x.parking, [side]: value, source: 'edited' as const } } : x))
  return { ...network, segments }
}
