import { haversineM, LANE_M, offsetPolyline } from '../engine/geo'
import { signalGroupLeaders, type ScenarioNetwork } from '../engine/graph'
import { holdsAtStop, type SampledTrip, type SlotControls } from '../engine/simulate'
import type { LngLat } from '../engine/types'
import { DEFAULT_IDM, idmAccel, type IdmParams } from './idm'
import { laneCenterM, slotCoords } from './roadLayer'

/** Car body colours, picked per vehicle. */
export const CAR_TINTS = 6
/** Distance kept to the vehicle ahead, front to front, in metres. */
const SPACING_M = { car: 9, truck: 18, bus: 16, bike: 3 } as const
/** A full stop at a stop sign, as the Code de la sécurité routière requires, in seconds. */
const STOP_HOLD_S = 2
/** Longest sub-step of the IDM, in seconds. */
const MAX_SUBSTEP_S = 0.25
/** Sub-steps per call at most: at high speed the animation falls behind instead of blocking the frame. */
const MAX_SUBSTEPS = 16
/** Hardest braking an animated vehicle applies, in m/s². */
const MAX_BRAKE = 9
/** A vehicle waiting at a stop sign counts the hold once it is this close to the line (metres) and nearly still (m/s). */
const STOP_ZONE_M = 3
const STOP_SPEED = 0.3
/** Below this speed (m/s) a vehicle is drawn as stopped. */
const STOPPED_SPEED = 0.5
/** Room between the stop line and the edge of the street crossed, in metres. */
const STOP_MARGIN_M = 1.5
/** A street that leaves the junction within this angle (degrees) of the straight line on is the same street, not one that crosses. */
const STRAIGHT_ON_DEG = 30

interface Vehicle {
  trip: SampledTrip
  step: number
  /** Metres from the start of the current slot. */
  pos: number
  lane: number
  tint: number
  /** Seconds already held at the stop line of the current slot. */
  held: number
  stopped: boolean
  /** Speed in m/s, used by the IDM only. */
  v: number
}

interface Shape {
  coords: LngLat[]
  cumulative: Float64Array
  length: number
  /** Node at the end of the slot, for signal timing. */
  end: number
  /** Metres from the start where vehicles wait: before the streets crossed at the end node, not in the middle of the junction. */
  stopAt: number
}

function bearingDeg(a: LngLat, b: LngLat): number {
  const dx = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180)
  return (Math.atan2(dx, b[1] - a[1]) * 180) / Math.PI
}

/**
 * Animation of sampled trips with simple car following: vehicles keep their distance in each lane,
 * stop at red lights and stop signs, and queue behind each other. Speeds come from the simulation.
 */
export class VehicleFleet {
  private vehicles: Vehicle[] = []
  private readonly shapes = new Map<string, Shape>()
  private readonly net: ScenarioNetwork
  private controls: SlotControls | null = null
  /** Simulated seconds since the start of the hour shown. */
  clock = 0
  /** Whether the last `advance` ran the IDM, to start the vehicles at their desired speed when it is switched on. */
  private idmActive = false
  /** Segments that meet at each node, built on first use. */
  private incident: Map<number, number[]> | null = null
  /** Node whose timing each signal of a junction on several nodes follows. */
  private readonly leaders: Map<number, number>

  constructor(net: ScenarioNetwork) {
    this.net = net
    this.leaders = signalGroupLeaders(net)
  }

  /** Bearing of a segment leaving `node`, along its first metres. */
  private outward(id: number, node: number): number {
    const c = this.net.segments[id].coords
    return this.net.segments[id].from === node ? bearingDeg(c[0], c[1]) : bearingDeg(c[c.length - 1], c[c.length - 2])
  }

  /**
   * Metres between the stop line of `slot` and its end node: half the width of the widest street
   * that crosses it there, plus a margin. A node where a street just goes on keeps the line at 1 m.
   */
  private setback(slot: number): number {
    if (!this.incident) {
      this.incident = new Map()
      this.net.segments.forEach((sg, id) => {
        for (const node of new Set([sg.from, sg.to])) this.incident!.set(node, [...(this.incident!.get(node) ?? []), id])
      })
    }
    const own = slot >> 1
    const sg = this.net.segments[own]
    const node = slot & 1 ? sg.from : sg.to
    const others = (this.incident.get(node) ?? []).filter((id) => id !== own)
    if (others.length < 2) return 1
    const straightOn = this.outward(own, node) + 180
    let half = 0
    for (const id of others) {
      const turn = Math.abs((((this.outward(id, node) - straightOn) % 360) + 540) % 360 - 180)
      const o = this.net.segments[id]
      if (turn > STRAIGHT_ON_DEG) half = Math.max(half, ((o.lanesForward + o.lanesBackward) * LANE_M) / 2)
    }
    return half > 0 ? half + STOP_MARGIN_M : 1
  }

