import { describe, expect, it } from 'vitest'
import { CAR_OCCUPANCY, DEFAULT_DEMAND } from './demand'
import { applyEdits, buildGraph, pathTo, Router } from './graph'
import { buildNetwork, type OverpassResponse } from './osm'
import type { HourStats, ValueOfTimeParams } from './types'
import { carRouteCosts, lostTimeCost, treeSeconds, vehicleValuePerHour, VOT_SOURCE } from './valueOfTime'

const LAT0 = 45.5
const LON0 = -73.6
const STEP = 0.0015
const bbox: [number, number, number, number] = [LON0 - STEP, LAT0 - 2 * STEP, LON0 + 14 * STEP, LAT0 + 5 * STEP]

/**
 * From node 1 to node 2, 12 blocks apart: a direct street at 30 km/h (about 1.4 km, 168 s) and a detour over
 * 3 blocks north at 90 km/h (about 2.4 km, 96 s). The detour wins on time, the direct street on distance.
 */
function response(): OverpassResponse {
  const at = (lat: number, c: number) => ({ lat: LAT0 + lat * STEP, lon: LON0 + c * STEP })
  const way = (id: number, nodes: number[], geometry: { lat: number; lon: number }[], maxspeed: string) => ({
    type: 'way' as const,
    id,
    nodes,
    geometry,
    tags: { highway: 'primary', name: `Rue ${id}`, maxspeed },
  })
  return {
    elements: [
      way(1, [1, 2], [at(0, 0), at(0, 12)], '30'),
      way(2, [1, 3], [at(0, 0), at(3, 0)], '90'),
      way(3, [3, 4], [at(3, 0), at(3, 12)], '90'),
      way(4, [4, 2], [at(3, 12), at(0, 12)], '90'),
    ],
  }
}

const net = buildNetwork(response(), bbox)
const g = buildGraph(applyEdits(net, []), 'car', undefined, DEFAULT_DEMAND)
const nodeAt = (blocksEast: number) => net.nodes.findIndex((n) => Math.abs(n.lon - (LON0 + blocksEast * STEP)) < 1e-9 && Math.abs(n.lat - LAT0) < 1e-9)
const origin = nodeAt(0)
const destination = nodeAt(12)
const direct = net.segments.find((s) => s.name === 'Rue 1')!.id

const values = (driverPerHour: number, carCostPerKm: number): ValueOfTimeParams => ({ driverPerHour, passengerPerHour: driverPerHour, carCostPerKm })
const takesDirect = (v: ValueOfTimeParams) => {
  const tree = new Router(g).run(origin, carRouteCosts(g, g.freeTime, v))
  return pathTo(tree, g, destination)!.every((l) => g.slot[l] >> 1 === direct)
}

describe('value of time', () => {
  it('takes its default from the MTMD guide, 2019 dollars', () => {
    expect(VOT_SOURCE.dollarsOf).toBe(2019)
    const { driverPerHour, passengerPerHour, carCostPerKm } = DEFAULT_DEMAND.valueOfTime
    expect(driverPerHour).toBeCloseTo(0.05 * 30.27 + 0.95 * 15.95, 2)
    expect(passengerPerHour).toBe(15.95)
    expect(carCostPerKm).toBe(0)
    expect(vehicleValuePerHour(DEFAULT_DEMAND.valueOfTime)).toBeCloseTo(driverPerHour + (CAR_OCCUPANCY - 1) * passengerPerHour, 10)
  })

  it('has a fast detour and a short street to choose from', () => {
    const times = (slot: number) => g.freeTime[g.slot.findIndex((s) => s >> 1 === slot)]
    expect(times(direct)).toBeGreaterThan(150)
    const detourTime = net.segments.filter((s) => s.id !== direct).reduce((sum, s) => sum + times(s.id), 0)
    expect(detourTime).toBeLessThan(110)
  })

  it('leaves times untouched, same array, when a kilometre costs nothing', () => {
    expect(carRouteCosts(g, g.freeTime, values(16, 0))).toBe(g.freeTime)
    expect(takesDirect(values(16, 0))).toBe(false)
  })

  it('ignores the cost per kilometre when a vehicle-hour is worth nothing, instead of costing every link Infinity', () => {
    const free = values(0, 0.5)
    expect(carRouteCosts(g, g.freeTime, free)).toBe(g.freeTime)
    const tree = new Router(g).run(origin, carRouteCosts(g, g.freeTime, free))
    expect(pathTo(tree, g, destination)).not.toBeNull()
  })

  it('takes the detour when time is worth more, the short street when it is worth less', () => {
    expect(takesDirect(values(200, 0.5))).toBe(false)
    expect(takesDirect(values(5, 0.5))).toBe(true)
  })

  it('adds the cost of each kilometre as seconds at the value of a vehicle-hour', () => {
    const v: ValueOfTimeParams = { driverPerHour: 20, passengerPerHour: 10, carCostPerKm: 0.6 }
    const costs = carRouteCosts(g, g.freeTime, v)
    const l = 0
    const perHour = 20 + (CAR_OCCUPANCY - 1) * 10
    expect(costs[l]).toBeCloseTo(g.freeTime[l] + ((0.6 * g.lengthM[l]) / 1000 / perHour) * 3600, 4)
  })

  it('rebuilds real seconds from a tree routed on generalized costs', () => {
    const v = values(5, 0.5)
    const costs = carRouteCosts(g, g.freeTime, v)
    const tree = new Router(g).run(origin, costs)
    const seconds = treeSeconds(tree, g, g.freeTime, new Float64Array(g.nNodes))
    const path = pathTo(tree, g, destination)!
    expect(seconds[destination]).toBeCloseTo(path.reduce((sum, l) => sum + g.freeTime[l], 0), 4)
    expect(seconds[destination]).toBeLessThan(tree.cost[destination])
    expect(seconds[origin]).toBe(0)
  })

  it('adds the movement delays to the real seconds', () => {
    const tree = new Router(g).run(origin, g.freeTime)
    const extra = new Float64Array(g.moveKind.length).fill(7)
    const moved = new Router(g).run(origin, g.freeTime, extra)
    const plain = treeSeconds(tree, g, g.freeTime, new Float64Array(g.nNodes))
    const withExtra = treeSeconds(moved, g, g.freeTime, new Float64Array(g.nNodes), extra)
    expect(withExtra[destination]).toBeCloseTo(moved.cost[destination], 4)
    expect(withExtra[destination]).toBeGreaterThanOrEqual(plain[destination])
  })
})

describe('lostTimeCost', () => {
  const hour = (carDelayHours: number) => ({ carDelayHours }) as HourStats
  it('prices the vehicle-hours of delay by hour and for the day', () => {
    const v: ValueOfTimeParams = { driverPerHour: 20, passengerPerHour: 10, carCostPerKm: 0.6 }
    const perHour = 20 + (CAR_OCCUPANCY - 1) * 10
    const cost = lostTimeCost([hour(0), hour(2), hour(0.5)], v)
    expect(cost.byHour).toHaveLength(3)
    expect(cost.byHour[0]).toBe(0)
    expect(cost.byHour[1]).toBeCloseTo(2 * perHour, 10)
    expect(cost.day).toBeCloseTo(2.5 * perHour, 10)
  })

  it('is zero without delay', () => {
    expect(lostTimeCost([], DEFAULT_DEMAND.valueOfTime)).toEqual({ byHour: [], day: 0 })
  })
})
