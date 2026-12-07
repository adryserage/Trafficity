import { LocalProjection, PointIndex, polylineLengthM, polylineMidpoint } from './geo'
import type { ScenarioNetwork } from './graph'
import { inStudyArea, studyCells } from './studyArea'
import { COMPASS, MODES, type ApproachFit, type CalibrationFactors, type Compass, type CountSite, type EdgeSection, type LngLat, type Mode, type SiteFit, type TurnFit, type TurnResult } from './types'

type Bbox = [number, number, number, number]

const inBbox = ([w, s, e, n]: Bbox, lon: number, lat: number) => lon >= w && lon <= e && lat >= s && lat <= n

/** Splits one CSV line, honouring double-quoted fields. */
export function splitCsvLine(line: string, separator = ','): string[] {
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
  const separator = (lines[0].match(/;/g)?.length ?? 0) > (lines[0].match(/,/g)?.length ?? 0) ? ';' : ','
  const header = splitCsvLine(lines[0], separator).map((h) => h.trim())
  return { header, rows: lines.slice(1).map((l) => splitCsvLine(l, separator)), separator }
}

const MONTREAL_MOVEMENTS = ['NBLT', 'NBT', 'NBRT', 'SBLT', 'SBT', 'SBRT', 'EBLT', 'EBT', 'EBRT', 'WBLT', 'WBT', 'WBRT']
/** Direction of travel of each group of three movements in MONTREAL_MOVEMENTS. */
const MONTREAL_APPROACHES: Compass[] = ['N', 'S', 'E', 'W']
/** Code_Banque to mode: autos and motos count as cars, camions porteurs (15) and articulés (16) as trucks; 10 (piétons) is ignored. */
const MONTREAL_MODE: Record<string, Mode> = { '0': 'car', '15': 'truck', '16': 'truck', '17': 'car', '11': 'bike', '12': 'transit' }

export const MONTREAL_COUNTS_URL =
  'https://donnees.montreal.ca/dataset/584de76b-13b9-47ea-af12-0c37b8eb5de5/resource/c1447072-882a-4fec-878c-9dff4bc4b134/download/comptages_vehicules_cyclistes_pietons_2026_2028.csv'

/**
 * Ville de Montréal, « Comptages des véhicules, cyclistes et piétons aux intersections munies de feux ».
 * One row per 15 minutes, vehicle class and count campaign. Keeps the latest campaign per intersection.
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
    intersection: string
    name: string
    date: string
    lon: number
    lat: number
    totals: Record<Mode, number[]>
    approaches: Record<Compass, number[]>
    /** Cars per hour for each movement. */
    turns: Record<string, number[]>
    quarters: Set<string>[]
  }
  const campaigns = new Map<string, Campaign>()
  for (const row of rows) {
    const lon = Number(row[c.lon])
    const lat = Number(row[c.lat])
    if (bbox && !inBbox(bbox, lon, lat)) continue
    const hour = Number(row[c.hour])
    if (!(hour >= 0 && hour < 24)) continue
    let campaign = campaigns.get(row[c.ref])
    if (!campaign) {
      campaign = {
        intersection: row[c.intersection],
        name: row[c.name],
        date: row[c.date],
        lon,
        lat,
        totals: { car: new Array(24).fill(0), bike: new Array(24).fill(0), transit: new Array(24).fill(0), truck: new Array(24).fill(0) },
        approaches: { N: new Array(24).fill(0), S: new Array(24).fill(0), E: new Array(24).fill(0), W: new Array(24).fill(0) },
        turns: Object.fromEntries(MONTREAL_MOVEMENTS.map((code) => [code, new Array(24).fill(0)])),
        quarters: Array.from({ length: 24 }, () => new Set<string>()),
      }
      campaigns.set(row[c.ref], campaign)
    }
    campaign.quarters[hour].add(row[c.minute])
    const mode = MONTREAL_MODE[row[c.code]]
    if (!mode) continue
    c.movements.forEach((m, k) => {
      const count = Number(row[m]) || 0
      campaign.totals[mode][hour] += count
      if (mode === 'car') campaign.approaches[MONTREAL_APPROACHES[Math.floor(k / 3)]][hour] += count
    })
  }

  const latest = new Map<string, Campaign>()
  for (const campaign of campaigns.values()) {
    const current = latest.get(campaign.intersection)
    if (!current || campaign.date > current.date) latest.set(campaign.intersection, campaign)
  }
  return [...latest.values()].map((k) => ({
    id: `montreal:${k.intersection}`,
    source: 'montreal' as const,
    name: k.name,
    lon: k.lon,
    lat: k.lat,
    target: 'node' as const,
    hourly: Object.fromEntries(
      MODES.map((m) => [m, k.totals[m].map((total, h) => (k.quarters[h].size === 4 ? total : null))]),
    ),
    approaches: Object.fromEntries(
      COMPASS.map((d) => [d, k.approaches[d].map((total, h) => (k.quarters[h].size === 4 ? total : null))]),
    ),
    daily: null,
    year: Number(k.date.slice(0, 4)) || null,
    turns: Object.fromEntries(MONTREAL_MOVEMENTS.map((code) => [code, k.turns[code].map((total, h) => (k.quarters[h].size === 4 ? total : null))])),
  }))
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
  id?: number | string
  properties: Record<string, string | number | null>
  geometry: { type: 'LineString' | 'MultiLineString'; coordinates: LngLat[] | LngLat[][] } | null
}

