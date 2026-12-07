import { describe, expect, it } from 'vitest'
import { applyGtfs, CsvParser, parseGtfs, readGtfsZip } from './gtfs'
import { buildNetwork, type OverpassResponse } from './osm'
import { readZipText } from './zip'

const STEP = 0.0015
const LAT0 = 45.5
const LON0 = -73.6

/** Small feed: weekday, weekend and short-season services, a holiday removed from the weekday service. */
const stopLines = [
  'stop_id,stop_name,stop_lat,stop_lon',
  ...[0, 3, 6].map((c) => `A${c},"Rangée 3, arrêt ${c}",${LAT0 + 3 * STEP},${LON0 + c * STEP}`),
  ...[0, 3, 6].map((c) => `B${c},Rangée 5 ${c},${LAT0 + 5 * STEP},${LON0 + c * STEP}`),
  'F1,Loin 1,46.5,-72.0',
  'F2,Loin 2,46.5,-71.99',
]
const trips: [string, string, string, string][] = [] // service, route, direction, departure
const weekday = (route: string, direction: string, times: string[]) => times.forEach((t) => trips.push(['WK', route, direction, t]))
weekday('24', '0', ['07:05:00', '07:20:00', '07:35:00', '07:50:00', '08:10:00'])
weekday('24', '1', ['07:10:00', '07:40:00', '08:00:00', '08:30:00'])
weekday('25', '0', ['07:00:00', '07:30:00'])
weekday('30', '0', ['09:00:00'])
for (let k = 0; k < 6; k++) trips.push(['WE', '24', '0', `07:${String(k * 10).padStart(2, '0')}:00`])
for (let k = 0; k < 5; k++) trips.push(['SUM', '24', '0', `07:${String(k * 10).padStart(2, '0')}:00`])
trips.push(['WE', '99', '0', '10:00:00'])

