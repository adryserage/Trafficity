import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { WEEKDAY_PROFILE } from '../demand'
import { OD_MAX_ROWS, OD_MAX_TEXT_BYTES, OD_MAX_ZONES, parseOdFile, type OdMode, type OdZone } from '../od'
import {
  AM_PEAK_HOURS,
  ARTM_MODES,
  artmToOd,
  DEFAULT_HOUR_PROFILE,
  odFileText,
  oversize,
  readArtmRows,
  readArtmWorkbook,
  readHourProfile,
  selectArea,
  type ArtmRow,
} from './artm'
import documentation from './essai/sheet1.xml?raw'
import sheet from './essai/sheet2.xml?raw'
import sharedStrings from './essai/sharedStrings.xml?raw'
import workbook from './essai/workbook.xml?raw'
import rels from './essai/workbook.xml.rels?raw'
import { WORKBOOK_PATHS, zipOf } from './essai/zipOf'

const PARTS: Record<string, string> = { 'workbook.xml': workbook, 'workbook.xml.rels': rels, 'sheet1.xml': documentation, 'sheet2.xml': sheet, 'sharedStrings.xml': sharedStrings }
const xlsx = (parts = PARTS) => zipOf(Object.fromEntries(Object.entries(parts).map(([name, text]) => [WORKBOOK_PATHS[name], text])))

/** A text streamed in pieces of the given sizes, the last size repeating. */
function streamOf(text: string, sizes: number[] = [text.length]): ReadableStream<string> {
  let pos = 0
  let k = 0
  return new ReadableStream({
    pull(controller) {
      if (pos >= text.length) return controller.close()
      const size = Math.max(1, sizes[Math.min(k++, sizes.length - 1)])
      controller.enqueue(text.slice(pos, pos + size))
      pos += size
    },
  })
}

const square = (id: string, w: number, s: number, side = 0.01): OdZone => ({
  id,
  ring: [
    [w, s],
    [w + side, s],
    [w + side, s + side],
    [w, s + side],
    [w, s],
  ],
})
const ZONES = [square('1101', -73.6, 45.5), square('1102', -73.59, 45.5), square('1103', -73.5, 45.6)]

const total = (rows: { trips: number }[]) => rows.reduce((s, r) => s + r.trips, 0)
/** The workbook's own totals for the survey territory (rows Pm23 to Pm23), all purposes, by mode of the format. */
function workbookTotals(rows: ArtmRow[], period: number): Map<OdMode, number> {
  const out = new Map<OdMode, number>()
  for (const r of rows) {
    const mode = ARTM_MODES[r.mode]
    if (r.origin === 'Pm23' && r.destination === 'Pm23' && r.purpose === 1 && r.period === period && mode) out.set(mode, (out.get(mode) ?? 0) + r.trips)
  }
  return out
}

const rowArb = fc
  .record({
    origin: fc.constantFrom('1101', '1102', '1103', 'Pm23', 'ht'),
    destination: fc.constantFrom('1101', '1102', '1103', '1'),
    mode: fc.constantFrom(...Object.keys(ARTM_MODES).map(Number), 100),
    purpose: fc.integer({ min: 1, max: 5 }),
    day: fc.integer({ min: 0, max: 200_000 }),
    peakShare: fc.double({ min: 0, max: 1, noNaN: true }),
  })
  .map(({ day, peakShare, ...key }): ArtmRow[] => [
    { ...key, period: 1, trips: day },
    { ...key, period: 2, trips: Math.floor(day * peakShare) },
  ])
/** Trips with any number of decimals, many of them near or below the hundredth. */
const tripsArb = fc.oneof(
  fc.double({ min: 0, max: 0.03, noNaN: true }),
  fc.integer({ min: 0, max: 100_000 }).map((n) => n / 1000),
  fc.double({ min: 0, max: 200_000, noNaN: true }),
)
const peakShareArb = fc.oneof(fc.constantFrom(0, 0.5, 1), fc.double({ min: 0, max: 1, noNaN: true }))
/** The day and the morning peak of one code between two sectors, with fractional trips and the peak at most the day. */
const fractionalRowArb = fc
  .record({
    origin: fc.constantFrom('1101', '1102', '1103'),
    destination: fc.constantFrom('1101', '1102', '1103'),
    mode: fc.constantFrom(...Object.keys(ARTM_MODES).map(Number)),
    day: tripsArb,
    peakShare: peakShareArb,
  })
  .map(({ day, peakShare, ...key }): ArtmRow[] => [
    { ...key, purpose: 1, period: 1, trips: day },
    { ...key, purpose: 1, period: 2, trips: day * peakShare },
  ])
