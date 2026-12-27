import { distToSegment, haversineM, LocalProjection, PointIndex } from './geo.ts'
import type { GtfsCellAgency } from './gtfsCell.ts'
import { GTFS_SOURCES } from './gtfsSources.ts'
import { ROAD_CLASSES } from './roadClasses.ts'
import type { GtfsAgencyInfo, GtfsImport, LineTimetable, LngLat, Network, Segment, TransitLine, WaitingRoute } from './types.ts'
import { zipTextStream } from './zip.ts'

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

/** Columns the reader cannot do without, by file. `stop_times.txt` has two more rules in `checkColumns`. */
const REQUIRED_COLUMNS: Record<string, string[]> = {
  'routes.txt': ['route_id'],
  'stops.txt': ['stop_id', 'stop_lat', 'stop_lon'],
  'calendar.txt': ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'],
  'calendar_dates.txt': ['service_id', 'date', 'exception_type'],
  'trips.txt': ['route_id', 'service_id', 'trip_id'],
  'stop_times.txt': ['trip_id', 'stop_sequence'],
}

/** Refuses a header that lacks a required column: without it, the import would come out wrong or empty without a word. */
function checkColumns(name: string, record: Record<string, string>) {
  const lacks = (column: string) => record[column] === undefined
  let missing = REQUIRED_COLUMNS[name].find(lacks)
  // GTFS-Flex names a place by `location_id` or `location_group_id` instead of a stop.
  if (name === 'stop_times.txt' && ['stop_id', 'location_id', 'location_group_id'].every(lacks)) missing ??= 'stop_id'
  if (missing) throw new Error(`Il manque la colonne ${missing} dans ${name}.`)
  if (name === 'stop_times.txt' && lacks('arrival_time') && lacks('departure_time')) {
    throw new Error(`Il manque les colonnes arrival_time et departure_time dans ${name}.`)
  }
}

/** Checks the columns on the first record, so a file reduced to its header, or empty, is not checked. */
function checked(name: string, onRecord: (record: Record<string, string>) => void) {
  let first = true
  return (record: Record<string, string>) => {
    if (first) checkColumns(name, record)
    first = false
    onRecord(record)
  }
}

/** Seconds since midnight, past 24 h too. Hours of more than 3 digits are unreadable: they would give absurd or infinite paces. */
function seconds(time: string): number | null {
  const m = /^(\d{1,3}):(\d{2}):(\d{2})$/.exec(time)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null
}

/**
 * Whether a `route_type` is a bus: 3, or one of the extended bus types 700 to 799. An empty or missing type counts as a
 * bus, as feeds that only run buses often leave it out. Metro (1), train (2) and shared taxi (1501) lines are not.
 */
export function isBusRouteType(type: string | undefined): boolean {
  if (type === undefined || type.trim() === '') return true
  if (!/^\d{1,4}$/.test(type.trim())) return false
  const n = Number(type)
  return n === 3 || (n >= 700 && n <= 799)
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const DAY_MS = 86_400_000
const parseDate = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8))))
const isoDate = (d: Date) => d.toISOString().slice(0, 10)
const compactDate = (d: Date) => isoDate(d).replaceAll('-', '')
/** A date as GTFS writes it, naming a real day: any other text cannot start or end a service, nor bound the search of the typical day. */
const isDate = (d: string) => /^\d{8}$/.test(d) && compactDate(parseDate(d)) === d

/**
 * Services running on one date, with the exceptions of `calendar_dates.txt` applied. GTFS asks for one row per
 * (`service_id`, `date`) pair, and feeds can break it: between two contrary exceptions for the same pair, the removal
 * (`2`) wins over the addition (`1`), whatever the order of the file.
 */
function activeServices(calendar: Record<string, string>[], exceptions: Record<string, string>[], date: Date): Set<string> {
  const key = compactDate(date)
  const day = DAYS[date.getUTCDay()]
  const active = new Set<string>()
  for (const c of calendar) if (c[day] === '1' && c.start_date <= key && key <= c.end_date) active.add(c.service_id)
  const removed: string[] = []
  for (const e of exceptions) {
    if (e.date !== key) continue
    if (e.exception_type === '1') active.add(e.service_id)
    else if (e.exception_type === '2') removed.push(e.service_id)
  }
  for (const id of removed) active.delete(id)
  return active
}

/**
 * The typical weekday: among the Tuesdays and Wednesdays the feed covers, the date whose set of running
 * services is the most common. A holiday removed through `calendar_dates.txt` or a service of another
 * season is a rare set, so it is never picked. Ties go to the earliest date.
 */
