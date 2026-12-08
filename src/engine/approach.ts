import type { Segment } from './types'

/**
 * Whether a segment touching the node is one of its approaches: at least one lane goes toward it.
 * A loop (`from === to`) arrives going forward only.
 */
export function isApproach(sg: Pick<Segment, 'to' | 'lanesForward' | 'lanesBackward'>, node: number): boolean {
  return (sg.to === node ? sg.lanesForward : sg.lanesBackward) > 0
}
