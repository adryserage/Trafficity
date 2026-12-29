import { isDay } from './communityCounts'
import { LocalProjection, PointIndex, polylineLengthM, polylineMidpoint } from './geo'
import type { ScenarioNetwork } from './graph'
import { inStudyArea, studyCells } from './studyArea'
import { COMPASS, MODES, TURN_SUFFIX, type ApproachFit, type CalibrationFactors, type Compass, type CountSite, type EdgeSection, type LngLat, type Mode, type SiteFit, type TurnFit, type TurnResult } from './types'

type Bbox = [number, number, number, number]

/** Every possible position, limits included. NaN and infinities are outside. */
const WORLD: Bbox = [-180, -90, 180, 90]

const inBbox = ([w, s, e, n]: Bbox, lon: number, lat: number) => lon >= w && lon <= e && lat >= s && lat <= n

/** Splits one CSV line, honouring double-quoted fields. */
export function splitCsvLine(line: string, separator = ','): string[] {
  if (!line.includes('"')) return line.split(separator)
  const out: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === separator) {
      out.push(field)
      field = ''
    } else field += c
  }
  out.push(field)
  return out
}

export function csvRows(text: string): { header: string[]; rows: string[][]; separator: string } {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '')
  // A text without any line gets a header without columns: each reader then says which ones it expects.
  const first = lines[0] ?? ''
  const separator = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : ','
  const header = splitCsvLine(first, separator).map((h) => h.trim())
  return { header, rows: lines.slice(1).map((l) => splitCsvLine(l, separator)), separator }
}

// Number('') is 0: a blank cell is a missing value, not a zero.
const num = (cell = '') => (cell.trim() === '' ? NaN : Number(cell))

const MONTREAL_MOVEMENTS = ['NBLT', 'NBT', 'NBRT', 'SBLT', 'SBT', 'SBRT', 'EBLT', 'EBT', 'EBRT', 'WBLT', 'WBT', 'WBRT']
/** Code_Banque to mode: autos and motos count as cars, camions porteurs (15) and articulés (16) as trucks. */
const MONTREAL_MODE: Record<string, Mode> = { '0': 'car', '15': 'truck', '16': 'truck', '17': 'car', '11': 'bike', '12': 'transit' }
/** Counted for no mode and completes no quarter hour, but its rows still make the campaign, and so the site. */
const MONTREAL_PEDESTRIANS = '10'

/** The day of a Date cell: a real AAAA-MM-JJ, alone or followed by a time after `T` or a space. '' for anything else. */
function campaignDay(cell: string): string {
  const day = /^(\d{4}-\d{2}-\d{2})(?:[T ]\d{1,2}:\d{2}.*)?$/.exec(cell)?.[1]
  return day && isDay(day) ? day : ''
}

export const MONTREAL_COUNTS_URL =
  'https://donnees.montreal.ca/dataset/584de76b-13b9-47ea-af12-0c37b8eb5de5/resource/c1447072-882a-4fec-878c-9dff4bc4b134/download/comptages_vehicules_cyclistes_pietons_2026_2028.csv'

/**
 * Ville de Montréal, « Comptages des véhicules, cyclistes et piétons aux intersections munies de feux ».
 * One row per 15 minutes, vehicle class and count campaign. A campaign is one Id_Reference at one intersection on one date.
 * The three cells that make a campaign, Id_Reference, Id_Intersection and Date, are read without the spaces around them.
 * Keeps the campaign of the latest day per intersection. A campaign whose Date names no day comes after every dated one.
 * Between two of the same day, the highest Id_Reference wins, then the highest Date cell (both as text).
 * Among the counted rows of a campaign, the name is the smallest non-blank one (as text) and the position the smallest (longitude, then latitude).
 * `bbox` keeps or drops whole sites, borders included: a site is inside when that position of its kept campaign is. Rows and older campaigns elsewhere change nothing.
 */