function typicalDate(calendar: Record<string, string>[], exceptions: Record<string, string>[]): { date: Date; services: Set<string> } {
  const added = exceptions.filter((e) => e.exception_type === '1').map((e) => e.date)
  const first = [...calendar.map((c) => c.start_date), ...added].filter(isDate).sort()[0]
  const last = [...calendar.map((c) => c.end_date), ...added].filter(isDate).sort().at(-1)
  if (!first || !last) throw new Error('Ce GTFS n’a ni calendar.txt ni calendar_dates.txt exploitable.')
  const tally = new Map<string, { count: number; date: Date; services: Set<string> }>()
  // Compared as instants: past the year 9999, the text of a date sorts before every `last`.
  const start = parseDate(first).getTime()
  const end = parseDate(last).getTime() + DAY_MS
  // The running services change only where a row of the calendar starts or ends, or around an exception.
  const changes = new Set([start, end])
  const addChange = (text: string, after: number) => {
    const t = parseDate(text).getTime() + after
    if (t >= start && t <= end) changes.add(t)
  }
  for (const c of calendar) {
    addChange(c.start_date, 0)
    addChange(c.end_date, DAY_MS)
  }
  for (const { date } of exceptions) {
    if (!isDate(date)) continue
    addChange(date, 0)
    addChange(date, DAY_MS)
  }
  const bounds = [...changes].sort((a, b) => a - b)
  for (let i = 1; i < bounds.length; i++) {
    const [from, to] = [bounds[i - 1], bounds[i]]
    // Between two changes only the day of the week matters: its first date stands for all of them.
    for (let t = from; t < Math.min(to, from + 7 * DAY_MS); t += DAY_MS) {
      const d = new Date(t)
      if (d.getUTCDay() !== 2 && d.getUTCDay() !== 3) continue
      const services = activeServices(calendar, exceptions, d)
      if (services.size === 0) continue
      const id = JSON.stringify([...services].sort())
      const days = Math.ceil((to - t) / (7 * DAY_MS))
      const entry = tally.get(id)
      if (entry) entry.count += days
      else tally.set(id, { count: days, date: d, services })
    }
  }
  const best = [...tally.values()].sort((a, b) => b.count - a.count || a.date.getTime() - b.date.getTime())[0]
  if (!best) throw new Error('Ce GTFS n’a aucun service un mardi ou un mercredi.')
  return best
}

/** A stop with a readable position. */
interface Stop {
  id: string
  at: LngLat
}

interface Call {
  seq: number
  time: number | null
  stop: Stop
}

interface TripState {
  route: string
  direction: string
  firstSeq: number
  /** Departure of the first stop, positioned or not: the hour the trip counts in. */
  start: number | null
  /** The positioned calls in the order of the rows, which GTFS leaves free: sorted by `stop_sequence` once all are read. */
  calls: Call[]
}

/**
 * GTFS asks for a non-negative integer, unique in its trip, and feeds can break both. A row whose `stop_sequence` is
 * empty or anything but digits making a safe integer (negative, decimal, `Infinity`) has no place in the order: it
 * counts for no hour, pace or distance, though the line still serves its stop. Of the rows sharing a sequence, one
 * stands for it whatever the order of the file: a timed row before an untimed one, then the earliest time, then the
 * lowest `stop_id`. The hour chooses among all of them, the pace and the distance among the positioned ones.
 */
function sequence(text: string): number | null {
  const value = Number(text)
  return /^\d+$/.test(text) && Number.isSafeInteger(value) ? value : null
}

const UNTIMED = Number.MAX_SAFE_INTEGER

const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** `stop_sequence` order, the row standing for a sequence first. */
const bySequence = (a: Call, b: Call) =>
  a.seq - b.seq || (a.time ?? UNTIMED) - (b.time ?? UNTIMED) || byCodeUnits(a.stop.id, b.stop.id)

/**
 * Time and length of a trip from its first to its last positioned stop, stop to stop in `stop_sequence` order, so both
 * cover the same stops. Null without a time at both ends, or when the time does not move forward.
 */