const pairKey = (r: { origin: string; destination: string }, mode: string) => `${r.origin} ${r.destination} ${mode}`
/** Weights of a profile file: mostly ordinary or zero, some tiny enough to vanish or large enough to overflow once added. */
const weightArb = fc.oneof(
  { weight: 8, arbitrary: fc.double({ min: 0, max: 10, noNaN: true }) },
  { weight: 8, arbitrary: fc.constant(0) },
  { weight: 1, arbitrary: fc.constantFrom(5e-324, 1e-323, 1e-310, 1e-300, 1e300, 1e308, Number.MAX_VALUE) },
  { weight: 1, arbitrary: fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }) },
)
const weightsArb = fc.array(weightArb, { minLength: 24, maxLength: 24 })
/** Whether both the morning peak and the other hours keep a share once the weights are divided by their sum. */
function usable(weights: number[]): boolean {
  const sum = total(weights.map((trips) => ({ trips })))
  const kept = (peak: boolean) => weights.some((w, h) => AM_PEAK_HOURS.includes(h) === peak && w / sum > 0)
  return kept(true) && kept(false)
}
const profileArb = weightsArb.filter(usable).map((shares) => readHourProfile({ name: 'aléatoire', shares }))
/** 24 weights, zero except those given by hour. */
const only = (byHour: Record<number, number>) => Array.from({ length: 24 }, (_, h) => byHour[h] ?? 0)
/** Profiles that passed the check on their weights, then lost a whole period when divided by their sum. */
const VANISHING = [only({ 6: 5e-324, 19: 10 }), only({ 6: 10, 19: 5e-324 }), only({ 6: 1e308, 19: 1e308 })]
const NO_SHARE = 'il faut une part non nulle entre 6 h et 8 h'

describe('ARTM workbook', () => {
  it('finds the sheet donnees_matrices_plates through the workbook and reads every key, shared, rich or inline', async () => {
    const rows = await readArtmWorkbook(await xlsx())
    expect(rows).toHaveLength(42)
    expect(rows[0]).toEqual({ origin: '1101', destination: '1102', mode: 10, purpose: 1, period: 1, trips: 1200 })
    // A key written in two runs of text, with a phonetic reading left out.
    expect(rows).toContainEqual({ origin: '1103', destination: '1101', mode: 13, purpose: 1, period: 1, trips: 33 })
    // An inline string in cells without a reference.
    expect(rows).toContainEqual({ origin: '1102', destination: '1102', mode: 50, purpose: 1, period: 1, trips: 60 })
    expect(rows.filter((r) => r.origin === 'ht')).toEqual([{ origin: 'ht', destination: '1101', mode: 10, purpose: 1, period: 1, trips: 25 }])
  })

  it('reads the same rows whatever the size of the pieces the sheet and the strings stream in', async () => {
    const whole = await readArtmRows(streamOf(sheet), streamOf(sharedStrings))
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 300 }), { minLength: 1, maxLength: 40 }), fc.array(fc.integer({ min: 1, max: 300 }), { minLength: 1, maxLength: 40 }), async (a, b) => {
        expect(await readArtmRows(streamOf(sheet, a), streamOf(sharedStrings, b))).toEqual(whole)
      }),
      { numRuns: 60 },
    )
  })

  it('reads a sheet of inline strings without a table of shared strings', async () => {
    const inline = '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>pond</t></is></c><c r="C1" t="str"><v>id</v></c></row><row r="2"><c r="A2"><v>12.5</v></c><c r="C2" t="str"><v>2041_2111_30_1_2</v></c></row></sheetData></worksheet>'
    expect(await readArtmRows(streamOf(inline))).toEqual([{ origin: '2041', destination: '2111', mode: 30, purpose: 1, period: 2, trips: 12.5 }])
  })

  it('refuses a workbook without the sheet, a sheet without its columns, and an unreadable key', async () => {
    const message = /classeur des matrices de déplacements de l’ARTM/
    await expect(readArtmWorkbook(await xlsx({ ...PARTS, 'workbook.xml': workbook.replace('donnees_matrices_plates', 'Matrice') }))).rejects.toThrow(message)
    await expect(readArtmWorkbook(await xlsx({ ...PARTS, 'sheet2.xml': documentation }))).rejects.toThrow(message)
    await expect(readArtmRows(streamOf('<worksheet><sheetData></sheetData></worksheet>'))).rejects.toThrow(message)
    const bad = sheet.replace('<v>1200</v>', '<v>beaucoup</v>')
    await expect(readArtmRows(streamOf(bad), streamOf(sharedStrings))).rejects.toThrow('Ligne 2 de la feuille donnees_matrices_plates illisible : « 1101_1102_10_1_1 ».')
  })
})

describe('Hour profile', () => {
  it('defaults to the weekday profile of the model, 24 shares that add up to 1', () => {
    expect(DEFAULT_HOUR_PROFILE.shares).toHaveLength(24)
    expect(total(DEFAULT_HOUR_PROFILE.shares.map((trips) => ({ trips })))).toBeCloseTo(1, 12)
    const sum = WEEKDAY_PROFILE.reduce((s, w) => s + w, 0)
    DEFAULT_HOUR_PROFILE.shares.forEach((s, h) => expect(s).toBeCloseTo(WEEKDAY_PROFILE[h] / sum, 12))
  })

  it('reads a profile from a file and scales its weights to 1', () => {
    const shares = Array.from({ length: 24 }, (_, h) => (h === 7 ? 3 : h === 17 ? 1 : 0))
    expect(readHourProfile({ name: ' pointe à 7 h ', shares })).toEqual({ name: 'pointe à 7 h', shares: shares.map((s) => s / 4) })
  })

  it('refuses a profile it could not apply', () => {
    const flat = new Array(24).fill(1)
    expect(() => readHourProfile(null)).toThrow('Profil horaire illisible')
    expect(() => readHourProfile({ shares: flat })).toThrow('nom manquant')
    expect(() => readHourProfile({ name: 'x'.repeat(81), shares: flat })).toThrow('nom manquant')
    expect(() => readHourProfile({ name: 'court', shares: flat.slice(1) })).toThrow('24 nombres')
    expect(() => readHourProfile({ name: 'négatif', shares: flat.map((s, h) => (h === 3 ? -1 : s)) })).toThrow('24 nombres')
    expect(() => readHourProfile({ name: 'sans pointe', shares: flat.map((s, h) => (AM_PEAK_HOURS.includes(h) ? 0 : s)) })).toThrow('entre 6 h et 8 h')
    expect(() => readHourProfile({ name: 'pointe seule', shares: flat.map((s, h) => (AM_PEAK_HOURS.includes(h) ? s : 0)) })).toThrow('en dehors')
  })
})