/** Latest published DJMA of a section and its year, null when none of the ten years has one. */
function latestDjma(properties: MtmdFeature['properties']): { daily: number; year: number | null } | null {
  for (let k = 1; k <= 10; k++) {
    const value = Number(properties[`val_djma_annee_${k}`])
    if (properties[`val_djma_annee_${k}`] !== '' && Number.isFinite(value) && value > 0) return { daily: value, year: Number(properties[`djma_annee_${k}`]) || null }
  }
  return null
}

const sectionParts = (geometry: NonNullable<MtmdFeature['geometry']>) =>
  geometry.type === 'LineString' ? [geometry.coordinates as LngLat[]] : (geometry.coordinates as LngLat[][])

function sectionName(properties: MtmdFeature['properties']): string {
  const start = String(properties.des_debut_sous_route ?? '').trim()
  const end = String(properties.des_fin_sous_route ?? '').trim()
  return start && end ? `${start} jusqu'à ${end}` : start || end || 'Section MTMD'
}

/** Ministère des Transports et de la Mobilité durable, DJMA per road section (both directions). One site per id: the first usable copy. */
export function parseMtmdSections(geojson: { features: MtmdFeature[] }): CountSite[] {
  const sites = new Map<string, CountSite>()
  for (const f of geojson.features) {
    if (!f.geometry) continue
    const djma = latestDjma(f.properties)
    if (!djma) continue
    const id = `mtmd:${f.properties.ide_sectn_trafc ?? f.id}`
    if (sites.has(id)) continue
    const longest = sectionParts(f.geometry).reduce((a, b) => (polylineLengthM(b) > polylineLengthM(a) ? b : a))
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

/** The same sections with their whole geometry, for the volumes entering the sector at its gateways. */
export function parseMtmdEdgeSections(geojson: { features: MtmdFeature[] }): EdgeSection[] {
  const sections: EdgeSection[] = []
  for (const f of geojson.features) {
    const djma = f.geometry ? latestDjma(f.properties) : null
    if (!f.geometry || !djma) continue
    sections.push({ id: `mtmd:${f.properties.ide_sectn_trafc ?? f.id}`, name: sectionName(f.properties), daily: djma.daily, year: djma.year, lines: sectionParts(f.geometry) })
  }
  return sections
}

/** Farthest a gateway may sit from a section's line and still take its DJMA: about one carriageway apart on a divided road. */
export const EDGE_SECTION_MAX_M = 40
/** Largest angle between the road at the gateway and the section, so a street crossing a numbered road never takes its DJMA. */
export const EDGE_SECTION_MAX_ANGLE_DEG = 30

/**
 * The section a road leaving the sector at `at`, heading `headingDeg` (degrees from east, counter-clockwise), lies on:
 * the nearest within `EDGE_SECTION_MAX_M` whose line runs the same way, either direction. Null when none does.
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
        const dx = proj.x(line[i][0]) - ax
        const dy = proj.y(line[i][1]) - ay
        const len2 = dx * dx + dy * dy
        if (len2 === 0) continue
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
        const d = Math.hypot(ax + t * dx, ay + t * dy)
        if (d > bestD) continue
        const angle = ((((Math.atan2(dy, dx) * 180) / Math.PI - headingDeg) % 180) + 180) % 180
        if (Math.min(angle, 180 - angle) > EDGE_SECTION_MAX_ANGLE_DEG) continue
        bestD = d
        best = section
      }
    }
  }
  return best
}

export const pick = (header: string[], names: string[]) => header.findIndex((h) => names.includes(h.toLowerCase()))

/** Generic counts: one row per location, hour and mode. Columns lat, lon, heure, vehicules; optional nom, type (noeud ou segment), mode (auto, velo, bus, camion). */
export function parseGenericCounts(text: string): CountSite[] {
  const { header, rows } = csvRows(text)
  const lat = pick(header, ['lat', 'latitude'])
  const lon = pick(header, ['lon', 'lng', 'long', 'longitude'])
  const hour = pick(header, ['heure', 'hour', 'h'])
  const count = pick(header, ['vehicules', 'véhicules', 'count', 'volume', 'debit', 'débit', 'comptage'])
  const name = pick(header, ['nom', 'name', 'site'])
  const type = pick(header, ['type', 'cible', 'target'])
  const modeCol = pick(header, ['mode'])
  if (lat < 0 || lon < 0 || hour < 0 || count < 0) {
    throw new Error('Colonnes attendues : lat, lon, heure, vehicules. En option : nom, type (noeud ou segment), mode (auto, velo, bus ou camion).')
  }
  const modeOf = (value: string): Mode => {
    const v = value.toLowerCase()
    if (v.startsWith('cam') || v.startsWith('truck') || v.startsWith('hgv')) return 'truck'
    if (v.startsWith('v') || v.startsWith('bi') || v.startsWith('cycl')) return 'bike'
    if (v.startsWith('bus') || v.startsWith('autobus') || v.startsWith('t')) return 'transit'
    return 'car'
  }
  // Number('') is 0: a blank cell is a missing value, not a zero.
  const num = (cell = '') => (cell.trim() === '' ? NaN : Number(cell))
  const sites = new Map<string, CountSite>()
  for (const row of rows) {
    const la = num(row[lat])
    const lo = num(row[lon])
    const h = Math.floor(num(row[hour]))
    const v = num(row[count])
    if (!Number.isFinite(la) || !Number.isFinite(lo) || !(h >= 0 && h < 24) || !Number.isFinite(v)) continue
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

/** The sites of `current` with those of `source` replaced by `incoming`. Sites of other sources keep their order. */
export function replaceSourceSites(current: CountSite[], source: CountSite['source'], incoming: CountSite[]): CountSite[] {
  return [...current.filter((site) => site.source !== source), ...incoming]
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
 * (Montréal's) matched to an intersection; movements with the same code on the same approach add up.
 */
export function fitTurns(site: CountSite, match: SiteMatch, turns: TurnResult[]): TurnFit[] {
  if (!site.turns || match.slots.length === 0) return []
  const approaches = new Set(match.slots)
  return Object.entries(site.turns).map(([code, observed]) => {
    const modeled = new Array<number>(24).fill(0)
    for (const t of turns) if (t.code === code && approaches.has(t.inSlot)) for (let h = 0; h < 24; h++) modeled[h] += t.vph[h]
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
  const fallback = dailyFactor ?? (known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1)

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