function tripPace(calls: Call[]): { seconds: number; meters: number } | null {
  if (calls.length === 0) return null
  calls.sort(bySequence)
  let meters = 0
  let last = calls[0]
  for (const call of calls) {
    if (call.seq === last.seq) continue
    meters += haversineM(last.stop.at, call.stop.at)
    last = call
  }
  const start = calls[0].time
  return start !== null && last.time !== null && last.time > start ? { seconds: last.time - start, meters } : null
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
  private routes: Record<string, string>[] = []
  calendar: Record<string, string>[] = []
  exceptions: Record<string, string>[] = []
  stops = new Map<string, Stop>()
  private trips: Record<string, string>[] = []
  private tripRoute = new Map<string, TripState>()
  private acc = new Map<string, RouteAcc>()
  private typical: { date: Date; services: Set<string> } | null = null

  constructor(onDate?: string) {
    this.onDate = onDate
  }

  /** Keeps bus lines only: the trips and stop times of the other lines are skipped. */
  addRoute(r: Record<string, string>) {
    if (isBusRouteType(r.route_type)) this.routes.push(r)
  }

  addTrip(t: Record<string, string>) {
    this.trips.push(t)
  }

  /**
   * Call once the small files and `trips.txt` are read. GTFS asks for a unique `trip_id`: of the rows sharing one
   * among the trips running that day, the lowest `route_id`, then the lowest direction (empty is `0`), stands for
   * the trip whatever the order of the file.
   */
  startStopTimes() {
    const { exceptions } = this
    // A row of calendar.txt without two readable dates has no period: it is ignored whole, bounds included.
    const calendar = this.calendar.filter((c) => isDate(c.start_date) && isDate(c.end_date))
    const typical = this.onDate
      ? { date: parseDate(this.onDate.replaceAll('-', '')), services: activeServices(calendar, exceptions, parseDate(this.onDate.replaceAll('-', ''))) }
      : typicalDate(calendar, exceptions)
    this.typical = typical
    const buses = new Set(this.routes.map((r) => r.route_id))
    for (const t of this.trips) {
      if (!typical.services.has(t.service_id) || !buses.has(t.route_id)) continue
      const route = t.route_id
      const direction = t.direction_id || '0'
      const kept = this.tripRoute.get(t.trip_id)
      if (kept && (byCodeUnits(kept.route, route) || byCodeUnits(kept.direction, direction)) <= 0) continue
      this.tripRoute.set(t.trip_id, { route, direction, firstSeq: Infinity, start: null, calls: [] })
    }
    this.trips = []
  }

  addStopTime(st: Record<string, string>) {
    const trip = this.tripRoute.get(st.trip_id)
    if (!trip) return
    const stop = this.stops.get(st.stop_id)
    if (stop) this.entry(trip.route).stops.set(stop.id, stop.at)
    const seq = sequence(st.stop_sequence)
    if (seq === null) return
    const time = seconds(st.departure_time || st.arrival_time)
    if (seq < trip.firstSeq) {
      trip.firstSeq = seq
      trip.start = time
    } else if (seq === trip.firstSeq && time !== null && (trip.start === null || time < trip.start)) {
      trip.start = time
    }
    // The call holds the stop of stops.txt, not strings of this row: stop_times.txt is not kept in memory.
    if (stop) trip.calls.push({ seq, time, stop })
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
      const entry = this.entry(trip.route)
      if (trip.start !== null) {
        const hours = entry.perHour.get(trip.direction) ?? new Array(24).fill(0)
        hours[Math.floor(trip.start / 3600) % 24]++
        entry.perHour.set(trip.direction, hours)
      }
      const pace = tripPace(trip.calls)
      if (pace) {
        entry.seconds += pace.seconds
        entry.meters += pace.meters
      }
    }
    const out: GtfsRoute[] = []
    // A route_id repeated in routes.txt is one route: its first row names it.
    const seen = new Set<string>()
    for (const r of this.routes) {
      if (seen.has(r.route_id)) continue
      seen.add(r.route_id)
      const entry = this.acc.get(r.route_id)
      if (!entry || entry.perHour.size === 0) continue
      const directions = [...entry.perHour.values()]
      out.push({
        id: r.route_id,
        // GTFS asks for one of the two names only.
        shortName: r.route_short_name ?? '',
        longName: r.route_long_name ?? '',
        passagesByHour: Array.from({ length: 24 }, (_, h) => directions.reduce((sum, d) => sum + d[h], 0) / directions.length),
        minPerKm: entry.meters >= 500 ? entry.seconds / 60 / (entry.meters / 1000) : null,
        stops: [...entry.stops.values()],
      })
    }
    return { serviceDate: isoDate(this.typical.date), routes: out }
  }
}

/** A coordinate in degrees, or NaN when the text is empty, not a number or beyond ±`limit`. */
const degrees = (text: string | undefined, limit: number) => {
  const value = text ? Number(text) : NaN
  return Math.abs(value) <= limit ? value : NaN
}

/**
 * A stop without a readable position is left out, as if stops.txt did not list it. GTFS asks for a unique `stop_id`:
 * of the positioned rows sharing one, the lowest latitude, then the lowest longitude, stands for the stop whatever
 * the order of the file.
 */
function addStop(stops: Map<string, Stop>, s: Record<string, string>) {
  const lon = degrees(s.stop_lon, 180)
  const lat = degrees(s.stop_lat, 90)
  if (Number.isNaN(lon + lat)) return
  const kept = stops.get(s.stop_id)
  if (kept && (kept.at[1] - lat || kept.at[0] - lon) <= 0) return
  stops.set(s.stop_id, { id: s.stop_id, at: [lon, lat] })
}

/**
 * Departures per hour and scheduled pace of every bus route, for one typical weekday, from a GTFS zip read as a stream:
 * `stop_times.txt` is never held whole, only the positioned calls of the chosen day's trips.
 */
