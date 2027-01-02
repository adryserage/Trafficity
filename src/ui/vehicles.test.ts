import { afterEach, describe, expect, it, vi } from 'vitest'
import { haversineM, LANE_M } from '../engine/geo'
import type { ScenarioNetwork } from '../engine/graph'
import type { SampledTrip, SlotControls } from '../engine/simulate'
import type { LngLat } from '../engine/types'
import { DEFAULT_IDM, type IdmParams } from './idm'
import { VehicleFleet } from './vehicles'

const ORIGIN: LngLat = [-71.2, 46.8]
const M_PER_DEG_LNG = haversineM(ORIGIN, [ORIGIN[0] + 1, ORIGIN[1]])
const M_PER_DEG_LAT = haversineM(ORIGIN, [ORIGIN[0], ORIGIN[1] + 1])
const at = (east: number, north: number): LngLat => [ORIGIN[0] + east / M_PER_DEG_LNG, ORIGIN[1] + north / M_PER_DEG_LAT]
const IDM_ON: IdmParams = { ...DEFAULT_IDM, enabled: true }
const IDM_OFF: IdmParams = { ...DEFAULT_IDM, enabled: false }
/** Where a car waits at the junction of two two-way streets of one lane per direction: half the street crossed, plus the margin. */
const CROSSROADS_LINE = 600 - (LANE_M + 1.5)

afterEach(() => vi.restoreAllMocks())

const seg = (id: number, from: number, to: number, coords: LngLat[]) => ({
  id,
  from,
  to,
  coords,
  roadClass: 'residential',
  lanesForward: 1,
  lanesBackward: 1,
})

/**
 * A street from west to east through node 1, 600 m on each side, travelled at 10 m/s. With `crossing`, a
 * street from south to north crosses it at node 1.
 */
function network(crossing: boolean, controls: Partial<SlotControls>) {
  const segments = [seg(0, 0, 1, [at(0, 0), at(600, 0)]), seg(1, 1, 2, [at(600, 0), at(1200, 0)])]
  if (crossing) segments.push(seg(2, 3, 1, [at(600, -300), at(600, 0)]), seg(3, 1, 4, [at(600, 0), at(600, 300)]))
  const net = { segments, signals: [] } as unknown as ScenarioNetwork
  const full: SlotControls = {
    cycle: new Float32Array(8),
    greenStart: new Float32Array(8),
    green: new Float32Array(8).fill(1),
    stop: new Uint8Array(8),
    lanes: new Uint8Array(8).fill(1),
    ...controls,
  }
  return { net, controls: full }
}

/** Red until 60 s at the end of the first slot (node 1), green from 60 s to 120 s. */
function redLight(): Partial<SlotControls> {
  const cycle = new Float32Array(8)
  const greenStart = new Float32Array(8)
  const green = new Float32Array(8).fill(1)
  cycle[0] = 120
  greenStart[0] = (60 + (1 * 37.7) % 120) / 120
  green[0] = 0.5
  return { cycle, greenStart, green }
}

function stopSign(): Partial<SlotControls> {
  const stop = new Uint8Array(8)
  stop[0] = 1
  return { stop }
}

const trip = (): SampledTrip => ({ mode: 'car', slots: [0, 2], seconds: [60, 60] })

/** Starts one car `x` metres along the first slot, then records its distance from the west end at each step. */
function drive(net: ScenarioNetwork, controls: SlotControls, x: number, seconds: number, dt: number, idm: IdmParams) {
  const draws = [0, x / 600, 0]
  vi.spyOn(Math, 'random').mockImplementation(() => draws.shift() ?? 0)
  const fleet = new VehicleFleet(net)
  fleet.reset([trip()], controls, idm)
  const trace: { t: number; x: number }[] = []
  for (let t = dt; t <= seconds + 1e-9; t += dt) {
    fleet.advance(dt, idm)
    trace.push({ t, x: haversineM(ORIGIN, fleet.positions().features[0].geometry.coordinates as LngLat) })
  }
  return trace
}

