import { afterEach, describe, expect, it, vi } from 'vitest'
import { haversineM } from '../engine/geo'
import type { ScenarioNetwork } from '../engine/graph'
import type { SampledTrip, SlotControls } from '../engine/simulate'
import type { LngLat } from '../engine/types'
import { DEFAULT_IDM, IDM_SOURCE, idmAccel, type IdmParams } from './idm'
import { VehicleFleet } from './vehicles'

const IDM: IdmParams = { ...DEFAULT_IDM, enabled: true }
const ORIGIN: LngLat = [-71.2, 46.8]
const M_PER_DEG_LNG = haversineM(ORIGIN, [ORIGIN[0] + 1, ORIGIN[1]])
/** Front-to-front distance kept between cars at a standstill, as in vehicles.ts. */
const CAR_SPACING_M = 9

afterEach(() => vi.restoreAllMocks())

describe('idmAccel', () => {
  const v0 = 14

  it('accelerates a vehicle at rest on a free road at the maximum acceleration', () => {
    expect(idmAccel(0, Infinity, 0, v0, IDM)).toBeCloseTo(IDM.maxAccel)
  })

  it('does not accelerate at the desired speed on a free road', () => {
    expect(idmAccel(v0, Infinity, 0, v0, IDM)).toBeCloseTo(0)
    expect(idmAccel(1.2 * v0, Infinity, 0, v0, IDM)).toBeLessThan(0)
  })

  it('holds still at the minimum gap behind a stopped leader, and brakes when closer', () => {
    expect(idmAccel(0, IDM.minGapM, 0, v0, IDM)).toBeCloseTo(0)
    expect(idmAccel(0, IDM.minGapM / 2, 0, v0, IDM)).toBeLessThan(0)
  })

  it('brakes harder the faster it closes on a leader', () => {
    const same = idmAccel(10, 40, 10, v0, IDM)
    const closing = idmAccel(10, 40, 0, v0, IDM)
    expect(closing).toBeLessThan(same)
    expect(closing).toBeLessThan(0)
  })

  it('stays finite when the gap is zero or negative', () => {
    expect(Number.isFinite(idmAccel(5, 0, 0, v0, IDM))).toBe(true)
    expect(idmAccel(5, -3, 0, v0, IDM)).toBeLessThan(0)
  })

  it('has the defaults of the cited source', () => {
    expect(DEFAULT_IDM.enabled).toBe(false)
    expect([DEFAULT_IDM.timeHeadwayS, DEFAULT_IDM.maxAccel, DEFAULT_IDM.comfortDecel, DEFAULT_IDM.minGapM, DEFAULT_IDM.delta]).toEqual([1.6, 0.73, 1.67, 2, 4])
    expect(IDM_SOURCE).toContain('Treiber, Hennecke et Helbing (2000)')
  })
})

/** Two straight slots end to end, 600 m each, one lane, travelled at 10 m/s. */
function road(controls: Partial<SlotControls>) {
  const seg = (id: number, west: number, from: number, to: number) => ({
    id,
    from,
    to,
    coords: [
      [ORIGIN[0] + west / M_PER_DEG_LNG, ORIGIN[1]],
      [ORIGIN[0] + (west + 600) / M_PER_DEG_LNG, ORIGIN[1]],
    ] as LngLat[],
    roadClass: 'residential',
    lanesForward: 1,
    lanesBackward: 0,
  })
  const net = { segments: [seg(0, 0, 0, 1), seg(1, 600, 1, 2)], signals: [] } as unknown as ScenarioNetwork
  const full: SlotControls = {
    cycle: new Float32Array(4),
    greenStart: new Float32Array(4),
    green: new Float32Array(4).fill(1),
    stop: new Uint8Array(4),
    lanes: new Uint8Array(4).fill(1),
    ...controls,
  }
  return { net, controls: full }
}

const trip = (mode: SampledTrip['mode'] = 'car'): SampledTrip => ({ mode, slots: [0, 2], seconds: [60, 60] })

/** Metres east of the origin of each vehicle, read from the drawn positions. */
const xs = (fleet: VehicleFleet) => fleet.positions().features.map((f) => haversineM(ORIGIN, f.geometry.coordinates as LngLat))

/** Starts vehicles at the given distances from the start of the first slot (one random draw each for step, position and lane). */
function start(fleet: VehicleFleet, controls: SlotControls, at: number[], idm: IdmParams = IDM) {
  const draws = at.flatMap((x) => [0, x / 600, 0])
  vi.spyOn(Math, 'random').mockImplementation(() => draws.shift() ?? 0)
  fleet.reset(at.map(() => trip()), controls, idm)
}

/** Runs the fleet and records, at each call, the position of every vehicle. */
function run(fleet: VehicleFleet, seconds: number, dt: number, idm: IdmParams = IDM) {
  const trace: { t: number; x: number[] }[] = []
  for (let t = 0; t < seconds; t += dt) {
    fleet.advance(dt, idm)
    trace.push({ t: t + dt, x: xs(fleet) })
  }
  return trace
}