export async function readGtfsZip(buffer: ArrayBuffer, onDate?: string): Promise<GtfsFeed> {
  const reader = new FeedReader(onDate)
  const each = async (name: string, required: boolean, fn: (r: Record<string, string>) => void) => {
    const stream = zipTextStream(buffer, name)
    if (!stream && required) throw new Error(`Il manque ${name} dans ce GTFS.`)
    if (stream) await streamRecords(stream, checked(name, fn))
  }
  await each('routes.txt', true, (r) => reader.addRoute(r))
  await each('stops.txt', true, (s) => addStop(reader.stops, s))
  await each('calendar.txt', false, (r) => reader.calendar.push(r))
  await each('calendar_dates.txt', false, (r) => reader.exceptions.push(r))
  await each('trips.txt', true, (t) => reader.addTrip(t))
  reader.startStopTimes()
  await each('stop_times.txt', true, (st) => reader.addStopTime(st))
  return reader.finish()
}

/** Spacing of the points that find the street pieces near a stop. The distance itself is measured to the piece. */
const SAMPLE_M = 50
/** Bounds the points of one piece, so that absurd coordinates in an opened file cannot hang the import. */
const MAX_SAMPLES = 10_000

/** Gives the indexes of the segments open to cars passing within `STOP_SNAP_M` of a stop, nearest first, then lowest first. A bus never runs on a cycle path. */
function segmentsNear(segments: Segment[], proj: LocalProjection): (stop: LngLat) => number[] {
  const points: LngLat[] = []
  const pieces: { segment: number; a: LngLat; b: LngLat }[] = []
  segments.forEach(({ coords, roadClass }, segment) => {
    if (!ROAD_CLASSES[roadClass].cars) return
    for (let i = 1; i < coords.length; i++) {
      const [a, b] = [coords[i - 1], coords[i]]
      const piece = { segment, a, b }
      const steps = Math.min(Math.ceil(Math.hypot(proj.x(b[0]) - proj.x(a[0]), proj.y(b[1]) - proj.y(a[1])) / SAMPLE_M), MAX_SAMPLES) || 1
      for (let k = 0; k <= steps; k++) {
        points.push([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps])
        pieces.push(piece)
      }
    }
  })
  const index = new PointIndex(points, proj, SAMPLE_M)
  const found = new Map<LngLat, number[]>()
  return (stop) => {
    let near = found.get(stop)
    if (near) return near
    const distances = new Map<number, number>()
    // A piece within reach of the stop has a point no farther than this; the metre covers rounding.
    for (const hit of index.within(stop, STOP_SNAP_M + SAMPLE_M / 2 + 1)) {
      const { segment, a, b } = pieces[hit.index]
      const d = distToSegment(stop, a, b, proj)
      if (d <= STOP_SNAP_M && d < (distances.get(segment) ?? Infinity)) distances.set(segment, d)
    }
    near = [...distances].sort(([i, a], [j, b]) => a - b || i - j).map(([segment]) => segment)
    found.set(stop, near)
    return near
  }
}

/** Lines created from a feed's stops have ids at or below this: -1_000_000 - n. */
export const CREATED_ID = -1_000_000

/** Which lines the routes of one feed may join. */
interface Rules {
  /** Whether the line may get a timetable of this feed at all. */
  may(line: TransitLine): boolean
  /** Whether the line may get it through its number, as well as through the streets near the stops. */
  byNumber(line: TransitLine): boolean
}

/** What the routes of one feed gave. */
interface Placed {
  matched: number
  created: number
  unmatched: string[]
  waiting: WaitingRoute[]
  /** Kept only with the waiting routes, while the context is missing: the numbers of the feed that end like a direction. */
  directionNumbers: string[]
}

/**
 * OpenStreetMap often writes the direction in the number of a bus route (`44-N`, `100 S`, `12O`), GTFS never does. A
 * letter glued to digits counts as a direction; any other letter of a number stays (`20B`, `48X`).
 */
const DIRECTION_SUFFIX = /^(?:(.*\d[A-Z]?)[- ]|(\d+))[EONS]$/
const withoutDirection = (ref: string) => ref.replace(DIRECTION_SUFFIX, '$1$2')

const OPPOSITE: Record<string, string> = { E: 'O', O: 'E', N: 'S', S: 'N' }

/**
 * What the relations of one OSM line without timetable share, often one relation per direction: the network, else the
 * operator, and the number without its direction. A letter glued to the number (`12E`) is a direction only when the same
 * agency also has the opposite one (`12O`): `34E` alone may be an express line. Undefined for a line that counts on its
 * own: with a timetable, without agency or without number.
 */
