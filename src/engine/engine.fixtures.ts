import { expect } from 'vitest'
import { DEFAULT_DEMAND } from './demand'
import { buildNetwork, type OverpassResponse } from './osm'
import { simulate, type SimulationInput } from './simulate'
import type { Edit } from './types'

export const SIZE = 7
export const STEP = 0.0015
export const LAT0 = 45.5
export const LON0 = -73.6

/**
 * A 7 x 7 street grid whose streets run one block past the sector edge. Row 3 is a primary
 * arterial with a bus line and a signal at its centre; homes fill the north, shops the south.
 */
export function gridResponse(): OverpassResponse {
  const elements: OverpassResponse['elements'] = []
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const point = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const way = (wid: number, cells: [number, number][], tags: Record<string, string>) =>
    elements.push({ type: 'way', id: wid, nodes: cells.map(([r, c]) => id(r, c)), geometry: cells.map(([r, c]) => point(r, c)), tags })
  for (let r = 0; r < SIZE; r++) {
    const cells = Array.from({ length: SIZE + 2 }, (_, k) => [r, k - 1] as [number, number])
    way(1000 + r, cells, { highway: r === 3 ? 'primary' : 'residential', name: `Rangée ${r}` })
  }
  for (let c = 0; c < SIZE; c++) {
    const cells = Array.from({ length: SIZE + 2 }, (_, k) => [k - 1, c] as [number, number])
    way(2000 + c, cells, { highway: 'residential', name: `Colonne ${c}` })
  }
  let bid = 5000
  const building = (r: number, c: number, tag: string, levels: string) => {
    const a = point(r + 0.2, c + 0.2)
    const b = point(r + 0.8, c + 0.8)
    const ring = [
      { lat: a.lat, lon: a.lon },
      { lat: a.lat, lon: b.lon },
      { lat: b.lat, lon: b.lon },
      { lat: b.lat, lon: a.lon },
      { lat: a.lat, lon: a.lon },
    ]
    elements.push({ type: 'way', id: bid++, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building: tag, 'building:levels': levels } })
  }
  for (let r = 4; r < SIZE - 1; r++) for (let c = 0; c < SIZE - 1; c++) building(r, c, 'apartments', '3')
  for (let c = 0; c < SIZE - 1; c++) building(1, c, 'retail', '1')
  elements.push({ type: 'node', id: 9, ...point(3, 3), tags: { highway: 'traffic_signals' } })
  elements.push({ type: 'relation', id: 77, members: [{ type: 'way', ref: 1003, role: '' }], tags: { route: 'bus', ref: '24' } })
  return { elements }
}

export const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + (SIZE - 0.5) * STEP, LAT0 + (SIZE - 0.5) * STEP]
export const network = buildNetwork(gridResponse(), bbox)
export const params = { ...DEFAULT_DEMAND, zoneSizeM: 300 }
export const input = (edits: Edit[] = [], extra: Partial<SimulationInput> = {}): SimulationInput => ({
  scenarioKey: 'test',
  network,
  edits,
  params,
  sites: [],
  factors: null,
  calibrate: false,
  ...extra,
})
export const base = simulate(input())
export const daily = (series: Float32Array[], segIds: number[]) =>
  series.reduce((sum, v) => sum + segIds.reduce((s, id) => s + v[id * 2] + v[id * 2 + 1], 0), 0)

const snapshot = () => structuredClone({ network, params, base })
const initial = snapshot()

/** Les fichiers `engine*.test.ts` partagent ces données entre leurs tests : aucun ne doit les modifier. */
export function expectSharedUnchanged(): void {
  expect(snapshot()).toEqual(initial)
}
