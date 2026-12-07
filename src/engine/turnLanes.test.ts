import { describe, expect, it } from 'vitest'
import { applyEdits } from './graph'
import { buildNetwork, type OverpassResponse } from './osm'
import { defaultTurnLanes, turnLanesOf } from './turnLanes'

const LAT = 45.5
const LON = -73.6
const bbox: [number, number, number, number] = [LON - 0.001, LAT - 0.001, LON + 0.01, LAT + 0.001]

/** One straight street of two nodes, with the given tags. */
function street(tags: Record<string, string>): OverpassResponse {
  return {
    elements: [
      {
        type: 'way',
        id: 1,
        nodes: [1, 2],
        geometry: [
          { lat: LAT, lon: LON },
          { lat: LAT, lon: LON + 0.003 },
        ],
        tags: { highway: 'secondary', name: 'Rue test', ...tags },
      },
    ],
  }
}
const segment = (tags: Record<string, string>) => buildNetwork(street(tags), bbox).segments[0]
const counts = (t: { left: number; through: number; right: number; source: string } | undefined) => t && { ...t }

describe('turn:lanes import', () => {
  it('reads a simple turn:lanes on a two-way street through the directional tags', () => {
    const sg = segment({ 'lanes:forward': '3', 'lanes:backward': '1', 'turn:lanes:forward': 'left|through|through;right' })
    expect(counts(sg.turnLanesForward)).toEqual({ left: 1, through: 2, right: 1, source: 'osm' })
    expect(sg.turnLanesBackward).toEqual(defaultTurnLanes(1))
  })

  it('reads :forward and :backward separately, with slight turns and empty lanes', () => {
    const sg = segment({
      'lanes:forward': '2',
      'lanes:backward': '2',
      'turn:lanes:forward': 'left;through|slight_right',
      'turn:lanes:backward': '|right',
    })
    expect(counts(sg.turnLanesForward)).toEqual({ left: 1, through: 1, right: 1, source: 'osm' })
    expect(counts(sg.turnLanesBackward)).toEqual({ left: 0, through: 1, right: 1, source: 'osm' })
  })

  it('reads a bare turn:lanes on a one-way street for the direction of travel', () => {
    const forward = segment({ oneway: 'yes', lanes: '2', 'turn:lanes': 'left|through;right' })
    expect(counts(forward.turnLanesForward)).toEqual({ left: 1, through: 1, right: 1, source: 'osm' })
    expect(forward.turnLanesBackward).toBeUndefined()
    const reverse = segment({ oneway: '-1', lanes: '2', 'turn:lanes': 'through|right' })
    expect(counts(reverse.turnLanesBackward)).toEqual({ left: 0, through: 1, right: 1, source: 'osm' })
    expect(reverse.turnLanesForward).toBeUndefined()
  })

  it('ignores a bare turn:lanes on a two-way street', () => {
    const sg = segment({ lanes: '4', 'turn:lanes': 'left|through|through|right' })
    expect(sg.turnLanesForward).toEqual(defaultTurnLanes(2))
  })

  it('falls back to the Highway Code default without the tag', () => {
    const sg = segment({ lanes: '4' })
    expect(sg.turnLanesForward).toEqual({ left: 2, through: 2, right: 1, source: 'default' })
    expect(sg.turnLanesBackward).toEqual({ left: 2, through: 2, right: 1, source: 'default' })
  })

  it('falls back to the default when the tag disagrees with the lane count', () => {
    const sg = segment({ oneway: 'yes', lanes: '3', 'turn:lanes': 'left|through' })
    expect(sg.turnLanesForward).toEqual({ left: 3, through: 3, right: 1, source: 'default' })
  })
})