export function parseMontrealCounts(text: string, bbox: Bbox | null): CountSite[] {
  const { header, rows } = csvRows(text)
  const col = (name: string) => {
    const i = header.indexOf(name)
    if (i === -1) throw new Error(`Colonne « ${name} » absente : ce fichier ne suit pas le format des comptages de Montréal.`)
    return i
  }
  const c = {
    ref: col('Id_Reference'),
    intersection: col('Id_Intersection'),
    name: col('Nom_Intersection'),
    date: col('Date'),
    hour: col('Heure'),
    minute: col('Minute'),
    code: col('Code_Banque'),
    lon: col('Longitude'),
    lat: col('Latitude'),
    movements: MONTREAL_MOVEMENTS.map(col),
  }

  interface Campaign {
    ref: string
    intersection: string
    name: string
    date: string
    day: string
    lon: number
    lat: number
    totals: Record<Mode, number[]>
    /** Cars per hour for each movement. */
    turns: Record<string, number[]>
    /** For each mode and hour, the quarters that have a row of that mode. */
    quarters: Record<Mode, Set<number>[]>
    /** Hour, quarter and Code_Banque of each counted row, as one number. */
    seen: Set<number>
    /** Hours where one of them came twice. */
    duplicated: Set<number>
  }
  const campaigns = new Map<string, Campaign>()
  // The rows of a campaign follow each other in the file: the last one found saves most of the lookups.
  let campaign: Campaign | undefined
  const noQuarters = () => Array.from({ length: 24 }, () => new Set<number>())
  // Code_Banque, Heure and Minute each have their own check below; a row may stop before the name.
  const required = [c.ref, c.intersection, c.date, c.lon, c.lat, ...c.movements]
  for (const row of rows) {
    const lon = num(row[c.lon])
    const lat = num(row[c.lat])
    // A row without a readable position within `WORLD` counts for nothing, with or without a bbox.
    if (!inBbox(WORLD, lon, lat)) continue
    // A row cut short of a required column counts for nothing: it would complete a quarter hour with zeros, or make a site without an id or a position.
    // An empty cell is kept, except Id_Intersection below; an empty or unreadable date gives a campaign without a year.
    if (required.some((i) => row[i] === undefined)) continue
    // Id_Intersection names the site: a blank one names none.
    const intersection = row[c.intersection].trim()
    if (intersection === '') continue
    // Checked before the campaign is created: a campaign without any readable quarter hour must not replace an older one.
    const hour = num(row[c.hour])
    if (!(Number.isInteger(hour) && hour >= 0 && hour < 24)) continue
    const minute = num(row[c.minute])
    if (![0, 15, 30, 45].includes(minute)) continue
    // A row of an unknown, empty or missing class counts for nothing either.
    const code = row[c.code] ?? ''
    const mode = Object.hasOwn(MONTREAL_MODE, code) ? MONTREAL_MODE[code] : null
    if (!mode && code !== MONTREAL_PEDESTRIANS) continue
    const ref = row[c.ref].trim()
    const date = row[c.date].trim()
    if (!campaign || campaign.ref !== ref || campaign.intersection !== intersection || campaign.date !== date) {
      // JSON keeps two different triplets apart, whatever their cells hold.
      const id = JSON.stringify([ref, intersection, date])
      campaign = campaigns.get(id) ?? {
        ref,
        intersection,
        name: '',
        date,
        day: campaignDay(date),
        lon,
        lat,
        totals: { car: new Array(24).fill(0), bike: new Array(24).fill(0), transit: new Array(24).fill(0), truck: new Array(24).fill(0) },
        turns: Object.fromEntries(MONTREAL_MOVEMENTS.map((code) => [code, new Array(24).fill(0)])),
        quarters: { car: noQuarters(), bike: noQuarters(), transit: noQuarters(), truck: noQuarters() },
        seen: new Set(),
        duplicated: new Set(),
      }
      campaigns.set(id, campaign)
    }
    // The smallest values, not those of the first row: the order of the file must not matter.
    // A truncated row may stop before the name column.
    const name = row[c.name] ?? ''
    if (name.trim() !== '' && (campaign.name === '' || name < campaign.name)) campaign.name = name
    if (lon < campaign.lon || (lon === campaign.lon && lat < campaign.lat)) {
      campaign.lon = lon
      campaign.lat = lat
    }
    if (!mode) continue
    campaign.quarters[mode][hour].add(minute)
    // `code` is a key of MONTREAL_MODE here, a whole number under 100.
    const key = (hour * 60 + minute) * 100 + Number(code)
    if (campaign.seen.has(key)) campaign.duplicated.add(hour)
    campaign.seen.add(key)
    for (const [k, m] of c.movements.entries()) {
      const value = Number(row[m])
      // A cell that is negative or above `Number.MAX_SAFE_INTEGER` counts for 0, like an unreadable one: the other movements of the row stay.
      // The upper bound keeps the sums and their GEH finite.
      const count = value > 0 && value <= Number.MAX_SAFE_INTEGER ? value : 0
      campaign.totals[mode][hour] += count
      if (mode === 'car') campaign.turns[MONTREAL_MOVEMENTS[k]][hour] += count
    }
  }

  // The first text that differs decides. Two campaigns of one intersection differ by their reference or their Date cell, so the file order never does.
  const supersedes = (a: Campaign, b: Campaign) => {
    if (a.day !== b.day) return a.day > b.day
    if (a.ref !== b.ref) return a.ref > b.ref
    return a.date > b.date
  }
  const latest = new Map<string, Campaign>()
  for (const campaign of campaigns.values()) {
    const current = latest.get(campaign.intersection)
    if (!current || supersedes(campaign, current)) latest.set(campaign.intersection, campaign)
  }
  // Filtered here, not row by row: a bbox must not split a campaign or bring an older one back.
  const wanted = [...latest.values()].filter((k) => !bbox || inBbox(bbox, k.lon, k.lat))
  return wanted.map((k) => {
    // A mode is published when each of the four quarters has one of its rows: another mode's rows say nothing about it.
    // An hour with a row given twice is withheld for every mode: keeping either row would make the total depend on the file order.
    const publish = (mode: Mode, series: number[]) => series.map((total, h) => (k.quarters[mode][h].size === 4 && !k.duplicated.has(h) ? total : null))
    return {
      id: `montreal:${k.intersection}`,
      source: 'montreal' as const,
      name: k.name,
      lon: k.lon,
      lat: k.lat,
      target: 'node' as const,
      hourly: Object.fromEntries(MODES.map((m) => [m, publish(m, k.totals[m])])),
      approaches: Object.fromEntries(
        COMPASS.map((d) => {
          // The first letter of a movement code is its direction of travel: NBLT belongs to N.
          const codes = MONTREAL_MOVEMENTS.filter((code) => code.startsWith(d))
          return [d, publish('car', k.totals.car.map((_, h) => codes.reduce((total, code) => total + k.turns[code][h], 0)))]
        }),
      ),
      daily: null,
      year: Number(k.day.slice(0, 4)) || null,
      ...(k.day && { date: k.day }),
      turns: Object.fromEntries(MONTREAL_MOVEMENTS.map((code) => [code, publish('car', k.turns[code])])),
    }
  })
}