describe('IDM animation', () => {
  // Red until 60 s, green from 60 s to 120 s at the end of the first slot (node 1).
  const light = () => {
    const cycle = new Float32Array(4)
    const greenStart = new Float32Array(4)
    const green = new Float32Array(4).fill(1)
    cycle[0] = 120
    greenStart[0] = (60 + (1 * 37.7) % 120) / 120
    green[0] = 0.5
    return { cycle, greenStart, green }
  }

  it.each([0.1, 1, 5])('brakes to a stop behind a stopped leader without overlapping it, with a step of %s s', (dt) => {
    const { net, controls } = road(light())
    const fleet = new VehicleFleet(net)
    // The leader is 120 m from the red light, the follower 200 m behind it, both at 10 m/s.
    start(fleet, controls, [480, 280])
    const trace = run(fleet, 55, dt)
    for (const { x } of trace) expect(x[0] - x[1]).toBeGreaterThanOrEqual(CAR_SPACING_M - 0.05)
    const end = trace[trace.length - 1].x
    expect(end[0]).toBeGreaterThan(590)
    expect(end[0]).toBeLessThanOrEqual(599.05)
    expect(end[0] - end[1]).toBeLessThan(CAR_SPACING_M + 3)
  })

  it('starts from rest when the light turns green, speeds up to the desired speed and does not exceed it', () => {
    const { net, controls } = road(light())
    const fleet = new VehicleFleet(net)
    start(fleet, controls, [480, 280])
    run(fleet, 59, 0.1)
    const waiting = xs(fleet)
    const trace = run(fleet, 55, 0.1)
    const speed = (k: number) => (trace[k + 1].x[0] - trace[k].x[0]) / 0.1
    const at = (t: number) => Math.min(trace.length - 2, Math.round((t - 59) / 0.1))
    // Still waiting just after the light changes, then speeding up.
    expect(trace[at(60)].x[0] - waiting[0]).toBeLessThan(1)
    expect(speed(at(70))).toBeGreaterThan(speed(at(62)))
    expect(speed(at(105))).toBeGreaterThan(speed(at(70)))
    // Once through the light, the leader never goes above the desired 10 m/s.
    for (let k = at(61); k < trace.length - 1; k++) {
      if (trace[k + 1].x[0] > trace[k].x[0]) expect(speed(k)).toBeLessThanOrEqual(10.05)
    }
    for (const { x } of trace) expect(x[0] - x[1]).toBeGreaterThanOrEqual(CAR_SPACING_M - 0.05)
  })

  it('stops at a red light and never goes through it', () => {
    const { net, controls } = road(light())
    const fleet = new VehicleFleet(net)
    start(fleet, controls, [300])
    for (const { x } of run(fleet, 58, 0.25)) expect(x[0]).toBeLessThanOrEqual(599.05)
  })

  it('holds the stop of a stop sign for two seconds, then goes on', () => {
    const stop = new Uint8Array(4)
    stop[0] = 1
    const { net, controls } = road({ stop })
    const fleet = new VehicleFleet(net)
    start(fleet, controls, [450])
    const trace = run(fleet, 40, 0.05)
    const still = trace.filter(({ x }) => x[0] > 595 && x[0] < 600)
    expect(still.length * 0.05).toBeGreaterThanOrEqual(2)
    expect(trace[trace.length - 1].x[0]).toBeGreaterThan(610)
  })

  it.each([6, 0.5])('lets a queue of cars each hold the stop of a stop sign, with a minimum gap of %s m', (minGapM) => {
    const stop = new Uint8Array(4)
    stop[0] = 1
    const { net, controls } = road({ stop })
    const fleet = new VehicleFleet(net)
    const idm = { ...IDM, minGapM }
    start(fleet, controls, [560, 540, 520, 500], idm)
    const trace = run(fleet, 200, 0.1, idm)
    for (let k = 0; k < 4; k++) {
      // Each car stands still within a few metres of the line for at least two seconds, then goes through.
      const still = trace.filter(({ x }) => x[k] > 595 && x[k] < 600)
      expect(still.length * 0.1).toBeGreaterThanOrEqual(2)
      expect(trace[trace.length - 1].x[k]).toBeGreaterThan(600)
    }
  })

  it('keeps the desired speed on a free road, so a link takes about the engine time', () => {
    const { net, controls } = road({})
    const fleet = new VehicleFleet(net)
    start(fleet, controls, [100])
    // Time to travel the 500 m left of the first slot and 100 m into the second at 10 m/s: 60 s, within 10 %.
    const trace = run(fleet, 80, 0.1)
    const crossed = trace.find(({ x }) => x[0] >= 700)!
    expect(crossed.t).toBeGreaterThan(60 * 0.9)
    expect(crossed.t).toBeLessThan(60 * 1.1)
  })

  it('spaces vehicles of a lane at least one car spacing apart when it resets, and starts them at speed', () => {
    const { net, controls } = road({})
    const fleet = new VehicleFleet(net)
    vi.spyOn(Math, 'random').mockImplementation(() => 0.3)
    fleet.reset(Array.from({ length: 12 }, () => trip()), controls, IDM)
    const sorted = xs(fleet).sort((a, b) => a - b)
    for (let k = 1; k < sorted.length; k++) expect(sorted[k] - sorted[k - 1]).toBeGreaterThanOrEqual(CAR_SPACING_M - 0.05)
    const before = xs(fleet)
    fleet.advance(1, IDM)
    const moved = xs(fleet).map((x, k) => x - before[k])
    for (const d of moved) expect(d).toBeGreaterThan(5)
  })

  it('does not block the frame with a huge step: it processes a bounded part of it and falls behind', () => {
    const { net, controls } = road({})
    const fleet = new VehicleFleet(net)
    start(fleet, controls, [100])
    fleet.advance(1000, IDM)
    expect(fleet.clock).toBeGreaterThan(0)
    expect(fleet.clock).toBeLessThan(10)
  })

  it('keeps the constant-speed animation when the model is off', () => {
    const { net, controls } = road({})
    const fleet = new VehicleFleet(net)
    start(fleet, controls, [100], DEFAULT_IDM)
    fleet.advance(2, DEFAULT_IDM)
    expect(xs(fleet)[0]).toBeCloseTo(120, 0)
    fleet.advance(2)
    expect(xs(fleet)[0]).toBeCloseTo(140, 0)
  })
})
