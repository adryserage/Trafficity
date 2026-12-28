import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { activityAtHour, DEFAULT_DEMAND, hourShare, type Zone } from './demand'
import { overlaps, ringBox } from './geo'
import { clipOdMatrix, OD_MAX_ROWS, OD_MAX_TEXT_BYTES, OD_MAX_ZONES, odOverride, odTotals, parseOdFile, placeZones, readSavedOd, type OdMatrix, type OdRow } from './od'
import { buildGroupNetwork, buildNetwork, type OverpassResponse } from './osm'
import type { Bbox } from './overpassQueries'
import { inStudyArea } from './studyArea'
import { referenceZones, sampleTrips, simulate, tripWeights, type SimulationInput } from './simulate'
import type { Edit, LngLat } from './types'

const SIZE = 7
const STEP = 0.0015
const LAT0 = 45.5
const LON0 = -73.6

/** A 7 x 7 street grid running one block past the sector edge: homes in the north, shops in the south, a primary arterial in the middle. */
function gridResponse(): OverpassResponse {
  const elements: OverpassResponse['elements'] = []
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const point = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const way = (wid: number, cells: [number, number][], tags: Record<string, string>) =>
    elements.push({ type: 'way', id: wid, nodes: cells.map(([r, c]) => id(r, c)), geometry: cells.map(([r, c]) => point(r, c)), tags })
  for (let r = 0; r < SIZE; r++) way(1000 + r, Array.from({ length: SIZE + 2 }, (_, k) => [r, k - 1]), { highway: r === 3 ? 'primary' : 'residential' })
  for (let c = 0; c < SIZE; c++) way(2000 + c, Array.from({ length: SIZE + 2 }, (_, k) => [k - 1, c]), { highway: 'residential' })
  let bid = 5000
  const building = (r: number, c: number, tag: string) => {
    const a = point(r + 0.2, c + 0.2)
    const b = point(r + 0.8, c + 0.8)
    const ring = [a, { lat: a.lat, lon: b.lon }, b, { lat: b.lat, lon: a.lon }, a]
    elements.push({ type: 'way', id: bid++, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building: tag, 'building:levels': '3' } })
  }
  for (let r = 4; r < SIZE - 1; r++) for (let c = 0; c < SIZE - 1; c++) building(r, c, 'apartments')
  for (let c = 0; c < SIZE - 1; c++) building(1, c, 'retail')
  return { elements }
}

const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + (SIZE - 0.5) * STEP, LAT0 + (SIZE - 0.5) * STEP]
const network = buildNetwork(gridResponse(), bbox)
const params = { ...DEFAULT_DEMAND, zoneSizeM: 300 }
const input = (extra: Partial<SimulationInput> = {}): SimulationInput => ({
  scenarioKey: 'od',
  network,
  edits: [],
  params,
  sites: [],
  factors: null,
  calibrate: false,
  ...extra,
})

const box = (w: number, s: number, e: number, n: number): LngLat[] => [[w, s], [e, s], [e, n], [w, n], [w, s]]
const SPLIT = LAT0 + 2.5 * STEP
/** South holds the shops, north the homes; together they fill the sector. East lies outside the sector, west far outside. */
const ZONES = {
  S: box(bbox[0], bbox[1], bbox[2], SPLIT),
  N: box(bbox[0], SPLIT, bbox[2], bbox[3]),
  E: box(LON0 + 20 * STEP, LAT0 + 2 * STEP, LON0 + 25 * STEP, LAT0 + 4 * STEP),
  W: box(LON0 - 40 * STEP, LAT0, LON0 - 35 * STEP, LAT0 + 2 * STEP),
}
const row = (origin: string, destination: string, hour: number, mode: OdRow['mode'], trips: number, purpose = 'travail'): OdRow => ({ origin, destination, hour, purpose, mode, trips })
const ROWS: OdRow[] = [
  row('N', 'S', 8, 'carDriver', 100),
  row('N', 'S', 8, 'transit', 20),
  row('N', 'S', 8, 'walk', 30),
  row('S', 'N', 17, 'carDriver', 80, 'retour au domicile'),
  row('E', 'N', 8, 'carDriver', 50),
  row('E', 'N', 8, 'transit', 10),
  row('N', 'E', 17, 'carDriver', 40, 'retour au domicile'),
  row('E', 'W', 8, 'carDriver', 500),
]
const file = (zones: (keyof typeof ZONES)[] = ['S', 'N', 'E', 'W'], rows: OdRow[] = ROWS) => ({
  format: 'trafficity-od',
  version: 1,
  source: 'Jeu d’essai synthétique',
  year: 2023,
  zones: zones.map((id) => ({ id, ring: ZONES[id] })),
  rows,
})
const matrix = (zones?: (keyof typeof ZONES)[], rows?: OdRow[]): OdMatrix => clipOdMatrix(parseOdFile(JSON.stringify(file(zones, rows))), [bbox])

const inRing = (p: LngLat, ring: LngLat[]) => p[0] >= ring[0][0] && p[0] <= ring[1][0] && p[1] >= ring[0][1] && p[1] <= ring[2][1]
const ringCenterOf = (ring: LngLat[]): LngLat => [(ring[0][0] + ring[1][0]) / 2, (ring[0][1] + ring[2][1]) / 2]
const sum = (a: ArrayLike<number>) => Array.from(a).reduce((s, v) => s + v, 0)
const residents = (h: { residentTrips: { car: number; bike: number; transit: number } }) => h.residentTrips.car + h.residentTrips.bike + h.residentTrips.transit
/** Persons the matrix sends at this hour from cells inside `from` to cells inside `to`. */
function between(zones: Zone[], m: Float64Array, from: LngLat[], to: LngLat[]): number {
  const n = zones.length
  let total = 0
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (inRing(zones[i].center, from) && inRing(zones[j].center, to)) total += m[i * n + j]
  return total
}