  /** The centre of one lane of a slot; bikes ride along the right edge. */
  private shape(slot: number, lane = 0, bike = false): Shape {
    const key = `${slot}:${bike ? 'b' : lane}`
    let s = this.shapes.get(key)
    if (!s) {
      const sg = this.net.segments[slot >> 1]
      const coords = offsetPolyline(slotCoords(sg, slot), laneCenterM(sg, slot, lane, bike))
      const cumulative = new Float64Array(coords.length)
      for (let k = 1; k < coords.length; k++) cumulative[k] = cumulative[k - 1] + haversineM(coords[k - 1], coords[k])
      const length = Math.max(1, cumulative[coords.length - 1])
      s = { coords, cumulative, length, end: slot & 1 ? sg.from : sg.to, stopAt: length - Math.min(this.setback(slot), length / 2) }
      this.shapes.set(key, s)
    }
    return s
  }

  reset(trips: SampledTrip[], controls: SlotControls, idm: IdmParams = DEFAULT_IDM) {
    this.controls = controls
    this.clock = 0
    this.idmActive = idm.enabled
    this.vehicles = trips.map((trip, i) => {
      const step = Math.floor(Math.random() * trip.slots.length)
      const lanes = trip.mode === 'bike' ? 1 : controls.lanes[trip.slots[step]] || 1
      return { trip, step, pos: Math.random() * this.shape(trip.slots[step]).length, lane: Math.floor(Math.random() * lanes), tint: i % CAR_TINTS, held: 0, stopped: false, v: 0 }
    })
    if (idm.enabled) this.spaceOut()
  }

  /** Desired speed of a vehicle on its current slot, in m/s. */
  private desiredSpeed(v: Vehicle): number {
    return this.shape(v.trip.slots[v.step], v.lane, v.trip.mode === 'bike').length / v.trip.seconds[v.step]
  }

  /** Spaces the vehicles of each lane at least `SPACING_M` apart and starts them at their desired speed. */
  private spaceOut() {
    const placed = new Map<string, { pos: number; mode: Vehicle['trip']['mode'] }[]>()
    const fits = (key: string, pos: number, mode: Vehicle['trip']['mode']) =>
      (placed.get(key) ?? []).every((o) => (o.pos > pos ? o.pos - pos >= SPACING_M[mode] : pos - o.pos >= SPACING_M[o.mode]))
    const place = (v: Vehicle, step: number, lane: number, pos: number) => {
      v.step = step
      v.lane = lane
      v.pos = pos
      const key = this.laneKey(v)
      const list = placed.get(key)
      const entry = { pos, mode: v.trip.mode }
      if (list) list.push(entry)
      else placed.set(key, [entry])
    }
    for (const v of this.vehicles) {
      const { slots } = v.trip
      const bike = v.trip.mode === 'bike'
      let done = false
      // The drawn spot first, then other random spots, then a sweep of the whole trip.
      for (let attempt = 0; attempt < 8 && !done; attempt++) {
        const step = attempt === 0 ? v.step : Math.floor(Math.random() * slots.length)
        const lanes = bike ? 1 : this.controls!.lanes[slots[step]] || 1
        const lane = attempt === 0 ? v.lane : Math.floor(Math.random() * lanes)
        const pos = attempt === 0 ? v.pos : Math.random() * this.shape(slots[step]).length
        const key = `${slots[step]}:${bike ? 'b' : lane}`
        if (fits(key, pos, v.trip.mode)) {
          place(v, step, lane, pos)
          done = true
        }
      }
      for (let step = 0; step < slots.length && !done; step++) {
        const length = this.shape(slots[step]).length
        const lanes = bike ? 1 : this.controls!.lanes[slots[step]] || 1
        for (let lane = 0; lane < lanes && !done; lane++) {
          const key = `${slots[step]}:${bike ? 'b' : lane}`
          for (let pos = 0; pos < length && !done; pos += SPACING_M[v.trip.mode]) {
            if (fits(key, pos, v.trip.mode)) {
              place(v, step, lane, pos)
              done = true
            }
          }
        }
      }
      if (!done) place(v, v.step, v.lane, v.pos)
      v.v = this.desiredSpeed(v)
    }
  }