describe('stop line at a junction', () => {
  it.each([
    ['with the IDM', IDM_ON],
    ['without the IDM', IDM_OFF],
  ])('waits for a red light before the street it crosses, not in the middle of the junction, %s', (_, idm) => {
    const { net, controls } = network(true, redLight())
    const trace = drive(net, controls, 300, 55, 0.1, idm)
    for (const { x } of trace) expect(x).toBeLessThanOrEqual(CROSSROADS_LINE + 0.5)
    expect(trace[trace.length - 1].x).toBeGreaterThan(CROSSROADS_LINE - 0.5)
  })

  it.each([
    ['with the IDM', IDM_ON],
    ['without the IDM', IDM_OFF],
  ])('keeps the line 1 m before a node where the street just goes on, %s', (_, idm) => {
    const { net, controls } = network(false, redLight())
    const trace = drive(net, controls, 300, 55, 0.1, idm)
    for (const { x } of trace) expect(x).toBeLessThanOrEqual(599.05)
    expect(trace[trace.length - 1].x).toBeGreaterThan(598.5)
  })

  it('holds the full stop of a stop sign at the line, then crosses the junction', () => {
    const { net, controls } = network(true, stopSign())
    const trace = drive(net, controls, 450, 40, 0.05, IDM_ON)
    const still = trace.filter(({ x }) => x > CROSSROADS_LINE - 3 && x <= CROSSROADS_LINE + 0.5)
    expect(still.length * 0.05).toBeGreaterThanOrEqual(2)
    expect(trace[trace.length - 1].x).toBeGreaterThan(620)
  })

  it.each([
    ['with the IDM', IDM_ON],
    ['without the IDM', IDM_OFF],
  ])('lets a car already past the line clear the junction when the light is red, %s', (_, idm) => {
    const { net, controls } = network(true, redLight())
    const trace = drive(net, controls, CROSSROADS_LINE + 1, 5, 0.1, idm)
    expect(trace[trace.length - 1].x).toBeGreaterThan(610)
  })
})

describe('trip that starts again', () => {
  it.each([
    ['with the IDM', IDM_ON],
    ['without the IDM', IDM_OFF],
  ])('puts the car back on a lane of its first street, %s', (_, idm) => {
    const { net, controls } = network(false, {})
    Object.assign(net.segments[1], { lanesForward: 3 })
    controls.lanes[2] = 3
    // Near the end of the last street, on the third lane.
    const draws = [0.5, 590 / 600, 0.9]
    vi.spyOn(Math, 'random').mockImplementation(() => draws.shift() ?? 0)
    const fleet = new VehicleFleet(net)
    fleet.reset([trip()], controls, idm)
    const position = () => fleet.positions().features[0].geometry.coordinates as LngLat
    for (let t = 0; t < 100 && position()[0] > at(300, 0)[0]; t++) fleet.advance(0.1, idm)
    const [lng, lat] = position()
    expect(lng).toBeLessThan(at(300, 0)[0])
    expect(haversineM([lng, lat], [lng, ORIGIN[1]])).toBeLessThanOrEqual(LANE_M)
  })
})

describe('car behind one that changes street', () => {
  it.each([
    ['with the IDM', IDM_ON],
    ['without the IDM', IDM_OFF],
  ])('keeps going, %s', (_, idm) => {
    const { net, controls } = network(false, {})
    const draws = [0, 595 / 600, 0, 0, 500 / 600, 0]
    vi.spyOn(Math, 'random').mockImplementation(() => draws.shift() ?? 0)
    const fleet = new VehicleFleet(net)
    fleet.reset([trip(), trip()], controls, idm)
    for (let t = 0; t < 30; t++) {
      fleet.advance(0.1, idm)
      expect(fleet.positions().features[1].properties!.stopped).toBe(false)
    }
  })
})