/** WFS query for the MTMD « Débit de circulation » layer. bbox is [west, south, east, north]. */
export function mtmdUrl([w, s, e, n]: Bbox): string {
  const params = new URLSearchParams({
    service: 'wfs',
    version: '2.0.0',
    request: 'getfeature',
    typename: 'ms:circulation_routier',
    srsname: 'EPSG:4326',
    outputformat: 'geojson',
    bbox: `${s},${w},${n},${e},urn:ogc:def:crs:EPSG::4326`,
  })
  return `https://ws.mapserver.transports.gouv.qc.ca/swtq?${params}`
}

interface MtmdFeature {
  id?: number | string | null
  properties: Record<string, string | number | null>
  geometry: { type: 'LineString' | 'MultiLineString'; coordinates: LngLat[] | LngLat[][] } | null
}

/** Latest published DJMA of a section and its year, null when none of the ten years has one. */
function latestDjma(properties: MtmdFeature['properties']): { daily: number; year: number | null } | null {
  for (let k = 1; k <= 10; k++) {
    const value = Number(properties[`val_djma_annee_${k}`])
    // Above `Number.MAX_SAFE_INTEGER` the year is skipped like an unreadable one: a DJMA of 1e308 left the simulation without a car.
    // An infinite year is no year: JSON would write it back as null.
    const year = Number(properties[`djma_annee_${k}`])
    if (value > 0 && value <= Number.MAX_SAFE_INTEGER) return { daily: value, year: Number.isFinite(year) && year !== 0 ? year : null }
  }
  return null
}

/** The lines of a section that have at least one point; none when the section draws nothing. */
const sectionParts = (geometry: NonNullable<MtmdFeature['geometry']>) =>
  (geometry.type === 'LineString' ? [geometry.coordinates as LngLat[]] : (geometry.coordinates as LngLat[][])).filter((part) => part.length > 0)

const isNamed = (value: number | string | null | undefined) => value !== undefined && value !== null && value !== ''

/**
 * Id of a section, from the section alone: `ide_sectn_trafc`, else the feature id, else the lines it draws (`sectionParts`).
 * The two fallbacks have their own prefix, which no numeric `ide_sectn_trafc` can give.
 */
function sectionId(f: MtmdFeature, parts: LngLat[][]): string {
  const own = f.properties.ide_sectn_trafc
  if (isNamed(own)) return `mtmd:${own}`
  return isNamed(f.id) ? `mtmd:id:${f.id}` : `mtmd:trace:${JSON.stringify(parts)}`
}

function sectionName(properties: MtmdFeature['properties']): string {
  const start = String(properties.des_debut_sous_route ?? '').trim()
  const end = String(properties.des_fin_sous_route ?? '').trim()
  return start && end ? `${start} jusqu'à ${end}` : start || end || 'Section MTMD'
}

/** The features of the service's answer that draw a line. Throws a message fit for the user when the answer is not a list of features. */
function mtmdLines(geojson: { features: MtmdFeature[] }): (MtmdFeature & { geometry: NonNullable<MtmdFeature['geometry']> })[] {
  if (!Array.isArray(geojson?.features)) throw new Error('La réponse du service du Ministère n’a pas le format attendu.')
  return geojson.features.filter((f): f is ReturnType<typeof mtmdLines>[number] => Boolean(f?.properties) && Array.isArray(f.geometry?.coordinates))
}

