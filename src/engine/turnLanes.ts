import type { Segment, TurnLanes } from './types'

type Travel = 'both' | 'forward' | 'backward'

/**
 * Highway Code default when OSM has no usable `turn:lanes`: every lane may go left or straight,
 * and only the right-hand lane turns right.
 */
export function defaultTurnLanes(lanes: number): TurnLanes {
  return { left: lanes, through: lanes, right: Math.min(1, lanes), source: 'default' }
}

/**
 * Counts, per movement, the lanes of one direction that allow it. `value` is a `turn:lanes` tag:
 * lanes separated by `|`, movements of a lane by `;`. A lane with no marking (empty or `none`) goes straight.
 * Returns null when the value does not describe exactly `lanes` lanes.
 */
export function parseTurnLanes(value: string, lanes: number): TurnLanes | null {
  const perLane = value.split('|')
  if (perLane.length !== lanes) return null
  const counts = { left: 0, through: 0, right: 0 }
  for (const lane of perLane) {
    const moves = new Set<keyof typeof counts>()
    for (const raw of lane.split(';')) {
      const move = raw.trim()
      if (move === 'left' || move === 'slight_left' || move === 'sharp_left') moves.add('left')
      else if (move === 'right' || move === 'slight_right' || move === 'sharp_right') moves.add('right')
      else if (move === 'through' || move === '' || move === 'none') moves.add('through')
    }
    for (const move of moves) counts[move]++
  }
  return { ...counts, source: 'osm' }
}

/**
 * Drops the bus lanes from a `turn:lanes` list that counts them. Bus lanes are the positions `bus:lanes` marks
 * `designated` when it matches, otherwise the `bus` lanes nearest the kerb (last in the direction of travel).
 */
function withoutBusLanes(perLane: string[], busTag: string | undefined, bus: number): string[] {
  const marks = busTag?.split('|')
  if (marks && marks.length === perLane.length) {
    const designated = marks.map((m) => m.trim() === 'designated')
    if (designated.filter(Boolean).length === bus) return perLane.filter((_, i) => !designated[i])
  }
  return perLane.slice(0, perLane.length - bus)
}

/**
 * Turn lanes of one direction of a way, from its tags. `lanes` is the lane count already read for that direction,
 * without its `bus` bus lanes: a `turn:lanes` that lists the bus lanes too is read without them.
 */
export function turnLanesFromTags(tags: Record<string, string>, travel: Travel, lanes: number, forward: boolean, bus = 0): TurnLanes | undefined {
  if (lanes <= 0) return undefined
  // On a one-way street the tags without a direction describe the only direction of travel.
  const oneWayHere = travel === (forward ? 'forward' : 'backward')
  const dir = forward ? 'forward' : 'backward'
  const value = tags[`turn:lanes:${dir}`] ?? (oneWayHere ? tags['turn:lanes'] : undefined)
  if (value === undefined) return defaultTurnLanes(lanes)
  let perLane = value.split('|')
  if (bus > 0 && perLane.length === lanes + bus) {
    perLane = withoutBusLanes(perLane, tags[`bus:lanes:${dir}`] ?? (oneWayHere ? tags['bus:lanes'] : undefined), bus)
  }
  return parseTurnLanes(perLane.join('|'), lanes) ?? defaultTurnLanes(lanes)
}

/** Turn lanes of a segment direction, falling back to the default for networks imported before they were read. */
export function turnLanesOf(sg: Pick<Segment, 'lanesForward' | 'lanesBackward' | 'turnLanesForward' | 'turnLanesBackward'>, forward: boolean): TurnLanes {
  return (forward ? sg.turnLanesForward : sg.turnLanesBackward) ?? defaultTurnLanes(forward ? sg.lanesForward : sg.lanesBackward)
}

/**
 * Turn lanes of one direction after its lane count changed to `lanes`: an imported or default value no longer
 * describes the street and goes back to the default; an edited value is kept within the new count.
 */
export function refitTurnLanes(current: TurnLanes | undefined, lanes: number): TurnLanes | undefined {
  if (!current || lanes <= 0) return undefined
  if (current.source !== 'edit') return defaultTurnLanes(lanes)
  const clamp = (n: number) => Math.max(0, Math.min(lanes, n))
  return { left: clamp(current.left), through: clamp(current.through), right: clamp(current.right), source: 'edit' }
}