export function osmLineKeys(lines: TransitLine[]): (string | undefined)[] {
  const agencyOf = (line: TransitLine) => line.network || line.operator
  const refs = new Set(lines.map((line) => JSON.stringify([agencyOf(line), line.ref])))
  return lines.map((line) => {
    const agency = agencyOf(line)
    if (line.gtfs || !agency || !line.ref) return undefined
    const glued = /^(\d+)([EONS])$/.exec(line.ref)
    const paired = glued && refs.has(JSON.stringify([agency, glued[1] + OPPOSITE[glued[2]]]))
    return JSON.stringify([agency, paired ? glued[1] : line.ref.replace(/(?<=.)[- ][EONS]$/, '')])
  })
}

/**
 * What the timetables that split a street between them share, line by line: their number, or, for lettered numbers that
 * are the directions of one line (`34E` and `34O` of one agency), the same group for all of them. The preloaded timetables of
 * two agencies never share a group, whatever their numbers: they add up on a street. The pairs come from the
 * relations, read as if none had a timetable. Undefined for a line without timetable or without number.
 */
export function timetableGroups(lines: TransitLine[]): (string | undefined)[] {
  const keys = osmLineKeys(lines.map((line) => ({ ...line, gtfs: undefined })))
  /** By agency and plain number, the paired lettered numbers: two, or four with both pairs. */
  const paired = new Map<string, Set<string>>()
  lines.forEach(({ ref }, i) => {
    const key = keys[i]
    const glued = /^(\d+)[EONS]$/.exec(ref)
    // The key of a paired letter holds the number without it.
    if (key && glued && (JSON.parse(key) as string[])[1] === glued[1]) paired.set(key, (paired.get(key) ?? new Set()).add(ref))
  })
  // Agencies may share numbers, one with a single pair and another with both: the largest set of a number holds the others.
  const groups = new Map<string, string[]>()
  for (const refs of paired.values()) {
    const group = [...refs].sort()
    for (const ref of group) if (group.length > (groups.get(ref)?.length ?? 0)) groups.set(ref, group)
  }
  return lines.map(({ gtfs }) => {
    const number = gtfs?.shortName
    if (!number) return undefined
    const group = groups.get(number)
    const shared = group ? JSON.stringify(group) : number
    const agency = preloadedAgency(gtfs.routeId)
    return agency ? `${agency}:${shared}` : shared
  })
}

const SOURCE_IDS = new Set(GTFS_SOURCES.map((source) => source.id))

/** The agency of a preloaded timetable (`<agency>:<route_id>`, see `applyGtfsFeeds`); undefined for a route of a feed imported by hand. */
const preloadedAgency = (routeId: string) => {
  const agency = routeId.slice(0, Math.max(routeId.indexOf(':'), 0))
  return SOURCE_IDS.has(agency) ? agency : undefined
}

/**
 * The lines of a sector without their timetables, and a way to put the routes of one feed or more on them. A line gets one
 * timetable at most: the routes of a feed placed after another one never take its lines.
 */
