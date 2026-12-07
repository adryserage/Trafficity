import { haversineM, LocalProjection, PointIndex } from './geo'
import type { GtfsImport, LngLat, Network, TransitLine } from './types'
import { zipTextStream } from './zip'

/** Import only: distance within which a GTFS stop counts as on the network. */
export const STOP_SNAP_M = 40
/** Import only: share of a line's stops that must be near the network for the line to follow it. */
export const SHARE_NEAR_STOPS = 0.6

export interface GtfsRoute {
  id: string
  shortName: string
  longName: string
  passagesByHour: number[]
  minPerKm: number | null
  stops: LngLat[]
}

export interface GtfsFeed {
  /** Weekday the counts describe (YYYY-MM-DD). */
  serviceDate: string
  routes: GtfsRoute[]
}

/**
 * CSV with quoted fields, as GTFS files are written. Fed chunk by chunk, so a file far larger than memory
 * can be read: each finished row goes to `onRow` and nothing else is kept.
 */
export class CsvParser {
  private readonly onRow: (row: string[]) => void
  private row: string[] = []
  private field = ''
  private quoted = false
  private quoteSeen = false
  private skipLf = false
  private started = false

  constructor(onRow: (row: string[]) => void) {
    this.onRow = onRow
  }

  write(chunk: string) {
    let src = chunk
    if (!this.started && src.length > 0) {
      this.started = true
      if (src.charCodeAt(0) === 0xfeff) src = src.slice(1)
    }
    const n = src.length
    let i = 0
    while (i < n) {
      const c = src.charCodeAt(i)
      if (this.quoted) {
        if (this.quoteSeen) {
          this.quoteSeen = false
          if (c === 34) {
            this.field += '"'
            i++
            continue
          }
          this.quoted = false
          continue
        }
        let j = i
        while (j < n && src.charCodeAt(j) !== 34) j++
        this.field += src.slice(i, j)
        if (j < n) this.quoteSeen = true
        i = j + 1
        continue
      }
      if (this.skipLf) {
        this.skipLf = false
        if (c === 10) {
          i++
          continue
        }
      }
      if (c === 34) {
        this.quoted = true
        i++
      } else if (c === 44) {
        this.row.push(this.field)
        this.field = ''
        i++
      } else if (c === 10 || c === 13) {
        this.endRow()
        if (c === 13) this.skipLf = true
        i++
      } else {
        let j = i + 1
        while (j < n) {
          const d = src.charCodeAt(j)
          if (d === 44 || d === 10 || d === 13 || d === 34) break
          j++
        }
        this.field += src.slice(i, j)
        i = j
      }
    }
  }

  end() {
    if (this.field !== '' || this.row.length > 0) this.endRow()
  }

  private endRow() {
    this.row.push(this.field)
    this.field = ''
    const row = this.row
    this.row = []
    if (row.length > 1 || row[0] !== '') this.onRow(row)
  }
}

function eachRecord(text: string, onRecord: (record: Record<string, string>) => void) {
  const csv = recordParser(onRecord)
  csv.write(text)
  csv.end()
}

function recordParser(onRecord: (record: Record<string, string>) => void): CsvParser {
  let names: string[] | null = null
  return new CsvParser((row) => {
    if (!names) {
      names = row.map((h) => h.trim())
      return
    }
    const record: Record<string, string> = {}
    for (let i = 0; i < names.length; i++) record[names[i]] = (row[i] ?? '').trim()
    onRecord(record)
  })
}

/** Streams a CSV file, a record per row. */
async function streamRecords(stream: ReadableStream<string>, onRecord: (record: Record<string, string>) => void) {
  const csv = recordParser(onRecord)
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    csv.write(value)
  }
  csv.end()
}

function seconds(time: string): number | null {
  const m = /^(\d+):(\d{2}):(\d{2})$/.exec(time)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const parseDate = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8))))
const isoDate = (d: Date) => d.toISOString().slice(0, 10)
const compactDate = (d: Date) => isoDate(d).replaceAll('-', '')