describe('turn:lanes on a street with a bus lane', () => {
  it('reads a turn:lanes that counts the bus lane, dropping the kerb lane without bus:lanes', () => {
    const sg = segment({ 'lanes:forward': '3', 'lanes:bus:forward': '1', 'turn:lanes:forward': 'left|through|through' })
    expect(sg.lanesForward).toBe(2)
    expect(counts(sg.turnLanesForward)).toEqual({ left: 1, through: 1, right: 0, source: 'osm' })
  })

  it('drops the lane bus:lanes marks designated', () => {
    const sg = segment({
      'lanes:forward': '3',
      'lanes:bus:forward': '1',
      'bus:lanes:forward': 'no|no|designated',
      'turn:lanes:forward': 'left|through|right',
    })
    expect(counts(sg.turnLanesForward)).toEqual({ left: 1, through: 1, right: 0, source: 'osm' })
  })

  it('drops a designated lane that is not at the kerb', () => {
    const sg = segment({
      'lanes:forward': '3',
      'lanes:bus:forward': '1',
      'bus:lanes:forward': 'designated|no|no',
      'turn:lanes:forward': 'left|through|right',
    })
    expect(counts(sg.turnLanesForward)).toEqual({ left: 0, through: 1, right: 1, source: 'osm' })
  })

  it('keeps a turn:lanes that lists only the car lanes', () => {
    const sg = segment({ 'lanes:forward': '3', 'lanes:bus:forward': '1', 'turn:lanes:forward': 'left|through' })
    expect(counts(sg.turnLanesForward)).toEqual({ left: 1, through: 1, right: 0, source: 'osm' })
  })

  it('reads the backward direction with its own bus lane', () => {
    const sg = segment({
      'lanes:forward': '2',
      'lanes:backward': '3',
      'lanes:bus:backward': '1',
      'turn:lanes:backward': 'left|through|through',
    })
    expect(counts(sg.turnLanesBackward)).toEqual({ left: 1, through: 1, right: 0, source: 'osm' })
    expect(sg.turnLanesForward).toEqual(defaultTurnLanes(2))
  })

  it('reads a bare turn:lanes on a one-way street, whose opposite bus lane does not count', () => {
    const sg = segment({ oneway: 'yes', lanes: '3', busway: 'opposite_lane', 'turn:lanes': 'left|through|right' })
    expect(sg.lanesForward).toBe(3)
    expect(counts(sg.turnLanesForward)).toEqual({ left: 1, through: 1, right: 1, source: 'osm' })
  })

  it('falls back to the default when the count matches neither with nor without the bus lane', () => {
    const sg = segment({ 'lanes:forward': '3', 'lanes:bus:forward': '1', 'turn:lanes:forward': 'left|through|through|right' })
    expect(sg.turnLanesForward).toEqual(defaultTurnLanes(2))
  })
})

describe('turn lanes in scenarios', () => {
  it('lets an edit replace the value and clamps it to the lanes of the direction', () => {
    const net = buildNetwork(street({ lanes: '4' }), bbox)
    const scenario = applyEdits(net, [{ kind: 'turnLanes', segId: 0, forward: true, left: 1, through: 9, right: 1 }])
    expect(counts(scenario.segments[0].turnLanesForward)).toEqual({ left: 1, through: 2, right: 1, source: 'edit' })
    expect(scenario.segments[0].turnLanesBackward).toEqual(defaultTurnLanes(2))
    expect(turnLanesOf(scenario.segments[0], false).source).toBe('default')
  })

  it('treats a network imported before turn lanes as the default', () => {
    expect(turnLanesOf({ lanesForward: 2, lanesBackward: 0 }, true)).toEqual(defaultTurnLanes(2))
  })

  it('resets an imported value to the default when the lane count changes', () => {
    const tags = { 'lanes:forward': '3', 'lanes:backward': '1', 'turn:lanes:forward': 'left|through|through;right' }
    const net = buildNetwork(street(tags), bbox)
    expect(counts(net.segments[0].turnLanesForward)).toEqual({ left: 1, through: 2, right: 1, source: 'osm' })
    const one = applyEdits(net, [{ kind: 'lanes', segId: 0, lanes: 1 }]).segments[0]
    expect(one.turnLanesForward).toEqual(defaultTurnLanes(1))
    const oneWay = applyEdits(net, [{ kind: 'direction', segId: 0, direction: 'backward' }]).segments[0]
    expect(oneWay.turnLanesForward).toBeUndefined()
    expect(oneWay.turnLanesBackward).toEqual(defaultTurnLanes(3))
  })

  it('keeps an imported value when the lane count does not change', () => {
    const net = buildNetwork(street({ 'lanes:forward': '3', 'lanes:backward': '3', 'turn:lanes:forward': 'left|through|right' }), bbox)
    const same = applyEdits(net, [{ kind: 'lanes', segId: 0, lanes: 3 }]).segments[0]
    expect(same.turnLanesForward?.source).toBe('osm')
  })

  it('clamps an edited value to the new lane count', () => {
    const net = buildNetwork(street({ lanes: '6' }), bbox)
    const seg = applyEdits(net, [
      { kind: 'turnLanes', segId: 0, forward: true, left: 1, through: 3, right: 1 },
      { kind: 'lanes', segId: 0, lanes: 2 },
    ]).segments[0]
    expect(counts(seg.turnLanesForward)).toEqual({ left: 1, through: 2, right: 1, source: 'edit' })
  })
})