function placer(network: Network) {
  const [w, s, e, n] = network.bbox
  const proj = new LocalProjection((w + e) / 2, (s + n) / 2)
  const near = segmentsNear(network.segments, proj)
  const inBox = (p: LngLat) => p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n

  // One import per sector: lines an earlier import created from its stops go, the OSM ones lose their timetable.
  const lines: TransitLine[] = network.transitLines.filter((l) => l.id > CREATED_ID).map((l) => ({ ...l, gtfs: undefined }))
  const segmentsOfWay = new Map<number, number[]>()
  network.segments.forEach((sg) => segmentsOfWay.set(sg.wayId, [...(segmentsOfWay.get(sg.wayId) ?? []), sg.id]))
  const lineSegments = lines.map((l) => new Set(l.wayIds.flatMap((wId) => segmentsOfWay.get(wId) ?? [])))
  const carWays = new Set(network.segments.filter((sg) => ROAD_CLASSES[sg.roadClass].cars).map((sg) => sg.wayId))
  const taken = new Set<number>()

  const stopsNear = (stops: LngLat[], segs: Set<number>) => stops.filter((p) => near(p).some((id) => segs.has(id))).length
  const nearShare = (stops: LngLat[], segs: Set<number>) => stopsNear(stops, segs) / stops.length

  /**
   * Places the routes of one feed; `routeId` names the timetable of each. Routes waiting for the context are kept when
   * `keepWaiting`. `otherNumbers` are numbers of the feed that `routes` no longer holds.
   */
  function place(routes: GtfsRoute[], routeId: (route: GtfsRoute) => string, rules: Rules, keepWaiting: boolean, otherNumbers: string[] = []): Placed {
    const unmatched: string[] = []
    const waiting: WaitingRoute[] = []
    let created = 0
    let matched = 0

    const numbers = new Set([...routes.map((r) => r.shortName), ...otherNumbers])
    const lineKeys = osmLineKeys(lines)
    /** By OSM line, the numbers of the feed with a glued direction letter that its relations carry, the plain number absent. */
    const lettered = new Map<string, Set<string>>()
    lines.forEach(({ ref }, i) => {
      const key = lineKeys[i]
      if (key && /^\d+[EONS]$/.test(ref) && numbers.has(ref) && !numbers.has(ref.slice(0, -1))) lettered.set(key, (lettered.get(key) ?? new Set()).add(ref))
    })
    // `34E` may be an express line of its own: only a `ref` the feed does not know loses its direction, or takes the one
    // lettered number the feed has for its line.
    const numberOf = (i: number) => {
      const { ref } = lines[i]
      if (numbers.has(ref)) return ref
      const [only, other] = lettered.get(lineKeys[i] ?? '') ?? []
      return only && !other ? only : withoutDirection(ref)
    }
    // A relation made only of cycle paths has no street for its buses: its number gets it no timetable.
    const sameRef = (i: number, number: string) =>
      !taken.has(i) && number !== '' && numberOf(i) === number && rules.byNumber(lines[i]) && lines[i].wayIds.some((id) => carWays.has(id))

    /**
     * Splits the relations of a number between the feed lines that carry it. Each line first gets one of its own: the
     * pairs with the most stops near the streets first, then those the line would lose the most without. A relation left
     * over goes to the line with the most stops near it. Directions often share their streets: a tie goes to the relation
     * whose direction letter ends the route id (the STL writes `…12E`), then follows route id, ref and relation id.
     */
    const shareOut = (twins: GtfsRoute[], relations: number[]) => {
      const pairs = twins.flatMap((route) => {
        const stops = route.stops.filter(inBox)
        const shares = relations.map((i) => nearShare(stops, lineSegments[i]))
        return relations.map((i, k) => {
          const { ref } = lines[i]
          const named = ref !== route.shortName && route.id.endsWith(ref.slice(-1))
          return { route, i, named, share: shares[k], lead: shares[k] - Math.max(0, ...shares.filter((_, j) => j !== k)) }
        })
      })
      pairs.sort((a, b) => b.share - a.share || b.lead - a.lead || Number(b.named) - Number(a.named) || byCodeUnits(a.route.id, b.route.id) || byCodeUnits(lines[a.i].ref, lines[b.i].ref) || lines[a.i].id - lines[b.i].id)
      const own = new Map<GtfsRoute, number[]>()
      const given = new Set<number>()
      for (const { route, i } of pairs) {
        if (own.has(route) || given.has(i)) continue
        own.set(route, [i])
        given.add(i)
      }
      for (const { route, i } of pairs) {
        if (given.has(i)) continue
        own.get(route)?.push(i)
        given.add(i)
      }
      return own
    }

    const joined = new Map<GtfsRoute, number[]>()
    const join = (route: GtfsRoute, relations: number[]) => {
      joined.set(route, relations)
      for (const i of relations) taken.add(i)
    }
    const placeable = routes.filter((r) => r.stops.filter(inBox).length >= 2)
    for (const number of new Set(placeable.map((r) => r.shortName))) {
      const hits = lines.map((_, i) => i).filter((i) => sameRef(i, number))
      if (hits.length === 0) continue
      const twins = placeable.filter((r) => r.shortName === number)
      if (twins.length > 1 && hits.some((i) => lines[i].ref !== number)) {
        for (const [twin, own] of shareOut(twins, hits)) join(twin, own)
        continue
      }
      const [winner] = twins
        .map((route) => ({ route, share: Math.max(...hits.map((i) => nearShare(route.stops.filter(inBox), lineSegments[i]))) }))
        .sort((a, b) => b.share - a.share || byCodeUnits(a.route.id, b.route.id))
      join(winner.route, hits)
    }
    // Two lettered numbers of one line: a relation whose `ref` the feed does not know takes one of their timetables.
    lines.forEach(({ ref, wayIds }, i) => {
      const letters = lettered.get(lineKeys[i] ?? '')
      if (!letters || letters.size < 2 || numbers.has(ref) || !rules.byNumber(lines[i]) || !wayIds.some((id) => carWays.has(id))) return
      const [best] = placeable
        .filter((route) => letters.has(route.shortName))
        .map((route) => ({ route, count: stopsNear(route.stops.filter(inBox), lineSegments[i]) }))
        .sort((a, b) => b.count - a.count || byCodeUnits(a.route.id, b.route.id))
      if (best) join(best.route, [...(joined.get(best.route) ?? []), i])
    })
    // Failing a number, the stops: the best pairs of the whole feed first. A tie between relations goes to the lowest
    // relation id, so that the order of OpenStreetMap does not choose.
    const byStops = placeable
      .filter((route) => !joined.has(route))
      .flatMap((route) => {
        const stops = route.stops.filter(inBox)
        return lines.flatMap((l, i) => {
          if (taken.has(i) || !rules.may(l) || (l.ref && route.shortName && numberOf(i) !== route.shortName)) return []
          const share = nearShare(stops, lineSegments[i])
          return share >= SHARE_NEAR_STOPS ? [{ route, i, share }] : []
        })
      })
      .sort((a, b) => b.share - a.share || byCodeUnits(a.route.id, b.route.id) || lines[a.i].id - lines[b.i].id)
    for (const { route, i } of byStops) {
      if (joined.has(route) || taken.has(i)) continue
      // OSM often draws one relation per direction under the same number: they all get the timetable.
      join(route, lines[i].ref ? lines.map((_, j) => j).filter((j) => j === i || sameRef(j, numberOf(i))) : [i])
    }

    for (const route of routes) {
      const stops = route.stops.filter(inBox)
      if (stops.length < 2) {
        unmatched.push(label(route))
        continue
      }
      const hits = joined.get(route)
      const timetable = { routeId: routeId(route), ...(route.shortName && { shortName: route.shortName }), passagesByHour: route.passagesByHour, minPerKm: route.minPerKm, stops }
      if (hits) {
        for (const i of hits) lines[i] = { ...lines[i], gtfs: timetable }
        matched++
        continue
      }
      const ways = new Set<number>()
      for (const p of stops) {
        const [closest] = near(p)
        if (closest !== undefined) ways.add(network.segments[closest].wayId)
      }
      if (ways.size === 0) {
        // Before the context, the OSM line of this number is not there yet. No street is near, so only the number can match.
        if (keepWaiting && !network.contextLoaded && route.shortName) {
          waiting.push({ unmatchedAt: unmatched.length, createdBefore: created, ref: route.shortName, name: route.longName, gtfs: timetable })
        }
        unmatched.push(label(route))
        continue
      }
      created++
      const id = CREATED_ID - lines.length
      lines.push({ id, ref: route.shortName, name: route.longName || route.shortName || 'Ligne', wayIds: [...ways], gtfs: timetable })
      taken.add(lines.length - 1)
      lineSegments.push(new Set([...ways].flatMap((wId) => segmentsOfWay.get(wId) ?? [])))
    }

    // The context brings the OSM lines later: they must still know which numbers of the feed end like a direction, and
    // which plain numbers stand beside a lettered one.
    const directionNumbers =
      keepWaiting && !network.contextLoaded
        ? [...numbers].filter((number) => withoutDirection(number) !== number || ['E', 'O', 'N', 'S'].some((letter) => numbers.has(number + letter)))
        : []
    return { matched, created, unmatched, waiting, directionNumbers }
  }

  return { lines, place }
}