describe('Hour profile of any weights', () => {
  it('refuses the weights that leave a period without a share once divided by their sum', () => {
    for (const shares of VANISHING) expect(() => readHourProfile({ name: 'extrême', shares }), String(shares)).toThrow(NO_SHARE)
  })

  it('returns 24 shares that add up to 1 with both periods, or refuses the profile', async () => {
    await fc.assert(
      fc.property(weightsArb, (weights) => {
        const read = () => readHourProfile({ name: 'aléatoire', shares: weights })
        if (!usable(weights)) return void expect(read).toThrow(NO_SHARE)
        const profile = read()
        expect(profile.shares).toHaveLength(24)
        expect(profile.shares.every((s) => Number.isFinite(s) && s >= 0)).toBe(true)
        expect(total(profile.shares.map((trips) => ({ trips })))).toBeCloseTo(1, 12)
        expect(usable(profile.shares)).toBe(true)
        // A profile that was accepted is accepted when read again.
        expect(() => readHourProfile(profile)).not.toThrow()
      }),
      { numRuns: 1000, examples: VANISHING.map((w): [number[]] => [w]) },
    )
  })
})

describe('Conversion to trafficity-od', () => {
  it('keeps, for each mode, the day and the morning peak of the workbook, on the sectors only', async () => {
    const rows = await readArtmWorkbook(await xlsx())
    const od = artmToOd(rows, ZONES, DEFAULT_HOUR_PROFILE, 2023)
    const day = workbookTotals(rows, 1)
    const peak = workbookTotals(rows, 2)
    expect([...day.keys()].sort()).toEqual(['bike', 'carDriver', 'carPassenger', 'other', 'transit', 'walk'])
    for (const [mode, trips] of day) {
      const ofMode = od.rows.filter((r) => r.mode === mode)
      expect(total(ofMode), mode).toBeCloseTo(trips, 6)
      expect(total(ofMode.filter((r) => AM_PEAK_HOURS.includes(r.hour))), mode).toBeCloseTo(peak.get(mode) ?? 0, 6)
    }
    expect(new Set(od.rows.flatMap((r) => [r.origin, r.destination]))).toEqual(new Set(['1101', '1102', '1103']))
    expect(new Set(od.rows.map((r) => r.purpose))).toEqual(new Set(['tous motifs']))
    // Transit alone and transit with another mode go together.
    const transit = od.rows.filter((r) => r.mode === 'transit' && r.origin === '1101' && r.destination === '1102')
    expect(total(transit)).toBeCloseTo(650, 6)
    // School transport made all its trips in the morning peak.
    expect(od.rows.filter((r) => r.mode === 'other' && r.origin === '1102').every((r) => AM_PEAK_HOURS.includes(r.hour))).toBe(true)
  })

  it('writes a file that the import reads back, named after the survey and the profile', async () => {
    const od = artmToOd(await readArtmWorkbook(await xlsx()), ZONES, DEFAULT_HOUR_PROFILE, 2023)
    expect(od.source).toBe('ARTM, matrices de déplacements 2023, tous motifs ; heures : profil de semaine du modèle')
    const read = parseOdFile(odFileText(od))
    expect(read.zones).toEqual(ZONES)
    expect(read.rows).toEqual(od.rows)
    expect({ source: read.source, year: read.year }).toEqual({ source: od.source, year: 2023 })
  })

  it('applies a given profile: the peak goes to its morning hours, the rest to its other hours', async () => {
    const profile = readHourProfile({ name: 'pointes à 7 h et 17 h', shares: Array.from({ length: 24 }, (_, h) => (h === 7 ? 3 : h === 17 ? 1 : 0)) })
    const od = artmToOd(await readArtmWorkbook(await xlsx()), ZONES, profile, 2018)
    expect(new Set(od.rows.map((r) => r.hour))).toEqual(new Set([7, 17]))
    const car = od.rows.filter((r) => r.origin === '1101' && r.destination === '1102' && r.mode === 'carDriver')
    expect(car.map((r) => [r.hour, r.trips])).toEqual([
      [7, 300],
      [17, 900],
    ])
    expect(od.source).toBe('ARTM, matrices de déplacements 2018, tous motifs ; heures : pointes à 7 h et 17 h')
  })

  it('conserves the day and the peak of every mode, and follows the profile hour by hour, for any rows', async () => {
    await fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 30 }), profileArb, (pairs, profile) => {
        // Several rows of one key add up, as in the format.
        const rows = pairs.flat()
        const od = artmToOd(rows, ZONES, profile, 2023)
        const kept = rows.filter((r) => ARTM_MODES[r.mode] && r.purpose === 1 && ['1101', '1102', '1103'].includes(r.origin) && ['1101', '1102', '1103'].includes(r.destination))
        for (const mode of new Set(Object.values(ARTM_MODES))) {
          const ofMode = od.rows.filter((r) => r.mode === mode)
          const source = kept.filter((r) => ARTM_MODES[r.mode] === mode)
          expect(total(ofMode)).toBeCloseTo(total(source.filter((r) => r.period === 1)), 6)
          expect(total(ofMode.filter((r) => AM_PEAK_HOURS.includes(r.hour)))).toBeCloseTo(total(source.filter((r) => r.period === 2)), 6)
        }
        // One row at most per origin, destination, hour and mode.
        expect(new Set(od.rows.map((r) => `${pairKey(r, r.mode)} ${r.hour}`)).size).toBe(od.rows.length)
        const byGroup = new Map<string, number>()
        for (const r of od.rows) {
          expect(r.trips).toBeGreaterThan(0)
          expect(profile.shares[r.hour]).toBeGreaterThan(0)
          expect(r.trips).toBe(Math.round(r.trips * 100) / 100)
          const key = `${r.origin} ${r.destination} ${r.mode} ${AM_PEAK_HOURS.includes(r.hour)}`
          byGroup.set(key, (byGroup.get(key) ?? 0) + r.trips)
        }
        // Within its period, each hour holds its share of the profile, to the hundredth.
        for (const r of od.rows) {
          const hours = AM_PEAK_HOURS.includes(r.hour) ? AM_PEAK_HOURS : DEFAULT_HOUR_PROFILE.shares.map((_, h) => h).filter((h) => !AM_PEAK_HOURS.includes(h))
          const weight = hours.reduce((s, h) => s + profile.shares[h], 0)
          const expected = (byGroup.get(`${r.origin} ${r.destination} ${r.mode} ${AM_PEAK_HOURS.includes(r.hour)}`) ?? 0) * (profile.shares[r.hour] / weight)
          expect(Math.abs(r.trips - expected)).toBeLessThanOrEqual(0.01 + 1e-9)
        }
      }),
      { numRuns: 200 },
    )
  })

  it('rounds each period of a pair and mode to the hundredth, so its day is within 0.01 of the source', async () => {
    const car = (destination: string, day: number, peak: number): ArtmRow[] => [
      { origin: '1101', destination, mode: 10, purpose: 1, period: 1, trips: day },
      { origin: '1101', destination, mode: 10, purpose: 1, period: 2, trips: peak },
    ]
    const threePairs = (day: number) => ['1101', '1102', '1103'].map((d) => car(d, day, 0))
    await fc.assert(
      fc.property(fc.array(fractionalRowArb, { maxLength: 30 }), profileArb, (drawn, profile) => {
        const rows = drawn.flat()
        const od = artmToOd(rows, ZONES, profile, 2023)
        const source = new Map<string, { day: number; peak: number }>()
        // From the smallest up, as the conversion adds them: another order can round a sum to the other hundredth.
        for (const r of [...rows].sort((a, b) => a.trips - b.trips)) {
          const key = pairKey(r, ARTM_MODES[r.mode])
          const pair = source.get(key) ?? { day: 0, peak: 0 }
          pair[r.period === 1 ? 'day' : 'peak'] += r.trips
          source.set(key, pair)
        }
        for (const r of od.rows) {
          expect(source.has(pairKey(r, r.mode))).toBe(true)
          expect(r.trips).toBe(Math.round(r.trips * 100) / 100)
        }
        for (const [key, { day, peak }] of source) {
          const ofPair = od.rows.filter((r) => pairKey(r, r.mode) === key)
          const inPeak = total(ofPair.filter((r) => AM_PEAK_HOURS.includes(r.hour)))
          const rest = total(ofPair.filter((r) => !AM_PEAK_HOURS.includes(r.hour)))
          expect(Math.round(inPeak * 100)).toBe(Math.round(peak * 100))
          expect(Math.round(rest * 100)).toBe(Math.round((day - peak) * 100))
          expect(Math.abs(inPeak - peak)).toBeLessThanOrEqual(0.005 + 1e-8)
          expect(Math.abs(rest - (day - peak))).toBeLessThanOrEqual(0.005 + 1e-8)
          expect(Math.abs(total(ofPair) - day)).toBeLessThanOrEqual(0.01 + 1e-8)
        }
      }),
      { numRuns: 500, examples: [threePairs(0.004), threePairs(12.346), [car('1102', 0.008, 0.004)], [car('1102', 0.012, 0.006)]].map((e): [ArtmRow[][], typeof DEFAULT_HOUR_PROFILE] => [e, DEFAULT_HOUR_PROFILE]) },
    )
  })

  it('converts a pair and mode the same whatever the other pairs, with fractional trips', async () => {
    await fc.assert(
      fc.property(fc.array(fractionalRowArb, { maxLength: 30 }), profileArb, (drawn, profile) => {
        const rows = drawn.flat()
        const all = artmToOd(rows, ZONES, profile, 2023).rows
        for (const key of new Set(rows.map((r) => pairKey(r, ARTM_MODES[r.mode])))) {
          const alone = artmToOd(rows.filter((r) => pairKey(r, ARTM_MODES[r.mode]) === key), ZONES, profile, 2023).rows
          expect(all.filter((r) => pairKey(r, r.mode) === key)).toEqual(alone)
        }
      }),
      { numRuns: 200 },
    )
  })

  it('accepts two codes of one mode added up, in any order, when each has its peak within its day', async () => {
    const codes = fc.constantFrom([20, 30], [50, 60])
    const amounts = fc.tuple(tripsArb, peakShareArb)
    const rowsArb = fc.tuple(codes, amounts, amounts).chain(([[a, b], first, second]) => {
      const rows = ([[a, first], [b, second]] as const).flatMap(([mode, [day, peakShare]]): ArtmRow[] => [
        { origin: '1101', destination: '1102', mode, purpose: 1, period: 1, trips: day },
        { origin: '1101', destination: '1102', mode, purpose: 1, period: 2, trips: day * peakShare },
      ])
      return fc.shuffledSubarray(rows, { minLength: rows.length, maxLength: rows.length })
    })
    await fc.assert(
      fc.property(rowsArb, profileArb, (rows, profile) => {
        expect(() => artmToOd(rows, ZONES, profile, 2023)).not.toThrow()
      }),
      { numRuns: 1000 },
    )
  })

  /** Rows of one pair and mode: one for each value of the day, then one for each value of the morning peak. */
  const carRows = (day: number[], peak: number[]): ArtmRow[] =>
    [day, peak].flatMap((values, k) => values.map((trips) => ({ origin: '1101', destination: '1102', mode: 10, purpose: 1, period: k + 1, trips })))
  const convert = (day: number[], peak: number[], profile = DEFAULT_HOUR_PROFILE) => artmToOd(carRows(day, peak), ZONES, profile, 2023).rows
  const shuffled = <T>(values: T[]) => fc.shuffledSubarray(values, { minLength: values.length, maxLength: values.length })
  // From the smallest up, as the conversion adds them.
  const sum = (values: number[]) => [...values].sort((a, b) => a - b).reduce((s, v) => s + v, 0)
  const MAX_TRIPS = 1e12

  it('accepts a morning peak equal to its day on paper, all of it from 6 h to 8 h 59', () => {
    const cases: [number[], number[], number][] = [
      [[0.3, 0.2, 0.1], [0.1, 0.2, 0.3], 0.6],
      [[0.3], [0.1, 0.2], 0.3],
    ]
    for (const [day, peak, trips] of cases) {
      const rows = convert(day, peak)
      expect(rows.every((r) => AM_PEAK_HOURS.includes(r.hour))).toBe(true)
      expect(total(rows)).toBeCloseTo(trips, 10)
    }
  })

  it('accepts the same fractions of a repeated key as day and as peak, in two orders', async () => {
    const orders = fc.array(tripsArb, { minLength: 3, maxLength: 8 }).chain((values) => fc.tuple(shuffled(values), shuffled(values)))
    await fc.assert(
      fc.property(orders, ([day, peak]) => {
        expect(() => convert(day, peak)).not.toThrow()
      }),
      { numRuns: 1000, examples: [[[[0.3, 0.2, 0.1], [0.1, 0.2, 0.3]]]] },
    )
  })

  it('writes no negative row and keeps a pair within 0.01 of its day when the peak makes up the whole day', async () => {
    // Thousandths: the day written as one row or as its parts is the same number on paper, rarely in floating point.
    const part = fc.oneof(fc.integer({ min: 0, max: 25_000_000 }), fc.integer({ min: 0, max: (MAX_TRIPS / 8) * 1000 }))
    const split = fc.array(part, { minLength: 2, maxLength: 8 }).chain((parts) =>
      fc.record({
        day: fc.oneof(fc.constant([sum(parts) / 1000] as number[]), shuffled(parts.map((p) => p / 1000))),
        peak: shuffled(parts.map((p) => p / 1000)),
      }),
    )
    await fc.assert(
      fc.property(split, profileArb, ({ day, peak }, profile) => {
        const rows = convert(day, peak, profile)
        for (const r of rows) expect(r.trips).toBeGreaterThan(0)
        expect(Math.abs(total(rows) - sum(day))).toBeLessThanOrEqual(0.01)
      }),
      { numRuns: 500, examples: [[{ day: [0.3], peak: [0.1, 0.2] }, DEFAULT_HOUR_PROFILE]] },
    )
  })

  it('refuses a peak that exceeds its day by 0.01 or more, for days up to the limit', async () => {
    const over = fc
      .array(fc.oneof(fc.double({ min: 0, max: 25_000, noNaN: true }), fc.double({ min: 0, max: (MAX_TRIPS - 1000) / 8, noNaN: true })), { minLength: 1, maxLength: 8 })
      .chain((day) => fc.tuple(fc.constant(day), shuffled(day), fc.oneof(fc.constant(0.01), fc.double({ min: 0.01, max: 1000, noNaN: true }))))
    await fc.assert(
      fc.property(over, ([day, again, excess]) => {
        expect(() => convert(day, [...again, excess])).toThrow(/^De 1101 à 1102 \(carDriver\) : la pointe du matin \(.+\) dépasse la journée \(.+\)\.$/)
      }),
      { numRuns: 500, examples: [[[[200_000], [200_000], 0.01]], [[[MAX_TRIPS - 1], [MAX_TRIPS - 1], 1]]] },
    )
  })

  it('converts the same set of rows whatever the order of the source rows', async () => {
    const drawn = fc.array(fractionalRowArb, { maxLength: 30 }).chain((pairs) => fc.tuple(fc.constant(pairs.flat()), shuffled(pairs.flat())))
    const asSet = (rows: ArtmRow[]) => artmToOd(rows, ZONES, DEFAULT_HOUR_PROFILE, 2023).rows.map((r) => JSON.stringify(r)).sort()
    // 0.001 + 0.003 + 0.051 sits on a half hundredth.
    const boundary = [0.001, 0.003, 0.051]
    await fc.assert(
      fc.property(drawn, ([rows, other]) => {
        expect(asSet(other)).toEqual(asSet(rows))
      }),
      { numRuns: 500, examples: [[[carRows(boundary, []), carRows([0.001, 0.051, 0.003], [])]]] },
    )
  })

  const TOO_MANY = /^De 1101 à 1102 \(carDriver\) : (la journée|la pointe du matin) \(.+\) dépasse la limite de 1\s000\s000\s000\s000 déplacements\.$/
  /** Trips up to the limit, many of them close to it. */
  const acceptedArb = fc.oneof(tripsArb, fc.double({ min: 0, max: MAX_TRIPS, noNaN: true }), fc.double({ min: MAX_TRIPS - 100, max: MAX_TRIPS, noNaN: true }))
  /** Any finite number of trips, zero or greater. */
  const anyTripsArb = fc.oneof(
    acceptedArb,
    fc.double({ min: MAX_TRIPS, max: 2 * MAX_TRIPS, noNaN: true }),
    fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }),
    fc.constantFrom(1e16, 1e24, 1e306, 1e307, 1e308, Number.MAX_VALUE),
  )

  it('refuses trips too large to share by hour, naming the pair, the mode and the limit', () => {
    for (const [day, peak, period] of [
      [[1e307], [], 'la journée'],
      [[1e307], [1e307], 'la journée'],
      [[1e308, 1e308], [], 'la journée'],
      [[1e308, 1e308], [1e308, 1e308], 'la journée'],
      [[1e306], [], 'la journée'],
      [[MAX_TRIPS, 1], [], 'la journée'],
      [[10], [1e13], 'la pointe du matin'],
    ] as const) {
      const convert = () => artmToOd(carRows([...day], [...peak]), ZONES, DEFAULT_HOUR_PROFILE, 2023)
      expect(convert, `${day} / ${peak}`).toThrow(TOO_MANY)
      expect(convert, `${day} / ${peak}`).toThrow(`: ${period} (`)
    }
    expect(() => artmToOd(carRows([MAX_TRIPS], [MAX_TRIPS]), ZONES, DEFAULT_HOUR_PROFILE, 2023)).not.toThrow()
  })

  it('refuses, or writes finite positive rows that the import reads back, for any finite trips', async () => {
    const values = fc.array(anyTripsArb, { maxLength: 4 })
    await fc.assert(
      fc.property(values, values, profileArb, (day, peak, profile) => {
        let od
        try {
          od = artmToOd(carRows(day, peak), ZONES, profile, 2023)
        } catch (error) {
          const over = sum(day) > MAX_TRIPS || sum(peak) > MAX_TRIPS
          expect((error as Error).message).toMatch(over ? TOO_MANY : /la pointe du matin \(.+\) dépasse la journée/)
          return
        }
        expect(sum(day)).toBeLessThanOrEqual(MAX_TRIPS)
        expect(sum(peak)).toBeLessThanOrEqual(MAX_TRIPS)
        for (const r of od.rows) expect(Number.isFinite(r.trips) && r.trips > 0).toBe(true)
        // The format refuses a matrix without rows: nothing to read back when the pair has no trips.
        if (od.rows.length > 0) expect(parseOdFile(odFileText(od)).rows).toEqual(od.rows)
      }),
      // On a failure, no shrinking: some huge values would never finish converting without the limit.
      { numRuns: 1000, endOnFailure: true, examples: [[[1e307], [], DEFAULT_HOUR_PROFILE], [[1e308, 1e308], [1e308, 1e308], DEFAULT_HOUR_PROFILE]] },
    )
  })

  // `spread` throws when the hundredths it has left to hand out fall outside 0 to the number of hours: this run also checks that.
  it('gives each period of an accepted pair its total rounded to the hundredth, up to the limit', async () => {
    const accepted = fc.tuple(acceptedArb, peakShareArb).map(([day, share]) => ({ day, peak: Math.min(day, day * share) }))
    await fc.assert(
      fc.property(accepted, profileArb, ({ day, peak }, profile) => {
        const rows = artmToOd(carRows([day], [peak]), ZONES, profile, 2023).rows
        // Counted in whole hundredths, exact up to 2^53: no tolerance on the sum of a period.
        const cents = (inPeak: boolean) => sum(rows.filter((r) => AM_PEAK_HOURS.includes(r.hour) === inPeak).map((r) => Math.round(r.trips * 100)))
        expect(cents(true)).toBe(Math.round(peak * 100))
        expect(cents(false)).toBe(Math.round((day - peak) * 100))
        // In trips: half a hundredth of rounding, plus the floating-point error of a value near the limit.
        expect(Math.abs(cents(true) / 100 - peak)).toBeLessThanOrEqual(0.005 + 4 * Number.EPSILON * day)
        expect(Math.abs(cents(false) / 100 - (day - peak))).toBeLessThanOrEqual(0.005 + 4 * Number.EPSILON * day)
      }),
      { numRuns: 2000, examples: [[{ day: MAX_TRIPS, peak: 0 }, DEFAULT_HOUR_PROFILE], [{ day: MAX_TRIPS, peak: MAX_TRIPS }, DEFAULT_HOUR_PROFILE]] },
    )
  })

  it('is never refused because of a row it leaves out, whatever its trips', async () => {
    const base = { origin: '1101', destination: '1102', mode: 10, purpose: 1, period: 1 }
    const leftOut = fc
      .tuple(
        fc.oneof(
          fc.constantFrom<Partial<ArtmRow>>({ origin: 'Pm23' }, { destination: 'ht' }, { mode: 100 }, { mode: 99 }),
          fc.integer({ min: 2, max: 5 }).map((purpose) => ({ purpose })),
          fc.integer({ min: 3, max: 6 }).map((period) => ({ period })),
        ),
        fc.constantFrom(1, 2),
        anyTripsArb,
      )
      .map(([out, period, trips]): ArtmRow => ({ ...base, period, ...out, trips }))
    const kept = carRows([100], [40])
    const expected = artmToOd(kept, ZONES, DEFAULT_HOUR_PROFILE, 2023)
    await fc.assert(
      fc.property(fc.array(leftOut, { maxLength: 10 }), (others) => {
        expect(artmToOd([...others, ...kept, ...others], ZONES, DEFAULT_HOUR_PROFILE, 2023)).toEqual(expected)
      }),
      { numRuns: 500, examples: [[[{ ...base, mode: 100, trips: Number.MAX_VALUE }]]] },
    )
  })

  it('refuses a pair whose morning peak exceeds its day', () => {
    const rows: ArtmRow[] = [
      { origin: '1101', destination: '1102', mode: 10, purpose: 1, period: 1, trips: 10 },
      { origin: '1101', destination: '1102', mode: 10, purpose: 1, period: 2, trips: 12 },
    ]
    expect(() => artmToOd(rows, ZONES, DEFAULT_HOUR_PROFILE, 2023)).toThrow('De 1101 à 1102 (carDriver) : la pointe du matin (12) dépasse la journée (10).')
  })
})