describe('reading an Origin-Destination file', () => {
  it('reads zones and rows and drops the keys it does not know', () => {
    const raw = file(['N', 'S'], [row('N', 'S', 8, 'carDriver', 12.5)])
    const text = JSON.stringify({ ...raw, extra: 1, zones: raw.zones.map((z) => ({ ...z, name: 'x' })), rows: raw.rows.map((r) => ({ ...r, note: 'y' })) })
    const od = parseOdFile(text)
    expect(od).toEqual({ source: raw.source, year: 2023, importedAt: od.importedAt, zones: raw.zones, rows: raw.rows })
    expect(Number.isNaN(Date.parse(od.importedAt))).toBe(false)
  })

  it('refuses a file that is not a matrix, or an incoherent one, with a clear message', () => {
    const good = file()
    const zone = good.zones[0]
    const first = good.rows[0]
    const cases: [string, unknown][] = [
      ['pas une matrice', 'pas du json'],
      ['pas une matrice', { ...good, format: 'trafficity' }],
      ['plus récente', { ...good, version: 2 }],
      ['Source', { ...good, source: 'x'.repeat(201) }],
      ['Année', { ...good, year: '2023' }],
      ['aucune zone', { ...good, zones: [] }],
      ['aucune ligne', { ...good, rows: [] }],
      [`maximum est ${OD_MAX_ZONES}`, { ...good, zones: Array(OD_MAX_ZONES + 1).fill({}) }],
      [`maximum est ${OD_MAX_ROWS}`, { ...good, rows: Array(OD_MAX_ROWS + 1).fill({}) }],
      ['Zone 1 (S) : contour illisible', { ...good, zones: [{ ...zone, ring: zone.ring.slice(0, -1) }] }],
      ['Zone 1 (S) : contour illisible', { ...good, zones: [{ ...zone, ring: [zone.ring[0], zone.ring[1], zone.ring[0]] }] }],
      ['Zone 1 (S) : contour illisible', { ...good, zones: [{ ...zone, ring: zone.ring.map(([x, y], k) => (k === 1 ? [x, 95] : [x, y])) }] }],
      ['Zone 1 : identifiant', { ...good, zones: [{ ...zone, id: 7 }] }],
      ['Zone 2 : identifiant « S » en double', { ...good, zones: [zone, zone] }],
      ['Ligne 1 : heure', { ...good, rows: [{ ...first, hour: 24 }] }],
      ['Ligne 1 : heure', { ...good, rows: [{ ...first, hour: 7.5 }] }],
      ['Ligne 1 : nombre de déplacements', { ...good, rows: [{ ...first, trips: -1 }] }],
      ['Ligne 1 : nombre de déplacements', { ...good, rows: [{ ...first, trips: '12' }] }],
      ['Ligne 1 : mode inconnu', { ...good, rows: [{ ...first, mode: 'car' }] }],
      ['Ligne 1 : motif', { ...good, rows: [{ ...first, purpose: 'x'.repeat(201) }] }],
      ['Ligne 2 : la zone « Z »', { ...good, rows: [first, { ...first, destination: 'Z' }] }],
    ]
    for (const [message, bad] of cases) expect(() => parseOdFile(typeof bad === 'string' ? bad : JSON.stringify(bad)), message).toThrow(message)
    expect(() => parseOdFile(' '.repeat(OD_MAX_TEXT_BYTES + 1))).toThrow('20 Mo')
  })
})

describe('cutting a matrix to a sector', () => {
  it('keeps the zones that reach the sector, its rows, and the car drivers to and from the outside', () => {
    const od = matrix()
    expect(od.zones.map((z) => z.id)).toEqual(['S', 'N', 'E'])
    expect(od.rows).toEqual(ROWS.filter((r) => !(r.origin === 'E' && r.mode === 'transit') && r.destination !== 'W'))
    expect(odTotals(referenceZones(network, params), od, [bbox])).toEqual({ persons: 200, cars: 90, ignored: 40, purposes: ['travail', 'retour au domicile'], parts: [] })
  })

  it('refuses a matrix with no zone in the sector', () => {
    expect(() => matrix(['E', 'W'], [row('E', 'W', 8, 'carDriver', 5)])).toThrow('Aucune zone')
  })

  it('refuses a matrix too heavy for the project', () => {
    const rows = Array.from({ length: 30_000 }, (_, k) => row('N', 'S', k % 24, 'carDriver', 1, `motif ${k} ${'x'.repeat(180)}`))
    expect(() => matrix(['N', 'S'], rows)).toThrow('5 Mo au plus')
    expect(() => readSavedOd({ ...file(['N', 'S'], rows), importedAt: '2026-01-01' })).toThrow('5 Mo')
  })
})

