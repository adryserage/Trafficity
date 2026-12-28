// Travel matrices published by the ARTM (Autorité régionale de transport métropolitain) for its Origin-Destination surveys of
// the Montréal region, turned into the `trafficity-od` format. The workbook (`pm23_matrice_2b4.xlsx` for 2023) keeps its data in
// the hidden sheet `donnees_matrices_plates`: one row per key `origin_destination_mode_purpose_period` (codes of its sheet
// `dico`) with the weighted trips in the column `pond`. Origins and destinations are survey sectors (four digits) or totals.
import { WEEKDAY_PROFILE } from '../demand'
import { overlaps, ringBox } from '../geo'
import { OD_MAX_ROWS, OD_MAX_TEXT_BYTES, OD_MAX_ZONES, type OdMatrix, type OdMode, type OdRow, type OdZone } from '../od'
import type { Bbox } from '../overpassQueries'
import { readZipText, zipTextStream } from '../zip'

/** Share of the day's trips that start in each hour, from 0 h to 23 h; the 24 shares add up to 1. */
export interface HourProfile {
  name: string
  shares: number[]
}

/** The morning peak of the survey: departures from 6 h to 8 h 59. */
export const AM_PEAK_HOURS = [6, 7, 8]
const OTHER_HOURS = Array.from({ length: 24 }, (_, h) => h).filter((h) => !AM_PEAK_HOURS.includes(h))
export const PROFILE_NAME_MAX = 80

const normalised = (weights: number[]) => {
  const total = weights.reduce((s, w) => s + w, 0)
  return weights.map((w) => w / total)
}

/** The weekday profile the model gives its own trips (`WEEKDAY_PROFILE`), so a converted matrix keeps the rhythm of the rest of the demand. */
export const DEFAULT_HOUR_PROFILE: HourProfile = { name: 'profil de semaine du modèle', shares: normalised(WEEKDAY_PROFILE) }

const groupWeight = (shares: number[], hours: number[]) => hours.reduce((s, h) => s + shares[h], 0)

/** Checks a profile read from a file: a name and 24 weights. Returns it with shares that add up to 1, positive somewhere in the morning peak and somewhere outside it. */
export function readHourProfile(value: unknown): HourProfile {
  const v = value as { name?: unknown; shares?: unknown } | null
  if (typeof v !== 'object' || v === null) throw new Error('Profil horaire illisible : un objet JSON { "name": …, "shares": [24 nombres] } est attendu.')
  if (typeof v.name !== 'string' || v.name.trim() === '' || v.name.length > PROFILE_NAME_MAX) throw new Error(`Profil horaire : nom manquant ou de plus de ${PROFILE_NAME_MAX} caractères.`)
  const shares = v.shares
  if (!Array.isArray(shares) || shares.length !== 24 || shares.some((s) => typeof s !== 'number' || !Number.isFinite(s) || s < 0)) {
    throw new Error('Profil horaire : « shares » doit compter 24 nombres positifs ou nuls, de 0 h à 23 h.')
  }
  // Checked once divided by the sum: a tiny weight can come out as 0, and a sum that overflows leaves nothing but zeros.
  const scaled = normalised(shares)
  if (!(groupWeight(scaled, AM_PEAK_HOURS) > 0) || !(groupWeight(scaled, OTHER_HOURS) > 0)) {
    throw new Error('Profil horaire : il faut une part non nulle entre 6 h et 8 h, et une autre en dehors de ces heures.')
  }
  return { name: v.name.trim(), shares: scaled }
}

/** One row of the sheet `donnees_matrices_plates`, with the codes of the sheet `dico`. */
export interface ArtmRow {
  origin: string
  destination: string
  mode: number
  purpose: number
  period: number
  trips: number
}

export const ARTM_SHEET = 'donnees_matrices_plates'
const NOT_ARTM = `Ce fichier n’est pas le classeur des matrices de déplacements de l’ARTM : feuille « ${ARTM_SHEET} » absente ou sans colonnes « id » et « pond ».`
const PERIOD_DAY = 1
const PERIOD_AM_PEAK = 2
const ALL_PURPOSES = 1
const PURPOSE = 'tous motifs'
/** Most trips of a pair and mode in one period: in hundredths, still well under 2^53, beyond which `spread` cannot count them. */
const MAX_TRIPS = 1e12