/** Services running on one date, with the exceptions of `calendar_dates.txt` applied. */
function activeServices(calendar: Record<string, string>[], exceptions: Record<string, string>[], date: Date): Set<string> {
  const key = compactDate(date)
  const day = DAYS[date.getUTCDay()]
  const active = new Set<string>()
  for (const c of calendar) if (c[day] === '1' && c.start_date <= key && key <= c.end_date) active.add(c.service_id)
  for (const e of exceptions) {
    if (e.date !== key) continue
    if (e.exception_type === '1') active.add(e.service_id)
    else if (e.exception_type === '2') active.delete(e.service_id)
  }
  return active
}

/**
 * The typical weekday: among the Tuesdays and Wednesdays the feed covers, the date whose set of running
 * services is the most common. A holiday removed through `calendar_dates.txt` or a service of another
 * season is a rare set, so it is never picked. Ties go to the earliest date.
 */
function typicalDate(calendar: Record<string, string>[], exceptions: Record<string, string>[]): { date: Date; services: Set<string> } {
  const starts = calendar.map((c) => c.start_date).filter(Boolean).sort()
  const ends = calendar.map((c) => c.end_date).filter(Boolean).sort()
  const added = exceptions.filter((e) => e.exception_type === '1').map((e) => e.date)
  const first = [...starts, ...added].sort()[0]
  const last = [...ends, ...added].sort().at(-1)
  if (!first || !last) throw new Error('Ce GTFS n’a ni calendar.txt ni calendar_dates.txt exploitable.')
  const tally = new Map<string, { count: number; date: Date; services: Set<string> }>()
  for (let d = parseDate(first); compactDate(d) <= last; d = new Date(d.getTime() + 86_400_000)) {
    if (d.getUTCDay() !== 2 && d.getUTCDay() !== 3) continue
    const services = activeServices(calendar, exceptions, d)
    if (services.size === 0) continue
    const id = [...services].sort().join('|')
    const entry = tally.get(id)
    if (entry) entry.count++
    else tally.set(id, { count: 1, date: d, services })
  }
  const best = [...tally.values()].sort((a, b) => b.count - a.count || a.date.getTime() - b.date.getTime())[0]
  if (!best) throw new Error('Ce GTFS n’a aucun service un mardi ou un mercredi.')
  return best
}

interface TripState {
  route: string
  direction: string
  firstSeq: number
  start: number | null
  lastSeq: number
  end: number | null
  meters: number
  prev: LngLat | null
}

interface RouteAcc {
  perHour: Map<string, number[]>
  seconds: number
  meters: number
  stops: Map<string, LngLat>
}

/**
 * Reads a feed in the order its dependencies need: the calendar and trips first (to know the typical day and
 * its trips), then `stop_times.txt` row by row, keeping only the trips of that day.
 */
class FeedReader {
  private readonly onDate?: string
  routes: Record<string, string>[] = []
  calendar: Record<string, string>[] = []
  exceptions: Record<string, string>[] = []
  stops = new Map<string, LngLat>()
  private trips: Record<string, string>[] = []
  private tripRoute = new Map<string, TripState>()
  private acc = new Map<string, RouteAcc>()
  private typical: { date: Date; services: Set<string> } | null = null

  constructor(onDate?: string) {
    this.onDate = onDate
  }

  addTrip(t: Record<string, string>) {
    this.trips.push(t)
  }

  /** Call once the small files and `trips.txt` are read. */
  startStopTimes() {
    const { calendar, exceptions } = this
    const typical = this.onDate
      ? { date: parseDate(this.onDate.replaceAll('-', '')), services: activeServices(calendar, exceptions, parseDate(this.onDate.replaceAll('-', ''))) }
      : typicalDate(calendar, exceptions)
    this.typical = typical
    for (const t of this.trips) {
      if (typical.services.has(t.service_id)) {
        this.tripRoute.set(t.trip_id, { route: t.route_id, direction: t.direction_id || '0', firstSeq: Infinity, start: null, lastSeq: -Infinity, end: null, meters: 0, prev: null })
      }
    }
    this.trips = []
  }

  addStopTime(st: Record<string, string>) {
    const trip = this.tripRoute.get(st.trip_id)
    if (!trip) return
    const seq = Number(st.stop_sequence)
    const time = seconds(st.departure_time || st.arrival_time)
    const p = this.stops.get(st.stop_id) ?? null
    if (seq < trip.firstSeq) {
      trip.firstSeq = seq
      trip.start = time
    }
    if (seq > trip.lastSeq) {
      if (p && trip.prev) trip.meters += haversineM(trip.prev, p)
      trip.lastSeq = seq
      trip.end = time
      trip.prev = p
    }
    if (p) {
      const entry = this.entry(trip.route)
      entry.stops.set(st.stop_id, p)
    }
  }