describe('demand from an Origin-Destination matrix', () => {
  const base = simulate(input())

  it('replaces the gravity demand of the covered cells hour by hour', () => {
    const sim = simulate(input({ od: matrix() }))
    const od = sim.demand.od!
    expect(sum(od.person[8])).toBeCloseTo(120)
    expect(sum(od.person[17])).toBeCloseTo(80)
    expect(sum(od.person[3])).toBe(0)
    expect(residents(base.result.hours[3])).toBeGreaterThan(0)
    expect(residents(sim.result.hours[3])).toBe(0)
    expect(residents(sim.result.hours[8])).toBeCloseTo(120)
    expect(residents(sim.result.hours[17])).toBeCloseTo(80)
  })

  it('brings the outside car drivers through the open gateway nearest their zone', () => {
    const sim = simulate(input({ od: matrix() }))
    const { zones } = sim.demand
    const od = sim.demand.od!
    const n = zones.length
    const gateways = zones.flatMap((z, g) => (z.kind === 'gateway' ? [g] : []))
    const used = gateways.filter((g) => sum(od.external[8].subarray(g * n, g * n + n)) > 0)
    // Zone E lies east of the sector, level with row 3: its cars use the arterial's east end.
    expect(used).toHaveLength(1)
    const [east] = used
    expect(zones[east].center[0]).toBeGreaterThan(LON0 + 5.5 * STEP)
    expect(zones[east].center[1]).toBeCloseTo(LAT0 + 3 * STEP, 6)
    let leaving = 0
    for (let j = 0; j < n; j++) {
      leaving += od.external[17][j * n + east]
      if (od.external[8][east * n + j] > 0) expect(inRing(zones[j].center, ZONES.N)).toBe(true)
    }
    expect(sum(od.external[8])).toBeCloseTo(50)
    expect(leaving).toBeCloseTo(40)
    expect(sum(od.external[17])).toBeCloseTo(40)
    // Gateway pairs cross the sector: they stay to the model.
    expect(od.covered[gateways[0] * n + gateways[1]]).toBe(0)
    expect(od.covered[east * n + zones.findIndex((z) => z.kind === 'internal')]).toBe(1)
  })

  it('never sends cars into the sector from a gateway cars can only leave by', () => {
    const all = base.demand.zones
    const centre = ringCenterOf(ZONES.E)
    const gateways = all.flatMap((z, g) => (z.kind === 'gateway' ? [g] : []))
    const dist = (g: number) => Math.hypot(all[g].center[0] - centre[0], all[g].center[1] - centre[1])
    const east = gateways.reduce((best, g) => (dist(g) < dist(best) ? g : best))
    expect(all[east].throughDaily).toBeGreaterThan(0)
    // The gateway nearest zone E becomes a street that only leaves the sector.
    const zones = all.map((z, g) => (g === east ? { ...z, throughDaily: 0, exitDaily: 1000, open: true } : z))
    const n = zones.length
    const rows = [row('E', 'N', 8, 'carDriver', 100), row('N', 'E', 17, 'carDriver', 100, 'retour au domicile')]
    const od = odOverride(zones, matrix(['S', 'N', 'E'], rows), [bbox])
    // Entering cars start from another gateway, and all of them arrive.
    expect(sum(od.external[8].subarray(east * n, east * n + n))).toBe(0)
    expect(sum(od.external[8])).toBeCloseTo(100)
    // Leaving cars go to the gateway cars leave by, which the model weights by its leaving traffic.
    let toEast = 0
    for (let j = 0; j < n; j++) toEast += od.external[17][j * n + east]
    expect(toEast).toBeCloseTo(100)
    expect(sum(od.external[17])).toBeCloseTo(100)
    expect(odTotals(zones, matrix(['S', 'N', 'E'], rows), [bbox]).cars).toBeCloseTo(200)
  })

  it('leaves the pairs it does not cover to the gravity model', () => {
    const od = odOverride(base.demand.zones, matrix(['N'], [row('N', 'N', 8, 'carDriver', 60)]), [bbox])
    const { zones } = base.demand
    const n = zones.length
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const both = i !== j && zones[i].kind === 'internal' && zones[j].kind === 'internal' && inRing(zones[i].center, ZONES.N) && inRing(zones[j].center, ZONES.N)
        expect(od.covered[i * n + j]).toBe(both ? 1 : 0)
      }
    }
    // A zone in the sector that holds no cell (a park) brings nothing from outside and leaves the gateways to the model.
    const at: LngLat = [LON0 + 3 * STEP, LAT0 + 3 * STEP]
    const park = box(at[0] - STEP / 10, at[1] - STEP / 10, at[0] + STEP / 10, at[1] + STEP / 10)
    expect(zones.some((z) => z.kind === 'internal' && inRing(z.center, park))).toBe(false)
    const withPark = odOverride(
      zones,
      {
        source: 'x',
        year: 2023,
        importedAt: 'x',
        zones: [{ id: 'N', ring: ZONES.N }, { id: 'P', ring: park }],
        rows: [row('N', 'N', 8, 'carDriver', 60), row('P', 'N', 8, 'carDriver', 10)],
      },
      [bbox],
    )
    expect(withPark.covered).toEqual(od.covered)
    expect(withPark.external.every((m) => sum(m) === 0)).toBe(true)
    // One cell alone covers no pair: every result stays the same.
    const cell = base.demand.zones.find((z) => z.kind === 'internal')!.center
    const d = STEP / 50
    const lone: OdMatrix = { source: 'x', year: 2023, importedAt: 'x', zones: [{ id: 'C', ring: box(cell[0] - d, cell[1] - d, cell[0] + d, cell[1] + d) }], rows: [row('C', 'C', 8, 'carDriver', 9)] }
    const sim = simulate(input({ od: lone }))
    expect(sim.result.car).toEqual(base.result.car)
    expect(sim.result.hours).toEqual(base.result.hours)
  })

  it('keeps the trips on their survey zones when the cells change', () => {
    const od = matrix()
    const removed: Edit[] = network.buildings.filter((_, k) => k % 3 === 0).map((b) => ({ kind: 'removeBuilding', buildingId: b.id }))
    const runs = [
      simulate(input({ od, params: { ...params, zoneSizeM: 150 } })),
      simulate(input({ od, params: { ...params, zoneSizeM: 300 } })),
      simulate(input({ od, params: { ...params, zoneSizeM: 500 } })),
      simulate(input({ od, edits: removed })),
    ]
    for (const sim of runs) {
      const { zones } = sim.demand
      const person = sim.demand.od!.person
      expect(between(zones, person[8], ZONES.N, ZONES.S)).toBeCloseTo(120)
      expect(sum(person[8])).toBeCloseTo(120)
      expect(between(zones, person[17], ZONES.S, ZONES.N)).toBeCloseTo(80)
      expect(residents(sim.result.hours[8])).toBeCloseTo(120)
    }
  })

  it('keeps only the share of a survey zone that lies in the sector', () => {
    // G spans about 10 km around the sector, V lies 30 km east.
    const G = box(bbox[0] - 0.064, bbox[1] - 0.045, bbox[2] + 0.064, bbox[3] + 0.045)
    const V = box(LON0 + 0.38, LAT0, LON0 + 0.4, LAT0 + 0.01)
    const part = ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) / ((G[1][0] - G[0][0]) * (G[2][1] - G[0][1]))
    const rows = [row('G', 'G', 8, 'carDriver', 40_000), row('G', 'V', 8, 'carDriver', 15_000)]
    const od = clipOdMatrix({ source: 'x', year: 2023, importedAt: 'x', zones: [{ id: 'G', ring: G }, { id: 'V', ring: V }], rows }, [bbox])
    const sim = simulate(input({ od }))
    const over = sim.demand.od!
    expect(part).toBeGreaterThan(0.005)
    expect(part).toBeLessThan(0.02)
    // Both ends of a trip inside G land in the sector with the share of G's area there; trips within one cell take no street.
    const inSector = 40_000 * part ** 2
    const used = sum(over.person[8])
    expect(used).toBeLessThan(inSector)
    expect(used).toBeGreaterThan(0.9 * inSector)
    expect(residents(sim.result.hours[8])).toBeCloseTo(used)
    // Trips between the cells and the rest of G, or V, are cars through the gateways.
    const cars = 2 * 40_000 * part * (1 - part) + 15_000 * part
    expect(sum(over.external[8])).toBeCloseTo(cars)
    const totals = odTotals(sim.demand.zones, od, [bbox])
    expect(totals.persons).toBeCloseTo(used)
    expect(totals.cars).toBeCloseTo(cars)
    expect(totals.ignored).toBeCloseTo(inSector - used)
    expect(totals.parts).toHaveLength(1)
    expect(totals.parts[0].id).toBe('G')
    expect(totals.parts[0].part).toBeCloseTo(part, 10)
  })

  it('shows in the panel the trips the run uses', () => {
    // A fills the sector; the box of B overlaps its east edge without holding a cell.
    const A = box(bbox[0], bbox[1], bbox[2], bbox[3])
    const B = box(bbox[2] - STEP / 4, LAT0 + 2 * STEP, bbox[2] + 5 * STEP, LAT0 + 4 * STEP)
    const rows = [row('A', 'B', 8, 'transit', 500), row('A', 'B', 8, 'carDriver', 300), row('A', 'A', 8, 'carDriver', 100)]
    const od = clipOdMatrix({ source: 'x', year: 2023, importedAt: 'x', zones: [{ id: 'A', ring: A }, { id: 'B', ring: B }], rows }, [bbox])
    const sim = simulate(input({ od }))
    const { zones } = sim.demand
    expect(zones.some((z) => z.kind === 'internal' && inRing(z.center, B))).toBe(false)
    // The panel counts on the zones of the reference run.
    expect(referenceZones(network, params)).toEqual(zones)
    const over = sim.demand.od!
    // A→A loses only its trips within one cell, which take no street; the 500 transit trips to B are left out.
    const used = sum(over.person[8])
    expect(used).toBeGreaterThan(90)
    expect(used).toBeLessThan(100)
    expect(residents(sim.result.hours[8])).toBeCloseTo(used)
    expect(sum(over.external[8])).toBeCloseTo(300)
    const totals = odTotals(zones, od, [bbox])
    expect(totals.persons).toBeCloseTo(used)
    expect(totals.cars).toBeCloseTo(300)
    expect(totals.ignored).toBeCloseTo(500 + 100 - used)
    expect(totals.parts).toEqual([])
  })

  it('keeps the covered pairs in the assignment when every hourly weight is 0', () => {
    const od = matrix(['N', 'S'], [row('N', 'S', 8, 'carDriver', 100)])
    const sim = simulate(input({ od, params: { ...params, hourlyProfile: Array<number>(24).fill(0) } }))
    const used = sum(sim.demand.od!.person[8])
    expect(used).toBeGreaterThan(0)
    expect(residents(sim.result.hours[8])).toBeCloseTo(used)
  })
})