/**
 * Modes of the workbook as modes of the format. Transit alone (20) and transit with another mode (30) are both transit;
 * school transport (50) runs no public line and goes with the other modes (60). 100, all modes, is their sum: left out.
 */
export const ARTM_MODES: Readonly<Record<number, OdMode>> = { 10: 'carDriver', 11: 'carPassenger', 13: 'bike', 14: 'walk', 20: 'transit', 30: 'transit', 50: 'other', 60: 'other' }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
/** A numeric reference above U+10FFFF names no character: it stays as written, like an unknown named entity. */
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== '#') return Object.hasOwn(ENTITIES, e) ? ENTITIES[e] : m
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
    return code <= 0x10ffff ? String.fromCodePoint(code) : m
  })
const textOf = (xml: string) => unescapeXml([...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''))
const attribute = (tag: string, name: string) => {
  const raw = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
  return raw === undefined ? undefined : unescapeXml(raw)
}

/** Calls `each` with every `<tag …>…</tag>` or `<tag …/>` element of an XML text read in chunks, never holding the whole text. */
async function eachElement(stream: ReadableStream<string>, tag: string, each: (xml: string) => void): Promise<void> {
  const open = `<${tag}`
  const close = `</${tag}>`
  const reader = stream.getReader()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (value) buffer += value
      let pos = 0
      for (;;) {
        let start = buffer.indexOf(open, pos)
        // `<row` also starts `<rowBreaks`: the tag name must end there.
        while (start >= 0 && start + open.length < buffer.length && !/[\s>/]/.test(buffer[start + open.length])) start = buffer.indexOf(open, start + 1)
        if (start < 0) {
          pos = Math.max(pos, buffer.length - open.length)
          break
        }
        const tagEnd = buffer.indexOf('>', start)
        if (tagEnd < 0) {
          pos = start
          break
        }
        if (buffer[tagEnd - 1] === '/') {
          each(buffer.slice(start, tagEnd + 1))
          pos = tagEnd + 1
          continue
        }
        const end = buffer.indexOf(close, tagEnd)
        if (end < 0) {
          pos = start
          break
        }
        each(buffer.slice(start, end + close.length))
        pos = end + close.length
      }
      buffer = buffer.slice(pos)
      if (done) return
    }
  } catch (error) {
    await reader.cancel()
    throw error
  }
}

const columnIndex = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1

/** Values of the cells of a `<row>`, by column (0 for A). */
function rowCells(xml: string, strings: string[]): Map<number, string> {
  const cells = new Map<number, string>()
  let next = 0
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = /\sr="([A-Z]+)[0-9]*"/.exec(m[1])?.[1]
    const col = ref ? columnIndex(ref) : next
    next = col + 1
    const type = attribute(m[1], 't')
    const inner = m[2] ?? ''
    const raw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
    const value = type === 'inlineStr' ? textOf(inner) : raw === undefined ? undefined : type === 's' ? strings[Number(raw)] : unescapeXml(raw)
    if (value !== undefined) cells.set(col, value)
  }
  return cells
}

/** Reads the sheet `donnees_matrices_plates` as it streams out of the workbook, with its table of shared strings when the cells use one. */
export async function readArtmRows(sheet: ReadableStream<string>, sharedStrings?: ReadableStream<string>): Promise<ArtmRow[]> {
  const strings: string[] = []
  if (sharedStrings) await eachElement(sharedStrings, 'si', (xml) => strings.push(textOf(xml)))
  const rows: ArtmRow[] = []
  let idColumn = -1
  let tripsColumn = -1
  let line = 0
  await eachElement(sheet, 'row', (xml) => {
    line++
    const cells = rowCells(xml, strings)
    if (line === 1) {
      for (const [col, v] of cells) {
        if (v.trim() === 'id') idColumn = col
        if (v.trim() === 'pond') tripsColumn = col
      }
      if (idColumn < 0 || tripsColumn < 0) throw new Error(NOT_ARTM)
      return
    }
    const id = cells.get(idColumn)
    if (id === undefined) return
    const parts = id.split('_')
    const trips = Number(cells.get(tripsColumn) ?? NaN)
    if (parts.length !== 5 || parts.some((p) => p === '') || !Number.isFinite(trips) || trips < 0) throw new Error(`Ligne ${line} de la feuille ${ARTM_SHEET} illisible : « ${id} ».`)
    rows.push({ origin: parts[0], destination: parts[1], mode: Number(parts[2]), purpose: Number(parts[3]), period: Number(parts[4]), trips })
  })
  if (idColumn < 0) throw new Error(NOT_ARTM)
  return rows
}