  private entry(route: string): RouteAcc {
    let entry = this.acc.get(route)
    if (!entry) {
      entry = { perHour: new Map(), seconds: 0, meters: 0, stops: new Map() }
      this.acc.set(route, entry)
    }
    return entry
  }

  finish(): GtfsFeed {
    if (!this.typical) throw new Error('Lecture du GTFS incomplète.')
    for (const trip of this.tripRoute.values()) {
      if (trip.start === null) continue
      const entry = this.entry(trip.route)
      const hours = entry.perHour.get(trip.direction) ?? new Array(24).fill(0)
      hours[Math.floor(trip.start / 3600) % 24]++
      entry.perHour.set(trip.direction, hours)
      if (trip.end !== null && trip.end > trip.start) {
        entry.seconds += trip.end - trip.start
        entry.meters += trip.meters
      }
    }
    const out: GtfsRoute[] = []
    for (const r of this.routes) {
      const entry = this.acc.get(r.route_id)
      if (!entry || entry.perHour.size === 0) continue
      const directions = [...entry.perHour.values()]
      out.push({
        id: r.route_id,
        shortName: r.route_short_name,
        longName: r.route_long_name,
        passagesByHour: Array.from({ length: 24 }, (_, h) => directions.reduce((sum, d) => sum + d[h], 0) / directions.length),
        minPerKm: entry.meters >= 500 ? entry.seconds / 60 / (entry.meters / 1000) : null,
        stops: [...entry.stops.values()],
      })
    }
    return { serviceDate: isoDate(this.typical.date), routes: out }
  }
}

const addStop = (stops: Map<string, LngLat>, s: Record<string, string>) =>
  stops.set(s.stop_id, [Number(s.stop_lon), Number(s.stop_lat)] as LngLat)

/** Departures per hour and scheduled pace of every route, for one typical weekday, from the text of the files. */
export function parseGtfs(files: Record<string, string>, onDate?: string): GtfsFeed {
  for (const name of ['routes.txt', 'trips.txt', 'stop_times.txt', 'stops.txt']) {
    if (files[name] === undefined) throw new Error(`Il manque ${name} dans ce GTFS.`)
  }
  const reader = new FeedReader(onDate)
  eachRecord(files['routes.txt'], (r) => reader.routes.push(r))
  eachRecord(files['stops.txt'], (s) => addStop(reader.stops, s))
  if (files['calendar.txt'] !== undefined) eachRecord(files['calendar.txt'], (r) => reader.calendar.push(r))
  if (files['calendar_dates.txt'] !== undefined) eachRecord(files['calendar_dates.txt'], (r) => reader.exceptions.push(r))
  eachRecord(files['trips.txt'], (t) => reader.addTrip(t))
  reader.startStopTimes()
  eachRecord(files['stop_times.txt'], (st) => reader.addStopTime(st))
  return reader.finish()
}

/** Reads a GTFS zip as a stream: `stop_times.txt` is never held whole, only the trips of the chosen day. */
export async function readGtfsZip(buffer: ArrayBuffer, onDate?: string): Promise<GtfsFeed> {
  const open = (name: string, required: boolean) => {
    const stream = zipTextStream(buffer, name)
    if (!stream && required) throw new Error(`Il manque ${name} dans ce GTFS.`)
    return stream
  }
  const reader = new FeedReader(onDate)
  const each = async (name: string, required: boolean, fn: (r: Record<string, string>) => void) => {
    const stream = open(name, required)
    if (stream) await streamRecords(stream, fn)
  }
  await each('routes.txt', true, (r) => reader.routes.push(r))
  await each('stops.txt', true, (s) => addStop(reader.stops, s))
  await each('calendar.txt', false, (r) => reader.calendar.push(r))
  await each('calendar_dates.txt', false, (r) => reader.exceptions.push(r))
  await each('trips.txt', true, (t) => reader.addTrip(t))
  reader.startStopTimes()
  await each('stop_times.txt', true, (st) => reader.addStopTime(st))
  return reader.finish()
}