describe('Selection of a study area', () => {
  it('keeps the rows with an end in a zone that meets the box, and the zones they name', async () => {
    const rows = await readArtmWorkbook(await xlsx())
    const near1103 = selectArea(rows, ZONES, [-73.495, 45.605, -73.494, 45.606])
    expect(near1103.zones.map((z) => z.id)).toEqual(['1101', '1102', '1103'])
    expect(near1103.rows.every((r) => r.origin === '1103' || r.destination === '1103')).toBe(true)
    expect(near1103.rows.map((r) => `${r.origin}_${r.destination}_${r.mode}_${r.period}`).sort()).toEqual(
      ['1101_1103_10_1', '1102_1103_11_1', '1102_1103_11_2', '1103_1101_13_1', '1103_1101_13_2', '1103_1103_60_1'].sort(),
    )
    const away = selectArea(rows, ZONES, [-72, 46, -71.9, 46.1])
    expect(away).toEqual({ rows: [], zones: [] })
  })

  it('keeps, in the converted matrix, every row the import of that box would keep', async () => {
    await fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 20 }), fc.double({ min: -73.61, max: -73.48, noNaN: true }), fc.double({ min: 45.49, max: 45.62, noNaN: true }), (pairs, lon, lat) => {
        const rows = pairs.flat()
        const box: [number, number, number, number] = [lon, lat, lon + 0.005, lat + 0.005]
        const all = artmToOd(rows, ZONES, DEFAULT_HOUR_PROFILE, 2023)
        const part = selectArea(rows, ZONES, box)
        const near = artmToOd(part.rows, part.zones, DEFAULT_HOUR_PROFILE, 2023)
        const meets = (z: OdZone) => z.ring[0][0] <= box[2] && box[0] <= z.ring[2][0] && z.ring[0][1] <= box[3] && box[1] <= z.ring[2][1]
        const inside = new Set(ZONES.filter(meets).map((z) => z.id))
        expect(near.rows).toEqual(all.rows.filter((r) => inside.has(r.origin) || inside.has(r.destination)))
      }),
      { numRuns: 200 },
    )
  })

  it('drops no zone and no row when the box grows', async () => {
    const lon = fc.double({ min: -73.61, max: -73.48, noNaN: true })
    const lat = fc.double({ min: 45.49, max: 45.62, noNaN: true })
    const side = fc.double({ min: 1e-6, max: 0.1, noNaN: true })
    const grow = fc.oneof(fc.constant(0), fc.double({ min: 0, max: 0.1, noNaN: true }))
    await fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 20 }), fc.tuple(lon, lat, side, side), fc.tuple(grow, grow, grow, grow), (pairs, [w, s, dx, dy], [left, down, right, up]) => {
        const rows = pairs.flat()
        const small = selectArea(rows, ZONES, [w, s, w + dx, s + dy])
        const large = selectArea(rows, ZONES, [w - left, s - down, w + dx + right, s + dy + up])
        expect(large.zones).toEqual(expect.arrayContaining(small.zones))
        const kept = new Set(large.rows)
        expect(small.rows.every((r) => kept.has(r))).toBe(true)
      }),
      { numRuns: 500 },
    )
  })
})