describe('animation trips from an Origin-Destination matrix', () => {
  const base = simulate(input())
  /** Weight of each pair, back from the cumulative sums. */
  const pairWeights = (sim: typeof base, hour: number) => {
    const cumulative = tripWeights(sim.demand, params, hour, sim.result.calibrationFactors)
    return Array.from(cumulative, (v, k) => v - (k > 0 ? cumulative[k - 1] : 0))
  }

  it('draws a covered pair from the matrix and never draws a covered pair the matrix leaves empty', () => {
    const only = matrix(['N', 'S'], [row('N', 'S', 8, 'carDriver', 100)])
    const sim = simulate(input({ od: only }))
    const od = sim.demand.od!
    const w = pairWeights(sim, 8)
    let covered = 0
    for (let k = 0; k < w.length; k++) {
      if (!od.covered[k]) continue
      covered++
      expect(w[k]).toBeCloseTo(od.person[8][k] / 2 + od.external[8][k])
    }
    expect(covered).toBeGreaterThan(0)
    // The matrix has persons only from N to S: every covered pair that does not start in N and end in S weighs nothing.
    const n = sim.demand.zones.length
    const nonZero = w.filter((v, k) => od.covered[k] && v > 0)
    expect(nonZero.length).toBeGreaterThan(0)
    for (let k = 0; k < w.length; k++) {
      if (!od.covered[k] || w[k] > 0) continue
      expect(inRing(sim.demand.zones[Math.floor(k / n)].center, ZONES.N) && inRing(sim.demand.zones[k % n].center, ZONES.S)).toBe(false)
    }
    for (let k = 0; k < w.length; k++) {
      if (od.covered[k] && w[k] > 0) {
        expect(inRing(sim.demand.zones[Math.floor(k / n)].center, ZONES.N)).toBe(true)
        expect(inRing(sim.demand.zones[k % n].center, ZONES.S)).toBe(true)
      }
    }
    // At 3 h the matrix is empty: no covered pair is drawn.
    expect(pairWeights(sim, 3).every((v, k) => !od.covered[k] || v === 0)).toBe(true)
  })

  it('ne garde que le transit quand le recalage retire les déplacements locaux, paires de la matrice comprises', () => {
    const sim = simulate(input({ od: matrix(), factors: { local: Array<number>(24).fill(0), through: Array<number>(24).fill(1) } }))
    const w = pairWeights(sim, 8)
    expect(sim.demand.od!.covered.some((v) => v > 0)).toBe(true)
    expect(w.some((v) => v > 0)).toBe(true)
    w.forEach((v, k) => expect(v > 0).toBe(sim.demand.through[k] > 0))
  })

  it('keeps the gravity weights of the pairs the matrix does not cover', () => {
    const sim = simulate(input({ od: matrix(['N'], [row('N', 'N', 8, 'carDriver', 60)]) }))
    const od = sim.demand.od!
    const gravity = pairWeights(simulate(input()), 8)
    const w = pairWeights(sim, 8)
    for (let k = 0; k < w.length; k++) if (!od.covered[k]) expect(w[k]).toBeCloseTo(gravity[k])
  })

  it('gives the covered pairs the share of the hour trips the assignment gives them', () => {
    const sim = simulate(input({ od: matrix(['N'], [row('N', 'N', 8, 'carDriver', 60)]) }))
    const { od, zones, external } = sim.demand
    const n = zones.length
    const w = pairWeights(sim, 8)
    // Between internal zones the outside cars are nil, so a gravity weight is half the persons the assignment gives the pair.
    let drawn = 0
    let drawnCovered = 0
    let trips = 0
    let tripsCovered = 0
    for (let k = 0; k < w.length; k++) {
      if (zones[Math.floor(k / n)].kind !== 'internal' || zones[k % n].kind !== 'internal') continue
      expect(external[k]).toBe(0)
      drawn += w[k]
      if (od!.covered[k]) {
        drawnCovered += w[k]
        tripsCovered += od!.person[8][k] + od!.external[8][k]
        trips += od!.person[8][k] + od!.external[8][k]
      } else trips += 2 * w[k]
    }
    expect(tripsCovered).toBeGreaterThan(0)
    expect(drawnCovered / drawn).toBeCloseTo(tripsCovered / trips)
  })

  it('propriété : à une heure de part positive, deux paires pèsent dans le même rapport que dans l’affectation', async () => {
    const withEdge = simulate(input({ od: matrix() }))
    const value = (max: number) => fc.double({ min: 0.01, max, noNaN: true })
    const series = (max: number) => fc.array(value(max), { minLength: 24, maxLength: 24 })
    const pair = fc.nat({ max: withEdge.demand.zones.length ** 2 - 1 })
    const factor = fc.oneof(fc.constant(0), fc.double({ min: 0.1, max: 10, noNaN: true }))
    await fc.assert(
      fc.property(fc.boolean(), series(100), series(1), fc.integer({ min: 0, max: 23 }), pair, pair, factor, factor, (covered, hourlyProfile, outboundShare, hour, a, b, local, through) => {
        const { demand } = covered ? withEdge : base
        const p = { ...params, hourlyProfile, outboundShare }
        const share = hourShare(p, hour)
        const out = outboundShare[hour]
        const n = demand.zones.length
        /** `person / 2 + externe + transit` de l'affectation, facteurs de recalage compris, écrit à part du moteur. */
        const assigned = (k: number) => {
          const transit = through * share * demand.through[k]
          if (demand.od?.covered[k]) return local * (demand.od.person[hour][k] / 2 + demand.od.external[hour][k]) + transit
          const to = activityAtHour(demand.zones[k % n], hour)
          const from = activityAtHour(demand.zones[Math.floor(k / n)], hour, 'from')
          return local * share * (out * demand.outbound[k] * to + (1 - out) * demand.inbound[k] * from + demand.external[k]) + transit
        }
        const cumulative = tripWeights(demand, p, hour, { local: Array<number>(24).fill(local), through: Array<number>(24).fill(through) })
        const weight = (k: number) => cumulative[k] - (k > 0 ? cumulative[k - 1] : 0)
        // Un poids est une différence de cumuls : l'arrondi se mesure sur le total.
        const slack = 1e-12 * cumulative[cumulative.length - 1] * (assigned(a) + assigned(b))
        expect(Math.abs(weight(a) * assigned(b) - weight(b) * assigned(a))).toBeLessThanOrEqual(slack)
      }),
      { numRuns: 300 },
    )
  })

  describe('à une heure de poids 0', () => {
    const zero = { ...params, hourlyProfile: params.hourlyProfile.map((v, h) => (h === 8 ? 0 : v)) }
    const run = (od: OdMatrix) => simulate(input({ params: zero, od }))
    const weightsAt8 = (sim: typeof base) => {
      const cumulative = tripWeights(sim.demand, zero, 8, sim.result.calibrationFactors)
      return Array.from(cumulative, (v, k) => v - (k > 0 ? cumulative[k - 1] : 0))
    }
    /** Une paire pèse ses déplacements de la matrice si elle est couverte, rien sinon. */
    const expectMatrixWeights = (sim: typeof base) => {
      const od = sim.demand.od!
      weightsAt8(sim).forEach((w, k) => {
        const trips = od.covered[k] ? od.person[8][k] / 2 + od.external[8][k] : 0
        expect(Number.isFinite(w)).toBe(true)
        if (trips === 0) expect(w).toBe(0)
        else expect(w).toBeCloseTo(trips)
      })
    }

    it.each<[string, (keyof typeof ZONES)[], OdRow]>([
      ['N→S', ['N', 'S'], row('N', 'S', 8, 'carDriver', 100)],
      ['E→N', ['E', 'N'], row('E', 'N', 8, 'carDriver', 50)],
    ])('anime les paires couvertes %s', (_, zones, trips) => {
      const sim = run(matrix(zones, [trips]))
      expect(sim.result.hours[8].modes.car.trips).toBeGreaterThan(0)
      expectMatrixWeights(sim)
      expect(weightsAt8(sim).some((w) => w > 0)).toBe(true)
      expect(sampleTrips(sim, zero, 8, 400).trips.some((t) => t.mode === 'car')).toBe(true)
    })

    it('n’anime rien quand la matrice n’a que des piétons', () => {
      const sim = run(matrix(['N', 'S'], [row('N', 'S', 8, 'walk', 100)]))
      expectMatrixWeights(sim)
      expect(sampleTrips(sim, zero, 8, 400).trips).toEqual([])
    })

    it('propriété : les poids suivent la matrice, finis, quelles que soient ses lignes', async () => {
      const zone = fc.constantFrom<keyof typeof ZONES>('N', 'S', 'E')
      const rows = fc.array(fc.tuple(zone, zone, fc.constantFrom<OdRow['mode']>('carDriver', 'transit', 'walk'), fc.double({ min: 0, max: 500, noNaN: true })), { minLength: 1, maxLength: 5 })
      await fc.assert(
        fc.property(rows, (list) => {
          const sim = run(matrix(['N', 'S', 'E'], list.map(([o, d, mode, trips]) => row(o, d, 8, mode, trips))))
          expectMatrixWeights(sim)
        }),
        { numRuns: 15 },
      )
    })
  })

  it('draws the same trips without a covered pair', () => {
    const cell = base.demand.zones.find((z) => z.kind === 'internal')!.center
    const d = STEP / 50
    const lone: OdMatrix = { source: 'x', year: 2023, importedAt: 'x', zones: [{ id: 'C', ring: box(cell[0] - d, cell[1] - d, cell[0] + d, cell[1] + d) }], rows: [row('C', 'C', 8, 'carDriver', 9)] }
    const sim = simulate(input({ od: lone }))
    expect(sim.demand.od!.covered.every((v) => v === 0)).toBe(true)
    expect(sampleTrips(sim, params, 8, 100)).toEqual(sampleTrips(base, params, 8, 100))
  })
})