/** Lines created from a feed's stops have ids below this: -1_000_000 - n. */
const CREATED_ID = -1_000_000

/**
 * Puts the timetables on the sector's lines. A feed line joins the OSM line with the same number; failing
 * that, the one whose streets pass near most of its stops. A feed line OSM does not know becomes a new line
 * on the streets its stops sit on. A feed line with fewer than two stops in the sector is listed as unmatched.
 * A new import replaces the previous one: the sector keeps a single feed.
 */
export function applyGtfs(network: Network, feed: GtfsFeed, source: string, now = new Date()): Network {
  const [w, s, e, n] = network.bbox
  const proj = new LocalProjection((w + e) / 2, (s + n) / 2)
  const points: LngLat[] = []
  const owner: number[] = []
  network.segments.forEach((sg, id) => {
    sg.coords.forEach((p, i) => {
      points.push(p)
      owner.push(id)
      const q = sg.coords[i + 1]
      if (q) {
        points.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])
        owner.push(id)
      }
    })
  })
  const index = new PointIndex(points, proj, 50)
  const inBox = (p: LngLat) => p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n

  // One feed per sector: lines an earlier import created from its stops go, the OSM ones lose their timetable.
  const lines: TransitLine[] = network.transitLines.filter((l) => l.id > CREATED_ID).map((l) => ({ ...l, gtfs: undefined }))
  const segmentsOfWay = new Map<number, number[]>()
  network.segments.forEach((sg) => segmentsOfWay.set(sg.wayId, [...(segmentsOfWay.get(sg.wayId) ?? []), sg.id]))
  const lineSegments = lines.map((l) => new Set(l.wayIds.flatMap((wId) => segmentsOfWay.get(wId) ?? [])))
  const taken = new Set<number>()
  const unmatched: string[] = []
  let created = 0
  let matched = 0

  const nearShare = (stops: LngLat[], segs: Set<number>) =>
    stops.filter((p) => index.within(p, STOP_SNAP_M).some((hit) => segs.has(owner[hit.index]))).length / stops.length

  for (const route of feed.routes) {
    const stops = route.stops.filter(inBox)
    if (stops.length < 2) {
      unmatched.push(label(route))
      continue
    }
    const sameRef = (i: number, ref: string) => !taken.has(i) && ref !== '' && lines[i].ref === ref
    let hits = route.shortName ? lines.map((_, i) => i).filter((i) => sameRef(i, route.shortName)) : []
    if (hits.length === 0) {
      let best = SHARE_NEAR_STOPS
      let at = -1
      lines.forEach((l, i) => {
        if (taken.has(i) || (l.ref && route.shortName && l.ref !== route.shortName)) return
        const share = nearShare(stops, lineSegments[i])
        if (share >= best) {
          best = share
          at = i
        }
      })
      // OSM often draws one relation per direction under the same number: they all get the timetable.
      if (at >= 0) hits = lines[at].ref ? lines.map((_, i) => i).filter((i) => i === at || sameRef(i, lines[at].ref)) : [at]
    }
    const timetable = { routeId: route.id, passagesByHour: route.passagesByHour, minPerKm: route.minPerKm, stops }
    if (hits.length > 0) {
      for (const i of hits) {
        taken.add(i)
        lines[i] = { ...lines[i], gtfs: timetable }
      }
      matched++
      continue
    }
    const ways = new Set<number>()
    for (const p of stops) {
      const hit = index.within(p, STOP_SNAP_M)[0]
      if (hit) ways.add(network.segments[owner[hit.index]].wayId)
    }
    if (ways.size === 0) {
      unmatched.push(label(route))
      continue
    }
    created++
    const id = CREATED_ID - lines.length
    lines.push({ id, ref: route.shortName, name: route.longName || route.shortName || 'Ligne', wayIds: [...ways], gtfs: timetable })
    taken.add(lines.length - 1)
    lineSegments.push(new Set([...ways].flatMap((wId) => segmentsOfWay.get(wId) ?? [])))
  }

  const info: GtfsImport = {
    source,
    importedAt: now.toISOString(),
    serviceDate: feed.serviceDate,
    matched,
    created,
    unmatched,
  }
  return { ...network, transitLines: lines, gtfs: info }
}

const label = (r: GtfsRoute) => [r.shortName, r.longName].filter(Boolean).join(' ') || r.id