  /** Green for this slot right now. Each intersection gets its own offset so the lights are not all in step; the nodes of one junction share it. */
  green(slot: number, end: number): boolean {
    const c = this.controls
    if (!c) return false
    const cycle = c.cycle[slot]
    if (cycle <= 0) return true
    const offset = ((this.leaders.get(end) ?? end) * 37.7) % cycle
    const phase = ((this.clock + offset) % cycle) / cycle
    return (phase - c.greenStart[slot] + 1) % 1 < c.green[slot]
  }

  private laneKey(v: Vehicle): string {
    return `${v.trip.slots[v.step]}:${v.trip.mode === 'bike' ? 'b' : v.lane}`
  }

  private advanceConstant(simSeconds: number) {
    if (!this.controls || simSeconds <= 0) return
    this.clock += simSeconds
    const groups = new Map<string, Vehicle[]>()
    for (const v of this.vehicles) {
      const key = this.laneKey(v)
      const list = groups.get(key)
      if (list) list.push(v)
      else groups.set(key, [v])
    }
    // Where the last vehicle of each lane is, so a car does not enter a street whose entry is full.
    const tail = new Map<string, number>()
    for (const [key, list] of groups) tail.set(key, Math.min(...list.map((v) => v.pos)))

    for (const list of groups.values()) {
      list.sort((a, b) => b.pos - a.pos)
      let leader = Infinity
      for (const v of list) {
        const slot = v.trip.slots[v.step]
        const shape = this.shape(slot, v.lane, v.trip.mode === 'bike')
        const spacing = SPACING_M[v.trip.mode]
        const speed = shape.length / v.trip.seconds[v.step]
        let limit = leader - spacing
        const last = v.step === v.trip.slots.length - 1
        const nextSlot = last ? -1 : v.trip.slots[v.step + 1]
        const nextKey = last ? '' : `${nextSlot}:${v.trip.mode === 'bike' ? 'b' : v.lane % (this.controls.lanes[nextSlot] || 1)}`
        const entryFull = !last && (tail.get(nextKey) ?? Infinity) < spacing
        const atStop = holdsAtStop(this.controls.stop[slot]) && v.trip.mode !== 'bike' ? v.held < STOP_HOLD_S : false
        // Past the stop line, a vehicle is in the junction already: it clears it even if the light turns red.
        const mayLeave = !entryFull && (v.pos > shape.stopAt || (!atStop && this.green(slot, shape.end)))
        if (!mayLeave) limit = Math.min(limit, shape.stopAt)
        let pos = Math.min(v.pos + speed * simSeconds, limit)
        if (pos < v.pos) pos = v.pos
        if (atStop && pos >= shape.stopAt - 0.5) v.held += simSeconds
        v.stopped = pos - v.pos < speed * simSeconds * 0.2
        if (pos >= shape.length) {
          const overflow = pos - shape.length
          v.held = 0
          if (last) {
            // Arrived: this vehicle parks and another sets off on the same trip.
            v.step = 0
            v.pos = 0
          } else {
            v.step += 1
            v.lane = v.lane % (this.controls.lanes[nextSlot] || 1)
            v.pos = Math.min(overflow, this.shape(nextSlot, v.lane, v.trip.mode === 'bike').length)
          }
        } else v.pos = pos
        leader = v.pos
      }
    }
  }

  /** Advances the animation by `simSeconds` of simulated time; with the IDM on, vehicles speed up and brake instead of keeping a constant speed. */
  advance(simSeconds: number, idm: IdmParams = DEFAULT_IDM) {
    if (!idm.enabled) {
      this.idmActive = false
      this.advanceConstant(simSeconds)
      return
    }
    if (!this.controls || simSeconds <= 0) return
    if (!this.idmActive) {
      this.idmActive = true
      for (const v of this.vehicles) v.v = this.desiredSpeed(v)
    }
    const steps = Math.min(MAX_SUBSTEPS, Math.ceil(simSeconds / MAX_SUBSTEP_S))
    const h = Math.min(simSeconds / Math.ceil(simSeconds / MAX_SUBSTEP_S), MAX_SUBSTEP_S)
    for (let k = 0; k < steps; k++) this.stepIdm(h, idm)
  }