/** Ministère des Transports et de la Mobilité durable, DJMA per road section (both directions). One site per id: the first usable copy. */
export function parseMtmdSections(geojson: { features: MtmdFeature[] }): CountSite[] {
  const sites = new Map<string, CountSite>()
  for (const f of mtmdLines(geojson)) {
    const djma = latestDjma(f.properties)
    if (!djma) continue
    const parts = sectionParts(f.geometry)
    if (!parts.length) continue
    const id = sectionId(f, parts)
    if (sites.has(id)) continue
    const longest = parts.reduce((a, b) => (polylineLengthM(b) > polylineLengthM(a) ? b : a))
    const [lon, lat] = polylineMidpoint(longest)
    sites.set(id, {
      id,
      source: 'mtmd',
      name: sectionName(f.properties),
      lon,
      lat,
      target: 'segment',
      hourly: {},
      daily: djma.daily,
      year: djma.year,
    })
  }
  return [...sites.values()]
}

/**
 * The same sections with their whole geometry, for the volumes entering the sector at its gateways. One section per id: name and DJMA
 * of the first usable copy, lines of every usable copy.
 */
export function parseMtmdEdgeSections(geojson: { features: MtmdFeature[] }): EdgeSection[] {
  const sections = new Map<string, EdgeSection>()
  for (const f of mtmdLines(geojson)) {
    const djma = latestDjma(f.properties)
    if (!djma) continue
    const lines = sectionParts(f.geometry)
    if (!lines.length) continue
    const id = sectionId(f, lines)
    const known = sections.get(id)
    if (known) known.lines = known.lines.concat(lines)
    else sections.set(id, { id, name: sectionName(f.properties), daily: djma.daily, year: djma.year, lines })
  }
  return [...sections.values()]
}

/** Farthest a gateway may sit from a section's line and still take its DJMA: about one carriageway apart on a divided road. */
export const EDGE_SECTION_MAX_M = 40
/** Largest angle between the road at the gateway and the section, so a street crossing a numbered road never takes its DJMA. */
export const EDGE_SECTION_MAX_ANGLE_DEG = 30

/** Total order between sections at the same distance of a gateway, positive when `a` goes first (see `matchEdgeSection`). */
const compareEdgeSections = (a: EdgeSection, b: EdgeSection) => (a.year ?? 0) - (b.year ?? 0) || a.daily - b.daily || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/**
 * The section a road leaving the sector at `at`, heading `headingDeg` (degrees from east, counter-clockwise), lies on:
 * the nearest within `EDGE_SECTION_MAX_M` whose line runs the same way, either direction. Null when none does.
 * At the same distance, whatever the order of `sections` (unique ids): the most recent year (no year last), then the highest DJMA,
 * then the first id in text order.
 */
export function matchEdgeSection(sections: EdgeSection[], at: LngLat, headingDeg: number): EdgeSection | null {
  if (!Number.isFinite(headingDeg)) return null
  const proj = new LocalProjection(at[0], at[1])
  let best: EdgeSection | null = null
  let bestD = EDGE_SECTION_MAX_M
  for (const section of sections) {
    for (const line of section.lines) {
      for (let i = 1; i < line.length; i++) {
        const ax = proj.x(line[i - 1][0])
        const ay = proj.y(line[i - 1][1])
        const bx = proj.x(line[i][0])
        const by = proj.y(line[i][1])
        const dx = bx - ax
        const dy = by - ay
        const len2 = dx * dx + dy * dy
        if (len2 === 0) continue
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
        // `ax + dx` may round away from `bx`: two segments meeting at a vertex must be at the same distance of it.
        const d = t === 1 ? Math.hypot(bx, by) : Math.hypot(ax + t * dx, ay + t * dy)
        if (d > bestD || (d === bestD && best && compareEdgeSections(section, best) <= 0)) continue
        const angle = ((((Math.atan2(dy, dx) * 180) / Math.PI - headingDeg) % 180) + 180) % 180
        // The tolerance absorbs rounding, so that a heading and its opposite agree on a segment exactly at the limit.
        if (Math.min(angle, 180 - angle) > EDGE_SECTION_MAX_ANGLE_DEG + 1e-9) continue
        bestD = d
        best = section
      }
    }
  }
  return best
}

export const pick = (header: string[], names: string[]) => header.findIndex((h) => names.includes(h.toLowerCase()))