const EVERY_LINE: Rules = { may: () => true, byNumber: () => true }

/**
 * Puts the timetables on the sector's lines. A feed line joins the OSM lines with the same number, direction aside, that
 * have a street open to cars; a `ref` that is itself a number of the feed belongs to that number only. When `34E` is the
 * only one of `34`, `34E` and `34O` the feed holds and one agency has both `34E` and `34O`, all the relations of that line
 * join `34E`. When the feed holds two or more lettered numbers of a line (`34E`, `34O`) without `34`, each relation of
 * that line whose `ref` is not a number of the feed joins the one of them with the most stops near its streets, the lowest
 * route id on a tie. Failing a number, the relation whose streets pass near most of a feed line's stops, the lowest relation id on a tie. A feed line that
 * joins none becomes a new line on the streets its stops sit on. A feed line with fewer than two stops in the sector is listed as unmatched.
 * Feed lines sharing a number whose OSM relations name a direction split those relations between them.
 * The order of the feed lines does not choose who gets a relation: every number is matched before any stops, and of the
 * lines wanting the same relations, the one with the largest share of its stops near one of them wins, then the lowest route id.
 * A new import replaces the previous one: the sector keeps a single feed.
 * `otherNumbers` are numbers of the feed that `feed.routes` no longer holds.
 */
export function applyGtfs(network: Network, feed: GtfsFeed, source: string, now = new Date(), otherNumbers: string[] = []): Network {
  const { lines, place } = placer(network)
  const { matched, created, unmatched, waiting, directionNumbers } = place(feed.routes, (route) => route.id, EVERY_LINE, true, otherNumbers)
  const info: GtfsImport = {
    source,
    importedAt: now.toISOString(),
    serviceDate: feed.serviceDate,
    matched,
    created,
    unmatched,
    ...(waiting.length > 0 && { waiting }),
    ...(directionNumbers.length > 0 && { directionNumbers }),
  }
  return { ...network, transitLines: lines, gtfs: info }
}

/** A tag value as `osmNetworks` are compared: trimmed, without case, the typographic apostrophe read as `'`. */
const tagKey = (value: unknown) => (typeof value === 'string' ? value.normalize('NFC').trim().toLowerCase().replaceAll('’', "'") : '')

/** The agency of `GTFS_SOURCES` that `osmNetworks` give to a value of `network` or `operator`. */
const AGENCY_OF_TAG = new Map(GTFS_SOURCES.flatMap((source) => (source.osmNetworks ?? []).map((value): [string, string] => [tagKey(value), source.id])))