  private stepIdm(h: number, p: IdmParams) {
    const controls = this.controls!
    this.clock += h
    const groups = new Map<string, Vehicle[]>()
    for (const v of this.vehicles) {
      const key = this.laneKey(v)
      const list = groups.get(key)
      if (list) list.push(v)
      else groups.set(key, [v])
    }
    // Where the last vehicle of each lane is, so a vehicle does not enter a street whose entry is full.
    const tail = new Map<string, number>()
    for (const [key, list] of groups) tail.set(key, Math.min(...list.map((v) => v.pos)))

    for (const list of groups.values()) {
      list.sort((a, b) => b.pos - a.pos)
      let leaderPos = Infinity
      let leaderSpeed = 0
      for (const v of list) {
        const slot = v.trip.slots[v.step]
        const bike = v.trip.mode === 'bike'
        const shape = this.shape(slot, v.lane, bike)
        const spacing = SPACING_M[v.trip.mode]
        const last = v.step === v.trip.slots.length - 1
        const nextSlot = last ? -1 : v.trip.slots[v.step + 1]
        const nextKey = last ? '' : `${nextSlot}:${bike ? 'b' : v.lane % (controls.lanes[nextSlot] || 1)}`
        const entryFull = !last && (tail.get(nextKey) ?? Infinity) < spacing
        const atStop = holdsAtStop(controls.stop[slot]) && !bike ? v.held < STOP_HOLD_S : false
        // Past the stop line, a vehicle is in the junction already: it clears it even if the light turns red.
        const mayLeave = !entryFull && (v.pos > shape.stopAt || (!atStop && this.green(slot, shape.end)))
        // A red light, a stop sign or a full entry is a stopped leader at the line.
        let ahead = leaderPos
        let aheadSpeed = leaderSpeed
        const line = shape.stopAt + spacing
        if (!mayLeave && line < ahead) {
          ahead = line
          aheadSpeed = 0
        }
        // Gap bumper to bumper: `spacing` is front to front at a standstill, which leaves the minimum gap of the model.
        const gap = ahead - v.pos - (spacing - p.minGapM)
        const accel = Math.max(-MAX_BRAKE, idmAccel(v.v, gap, aheadSpeed, shape.length / v.trip.seconds[v.step], p))
        let speed = v.v + accel * h
        let dx = v.v * h + 0.5 * accel * h * h
        if (speed < 0) {
          dx = accel < 0 ? (v.v * v.v) / (2 * -accel) : 0
          speed = 0
        }
        const limit = ahead - spacing
        let pos = v.pos + dx
        if (pos > limit) {
          pos = Math.max(limit, v.pos)
          speed = Math.min(speed, aheadSpeed)
        }
        if (atStop && pos >= shape.stopAt - STOP_ZONE_M && speed < STOP_SPEED) v.held += h
        v.v = speed
        v.stopped = speed < STOPPED_SPEED
        const moved = pos >= shape.length
        if (moved) {
          const overflow = pos - shape.length
          v.held = 0
          if (last) {
            // Arrived: this vehicle parks and another sets off on the same trip.
            v.step = 0
            v.pos = 0
            v.v = 0
          } else {
            v.step += 1
            v.lane = v.lane % (controls.lanes[nextSlot] || 1)
            const behind = tail.get(nextKey) ?? Infinity
            v.pos = Math.min(overflow, this.shape(nextSlot, v.lane, bike).length, Math.max(0, behind - spacing))
            tail.set(nextKey, v.pos)
          }
        } else v.pos = pos
        // A leader that moved on to the next slot is still ahead, measured along this one.
        leaderPos = moved ? shape.length + v.pos : v.pos
        leaderSpeed = v.v
      }
    }
  }

  positions(): GeoJSON.FeatureCollection<GeoJSON.Point> {
    return {
      type: 'FeatureCollection',
      features: this.vehicles.map((v) => {
        const { coords, cumulative } = this.shape(v.trip.slots[v.step], v.lane, v.trip.mode === 'bike')
        let k = 1
        while (k < coords.length - 1 && cumulative[k] < v.pos) k++
        const span = cumulative[k] - cumulative[k - 1]
        const t = span > 0 ? Math.min(1, Math.max(0, (v.pos - cumulative[k - 1]) / span)) : 0
        const a = coords[k - 1]
        const b = coords[k]
        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] },
          properties: { mode: v.trip.mode, tint: v.tint, lane: Math.min(v.lane, 2), bearing: bearingDeg(a, b), stopped: v.stopped },
        }
      }),
    }
  }
}