/** Generic counts: one row per location, hour and mode. Columns lat, lon, heure, vehicules; optional nom, type (noeud ou segment), mode (auto, velo, bus, camion), date (AAAA or AAAA-MM-JJ, the oldest of the location). Between semicolons, a decimal comma is read as a point. */
export function parseGenericCounts(text: string): CountSite[] {
  const { header, rows, separator } = csvRows(text)
  // Between commas, « 1,234 » in quotes can be a thousand: it stays unreadable.
  const decimal = (cell?: string) => num(separator === ';' ? cell?.replace(',', '.') : cell)
  const lat = pick(header, ['lat', 'latitude'])
  const lon = pick(header, ['lon', 'lng', 'long', 'longitude'])
  const hour = pick(header, ['heure', 'hour', 'h'])
  const count = pick(header, ['vehicules', 'véhicules', 'count', 'volume', 'debit', 'débit', 'comptage'])
  const name = pick(header, ['nom', 'name', 'site'])
  const type = pick(header, ['type', 'cible', 'target'])
  const modeCol = pick(header, ['mode'])
  const dateCol = pick(header, ['date', 'annee', 'année', 'year'])
  if (lat < 0 || lon < 0 || hour < 0 || count < 0) {
    throw new Error('Colonnes attendues : lat, lon, heure, vehicules. En option : nom, type (noeud ou segment), mode (auto, velo, bus ou camion), date (AAAA ou AAAA-MM-JJ).')
  }
  const modeOf = (value: string): Mode => {
    const v = value.toLowerCase()
    if (v.startsWith('cam') || v.startsWith('truck') || v.startsWith('hgv')) return 'truck'
    if (v.startsWith('v') || v.startsWith('bi') || v.startsWith('cycl')) return 'bike'
    if (v.startsWith('bus') || v.startsWith('autobus') || v.startsWith('t')) return 'transit'
    return 'car'
  }
  const sites = new Map<string, CountSite>()
  /** Oldest date of each location, as written. A year sorts before its days, so a year alone wins over them: the count may be older than they say. */
  const dates = new Map<string, string>()
  for (const row of rows) {
    const la = decimal(row[lat])
    const lo = decimal(row[lon])
    const h = Math.floor(decimal(row[hour]))
    const v = decimal(row[count])
    // The upper bound on the count keeps the sums and their GEH finite. NaN fails both comparisons.
    // The position is checked as read: `90.000001` would round to a possible key.
    if (!inBbox(WORLD, lo, la) || !(h >= 0 && h < 24) || !(v >= 0 && v <= Number.MAX_SAFE_INTEGER)) continue
    const key = `${la.toFixed(5)},${lo.toFixed(5)}`
    let site = sites.get(key)
    if (!site) {
      const kind = type >= 0 ? (row[type] ?? '').toLowerCase() : ''
      site = {
        id: `csv:${key}`,
        source: 'csv',
        name: name >= 0 && row[name] ? row[name] : `Point ${key}`,
        lon: lo,
        lat: la,
        target: kind.startsWith('n') || kind.startsWith('i') ? 'node' : 'segment',
        hourly: {},
        daily: null,
        year: null,
      }
      sites.set(key, site)
    }
    const mode = modeCol >= 0 ? modeOf(row[modeCol] ?? '') : 'car'
    const series = (site.hourly[mode] ??= new Array(24).fill(null))
    series[h] = (series[h] ?? 0) + v
    const date = (row[dateCol] ?? '').trim()
    const oldest = dates.get(key)
    if ((/^\d{4}$/.test(date) || isDay(date)) && Number(date.slice(0, 4)) > 0 && (oldest === undefined || date < oldest)) dates.set(key, date)
  }
  for (const [key, date] of dates) {
    const site = sites.get(key)!
    site.year = Number(date.slice(0, 4))
    if (date.length > 4) site.date = date
  }
  return [...sites.values()]
}

export function geh(model: number, observed: number): number {
  if (model + observed === 0) return 0
  return Math.sqrt((2 * (model - observed) ** 2) / (model + observed))
}

export const NODE_RADIUS_M = 60
export const SEGMENT_RADIUS_M = 60

function bearing(a: LngLat, b: LngLat): number {
  return Math.atan2(b[1] - a[1], (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180))
}

export interface SiteMatch {
  siteId: string
  /** Result slots whose volumes add up to what the site measures. */
  slots: number[]
  /** Intersections only: direction of travel of each slot as it enters the node. */
  directions?: Compass[]
  distanceM: number
}

/**
 * The street grid of Montréal is turned 57° from true north: « est » on a count sheet points 57° counter-clockwise
 * from true east (measured on Avenue du Mont-Royal Est).
 */
export const MONTREAL_GRID_ROTATION_DEG = 57
const MONTREAL_GRID_ROTATION = (MONTREAL_GRID_ROTATION_DEG * Math.PI) / 180

/** Cardinal direction of travel from a to b, on a grid turned by `rotation` radians. */
export function compassOf(a: LngLat, b: LngLat, rotation = 0): Compass {
  let angle = bearing(a, b) - rotation
  if (angle > Math.PI) angle -= 2 * Math.PI
  if (angle < -Math.PI) angle += 2 * Math.PI
  if (Math.abs(angle) <= Math.PI / 4) return 'E'
  if (Math.abs(angle) >= (3 * Math.PI) / 4) return 'W'
  return angle > 0 ? 'N' : 'S'
}