/** The agency whose `osmNetworks` hold the line's `network` tag, else its `operator` tag; undefined when neither names one. */
export const agencyOfLine = (line: TransitLine): string | undefined => AGENCY_OF_TAG.get(tagKey(line.network)) ?? AGENCY_OF_TAG.get(tagKey(line.operator))

/**
 * Puts the timetables of several agencies on the sector's lines, each agency in turn, in the order given. A line whose
 * `network` or `operator` tag names an agency gets the timetables of that agency only, by number or by stops. A line
 * that names none takes the rule of `applyGtfs` when the cell has one agency; among several, it joins a route only
 * through the streets near the stops, never through its number. Timetables are named `<agency>:<route_id>`. The
 * previous import goes, as with `applyGtfs`; no agency gives a network without timetables.
 */
export function applyGtfsFeeds(network: Network, agencies: GtfsCellAgency[], now = new Date()): Network {
  if (agencies.length === 0) return withoutGtfs(network)
  const { lines, place } = placer(network)
  const infos: GtfsAgencyInfo[] = []
  const unmatched: string[] = []
  for (const agency of agencies) {
    const own = (line: TransitLine) => agencyOfLine(line) === agency.id
    const rules: Rules = {
      may: (line) => agencyOfLine(line) === undefined || own(line),
      byNumber: (line) => own(line) || (agencies.length === 1 && agencyOfLine(line) === undefined),
    }
    const placed = place(agency.routes, (route) => `${agency.id}:${route.id}`, rules, false)
    const { id, name, attribution, fileDate, serviceDate } = agency
    infos.push({ id, name, attribution, fileDate, serviceDate, matched: placed.matched, created: placed.created })
    unmatched.push(...placed.unmatched)
  }
  const info: GtfsImport = {
    source: `Préchargé : ${agencies.map((a) => `${a.name}, fichier du ${a.fileDate}`).join(' ; ')}`,
    importedAt: now.toISOString(),
    serviceDate: [...new Set(agencies.map((a) => a.serviceDate))].sort().join(', '),
    matched: infos.reduce((sum, a) => sum + a.matched, 0),
    created: infos.reduce((sum, a) => sum + a.created, 0),
    unmatched,
    origin: 'preload',
    agencies: infos,
  }
  return { ...network, transitLines: lines, gtfs: info }
}

/** The sector without timetables: its OSM lines back to the default frequency, the lines created from stops gone. */
export function withoutGtfs(network: Network): Network {
  const transitLines = network.transitLines
    .filter((l) => l.id > CREATED_ID)
    .map((l) => {
      const line = { ...l }
      delete line.gtfs
      return line
    })
  const result: Network = { ...network, transitLines }
  delete result.gtfs
  return result
}

/** The feed line a sector kept, as a line it created or as a route waiting for the context. */
const routeOf = ({ ref, name, gtfs }: { ref: string; name: string; gtfs: LineTimetable }): GtfsRoute => ({
  id: gtfs.routeId,
  shortName: ref,
  longName: name,
  passagesByHour: gtfs.passagesByHour,
  minPerKm: gtfs.minPerKm,
  stops: gtfs.stops,
})

/**
 * Puts the timetables of `before`, a sector without its context, on `after`, the same sector with the bus lines of
 * OpenStreetMap. The lines of `before` were all created from the feed, in its order. With the waiting routes put back in
 * their places among them, they give back every route that can get a line. The other unmatched ones stand as routes
 * without stops, so they stay listed where they were. A line whose timetable the repair of a saved project dropped gives
 * no route, but still counts in `createdBefore`.
 */
export function carryGtfs(before: Network, after: Network): Network {
  const info = before.gtfs
  if (!info) return after
  const created = before.transitLines.map(({ ref, name, gtfs }) => gtfs && routeOf({ ref, name, gtfs }))
  const waiting = new Map(info.waiting?.map((w) => [w.unmatchedAt, w]))
  const routes: (GtfsRoute | undefined)[] = []
  let next = 0
  info.unmatched.forEach((text, i) => {
    const kept = waiting.get(i)
    if (!kept) {
      routes.push({ id: text, shortName: '', longName: text, passagesByHour: [], minPerKm: null, stops: [] })
      return
    }
    while (next < kept.createdBefore && next < created.length) routes.push(created[next++])
    routes.push(routeOf(kept))
  })
  routes.push(...created.slice(next))
  const result = applyGtfs(after, { serviceDate: info.serviceDate, routes: routes.filter((r) => r !== undefined) }, info.source, undefined, info.directionNumbers)
  return { ...result, gtfs: { ...result.gtfs!, importedAt: info.importedAt } }
}

const label = (r: GtfsRoute) => [r.shortName, r.longName].filter(Boolean).join(' ') || r.id