describe('trips left out and zones counted whole', () => {
  const zones = referenceZones(network, params)
  const A = box(bbox[0], bbox[1], bbox[2], bbox[3])
  /** A zone east of the sector with no cell: its box overlaps the sector edge when `near`, else it lies about 75 km east. */
  const east = (near: boolean, s = LAT0 + 2 * STEP, n = LAT0 + 4 * STEP, width = 5 * STEP): LngLat[] => {
    const w = near ? bbox[2] - STEP / 4 : bbox[2] + 1
    return box(w, s, w + width, n)
  }
  const raw = (rings: Record<string, LngLat[]>, rows: OdRow[]): OdMatrix => ({ source: 'x', year: 2023, importedAt: 'x', zones: Object.entries(rings).map(([id, ring]) => ({ id, ring })), rows })

  it('écartés : counts the trips to a zone that misses the sector, other than by car', () => {
    // N→S walk 30 and E→N transit 10, with E outside the sector.
    expect(odTotals(zones, matrix(), [bbox]).ignored).toBeCloseTo(40)
  })

  it('écartés : the same row gives the same total wherever its other zone lies', () => {
    const ignored = (near: boolean) => odTotals(zones, clipOdMatrix(raw({ A, B: east(near) }, [row('A', 'B', 8, 'transit', 500)]), [bbox]), [bbox]).ignored
    expect(ignored(true)).toBeCloseTo(500)
    expect(ignored(false)).toBeCloseTo(500)
  })

  it('ancien projet : a matrix saved without the dropped trips reads back and keeps its old total', () => {
    const od = matrix()
    expect(od.dropped).toEqual([{ zone: 'N', trips: 10 }])
    const { dropped: _, ...old } = od
    const saved = readSavedOd(JSON.parse(JSON.stringify(old)))
    expect(saved.dropped).toBeUndefined()
    expect(odTotals(zones, saved, [bbox]).ignored).toBeCloseTo(30)
    expect(readSavedOd(JSON.parse(JSON.stringify(od))).dropped).toEqual(od.dropped)
    expect(() => readSavedOd({ ...JSON.parse(JSON.stringify(od)), dropped: [{ zone: 'Z', trips: 1 }] })).toThrow('déplacements retirés')
  })

  it('seuil : a zone a few metres past the sector counts whole, unless the threshold is 1', () => {
    const d = 0.0001
    const grown = box(bbox[0] - d, bbox[1] - d, bbox[2] + d, bbox[3] + d)
    const rows = [row('A', 'A', 8, 'carDriver', 100)]
    const exact = odOverride(zones, raw({ A }, rows), [bbox])
    const wide = raw({ A: grown }, rows)
    const part = odTotals(zones, wide, [bbox], 1).parts[0].part
    expect(part).toBeGreaterThan(0.95)
    expect(part).toBeLessThan(0.97)
    const byDefault = odOverride(zones, wide, [bbox], DEFAULT_DEMAND.odWholeZoneShare)
    const place = placeZones(zones, wide, [bbox], DEFAULT_DEMAND.odWholeZoneShare)[0]
    expect(place.entries).toEqual([])
    expect(place.exits).toEqual([])
    expect(byDefault.covered).toEqual(exact.covered)
    expect(byDefault.external).toEqual(exact.external)
    expect(odTotals(zones, wide, [bbox]).parts).toEqual([])
    const strict = odOverride(zones, wide, [bbox], 1)
    expect(sum(strict.external[8])).toBeCloseTo(2 * 100 * part * (1 - part))
    expect(sum(strict.external[8])).toBeGreaterThan(6.5)
    expect(sum(strict.external[8])).toBeLessThan(7.5)
  })

  /** Fixed-seed generator (mulberry32): the same draws on every run. */
  function random(seed: number) {
    let a = seed
    return () => {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const W = bbox[2] - bbox[0]
  const H = bbox[3] - bbox[1]
  const MODES: OdRow['mode'][] = ['carDriver', 'carPassenger', 'transit', 'bike', 'walk', 'other']
  /** Survey zones of random size around the sector, from a tenth of it to three times it, and rows between them. */
  function draw(rnd: () => number): OdMatrix {
    const n = 1 + Math.floor(rnd() * 6)
    const rings: Record<string, LngLat[]> = {}
    for (let k = 0; k < n; k++) {
      const w = W * (0.1 + rnd() * 2.9)
      const h = H * (0.1 + rnd() * 2.9)
      const x = bbox[0] - W + rnd() * 3 * W
      const y = bbox[1] - H + rnd() * 3 * H
      rings[`Z${k}`] = box(x - w / 2, y - h / 2, x + w / 2, y + h / 2)
    }
    const ids = Object.keys(rings)
    const pick = () => ids[Math.floor(rnd() * ids.length)]
    const rows = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => row(pick(), pick(), Math.floor(rnd() * 24), MODES[Math.floor(rnd() * MODES.length)], Math.round(rnd() * 200)))
    return raw(rings, rows)
  }
  const RUNS = 150

  it('propriété : the distance of a zone without a cell does not change the trips left out', () => {
    const rnd = random(99)
    for (let run = 0; run < RUNS; run++) {
      const cut = SPLIT - STEP + rnd() * 2 * STEP
      const rings = { S: box(bbox[0], bbox[1], bbox[2], cut), N: box(bbox[0], cut, bbox[2], bbox[3]) }
      const s = LAT0 + rnd() * 4 * STEP
      const north = s + STEP * (0.5 + rnd() * 3)
      const width = STEP * (1 + rnd() * 10)
      const ends = ['S', 'N', 'X']
      const rows = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => {
        const inner = ends[Math.floor(rnd() * 2)]
        const [o, d] = rnd() < 0.5 ? [inner, 'X'] : ['X', inner]
        return row(o, d, Math.floor(rnd() * 24), MODES[Math.floor(rnd() * MODES.length)], Math.round(rnd() * 300))
      })
      const ignored = (near: boolean) => odTotals(zones, clipOdMatrix(raw({ ...rings, X: east(near, s, north, width) }, rows), [bbox]), [bbox]).ignored
      const near = ignored(true)
      expect(ignored(false), `tirage ${run} : ${JSON.stringify(rows)}`).toBeCloseTo(near, 6)
    }
  })

  it('propriété : each zone splits its share among its cells, and the rest among its gateways', () => {
    const rnd = random(7)
    for (let run = 0; run < RUNS; run++) {
      const od = draw(rnd)
      const whole = rnd() < 0.2 ? 1 : rnd()
      for (const p of placeZones(zones, od, [bbox], whole)) {
        const total = (list: [number, number][]) => list.reduce((t, [, w]) => t + w, 0)
        if (p.leave.length > 0) {
          expect(total(p.leave)).toBeCloseTo(p.inside, 9)
          expect(total(p.reach)).toBeCloseTo(p.inside, 9)
          expect(p.inside === 1 || p.inside < whole, `tirage ${run}`).toBe(true)
          if (p.entries.length > 0) expect(p.inside + total(p.entries)).toBeCloseTo(1, 9)
          if (p.exits.length > 0) expect(p.inside + total(p.exits)).toBeCloseTo(1, 9)
        }
      }
    }
  })

  it('propriété : the panel counts the persons the run puts between cells', () => {
    const rnd = random(13)
    for (let run = 0; run < RUNS; run++) {
      const od = draw(rnd)
      const whole = rnd()
      const persons = odOverride(zones, od, [bbox], whole).person.reduce((t, m) => t + sum(m), 0)
      expect(odTotals(zones, od, [bbox], whole).persons, `tirage ${run}`).toBeCloseTo(persons, 6)
    }
  })

  it('propriété : raising the threshold never adds a zone counted whole, and 1 counts only the zones fully inside', () => {
    const rnd = random(21)
    for (let run = 0; run < RUNS; run++) {
      const od = draw(rnd)
      const low = rnd()
      const high = low + rnd() * (1 - low)
      const wholeAt = (t: number) => placeZones(zones, od, [bbox], t).map((p) => p.leave.length > 0 && p.inside === 1)
      const atLow = wholeAt(low)
      wholeAt(high).forEach((w, k) => expect(!w || atLow[k], `tirage ${run}, zone ${k}`).toBe(true))
      expect(placeZones(zones, od, [bbox], 1)).toEqual(placeZones(zones, od, [bbox], Infinity))
    }
  })
})