describe('Limits of the format', () => {
  it('says which limit a converted matrix exceeds', () => {
    expect(oversize(OD_MAX_ZONES, OD_MAX_ROWS, OD_MAX_TEXT_BYTES)).toBeNull()
    expect(oversize(OD_MAX_ZONES + 1, 10, 10)).toMatch(/5\s000 au plus/)
    expect(oversize(168, 1_014_480, 10)).toMatch(/^La matrice compte 1\s014\s480 lignes ; un fichier en accepte 500\s000 au plus\.$/)
    expect(oversize(168, 10, OD_MAX_TEXT_BYTES + 3 * 1024 * 1024)).toBe('Le fichier pèserait 23,0 Mo ; Trafficity en lit 20 Mo au plus.')
  })
})

describe('XML entities', () => {
  const INHERITED = Object.getOwnPropertyNames(Object.prototype)
  /** A sheet of one row whose key starts with `origin`, written as raw XML. */
  const read = (origin: string) =>
    readArtmRows(streamOf(`<worksheet><sheetData><row><c t="str"><v>id</v></c><c t="str"><v>pond</v></c></row><row><c t="str"><v>${origin}_2_10_1_1</v></c><c><v>1</v></c></row></sheetData></worksheet>`))

  it('leaves an entity named after an Object.prototype property as it is', async () => {
    for (const name of INHERITED) {
      const origin = `a&${name};b`
      // A name with `_` splits the key apart: the refusal then quotes the text as read.
      if (name.includes('_')) await expect(read(origin), name).rejects.toThrow(`« ${origin}_2_10_1_1 »`)
      else expect((await read(origin))[0].origin, name).toBe(origin)
    }
  })

  it('replaces the five XML entities and leaves any other named one', async () => {
    const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    const name = fc.oneof(fc.constantFrom(...Object.keys(entities), ...INHERITED.filter((n) => !n.includes('_'))), fc.stringMatching(/^[a-zA-Z]{1,12}$/))
    await fc.assert(
      fc.property(name, async (drawn) => {
        const written = `a&${drawn};b`
        expect((await read(written))[0].origin).toBe(Object.hasOwn(entities, drawn) ? `a${entities[drawn]}b` : written)
      }),
      { examples: [...Object.keys(entities), 'constructor', 'toString'].map((n): [string] => [n]) },
    )
  })

  const LIMIT = 0x10ffff
  const OUT_OF_UNICODE = ['&#9999999999;', '&#1114112;', '&#x110000;', `&#${'9'.repeat(400)};`]
  /** A numeric reference to `n`: decimal, `&#x` or `&#X`, with optional leading zeros and uppercase hexadecimal digits. */
  const referenceTo = (n: fc.Arbitrary<bigint>) =>
    fc
      .record({ n, prefix: fc.constantFrom('', 'x', 'X'), zeros: fc.nat(4), upper: fc.boolean() })
      .map(({ n, prefix, zeros, upper }) => {
        const digits = n.toString(prefix ? 16 : 10)
        return { n, written: `&#${prefix}${'0'.repeat(zeros)}${upper ? digits.toUpperCase() : digits};` }
      })

  it('decodes a numeric reference up to 0x10FFFF and leaves any higher one as written', async () => {
    const near = fc.bigInt({ min: BigInt(LIMIT - 100), max: BigInt(LIMIT + 100) })
    const any = fc.oneof(fc.bigInt({ min: 0n, max: BigInt(LIMIT) }), near, fc.bigInt({ min: BigInt(LIMIT + 1), max: 10n ** 400n }))
    const examples = [`&#${LIMIT};`, '&#x10FFFF;', ...OUT_OF_UNICODE].map((written): [{ n: bigint; written: string }] => [
      { written, n: BigInt(written.slice(2, -1).replace(/^x/i, '0x')) },
    ])
    await fc.assert(
      fc.property(referenceTo(any), async ({ n, written }) => {
        const expected = n <= BigInt(LIMIT) ? `a${String.fromCodePoint(Number(n))}b` : `a${written}b`
        // `_` splits the key apart: the refusal then quotes the text as read.
        if (n === 95n) await expect(read(`a${written}b`)).rejects.toThrow(`« ${expected}_2_10_1_1 »`)
        else expect((await read(`a${written}b`))[0].origin).toBe(expected)
      }),
      { examples: [...examples, [{ n: 95n, written: '&#95;' }]], numRuns: 300 },
    )
  })

  it('decodes an escaped text once only', async () => {
    const piece = fc.constantFrom('&', '#', 'x', 'X', ';', '6', '5', 'a', 'amp;', 'lt;', '#65;', '#x41;', '#x110000;')
    const text = fc.array(piece, { minLength: 1, maxLength: 12 }).map((pieces) => pieces.join(''))
    await fc.assert(
      fc.property(text, async (drawn) => {
        expect((await read(drawn.replaceAll('&', '&amp;')))[0].origin).toBe(drawn)
      }),
      { examples: [['&#65;']] },
    )
  })

  it('keeps a reference out of Unicode in a cell value, a shared string and an inline string', async () => {
    const header = '<row><c t="str"><v>id</v></c><c t="str"><v>pond</v></c></row>'
    for (const reference of OUT_OF_UNICODE) {
      const key = `${reference}_2_10_1_1`
      const cells = [`<c t="str"><v>${key}</v></c>`, '<c t="s"><v>0</v></c>', `<c t="inlineStr"><is><t>${key}</t></is></c>`]
      const body = cells.map((cell) => `<row>${cell}<c><v>1</v></c></row>`).join('')
      const rows = await readArtmRows(streamOf(`<worksheet><sheetData>${header}${body}</sheetData></worksheet>`), streamOf(`<sst><si><t>${key}</t></si></sst>`))
      expect(rows.map((r) => r.origin)).toEqual([reference, reference, reference])
    }
  })

  it('keeps a reference out of Unicode in an attribute of the workbook', async () => {
    for (const reference of OUT_OF_UNICODE) {
      // The relation is found only if the reference reads as its own text, written escaped on the other side.
      const rows = await readArtmWorkbook(
        await xlsx({
          ...PARTS,
          'workbook.xml': workbook.replace('r:id="rId3"', `r:id="${reference}"`),
          'workbook.xml.rels': rels.replace('Id="rId3"', `Id="${reference.replace('&', '&amp;')}"`),
        }),
      )
      expect(rows).toHaveLength(42)
    }
  })
})