/** Finds the sheet `donnees_matrices_plates` of an ARTM workbook (`.xlsx`) and reads it. */
export async function readArtmWorkbook(buffer: ArrayBuffer): Promise<ArtmRow[]> {
  const parts = await readZipText(buffer, (name) => name === 'workbook.xml' || name === 'workbook.xml.rels')
  const sheet = [...(parts['workbook.xml'] ?? '').matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]).find((tag) => attribute(tag, 'name') === ARTM_SHEET)
  const id = sheet && attribute(sheet, 'r:id')
  const relation = id && [...(parts['workbook.xml.rels'] ?? '').matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((tag) => attribute(tag, 'Id') === id)
  const target = relation && attribute(relation, 'Target')
  const stream = target ? zipTextStream(buffer, target.split('/').pop() ?? '') : null
  if (!stream) throw new Error(NOT_ARTM)
  return readArtmRows(stream, zipTextStream(buffer, 'sharedStrings.xml') ?? undefined)
}

/**
 * Keeps what a study area can use, as the import of a matrix does (`clipOdMatrix`): the rows with an end in a zone whose box
 * meets `box`. Returns them with the zones to write: those that meet the box and those the kept rows name.
 */
export function selectArea(rows: ArtmRow[], zones: OdZone[], box: Bbox): { rows: ArtmRow[]; zones: OdZone[] } {
  const near = new Set(zones.filter((z) => overlaps(ringBox(z.ring), box)).map((z) => z.id))
  const kept = rows.filter((r) => near.has(r.origin) || near.has(r.destination))
  const named = new Set(kept.flatMap((r) => [r.origin, r.destination]))
  return { rows: kept, zones: zones.filter((z) => near.has(z.id) || named.has(z.id)) }
}

/** By how much a morning peak may exceed its day, for the error of adding fractions: this share of the day, 0.001 trip at most. */
const PEAK_TOLERANCE = 1e-12
const PEAK_EXCESS_MAX = 0.001

/** Adds from the smallest up (sorting `trips` in place), so that the sum does not depend on the order of the source rows. */
const sumAscending = (trips: number[]) => trips.sort((a, b) => a - b).reduce((s, t) => s + t, 0)

/** Splits `total` among `hours` by their share in the profile, in hundredths: the parts add up to `total` rounded to the hundredth. */
function spread(total: number, hours: number[], shares: number[]): [number, number][] {
  const cents = Math.round(total * 100)
  if (cents === 0) return []
  const weight = groupWeight(shares, hours)
  if (!(weight > 0)) throw new Error('Profil horaire sans part dans une période qui a des déplacements.')
  const exact = hours.map((h) => (cents * shares[h]) / weight)
  const parts = exact.map(Math.floor)
  let left = cents - parts.reduce((s, p) => s + p, 0)
  if (!(left >= 0 && left <= hours.length)) throw new Error(`Répartition par heure impossible : ${left} centièmes à distribuer sur ${hours.length} heures.`)
  const order = exact.map((v, k) => [v - parts[k], k]).sort((a, b) => b[0] - a[0])
  for (let i = 0; left > 0; i++, left--) parts[order[i % order.length][1]]++
  return hours.map((h, k) => [h, parts[k]])
}