describe('groupe : matrice sur une union de cases en L', () => {
  // Three cells: south-west, south-east and north-west. The north-east corner of the rectangle around them is empty.
  const U = 0.01
  const GX = -73.62
  const GY = 45.52
  const cellAt = (i: number, j: number): Bbox => [GX + i * U, GY + j * U, GX + (i + 1) * U, GY + (j + 1) * U]
  const cells = [cellAt(0, 0), cellAt(1, 0), cellAt(0, 1)]
  const at = (u: number, v: number): LngLat => [GX + u * U, GY + v * U]
  const inCorner = ([lon, lat]: LngLat) => lon > GX + U && lat > GY + U
  const square = (u0: number, v0: number, u1: number, v1: number) => box(...at(u0, v0), ...at(u1, v1))

  function lResponse(): OverpassResponse {
    const lines = [0.1, 0.5, 0.9, 1.1, 1.5, 1.9]
    const elements: OverpassResponse['elements'] = []
    const node = (i: number, j: number) => 1 + i * 20 + j
    const way = (id: number, nodes: number[], points: LngLat[], tags: Record<string, string>) =>
      elements.push({ type: 'way', id, nodes, geometry: points.map(([lon, lat]) => ({ lon, lat })), tags })
    lines.forEach((u, i) => way(100 + i, [900 + i, ...lines.map((_, j) => node(i, j)), 950 + i], [at(u, -0.2), ...lines.map((v) => at(u, v)), at(u, 2.2)], { highway: 'residential' }))
    lines.forEach((v, j) => way(200 + j, [800 + j, ...lines.map((_, i) => node(i, j)), 850 + j], [at(-0.2, v), ...lines.map((u) => at(u, v)), at(2.2, v)], { highway: 'residential' }))
    let id = 5000
    const building = (u: number, v: number, tag: string) => {
      const ring = [at(u, v), at(u + 0.15, v), at(u + 0.15, v + 0.15), at(u, v + 0.15), at(u, v)]
      way(id++, [1, 2, 3, 4, 1], ring, { building: tag, 'building:levels': '3' })
    }
    for (const [u, v] of [[0.2, 1.2], [0.6, 1.6], [0.2, 0.2]]) building(u, v, 'apartments')
    for (const [u, v] of [[1.2, 0.2], [1.6, 0.6]]) building(u, v, 'retail')
    building(1.4, 1.4, 'apartments') // in the empty corner: not part of the group
    return { elements }
  }

  const group = buildGroupNetwork(cells.map(() => lResponse()), cells)
  const groupZones = referenceZones(group, params)
  // HALF holds the south-east cell and the empty corner above it.
  const ZONES_L = { NW: square(0, 1, 1, 2), CO: square(1.2, 1.2, 1.8, 1.8), HALF: square(1, 0, 2, 2) }
  const odFile = (rows: OdRow[]) => ({ format: 'trafficity-od', version: 1, source: 'Jeu d’essai en L', year: 2023, zones: Object.entries(ZONES_L).map(([id, ring]) => ({ id, ring })), rows })
  const ROWS_L = [row('CO', 'NW', 8, 'transit', 10), row('CO', 'NW', 8, 'carDriver', 7), row('NW', 'HALF', 8, 'transit', 5), row('HALF', 'NW', 8, 'carDriver', 4)]

  it('groupe : aucune zone de demande ne tombe dans le coin vide', () => {
    expect(groupZones.some((z) => z.kind === 'internal')).toBe(true)
    for (const z of groupZones) {
      expect(inCorner(z.center), `zone ${z.kind} ${z.center}`).toBe(false)
      if (z.kind === 'internal') expect(inStudyArea(cells, ...z.center)).toBe(true)
    }
  })

  it('groupe : une zone d’enquête dans le coin vide ne touche pas le groupe, ses déplacements passent par les entrées', () => {
    const od = clipOdMatrix(parseOdFile(JSON.stringify(odFile(ROWS_L))), cells)
    expect(od.zones.map((z) => z.id).sort()).toEqual(['CO', 'HALF', 'NW'])
    // Only car drivers reach the group from a zone that does not touch it; the transit trips are left out, counted on their end in the group.
    expect(od.rows).toEqual(ROWS_L.filter((r) => !(r.origin === 'CO' && r.mode === 'transit')))
    expect(od.dropped).toEqual([{ zone: 'NW', trips: 10 }])
    const places = placeZones(groupZones, od, cells, 1)
    const corner = places[od.zones.findIndex((z) => z.id === 'CO')]
    expect(corner.inside).toBe(0)
    expect(corner.leave).toEqual([])
    expect(corner.entries.length).toBeGreaterThan(0)
    expect(corner.exits.length).toBeGreaterThan(0)
    // Half of this zone is the empty corner: half of its trips start and end in the group.
    expect(places[od.zones.findIndex((z) => z.id === 'HALF')].inside).toBeCloseTo(0.5, 6)
  })

  it('groupe : aucune paire O-D placée ne tombe dans le coin vide', () => {
    const od = clipOdMatrix(parseOdFile(JSON.stringify(odFile(ROWS_L))), cells)
    const placed = odOverride(groupZones, od, cells, 1)
    const n = groupZones.length
    const inGroup = (i: number) => groupZones[i].kind === 'internal' && inStudyArea(cells, ...groupZones[i].center)
    let persons = 0
    let cars = 0
    for (let h = 0; h < 24; h++) {
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          if (placed.person[h][i * n + j] > 0) {
            persons += placed.person[h][i * n + j]
            expect(inGroup(i) && inGroup(j)).toBe(true)
          }
          if (placed.external[h][i * n + j] > 0) {
            cars += placed.external[h][i * n + j]
            expect((groupZones[i].kind === 'gateway' && inGroup(j)) || (inGroup(i) && groupZones[j].kind === 'gateway')).toBe(true)
          }
        }
      }
    }
    // Half of HALF lies in the group: half of its trips with NW stay between cells (2,5 by transit, 2 car drivers), the other half of
    // its car drivers enter by a gateway, and the 7 car drivers of the corner all do.
    expect(persons).toBeCloseTo(2.5 + 2, 6)
    expect(cars).toBeCloseTo(7 + 2, 6)
    const totals = odTotals(groupZones, od, cells, 1)
    expect(totals.persons).toBeCloseTo(4.5, 6)
    expect(totals.cars).toBeCloseTo(9, 6)
  })
})

