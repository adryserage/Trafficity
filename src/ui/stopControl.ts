import { ROAD_CLASSES } from '../engine/roadClasses'
import type { Edit, RoadClass, StopControl } from '../engine/types'

/** The sign on one approach of an intersection. */
export type ApproachSign = 'stop' | 'yield' | 'none'

/** The sign the engine applies to an approach: same rule as `applyStopsAndBans` in `graph.ts`. */
export function approachSign(st: StopControl | undefined, segId: number): ApproachSign {
  if (!st?.segIds.includes(segId)) return 'none'
  const yields = st.yield ? st.segIds : (st.yieldSegIds ?? [])
  return yields.includes(segId) ? 'yield' : 'stop'
}

/** The sign types present among the controlled approaches. */
function signsOf(st: StopControl | undefined): { stop: boolean; yield: boolean } {
  const signs = (st?.segIds ?? []).map((id) => approachSign(st, id))
  return { stop: signs.includes('stop'), yield: signs.includes('yield') }
}

/** The control shown in the fiche, signals aside. `segIds`: every approach that brings cars to the intersection. A stop and a yield at one intersection is `mixed`, never an all-way stop. */
export function stopControlKind(st: StopControl | undefined, segIds: number[]): 'none' | 'stops' | 'yield' | 'allStop' | 'mixed' {
  const signs = signsOf(st)
  if (signs.stop && signs.yield) return 'mixed'
  if (signs.yield) return 'yield'
  if (!signs.stop) return 'none'
  return segIds.every((id) => st!.segIds.includes(id)) ? 'allStop' : 'stops'
}

/** What the remove button takes away. */
export function removeLabel(st: StopControl | undefined): string {
  const signs = signsOf(st)
  if (signs.stop && signs.yield) return 'les arrêts et cédez'
  if (signs.yield) return 'le cédez le passage'
  return (st?.segIds.length ?? 0) > 1 ? 'les arrêts' : 'l’arrêt'
}

/**
 * The `stops` edit that gives each approach its sign. `approaches`: the segments meeting at the node, with their id in the network and their reference for edits.
 * One sign type for every controlled approach writes no `yieldSegIds`, as the fiche always did.
 */
export function stopsEdit(node: number, approaches: { id: number; ref: number }[], signOf: (segId: number) => ApproachSign): Extract<Edit, { kind: 'stops' }> {
  const controlled = approaches.filter((a) => signOf(a.id) !== 'none')
  const yields = controlled.filter((a) => signOf(a.id) === 'yield')
  const segIds = controlled.map((a) => a.ref)
  if (yields.length === 0) return { kind: 'stops', node, segIds }
  if (yields.length === controlled.length) return { kind: 'stops', node, segIds, yield: true }
  return { kind: 'stops', node, segIds, yieldSegIds: yields.map((a) => a.ref) }
}

/** The approach that gets the first sign when the fiche turns on stops or yields: the first one of the lowest class, which usually yields to the main street. One approach only; the checkboxes add the others. */
export function firstSignedApproach<T extends { roadClass: RoadClass }>(arriving: T[]): T | undefined {
  const minRank = Math.min(...arriving.map((sg) => ROAD_CLASSES[sg.roadClass].rank))
  return arriving.find((sg) => ROAD_CLASSES[sg.roadClass].rank === minRank)
}
