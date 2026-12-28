import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { GtfsFeed, GtfsRoute } from './gtfs'
import { cutFeed, GTFS_FORMAT, GTFS_MAX_ROUTES, GTFS_MAX_STOPS, parseGtfsCell, type GtfsCell } from './gtfsCell'
import { GTFS_SOURCES } from './gtfsSources'
import type { LngLat } from './types'

describe('GTFS sources', () => {
  it('lists the STM, the RTC, the RTL, the STL and the 10 bus sectors of exo, each id once', () => {
    const ids = GTFS_SOURCES.map((s) => s.id)
    expect(ids).toEqual(['stm', 'rtc', 'rtl', 'stl', ...['citcrc', 'citla', 'citpi', 'citso', 'citsv', 'citvr', 'lrrs', 'mrclasso', 'mrclm', 'omitsju'].map((f) => `exo-${f}`)])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('downloads over HTTPS from a host of its own list, with a cap and a notice to cite', () => {
    for (const s of GTFS_SOURCES) {
      expect(s.id).toMatch(/^[a-z0-9-]{1,32}$/)
      const url = new URL(s.url)
      expect(url.protocol, s.id).toBe('https:')
      expect(s.hosts, s.id).toContain(url.hostname)
      for (const host of s.hosts) expect(host, s.id).toMatch(/^[a-z0-9.-]+$/)
      expect(s.maxBytes).toBeGreaterThan(0)
      expect(s.maxBytes).toBeLessThanOrEqual(150 * 1_048_576)
      expect(s.name.length).toBeGreaterThan(0)
      expect(s.attribution.length).toBeGreaterThan(0)
      expect(Math.max(s.name.length, s.attribution.length)).toBeLessThanOrEqual(300)
    }
  })

  it('lets the RTL and the STL redirect to the hosts they use today', () => {
    expect(GTFS_SOURCES.find((s) => s.id === 'rtl')!.hosts).toContain('old.rtl-longueuil.qc.ca')
    expect(GTFS_SOURCES.find((s) => s.id === 'stl')!.hosts).toContain('stlaval.ca')
  })
})

const point = fc.tuple(fc.integer({ min: -20, max: 20 }), fc.integer({ min: -20, max: 20 })).map(([a, b]) => [-73.6 + a * 0.004, 45.5 + b * 0.004] as LngLat)
const count = fc.oneof(fc.constant(0), fc.double({ min: 0, max: 40, noNaN: true }))
/** A line of a feed; ids are drawn from a small pool, so a `route_id` repeated in `routes.txt` happens often. */
const route = fc.record({
  id: fc.constantFrom('1', '24', '44', 'R1', 'x:y'),
  shortName: fc.constantFrom('', '24', '44', 'Navette'),
  longName: fc.string({ maxLength: 12 }),
  passagesByHour: fc.array(count, { minLength: 24, maxLength: 24 }),
  minPerKm: fc.option(fc.double({ min: 0, max: 10, noNaN: true }), { nil: null }),
  stops: fc.array(point, { minLength: 1, maxLength: 8 }),
})
const feed = fc.record({ serviceDate: fc.constant('2026-01-06'), routes: fc.array(route, { maxLength: 8 }) })
/** Cells of a coarse grid, so a line often spans several of them. */
const cellOf = ([lon, lat]: LngLat) => `${Math.floor(lon / 0.01)}:${Math.floor(lat / 0.01)}`

describe('cutFeed', () => {
  it('puts a line in a cell iff it has a stop there, each stop in one cell, all its stops kept in order, other fields unchanged', async () => {
    await fc.assert(
      fc.property(feed, (f: GtfsFeed) => {
        const cut = cutFeed(f, cellOf)
        // The first line of each route_id: a repeated route_id keeps its first line only.
        const first = new Map<string, GtfsRoute>()
        for (const r of f.routes) if (!first.has(r.id)) first.set(r.id, r)
        for (const [cell, routes] of cut) {
          expect(new Set(routes.map((r) => r.id)).size, cell).toBe(routes.length)
          for (const part of routes) {
            const whole = first.get(part.id)!
            expect(part.stops.length).toBeGreaterThan(0)
            for (const p of part.stops) expect(cellOf(p)).toBe(cell)
            const { stops: _a, ...rest } = part
            const { stops: _b, ...wholeRest } = whole
            expect(rest).toEqual(wholeRest)
          }
        }
        for (const whole of first.values()) {
          const cells = new Set(whole.stops.map(cellOf))
          const holding = [...cut].filter(([, routes]) => routes.some((r) => r.id === whole.id)).map(([cell]) => cell)
          expect(new Set(holding)).toEqual(cells)
          // Concatenated in order of first appearance, the parts give back the stops of the line.
          const order = [...new Set(whole.stops.map(cellOf))]
          const parts = order.flatMap((cell) => cut.get(cell)!.find((r) => r.id === whole.id)!.stops)
          expect(parts.length).toBe(whole.stops.length)
          expect([...parts].sort()).toEqual([...whole.stops].sort())
          for (const cell of order) expect(cut.get(cell)!.find((r) => r.id === whole.id)!.stops).toEqual(whole.stops.filter((p) => cellOf(p) === cell))
        }
      }),
    )
  })

  it('gives the same cut when the same feed is cut again, without changing the feed', async () => {
    await fc.assert(
      fc.property(feed, (f) => {
        const before = structuredClone(f)
        const once = cutFeed(f, cellOf)
        expect(cutFeed(f, cellOf)).toEqual(once)
        expect(f).toEqual(before)
      }),
    )
  })
})

const agency = (id: string, routes: GtfsRoute[]) => ({ id, name: `Société ${id}`, attribution: 'Licence CC BY 4.0.', fileDate: '2026-11-03', serviceDate: '2026-08-25', routes })
const line = (id: string, extra: Partial<GtfsRoute> = {}): GtfsRoute => ({
  id,
  shortName: id,
  longName: 'Ligne',
  passagesByHour: Array.from({ length: 24 }, (_, h) => (h === 7 ? 4 : 0)),
  minPerKm: 2.5,
  stops: [[-73.58, 45.52]],
  ...extra,
})
const valid: GtfsCell = { format: GTFS_FORMAT, cell: '-5739:5067', agencies: [agency('stm', [line('44')]), agency('rtl', [line('44')])] }

describe('parseGtfsCell', () => {
  it('accepts a cell where two agencies have the same route_id, and returns a copy', () => {
    const parsed = parseGtfsCell(JSON.parse(JSON.stringify(valid)))
    expect(parsed).toEqual(valid)
    expect(parsed).not.toBe(valid)
    expect(parseGtfsCell({ format: 1, cell: '0:0', agencies: [] })).toEqual({ format: 1, cell: '0:0', agencies: [] })
  })

  it('keeps only the known fields', () => {
    const extra = { ...valid, html: '<b>x</b>', agencies: [{ ...valid.agencies[0], url: 'https://x', routes: [{ ...line('1'), color: 'red' }] }] }
    expect(parseGtfsCell(extra)).toEqual({ ...valid, agencies: [{ ...valid.agencies[0], routes: [line('1')] }] })
  })

  const broken: [string, unknown][] = [
    ['not an object', 'x'],
    ['other format', { ...valid, format: 2 }],
    ['bad cell', { ...valid, cell: '1:2:3' }],
    ['agency twice', { ...valid, agencies: [valid.agencies[0], valid.agencies[0]] }],
    ['route twice', { ...valid, agencies: [agency('stm', [line('1'), line('1')])] }],
    ['bad agency id', { ...valid, agencies: [agency('STM', [])] }],
    ['empty name', { ...valid, agencies: [{ ...agency('stm', []), name: '' }] }],
    ['long text', { ...valid, agencies: [{ ...agency('stm', []), attribution: 'x'.repeat(301) }] }],
    ['bad date', { ...valid, agencies: [{ ...agency('stm', []), fileDate: '2026-02-30' }] }],
    ['not a date', { ...valid, agencies: [{ ...agency('stm', []), serviceDate: 'hier' }] }],
    ['23 hours', { ...valid, agencies: [agency('stm', [line('1', { passagesByHour: new Array(23).fill(1) })])] }],
    ['negative count', { ...valid, agencies: [agency('stm', [line('1', { passagesByHour: [-1, ...new Array(23).fill(0)] })])] }],
    ['infinite count', { ...valid, agencies: [agency('stm', [line('1', { passagesByHour: [Infinity, ...new Array(23).fill(0)] })])] }],
    ['count as text', { ...valid, agencies: [agency('stm', [line('1', { passagesByHour: ['1', ...new Array(23).fill(0)] as never })])] }],
    ['NaN pace', { ...valid, agencies: [agency('stm', [line('1', { minPerKm: NaN })])] }],
    ['no stop', { ...valid, agencies: [agency('stm', [line('1', { stops: [] })])] }],
    ['stop off the globe', { ...valid, agencies: [agency('stm', [line('1', { stops: [[200, 45]] })])] }],
    ['stop of three numbers', { ...valid, agencies: [agency('stm', [line('1', { stops: [[1, 2, 3] as never] })])] }],
    ['too many stops', { ...valid, agencies: [agency('stm', [line('1', { stops: new Array(GTFS_MAX_STOPS + 1).fill([-73.5, 45.5]) })])] }],
    ['too many routes', { ...valid, agencies: [agency('stm', Array.from({ length: GTFS_MAX_ROUTES + 1 }, (_, i) => line(String(i))))] }],
    ['empty route id', { ...valid, agencies: [agency('stm', [line('')])] }],
  ]
  it.each(broken)('refuses %s with a message', (_, value) => {
    expect(parseGtfsCell(value)).toMatch(/^Horaires GTFS illisibles : /)
  })

  it('accepts a line iff its 24 passages are finite numbers of 0 or more, and its pace is one or null', async () => {
    const good = fc.oneof(fc.constantFrom(0, -0, Number.MIN_VALUE, Number.MAX_VALUE), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }))
    const bad = fc.oneof(fc.double({ max: -Number.MIN_VALUE, noNaN: true }), fc.constantFrom<unknown>(Infinity, -Infinity, NaN, null, undefined, '', '3', true, [], [3], {}), fc.jsonValue())
    const any = fc.oneof(good, bad)
    // Good values with a few others put at drawn hours, so that many lines are accepted and many have one wrong hour.
    const hours = fc
      .tuple(fc.array(good, { minLength: 24, maxLength: 24 }), fc.array(fc.tuple(fc.nat(23), any), { maxLength: 2 }))
      .map(([list, changes]) => changes.reduce<unknown[]>((out, [h, v]) => out.with(h, v), list))
    const isGood = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
    await fc.assert(
      fc.property(hours, any, (passagesByHour, minPerKm) => {
        const route = { ...line('1'), passagesByHour, minPerKm }
        const parsed = parseGtfsCell({ ...valid, agencies: [{ ...valid.agencies[0], routes: [route] }] })
        const accepted = passagesByHour.every(isGood) && (minPerKm === null || isGood(minPerKm))
        if (accepted) expect(parsed).toEqual({ ...valid, agencies: [{ ...valid.agencies[0], routes: [route] }] })
        else expect(parsed).toMatch(/^Horaires GTFS illisibles : /)
      }),
      { numRuns: 1000 },
    )
  })

  it('accepts any cell assembled from cuts of feeds, where each (agency, route_id) pair appears once', async () => {
    const agencies = fc.uniqueArray(fc.record({ id: fc.constantFrom('stm', 'rtl', 'exo-citla'), feed }), { selector: (a) => a.id, maxLength: 3 })
    await fc.assert(
      fc.property(agencies, (list) => {
        const cuts = list.map(({ id, feed: f }) => ({ id, cut: cutFeed(f, cellOf) }))
        for (const cell of new Set(cuts.flatMap(({ cut }) => [...cut.keys()]))) {
          const parts = cuts.filter(({ cut }) => cut.has(cell)).map(({ id, cut }) => agency(id, cut.get(cell)!))
          const answer = { format: GTFS_FORMAT, cell: '12:-3', agencies: parts }
          const parsed = parseGtfsCell(JSON.parse(JSON.stringify(answer)))
          expect(parsed).toEqual(answer)
          const pairs = parts.flatMap((a) => a.routes.map((r) => `${a.id} ${r.id}`))
          expect(new Set(pairs).size).toBe(pairs.length)
        }
      }),
    )
  })
})