describe('boxes', () => {
  const finite = fc.double({ noNaN: true, noDefaultInfinity: true })

  it('bounds every point of a ring, with a point on each side', async () => {
    await fc.assert(
      fc.property(fc.array(fc.tuple(finite, finite), { minLength: 1 }), (ring) => {
        const [w, s, e, n] = ringBox(ring)
        expect(ring.every(([x, y]) => x >= w && x <= e && y >= s && y <= n)).toBe(true)
        expect([ring.some((p) => p[0] === w), ring.some((p) => p[1] === s), ring.some((p) => p[0] === e), ring.some((p) => p[1] === n)]).toEqual([true, true, true, true])
      }),
    )
  })

  it('overlaps exactly when two boxes have a point in common, edges included, whatever their order', async () => {
    // Small integers make shared edges and corners frequent.
    const coordinate = fc.oneof(fc.integer({ min: -3, max: 3 }), finite)
    const side = fc.tuple(coordinate, coordinate).map(([a, b]) => (a <= b ? [a, b] : [b, a]))
    const box = fc.tuple(side, side).map(([[w, e], [s, n]]): Bbox => [w, s, e, n])
    await fc.assert(
      fc.property(box, box, (a, b) => {
        // If the two boxes share any point, they share the one at the larger of their west and of their south sides.
        const x = Math.max(a[0], b[0])
        const y = Math.max(a[1], b[1])
        const common = [a, b].every(([w, s, e, n]) => x >= w && x <= e && y >= s && y <= n)
        expect(overlaps(a, b)).toBe(common)
        expect(overlaps(b, a)).toBe(common)
      }),
    )
  })
})