const stopsOf = (route: string) => (route === '25' ? ['B0', 'B3', 'B6'] : route === '30' ? ['F1', 'F2'] : ['A0', 'A3', 'A6'])
const clock = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:00`
const stopTimes = ['trip_id,arrival_time,departure_time,stop_id,stop_sequence']
trips.forEach(([, route, , time], i) => {
  const [h, m] = time.split(':').map(Number)
  stopsOf(route).forEach((stop, k) => {
    const t = clock(h * 3600 + m * 60 + k * 240)
    stopTimes.push(`T${i},${t},${t},${stop},${k + 1}`)
  })
})

const feed: Record<string, string> = {
  'routes.txt': ['route_id,route_short_name,route_long_name', 'R24,24,"Avenue, est"', 'R25,25,Rue cinq', 'R30,30,Lointaine', 'R99,99,Fin de semaine'].join('\n'),
  'trips.txt': [
    'route_id,service_id,trip_id,direction_id',
    ...trips.map(([service, route, direction], i) => `R${route},${service},T${i},${direction}`),
  ].join('\r\n'),
  'stop_times.txt': stopTimes.join('\n'),
  'stops.txt': stopLines.join('\n'),
  'calendar.txt': [
    'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
    'WK,1,1,1,1,1,0,0,20260105,20260227',
    'WE,0,0,0,0,0,1,1,20260105,20260227',
    'SUM,1,1,1,1,1,0,0,20260301,20260314',
  ].join('\n'),
  'calendar_dates.txt': ['service_id,date,exception_type', 'WK,20260211,2', 'WE,20260211,1'].join('\n'),
}

describe('GTFS reader', () => {
  const parsed = parseGtfs(feed)
  const route = (name: string) => parsed.routes.find((r) => r.shortName === name)

  it('picks a typical weekday, not a holiday or another season', () => {
    expect(parsed.serviceDate).toMatch(/^2026-0[12]-(?:0[6-9]|[12]\d)$/)
    expect(['2', '3']).toContain(String(new Date(parsed.serviceDate).getUTCDay()))
    expect(parsed.serviceDate).not.toBe('2026-02-11')
  })

  it('counts departures per hour and direction, ignoring other services', () => {
    const r = route('24')!
    expect(r.passagesByHour[7]).toBe(3)
    expect(r.passagesByHour[8]).toBe(1.5)
    expect(r.passagesByHour[9]).toBe(0)
    expect(route('25')!.passagesByHour[7]).toBe(2)
    expect(route('99')).toBeUndefined()
  })

  it('takes the scheduled pace between stops and keeps the real stops', () => {
    const r = route('24')!
    expect(r.stops).toHaveLength(3)
    expect(r.minPerKm).toBeCloseTo(8 / 0.702, 1)
    expect(r.longName).toBe('Avenue, est')
  })

  it('follows an exception that adds service on the chosen date when asked for it', () => {
    expect(parseGtfs(feed, '2026-02-11').routes.find((r) => r.shortName === '24')!.passagesByHour[7]).toBe(6)
  })
})

describe('GTFS on a sector', () => {
  const elements: OverpassResponse['elements'] = []
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  for (let r = 0; r < 7; r++) {
    const cells = Array.from({ length: 9 }, (_, k) => [r, k - 1] as [number, number])
    elements.push({ type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential', name: `Rangée ${r}` } })
  }
  elements.push({ type: 'relation', id: 77, members: [{ type: 'way', ref: 1003, role: '' }], tags: { route: 'bus', ref: '24' } })
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 6.5 * STEP]
  const network = buildNetwork({ elements }, bbox)
  const result = applyGtfs(network, parseGtfs(feed), 'essai', new Date('2026-01-01T00:00:00Z'))

  it('gives the line of the same number its timetable', () => {
    expect(result.transitLines.find((l) => l.ref === '24')!.gtfs!.passagesByHour[7]).toBe(3)
  })

  it('builds a line OSM does not know on the streets of its stops, and lists the ones outside the sector', () => {
    const made = result.transitLines.find((l) => l.ref === '25')!
    expect(made.wayIds).toEqual([1005])
    expect(result.gtfs).toMatchObject({ source: 'essai', matched: 1, created: 1, unmatched: ['30 Lointaine'] })
  })
})

describe('Second GTFS on the same sector', () => {
  const elements: OverpassResponse['elements'] = []
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  for (let r = 0; r < 7; r++) {
    const cells = Array.from({ length: 9 }, (_, k) => [r, k - 1] as [number, number])
    elements.push({ type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential' } })
  }
  elements.push({ type: 'relation', id: 77, members: [{ type: 'way', ref: 1003, role: '' }], tags: { route: 'bus', ref: '24' } })
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 6.5 * STEP]
  const first = applyGtfs(buildNetwork({ elements }, bbox), parseGtfs(feed), 'premier')
  // Second feed: only route 24, with a single weekday departure at 7 h.
  const second = applyGtfs(
    first,
    parseGtfs({
      ...feed,
      'routes.txt': ['route_id,route_short_name,route_long_name', 'R24,24,Autre société'].join('\n'),
      'trips.txt': ['route_id,service_id,trip_id,direction_id', 'R24,WK,T0,0'].join('\n'),
    }),
    'second',
  )

  it('drops the lines the first import created and keeps only the second timetable on OSM lines', () => {
    expect(first.transitLines.some((l) => l.id < -1_000_000)).toBe(true)
    expect(second.transitLines.some((l) => l.id < -1_000_000)).toBe(false)
    expect(second.transitLines.find((l) => l.ref === '25')).toBeUndefined()
    expect(second.transitLines.find((l) => l.ref === '24')!.gtfs!.passagesByHour[7]).toBe(1)
    expect(second.gtfs).toMatchObject({ source: 'second', matched: 1, created: 0 })
  })
})

describe('GTFS on a sector with a relation per direction', () => {
  const pt = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const elements: OverpassResponse['elements'] = []
  for (let r = 0; r < 7; r++) {
    const cells = Array.from({ length: 9 }, (_, k) => [r, k - 1] as [number, number])
    elements.push({ type: 'way', id: 1000 + r, nodes: cells.map(([a, b]) => id(a, b)), geometry: cells.map(([a, b]) => pt(a, b)), tags: { highway: 'residential' } })
  }
  for (const [relation, way] of [[77, 1003], [78, 1004]]) {
    elements.push({ type: 'relation', id: relation, members: [{ type: 'way', ref: way, role: '' }], tags: { route: 'bus', ref: '24' } })
  }
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 6.5 * STEP, LAT0 + 6.5 * STEP]
  const result = applyGtfs(buildNetwork({ elements }, bbox), parseGtfs(feed), 'essai')

  it('puts the timetable on both lines numbered 24 and counts the feed line once', () => {
    const lines = result.transitLines.filter((l) => l.ref === '24')
    expect(lines).toHaveLength(2)
    for (const l of lines) expect(l.gtfs!.passagesByHour[7]).toBe(3)
    expect(result.gtfs!.matched).toBe(1)
  })
})

describe('CSV stream', () => {
  const text = '﻿a,b,c\r\n1,"x, ""y""",3\r\n\r\n"multi\nline",,\n7,8,9'
  const parse = (chunks: string[]) => {
    const rows: string[][] = []
    const csv = new CsvParser((r) => rows.push(r))
    for (const c of chunks) csv.write(c)
    csv.end()
    return rows
  }

  it('gives the same rows whatever the chunk size, even with quotes and CRLF cut in two', () => {
    const whole = parse([text])
    expect(whole).toEqual([['a', 'b', 'c'], ['1', 'x, "y"', '3'], ['multi\nline', '', ''], ['7', '8', '9']])
    expect(parse([...text])).toEqual(whole)
  })
})

describe('GTFS zip stream', () => {
  it('reads a zip entry by entry, same result as the text reader', async () => {
    const entries = Object.entries(feed)
    const parts: Uint8Array[] = []
    const central: Uint8Array[] = []
    let offset = 0
    for (const [name, text] of entries) {
      const entryName = new TextEncoder().encode(name)
      const raw = new TextEncoder().encode(text)
      const local = new Uint8Array(30 + entryName.length)
      const lv = new DataView(local.buffer)
      lv.setUint32(0, 0x04034b50, true)
      lv.setUint32(18, raw.length, true)
      lv.setUint32(22, raw.length, true)
      lv.setUint16(26, entryName.length, true)
      local.set(entryName, 30)
      const head = new Uint8Array(46 + entryName.length)
      const hv = new DataView(head.buffer)
      hv.setUint32(0, 0x02014b50, true)
      hv.setUint32(20, raw.length, true)
      hv.setUint32(24, raw.length, true)
      hv.setUint16(28, entryName.length, true)
      hv.setUint32(42, offset, true)
      head.set(entryName, 46)
      parts.push(local, raw)
      central.push(head)
      offset += local.length + raw.length
    }
    const end = new Uint8Array(22)
    const ev = new DataView(end.buffer)
    ev.setUint32(0, 0x06054b50, true)
    ev.setUint16(10, entries.length, true)
    ev.setUint32(12, central.reduce((n, c) => n + c.length, 0), true)
    ev.setUint32(16, offset, true)
    const zip = await new Blob([...parts, ...central, end] as BlobPart[]).arrayBuffer()
    expect(await readGtfsZip(zip)).toEqual(parseGtfs(feed))
  })
})

describe('zip reader', () => {
  it('reads stored and deflated entries', async () => {
    const text = 'a,b\n1,2\n'
    const deflated = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
    const raw = new TextEncoder().encode(text)
    const entries = [{ method: 8, data: deflated }, { method: 0, data: raw }]
    const parts: Uint8Array[] = []
    const central: Uint8Array[] = []
    let offset = 0
    entries.forEach((e, i) => {
      const entryName = new TextEncoder().encode(i === 0 ? 'stops.txt' : 'trips.txt')
      const local = new Uint8Array(30 + entryName.length)
      const lv = new DataView(local.buffer)
      lv.setUint32(0, 0x04034b50, true)
      lv.setUint16(8, e.method, true)
      lv.setUint32(18, e.data.length, true)
      lv.setUint32(22, raw.length, true)
      lv.setUint16(26, entryName.length, true)
      local.set(entryName, 30)
      const head = new Uint8Array(46 + entryName.length)
      const hv = new DataView(head.buffer)
      hv.setUint32(0, 0x02014b50, true)
      hv.setUint16(10, e.method, true)
      hv.setUint32(20, e.data.length, true)
      hv.setUint32(24, raw.length, true)
      hv.setUint16(28, entryName.length, true)
      hv.setUint32(42, offset, true)
      head.set(entryName, 46)
      parts.push(local, e.data)
      central.push(head)
      offset += local.length + e.data.length
    })
    const centralSize = central.reduce((n, c) => n + c.length, 0)
    const end = new Uint8Array(22)
    const ev = new DataView(end.buffer)
    ev.setUint32(0, 0x06054b50, true)
    ev.setUint16(10, 2, true)
    ev.setUint32(12, centralSize, true)
    ev.setUint32(16, offset, true)
    const zip = await new Blob([...parts, ...central, end] as BlobPart[]).arrayBuffer()
    expect(await readZipText(zip, () => true)).toEqual({ 'stops.txt': text, 'trips.txt': text })
    expect(await readZipText(zip, (n) => n === 'trips.txt')).toEqual({ 'trips.txt': text })
  })
})