export function matchSites(net: ScenarioNetwork, sites: CountSite[]): SiteMatch[] {
  const [w, s, e, n] = net.bbox
  const proj = new LocalProjection((w + e) / 2, (s + n) / 2)
  const usable = net.segments.filter((sg) => sg.status !== 'deleted')
  const incoming: number[][] = Array.from({ length: net.nodes.length }, () => [])
  for (const sg of usable) {
    incoming[sg.to].push(sg.id * 2)
    incoming[sg.from].push(sg.id * 2 + 1)
  }
  const nodeIndex = new PointIndex(net.nodes.map((p) => [p.lon, p.lat] as LngLat), proj)
  const roads = usable.filter((sg) => sg.roadClass !== 'cycleway')
  const segIndex = new PointIndex(roads.map((sg) => polylineMidpoint(sg.coords)), proj)

  const findEdgeStreet = edgeStreetFinder(net)
  const area = studyCells(net)
  return sites.map((site) => {
    const point: LngLat = [site.lon, site.lat]
    if (!inStudyArea(area, site.lon, site.lat)) {
      // A count of the ring is read on the cell's edge street that kept it, whose midpoint is out of reach.
      const edge = findEdgeStreet(site)
      if (edge) {
        const first = edge.segment
        const slots = [first.id * 2, first.id * 2 + 1]
        // A divided road maps as two one-way segments: add the opposite carriageway, as for a count inside the cell.
        if (first.lanesForward === 0 || first.lanesBackward === 0) {
          const heading = bearing(first.coords[0], first.coords[first.coords.length - 1])
          const opposite = edge.others.find((sg) => {
            const c = sg.coords
            const diff = Math.abs(((bearing(c[0], c[c.length - 1]) - heading + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
            return diff > (4 * Math.PI) / 5
          })
          if (opposite) slots.push(opposite.id * 2, opposite.id * 2 + 1)
        }
        return { siteId: site.id, slots, distanceM: edge.distanceM }
      }
    }
    if (site.target === 'node') {
      const hit = nodeIndex.nearest(point, NODE_RADIUS_M, (i) => incoming[i].length >= 3)
      const slots = hit.index === -1 ? [] : incoming[hit.index]
      const rotation = site.source === 'montreal' ? MONTREAL_GRID_ROTATION : 0
      const directions = slots.map((slot) => {
        const c = net.segments[slot >> 1].coords
        return slot & 1 ? compassOf(c[1], c[0], rotation) : compassOf(c[c.length - 2], c[c.length - 1], rotation)
      })
      return { siteId: site.id, slots, directions, distanceM: hit.distanceM }
    }
    const candidates = segIndex.within(point, SEGMENT_RADIUS_M)
    if (candidates.length === 0) return { siteId: site.id, slots: [], distanceM: Infinity }
    const first = roads[candidates[0].index]
    const slots = [first.id * 2, first.id * 2 + 1]
    // A divided road maps as two one-way segments: add the opposite carriageway.
    if (first.lanesForward === 0 || first.lanesBackward === 0) {
      const heading = bearing(first.coords[0], first.coords[first.coords.length - 1])
      const opposite = candidates.slice(1).find(({ index }) => {
        const c = roads[index].coords
        const diff = Math.abs(((bearing(c[0], c[c.length - 1]) - heading + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
        return diff > (4 * Math.PI) / 5
      })
      if (opposite) slots.push(roads[opposite.index].id * 2, roads[opposite.index].id * 2 + 1)
    }
    return { siteId: site.id, slots, distanceM: candidates[0].distanceM }
  })
}

/** A count outside the study area (its cells) must lie this close to the street it is read on. */
export const RING_SITE_MAX_M = 25
/** How far beyond a gateway a street is followed to find the counts read on it. */
export const RING_REACH_M = 300

/**
 * Finds, for a count outside the study area, the street crossing its outer edge (a segment ending at a gateway) it is
 * read on. The limit shared by two cells of a group has no gateway, so no street there is an edge street. Matching is
 * by distance to the street itself, not to its midpoint: a count on a parallel street just outside the area, or an
 * intersection beyond the edge, would otherwise attach to the wrong street and skew the calibration factors shared by
 * every site.
 */
type EdgeSegment = ScenarioNetwork['segments'][number]

function edgeStreetFinder(net: ScenarioNetwork): (site: CountSite) => { segment: EdgeSegment; distanceM: number; others: EdgeSegment[] } | null {
  const [w, s, e, n] = net.bbox
  const proj = new LocalProjection((w + e) / 2, (s + n) / 2)
  // A gateway is the last node inside the cell: extend its street outward to reach counts just beyond the edge.
  const extended = (coords: LngLat[], end: 'from' | 'to'): LngLat[] => {
    const tip = end === 'to' ? coords[coords.length - 1] : coords[0]
    const prev = end === 'to' ? coords[coords.length - 2] : coords[1]
    const dx = proj.x(tip[0]) - proj.x(prev[0])
    const dy = proj.y(tip[1]) - proj.y(prev[1])
    const len = Math.hypot(dx, dy) || 1
    const k = RING_REACH_M / len
    const far: LngLat = [tip[0] + (tip[0] - prev[0]) * k, tip[1] + (tip[1] - prev[1]) * k]
    return end === 'to' ? [...coords, far] : [far, ...coords]
  }
  const edgeStreets = net.segments.flatMap((sg) => {
    if (sg.status === 'deleted' || sg.roadClass === 'cycleway') return []
    const lines: { segment: typeof sg; coords: LngLat[] }[] = []
    if (net.nodes[sg.to].gateway) lines.push({ segment: sg, coords: extended(sg.coords, 'to') })
    if (net.nodes[sg.from].gateway) lines.push({ segment: sg, coords: extended(sg.coords, 'from') })
    return lines
  })
  const distanceM = (site: CountSite, coords: LngLat[]) => {
    const px = proj.x(site.lon)
    const py = proj.y(site.lat)
    let best = Infinity
    for (let i = 1; i < coords.length; i++) {
      const ax = proj.x(coords[i - 1][0])
      const ay = proj.y(coords[i - 1][1])
      const dx = proj.x(coords[i][0]) - ax
      const dy = proj.y(coords[i][1]) - ay
      const len2 = dx * dx + dy * dy
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
      best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)))
    }
    return best
  }
  return (site) => {
    if (site.target !== 'segment') return null
    const near: { segment: EdgeSegment; distanceM: number }[] = []
    for (const line of edgeStreets) {
      const d = distanceM(site, line.coords)
      if (d <= RING_SITE_MAX_M) near.push({ segment: line.segment, distanceM: d })
    }
    if (near.length === 0) return null
    near.sort((a, b) => a.distanceM - b.distanceM)
    return { ...near[0], others: near.slice(1).map((x) => x.segment) }
  }
}

/**
 * The sites of `current` with those of `source` replaced by `incoming`. A site of another source gives way to an incoming
 * one of the same id; the rest keep their order.
 */
export function replaceSourceSites(current: CountSite[], source: CountSite['source'], incoming: CountSite[]): CountSite[] {
  const loaded = new Set(incoming.map((site) => site.id))
  return [...current.filter((site) => site.source !== source && !loaded.has(site.id)), ...incoming]
}

/** Keeps the counts of the study area, plus the counts of the surrounding ring that sit on a street crossing its outer edge. */
export function keepRingSites(net: ScenarioNetwork, sites: CountSite[]): CountSite[] {
  const area = studyCells(net)
  if (sites.every((site) => inStudyArea(area, site.lon, site.lat))) return sites
  const find = edgeStreetFinder(net)
  return sites.filter((site) => inStudyArea(area, site.lon, site.lat) || find(site) !== null)
}

export function fitSites(
  sites: CountSite[],
  matches: SiteMatch[],
  volumes: Record<Mode, Float32Array[]> & { through: Float32Array[] },
): SiteFit[] {
  return sites.map((site, i) => {
    const { slots, directions, distanceM } = matches[i]
    if (slots.length === 0)
      return { siteId: site.id, matched: false, distanceM, model: null, geh: null, gehTruck: null, modelThrough: null, approaches: [] }
    const sum = (series: Float32Array[], picked: number[]) => series.map((v) => picked.reduce((total, slot) => total + (v[slot] || 0), 0))
    const model = { car: sum(volumes.car, slots), bike: sum(volumes.bike, slots), transit: sum(volumes.transit, slots), truck: sum(volumes.truck, slots) }
    const fit = (mode: Mode) => site.hourly[mode]?.map((obs, h) => (obs === null ? null : geh(model[mode][h], obs))) ?? null
    const approaches: ApproachFit[] = []
    if (directions) {
      for (const direction of COMPASS) {
        const picked = slots.filter((_, k) => directions[k] === direction)
        if (picked.length === 0) continue
        const counted = site.approaches?.[direction] ?? null
        const modelled = sum(volumes.car, picked)
        approaches.push({
          direction,
          model: modelled,
          observed: counted,
          geh: counted ? counted.map((obs, h) => (obs === null ? null : geh(modelled[h], obs))) : null,
        })
      }
    }
    return {
      siteId: site.id,
      matched: true,
      distanceM,
      model,
      geh: fit('car'),
      gehTruck: fit('truck'),
      modelThrough: sum(volumes.through, slots),
      approaches,
    }
  })
}

/**
 * Modelled against counted cars for each movement of a site's intersection, by hour. Needs a site with per-movement counts
 * (Montréal's) matched to an intersection; movements with the same code add up. A movement is named after the direction
 * `matchSites` gives its approach, on the grid of the counts, and not after `TurnResult.code`, which follows the node's position.
 */
export function fitTurns(site: CountSite, match: SiteMatch, turns: TurnResult[]): TurnFit[] {
  const { slots, directions } = match
  if (!site.turns || !directions || slots.length === 0) return []
  const approaches = new Map(slots.map((slot, k) => [slot, directions[k]]))
  const named = turns.flatMap((t) => {
    const direction = approaches.get(t.inSlot)
    return direction ? [{ code: `${direction}B${TURN_SUFFIX[t.kind]}`, vph: t.vph }] : []
  })
  return Object.entries(site.turns).map(([code, observed]) => {
    const modeled = new Array<number>(24).fill(0)
    for (const t of named) if (t.code === code) for (let h = 0; h < 24; h++) modeled[h] += t.vph[h]
    return { code, observed, modeled, geh: observed.map((obs, h) => (obs === null ? null : geh(modeled[h], obs))) }
  })
}

/** Calibration factors are kept between these bounds. */
export const CALIBRATION_FACTOR_MIN = 0.1
export const CALIBRATION_FACTOR_MAX = 10

const clampFactor = (f: number) => Math.min(CALIBRATION_FACTOR_MAX, Math.max(CALIBRATION_FACTOR_MIN, f))

/**
 * Per-hour demand multipliers that bring modelled car totals in line with observed car totals.
 * Through traffic and local demand get their own multiplier when the sites tell them apart
 * (least squares on the relative error of each site); otherwise both share one factor.
 * A site whose modelled count is more than `outlierRatio` times the observed one (or less than its inverse)
 * is a modelling defect, not a demand scale: while another site of the hour is within the bound, it is left
 * out of that hour's factors. A site with a zero on one side has no ratio and always counts.
 */
export function calibrationFactors(sites: CountSite[], fits: SiteFit[], outlierRatio = 3): CalibrationFactors {
  let dailyObs = 0
  let dailyModel = 0
  const entries: { obs: number; model: number; through: number; local: number }[][] = Array.from({ length: 24 }, () => [])
  sites.forEach((site, i) => {
    const model = fits[i].model
    if (!fits[i].matched || !model) return
    if (site.daily !== null) {
      dailyObs += site.daily
      dailyModel += model.car.reduce((a, b) => a + b, 0) + model.truck.reduce((a, b) => a + b, 0)
    }
    site.hourly.car?.forEach((obs, h) => {
      if (obs === null) return
      const through = Math.min(fits[i].modelThrough?.[h] ?? 0, model.car[h])
      entries[h].push({ obs, model: model.car[h], through, local: model.car[h] - through })
    })
  })
  const points = entries.map((list) => list.filter((p) => p.obs > 0))
  const counted = entries.map((list, h) => {
    const ratioed = list.filter((p) => p.obs > 0 && p.model > 0)
    const plausible = ratioed.filter((p) => p.model <= p.obs * outlierRatio && p.model * outlierRatio >= p.obs)
    if (plausible.length === 0) return list
    points[h] = points[h].filter((p) => p.model <= 0 || plausible.includes(p))
    return list.filter((p) => p.obs <= 0 || p.model <= 0 || plausible.includes(p))
  })
  const hourObs = counted.map((list) => list.reduce((t, p) => t + p.obs, 0))
  const hourModel = counted.map((list) => list.reduce((t, p) => t + p.model, 0))
  const dailyFactor = dailyModel > 0 ? clampFactor(dailyObs / dailyModel) : null
  const hourly = hourObs.map((obs, h) => (hourModel[h] > 0 && obs > 0 ? clampFactor(obs / hourModel[h]) : null))
  const known = hourly.filter((f): f is number => f !== null)
  // Rounding can put the mean of factors outside their range, below CALIBRATION_FACTOR_MIN for instance.
  const mean = () => Math.min(Math.max(...known), Math.max(Math.min(...known), known.reduce((a, b) => a + b, 0) / known.length))
  const fallback = dailyFactor ?? (known.length ? mean() : 1)

  const through: number[] = []
  const local: number[] = []
  hourly.forEach((shared, h) => {
    const single = shared ?? fallback
    let a = 0
    let b = 0
    let xx = 0
    let xy = 0
    let yy = 0
    for (const p of points[h]) {
      const x = p.through / p.obs
      const y = p.local / p.obs
      xx += x * x
      xy += x * y
      yy += y * y
      a += x
      b += y
    }
    const det = xx * yy - xy * xy
    const solved = points[h].length >= 2 && det > 1e-6 * xx * yy
    const t = solved ? (a * yy - b * xy) / det : 0
    const l = solved ? (b * xx - a * xy) / det : 0
    if (solved && t > 0 && l > 0) {
      through.push(clampFactor(t))
      local.push(clampFactor(l))
    } else {
      through.push(single)
      local.push(single)
    }
  })
  return { through, local }
}