/**
 * The matrix of the workbook between `zones`, all purposes together, by hour. The workbook gives a day (24 h) and a morning
 * peak (6 h to 8 h 59) per pair of zones and mode: the peak is shared among 6 h, 7 h and 8 h, the rest of the day among the
 * other hours, each by its share in `profile`. Rows with an end outside `zones` (totals, outside of the survey) are left out.
 *
 * Trips are rounded to the hundredth per pair, mode and period (6 h to 8 h 59; the rest of the day), never over a whole mode:
 * the rows of a pair do not depend on the other pairs kept, hence not on the box of the study area. Each period of a pair is
 * within 0.005 of its source and its day within 0.01, so over n pairs the total of a mode is within n × 0.005 in the morning
 * peak and n × 0.01 on the day (floating-point error aside). Whole trips, as in the published workbooks, are kept exactly.
 *
 * Rows of one pair, mode and period add up to the same sum in any order. A peak over its day by no more than the error of
 * adding fractions (`PEAK_TOLERANCE`, `PEAK_EXCESS_MAX`) is accepted and leaves nothing to the other hours; a larger one is
 * refused.
 *
 * A pair and mode whose day or morning peak, its rows added up, exceeds `MAX_TRIPS` (10^12) is refused. Rows left out count
 * for nothing there.
 */
export function artmToOd(rows: ArtmRow[], zones: OdZone[], profile: HourProfile, year: number): OdMatrix {
  const ids = new Set(zones.map((z) => z.id))
  const pairs = new Map<string, { origin: string; destination: string; mode: OdMode; day: number[]; peak: number[] }>()
  for (const r of rows) {
    const mode = ARTM_MODES[r.mode]
    if (!mode || r.purpose !== ALL_PURPOSES || (r.period !== PERIOD_DAY && r.period !== PERIOD_AM_PEAK) || !ids.has(r.origin) || !ids.has(r.destination)) continue
    const key = `${r.origin}\n${r.destination}\n${mode}`
    let pair = pairs.get(key)
    if (!pair) pairs.set(key, (pair = { origin: r.origin, destination: r.destination, mode, day: [], peak: [] }))
    if (r.period === PERIOD_DAY) pair.day.push(r.trips)
    else pair.peak.push(r.trips)
  }
  const out: OdRow[] = []
  for (const { origin, destination, mode, ...terms } of pairs.values()) {
    const day = sumAscending(terms.day)
    const peak = sumAscending(terms.peak)
    // `!(… <= …)` also refuses a sum that is not a number.
    for (const [period, trips] of [['la journée', day], ['la pointe du matin', peak]] as const) {
      if (!(trips <= MAX_TRIPS)) throw new Error(`De ${origin} à ${destination} (${mode}) : ${period} (${trips}) dépasse la limite de ${MAX_TRIPS.toLocaleString('fr-CA')} déplacements.`)
    }
    if (peak - day > Math.min(day * PEAK_TOLERANCE, PEAK_EXCESS_MAX)) throw new Error(`De ${origin} à ${destination} (${mode}) : la pointe du matin (${peak}) dépasse la journée (${day}).`)
    for (const [hour, cents] of [...spread(peak, AM_PEAK_HOURS, profile.shares), ...spread(Math.max(0, day - peak), OTHER_HOURS, profile.shares)]) {
      if (cents > 0) out.push({ origin, destination, hour, purpose: PURPOSE, mode, trips: cents / 100 })
    }
  }
  return { source: `ARTM, matrices de déplacements ${year}, ${PURPOSE} ; heures : ${profile.name}`, year, importedAt: '', zones, rows: out }
}

/** The text of a `trafficity-od` file (docs/format-od.md) holding `od`. */
export const odFileText = (od: OdMatrix) => JSON.stringify({ format: 'trafficity-od', version: 1, source: od.source, year: od.year, zones: od.zones, rows: od.rows })

/** Why a file of `zones`, `rows` and `bytes` would not import, or null when it would. */
export function oversize(zones: number, rows: number, bytes: number): string | null {
  const n = (v: number) => v.toLocaleString('fr-CA')
  if (zones > OD_MAX_ZONES) return `La matrice compte ${n(zones)} zones ; un fichier en accepte ${n(OD_MAX_ZONES)} au plus.`
  if (rows > OD_MAX_ROWS) return `La matrice compte ${n(rows)} lignes ; un fichier en accepte ${n(OD_MAX_ROWS)} au plus.`
  if (bytes > OD_MAX_TEXT_BYTES) return `Le fichier pèserait ${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo ; Trafficity en lit ${OD_MAX_TEXT_BYTES / 1024 / 1024} Mo au plus.`
  return null
}
