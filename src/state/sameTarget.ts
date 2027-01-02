import type { Edit } from '../engine/types'

/** Edits that set the same property of the same element replace each other. */
export function sameTarget(a: Edit, b: Edit): boolean {
  if (a.kind !== b.kind) {
    const pair = new Set([a.kind, b.kind])
    return pair.has('signal') && pair.has('removeSignal') && 'node' in a && 'node' in b && a.node === b.node
  }
  switch (a.kind) {
    case 'add':
    case 'node':
      return false
    case 'moveNode':
    case 'deleteNode':
    case 'signal':
    case 'removeSignal':
    case 'stops':
    case 'rightOnRed':
      return a.node === (b as typeof a).node
    case 'turn': {
      const other = b as typeof a
      return a.node === other.node && a.fromSeg === other.fromSeg && a.toSeg === other.toSeg
    }
    case 'turnLanes': {
      const other = b as typeof a
      return a.segId === other.segId && a.forward === other.forward
    }
    case 'removeBuilding':
      return a.buildingId === (b as typeof a).buildingId
    default:
      return a.segId === (b as typeof a).segId
  }
}

/**
 * `edits` with `edit` at the end, in place of those with the same target. One set on a street before it was cut stays: the
 * other half still holds its value, and the cut was placed on that line. So does a move made before a cut.
 */
export function withEdit(edits: Edit[], edit: Edit): Edit[] {
  const cutSince = (e: Edit, i: number) =>
    edits.slice(i + 1).some((c) => c.kind === 'node' && c.onSeg !== null && ('segId' in e ? c.onSeg === e.segId : e.kind === 'moveNode'))
  return [...edits.filter((e, i) => !sameTarget(e, edit) || cutSince(e, i)), edit]
}

/**
 * Index of the edit that closed the street of reference `segId`, or -1. The second half of a street cut after its closure
 * is closed by the edit of the whole street, which names the first half.
 */
export function closingEdit(edits: Edit[], segId: number): number {
  const index = edits.findIndex((e) => e.kind === 'close' && e.segId === segId)
  if (index !== -1) return index
  const cut = edits.find((e) => e.kind === 'node' && e.ref + 1 === segId)
  return cut?.kind === 'node' && cut.onSeg !== null ? closingEdit(edits.slice(0, edits.indexOf(cut)), cut.onSeg) : -1
}
