import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { DECAY_SOURCE, decayDefaultNote } from './commute'
import { BUILDING_KIND_LABELS, DEFAULT_DEMAND } from './demand'
import { BPR_ALPHA, BPR_BETA, BUS_WAIT_HALF_INTERVAL_MIN, CONVERGENCE_VC, STOP_CRITICAL_GAP_S, STOP_FOLLOW_UP_S } from './assign'
import { CALIBRATION_FACTOR_MAX, CALIBRATION_FACTOR_MIN } from './counts'
import { SHARE_NEAR_STOPS, STOP_SNAP_M } from './gtfs'
import { BIKE_INFRA, RAMP_CAPACITY_FACTOR, ROAD_CLASSES } from './roadClasses'
import { localDateOf } from './localDate'
import { buildReport, CSV_SEPARATOR, csvFileName, csvField, dayTotals, decimalComma, describeEdit, relativeChange, streetsAt, toCsv, type Cell, type ReportInput } from './report'
import { clipOdMatrix, odTotals, parseOdFile, type OdMatrix } from './od'
import { buildNetwork, type OverpassResponse } from './osm'
import { referenceZones } from './simulate'
import type { BikeInfra, BuildingKind, CountSite, DemandParams, HourStats, Network, RunResult } from './types'

// The report date is the local date: pin the zone so evening hours in Quebec are tested on any machine.
vi.stubEnv('TZ', 'America/Toronto')

// Splits a CSV file into records of fields, honouring double-quoted fields.
const csvRecords = (csv: string): string[][] => {
  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let quoted = false
  const text = csv.replace(/^\uFEFF/, '')
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted && c === '"' && text[i + 1] === '"') {
      field += '"'
      i++
    } else if (c === '"') {
      quoted = !quoted
    } else if (!quoted && c === CSV_SEPARATOR) {
      record.push(field)
      field = ''
    } else if (!quoted && c === '\r' && text[i + 1] === '\n') {
      record.push(field)
      records.push(record)
      record = []
      field = ''
      i++
    } else {
      field += c
    }
  }
  return records
}

// Characters that make Excel read a cell as a formula (OWASP, CSV injection).
const FORMULA_STARTS = ['=', '+', '-', '@', '\t', '\r', '\n']
const asExported = (text: string) => (FORMULA_STARTS.includes(text.charAt(0)) ? `'${text}` : text)

const network: Network = {
  nodes: [
    { lon: -73.6, lat: 45.5, gateway: false },
    { lon: -73.599, lat: 45.5, gateway: false },
  ],
  signals: [
    { node: 0, cycleS: 90, mainGreenShare: 0.6 },
    { node: 1, cycleS: 120, mainGreenShare: 0.5 },
  ],
  stops: [{ node: 1, segIds: [0] }],
  turnBans: [{ node: 0, fromSeg: 0, toSeg: 0 }],
  segments: [
    {
      id: 0,
      from: 0,
      to: 1,
      coords: [],
      wayId: 1,
      name: 'Rue Principale',
      roadClass: 'primary',
      ramp: false,
      lanesForward: 1,
      lanesBackward: 1,
      speedKmh: 50,
      bike: 'none',
      bikeContraflow: false,
    },
  ],
  buildings: [],
  activityPoints: [],
  transitLines: [],
  bbox: [0, 0, 1, 1],
  importedAt: '2026-11-02T10:00:00.000Z',
  contextLoaded: true,
}

const hours = (scale: number): HourStats[] =>
  Array.from({ length: 24 }, (_, hour) => ({
    hour,
    modes: {
      car: { trips: (hour + 1) * scale, avgMinutes: 10, vehKm: hour * scale },
      bike: { trips: 0, avgMinutes: 0, vehKm: 0 },
      transit: { trips: hour * scale, avgMinutes: 20, vehKm: 0 },
      truck: { trips: hour * 2 * scale, avgMinutes: 15, vehKm: hour * scale },
    },
    residentTrips: { car: 0, bike: 0, transit: 0 },
    unservedTrips: 0,
    carDelayHours: scale,
    congestedSlots: hour % 2,
    buses: 0,
  }))

const run = (scale: number, fits: RunResult['fits'] = []): RunResult => ({
  scenarioKey: 'k',
  nSlots: 2,
  car: [],
  carControlDelay: [],
  carControl: new Uint8Array(2),
  carEndNode: new Int32Array(2).fill(-1),
  turns: [],
  bike: [],
  bus: [],
  truck: [],
  carThrough: [],
  carTime: [],
  carFreeTime: new Float32Array(),
  carCapacity: new Float32Array(),
  hours: hours(scale),
  calibrationFactors: { through: Array(24).fill(1), local: Array(24).fill(2) },
  fits,
  workDistance: null,
  elapsedMs: 0,
})

const site = (id: string, year: number | null = 2025): CountSite => ({
  id,
  source: 'csv',
  name: id,
  lon: 0,
  lat: 0,
  target: 'node',
  hourly: {},
  daily: null,
  year,
})

const input = (over: Partial<ReportInput> = {}): ReportInput => ({
  sector: { name: 'Plateau-Mont-Royal', tile: { x: 3, y: 4 }, network, edits: [], sites: [] },
  base: run(1),
  scenario: null,
  params: DEFAULT_DEMAND,
  calibrate: true,
  now: new Date('2026-12-06T12:00:00Z'),
  ...over,
})

describe('describeEdit, texte vélo', () => {
  const TEXTS: Record<BikeInfra, string> = { none: 'sans aménagement cyclable', lane: 'bande cyclable', track: 'piste séparée', path: 'piste hors rue' }
  const bikes = Object.keys(BIKE_INFRA) as BikeInfra[]
  const describeBike = (name: string, segId: number, bike: BikeInfra) => describeEdit({ kind: 'bike', segId, bike }, { ...network, segments: [{ ...network.segments[0]!, name }] })

  it.each(Object.entries(TEXTS) as [BikeInfra, string][])('%s', (bike, text) => {
    expect(describeBike('Rue Principale', 0, bike)).toBe(`Rue Principale : ${text}`)
  })

  it('names the street and the facility for any value, name and segment', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...bikes), fc.string(), fc.oneof(fc.constant(0), fc.integer()), (bike, name, segId) => {
        expect(describeBike(name, segId, bike)).toBe(`${(segId === 0 && name) || 'rue sans nom'} : ${TEXTS[bike]}`)
      }),
    )
  })

  it('writes two different facilities differently', async () => {
    await fc.assert(
      fc.property(fc.uniqueArray(fc.constantFrom(...bikes), { minLength: 2, maxLength: 2 }), fc.string(), fc.oneof(fc.constant(0), fc.integer()), ([a, b], name, segId) => {
        expect(describeBike(name, segId, a!)).not.toBe(describeBike(name, segId, b!))
      }),
    )
  })
})

describe('buildReport report date', () => {
  // Instants from year 1000 to 9999, with extra weight on 19 h to midnight in Toronto, where UTC is already the next day.
  const anyInstant = fc.date({ min: new Date('1000-01-01T12:00:00Z'), max: new Date('9999-12-30T12:00:00Z'), noInvalidDate: true })
  const quebecEvening = fc
    .record({ day: fc.date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2099-12-31T00:00:00Z'), noInvalidDate: true }), minutes: fc.integer({ min: 19 * 60, max: 24 * 60 - 1 }) })
    .map(({ day, minutes }) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(minutes / 60), minutes % 60))
  const instant = fc.oneof(anyInstant, quebecEvening)
  const pad = (n: number, w: number) => String(n).padStart(w, '0')

  it('is the local date of the computer, not the UTC date', async () => {
    await fc.assert(
      fc.property(instant, (now) => {
        const expected = `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1, 2)}-${pad(now.getDate(), 2)}`
        expect(buildReport(input({ now })).header.reportDate).toBe(expected)
      }),
    )
  })

  it('keeps the YYYY-MM-DD format for any instant', async () => {
    await fc.assert(
      fc.property(anyInstant, (now) => {
        expect(buildReport(input({ now })).header.reportDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      }),
    )
  })

  it('depends only on now, not on the scenario', async () => {
    await fc.assert(
      fc.property(instant, (now) => {
        const without = buildReport(input({ now })).header.reportDate
        const withScenario = buildReport(input({ now, sector: { ...input().sector, edits: [{ kind: 'close', segId: 0 }] }, scenario: run(2) })).header.reportDate
        expect(withScenario).toBe(without)
      }),
    )
  })

  it('dates a report opened at 20 h in Quebec on that same day', () => {
    expect(buildReport(input({ now: new Date('2026-12-07T01:00:00Z') })).header.reportDate).toBe('2026-12-06')
  })
})

describe('buildReport import dates', () => {
  const evening = '2026-12-07T01:28:00Z'

  it('shows an OSM import made at 20 h 28 in Quebec on that same day', () => {
    const sector = { ...input().sector, network: { ...network, importedAt: evening } }
    expect(buildReport(input({ sector, now: new Date('2026-12-07T01:30:00Z') })).header.importedAt).toBe('2026-12-06')
  })

  it('shows an Origin-Destination import made at 20 h 28 in Quebec on that same day in the CSV', () => {
    const od: OdMatrix = { source: 'Essai', year: 2023, importedAt: evening, zones: [], rows: [] }
    const r = buildReport(input({ sector: { ...input().sector, od } }))
    const row = r.assumptions.rows.find((c) => c[1] === 'Matrice Origine-Destination : date d’import')
    expect(row?.[2]).toBe('2026-12-06')
    expect(toCsv(r.assumptions)).toContain('Matrice Origine-Destination : date d’import;2026-12-06')
  })
})

describe('buildReport', () => {
  it('has no changes and no comparison without a scenario, and says so', () => {
    const r = buildReport(input())
    expect(r.changes).toBeNull()
    expect(r.comparison).toBeNull()
    expect(r.header.reportDate).toBe('2026-12-06')
    expect(r.hourly.rows).toHaveLength(25)
    expect(r.csvTables.map((t) => t.id)).toEqual(['indicateurs', 'hypotheses'])
  })

  it('says where the edge volumes come from: the MTMD DJMA of each matched gateway, or the class of the road', () => {
    const edge = (rows: Cell[][]) => rows.filter((row) => row[0] === 'Volumes de bord')
    expect(edge(buildReport(input()).assumptions.rows)).toEqual([['Volumes de bord', 'Source', 'calcul par classe', expect.stringContaining('Débits du MTMD non lus')]])
    const crossing: Network = {
      ...network,
      nodes: [
        { lon: -73.6, lat: 45.5, gateway: true },
        { lon: -73.599, lat: 45.5, gateway: false },
      ],
      segments: [{ ...network.segments[0], coords: [[-73.6, 45.5], [-73.599, 45.5]] }],
      edgeSections: [{ id: 'mtmd:1', name: 'Rue Principale', daily: 12000, year: 2025, lines: [[[-73.61, 45.5], [-73.59, 45.5]]] }],
    }
    const rows = edge(buildReport(input({ sector: { ...input().sector, network: crossing } })).assumptions.rows)
    expect(rows[0]).toEqual(['Volumes de bord', 'Source', 'DJMA du MTMD : 1 entrée ; calcul par classe : 0', expect.any(String)])
    expect(rows[1]).toEqual(['Volumes de bord', expect.stringContaining('Rue Principale'), 6000, expect.stringContaining('DJMA 2025 du MTMD / 2')])
  })

  it('credits the OpenStreetMap contributors in the assumptions', () => {
    const rows = buildReport(input()).assumptions.rows
    expect(rows).toContainEqual(['Sources', 'Réseau, immeubles et feux', '© les contributeurs d’OpenStreetMap', 'ODbL 1.0, openstreetmap.org/copyright'])
  })

  it('cites each agency of the preloaded timetables with the date of its file, and none for a zip', () => {
    const agency = (id: string, name: string, fileDate: string) => ({ id, name, attribution: `Données de ${name}, CC BY 4.0.`, fileDate, serviceDate: '2026-11-03', matched: 2, created: 0 })
    const gtfs = { source: 'Préchargé', importedAt: '2026-12-07T00:00:00Z', serviceDate: '2026-11-03', matched: 4, created: 0, unmatched: [], origin: 'preload' as const }
    const agencies = [agency('stm', 'STM', '2026-11-03'), agency('rtl', 'RTL', '2026-11-02')]
    const sources = (n: Network) => buildReport(input({ sector: { ...input().sector, network: n } })).assumptions.rows.filter((r) => r[0] === 'Sources')
    expect(sources({ ...network, gtfs: { ...gtfs, agencies } })).toEqual([
      ['Sources', 'Réseau, immeubles et feux', '© les contributeurs d’OpenStreetMap', 'ODbL 1.0, openstreetmap.org/copyright'],
      ['Sources', 'Horaires d’autobus : STM', 'fichier du 2026-11-03, jour de service 2026-11-03', 'Données de STM, CC BY 4.0.'],
      ['Sources', 'Horaires d’autobus : RTL', 'fichier du 2026-11-02, jour de service 2026-11-03', 'Données de RTL, CC BY 4.0.'],
    ])
    expect(sources({ ...network, gtfs: { ...gtfs, source: 'stm.zip', origin: undefined } })).toHaveLength(1)
  })

  it('gives the source of the default distance decay', () => {
    const row = buildReport(input()).assumptions.rows.find((r) => r[1] === 'Décroissance de la demande par km')!
    expect(row[2]).toBe(DEFAULT_DEMAND.distanceDecayPerKm)
    expect(row[3]).toBe(decayDefaultNote())
    expect(row[3]).toBe(`Valeur par défaut ${decimalComma(DEFAULT_DEMAND.distanceDecayPerKm)} : ${DECAY_SOURCE}`)
    expect(row[3]).toContain('98-10-0461-01')
  })

  it('writes every finite number with a comma that reads back to the same number', async () => {
    await fc.assert(fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (n) => Number(decimalComma(n).replace(',', '.')) === n))
  })

  it('shows the building kind of each landuse in French, as the assumptions panel does', () => {
    const rows = buildReport(input()).assumptions.rows
    const kinds = Object.keys(DEFAULT_DEMAND.landuseKinds).map((landuse) => rows.find((row) => /landuse/i.test(String(row[1])) && new RegExp(`\\b${landuse}\\b`).test(String(row[1])))?.[2])
    expect(kinds).toEqual(Object.values(DEFAULT_DEMAND.landuseKinds).map((kind) => BUILDING_KIND_LABELS[kind]))
    for (const value of kinds) expect(['residential', 'commercial', 'industrial', 'other']).not.toContain(value)
  })

  it('lists edits by street name and compares the scenario with the base', () => {
    const r = buildReport(input({ sector: { ...input().sector, edits: [{ kind: 'close', segId: 0 }] }, scenario: run(2) }))
    expect(r.changes).toEqual(['Fermer Rue Principale'])
    expect(r.comparison).not.toBeNull()
    const trips = r.comparison!.rows.find((row) => row[0] === 'Voiture : déplacements')!
    expect(trips[1]).toBe(300)
    expect(trips[2]).toBe(600)
    expect(trips[4]).toBe(100)
    expect(r.csvTables.map((t) => t.id)).toContain('comparaison')
  })

  it('day totals equal the sum of the 24 hours', () => {
    const h = hours(1)
    const t = dayTotals(h)
    expect(t.trips.car).toBe(h.reduce((s, x) => s + x.modes.car.trips, 0))
    expect(t.carDelayHours).toBe(24)
    expect(t.congestedSlots).toBe(12)
    expect(t.avgMinutes.car).toBeCloseTo(10)
    expect(t.avgMinutes.bike).toBe(0)
    expect(t.trips.truck).toBe(h.reduce((s, x) => s + x.modes.truck.trips, 0))
    const r = buildReport(input())
    const total = r.hourly.rows.find((row) => row[1] === 'Journée')!
    expect(total[0]).toBe('Réseau actuel')
    expect(total[2]).toBe(t.trips.car)
    expect(toCsv(r.hourly)).toContain(`Réseau actuel;Journée;${t.trips.car}`)
  })

  it('shows the 24 hours of both networks and both day totals when there is a scenario', () => {
    const r = buildReport(input({ sector: { ...input().sector, edits: [{ kind: 'close', segId: 0 }] }, scenario: run(2) }))
    expect(r.hourly.rows).toHaveLength(50)
    expect(r.hourly.rows.filter((row) => row[0] === 'Réseau actuel')).toHaveLength(25)
    expect(r.hourly.rows.filter((row) => row[0] === 'Scénario' && row[1] === 'Journée')).toHaveLength(1)
  })

  it('has the four modes in the hourly table and the comparison', () => {
    const r = buildReport(input({ sector: { ...input().sector, edits: [{ kind: 'close', segId: 0 }] }, scenario: run(2) }))
    for (const label of ['Voiture', 'Vélo', 'Autobus', 'Camion']) {
      expect(r.hourly.columns.some((c) => c.label === `${label} : déplacements`)).toBe(true)
      expect(r.comparison!.rows.some((row) => row[0] === `${label} : déplacements`)).toBe(true)
    }
  })

  it('writes the signal green share as a rounded percentage', () => {
    const r = buildReport(input({ sector: { ...input().sector, network: { ...network, signals: [{ node: 0, cycleS: 90, mainGreenShare: 0.55 }] } } }))
    const row = r.assumptions.rows.find((x) => x[0] === 'Feux' && x[1] !== 'Valeurs par défaut')!
    expect(row[2]).toBe('cycle 90 s, 55 % de vert à l’axe principal')
  })

  it('lists the engine defaults: one row per road class, saturation flow, stop and matching constants, truck shares', () => {
    const rows = buildReport(input()).assumptions.rows
    expect(rows.filter((row) => row[0] === 'Types de rue')).toHaveLength(Object.keys(ROAD_CLASSES).length)
    const primary = rows.find((row) => row[1] === 'Artère principale (primary)')!
    expect(primary[2]).toContain('vitesse par défaut 50 km/h')
    expect(primary[2]).toContain(`capacité ${ROAD_CLASSES.primary.capacityPerLane} véh./h par voie`)
    const names = rows.map((row) => row[1])
    for (const name of ['HCM : débit de saturation par voie à un feu (véh./h)', 'Temps perdu par cycle (s)', 'Intervalle critique (s)', 'Rayon d’appariement à un tronçon (m)', 'Part de camions : autoroute', 'Équivalent voiture d’un camion']) {
      expect(names).toContain(name)
    }
    expect(rows.find((row) => row[1] === 'HCM : débit de saturation par voie à un feu (véh./h)')![2]).toBe(DEFAULT_DEMAND.hcm.baseSaturation)
    expect(rows.filter((row) => row[0] === 'Aménagements cyclables')).toHaveLength(Object.keys(BIKE_INFRA).length)
  })

  it('shows a changed saturation flow once, with its label, and no model constant that still holds the old value', () => {
    const hcm = { ...DEFAULT_DEMAND.hcm, baseSaturation: 1500, allWayStopFlow: 2500 }
    const rows = buildReport(input({ params: { ...DEFAULT_DEMAND, hcm } })).assumptions.rows
    for (const [label, value] of [['HCM : débit de saturation par voie à un feu (véh./h)', 1500], ['HCM : débit d’un arrêt toutes directions (véh./h par voie)', 2500]] as const) {
      expect(rows.filter((row) => row[1] === label).map((row) => row[2])).toEqual([value])
    }
    expect(rows.filter((row) => row[2] === 1800 || row[2] === 2200)).toEqual([])
    expect(rows.some((row) => row[1] === 'Débit de saturation par voie (véh./h)' || row[1] === 'Débit d’un arrêt toutes directions (véh./h par voie)')).toBe(false)
  })

  it('labels every hcm field in French', () => {
    const rows = buildReport(input()).assumptions.rows
    expect(rows.filter((row) => String(row[1]).startsWith('hcm.'))).toEqual([])
    expect(rows.filter((row) => String(row[1]).startsWith('HCM : '))).toHaveLength(5 + 6)
  })

  it('shows the stop gaps of the model only as the fallback of hcm.adjust 0, with the value used', () => {
    const gaps = (adjust: number) => buildReport(input({ params: { ...DEFAULT_DEMAND, hcm: { ...DEFAULT_DEMAND.hcm, adjust } } })).assumptions.rows.filter((row) => row[1] === 'Intervalle critique (s)' || row[1] === 'Intervalle de suivi (s)')
    const off = gaps(0)
    expect(off.map((row) => row[2])).toEqual([STOP_CRITICAL_GAP_S, STOP_FOLLOW_UP_S])
    expect(String(off[0][3])).toContain('« HCM : ajustements actifs » vaut 0')
    expect(gaps(1)).toEqual([])
    const noEffect = buildReport(input()).assumptions.rows.find((row) => row[1] === 'HCM : intervalle critique à un arrêt, tout droit (s)')!
    expect(noEffect[3]).toBe('Sans effet tant que « HCM : ajustements actifs » vaut 0')
  })

  /** Every leaf path of the parameters, as the report flattens them. */
  const leafPaths = (value: unknown, path = ''): string[] =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value).flatMap(([k, v]) => leafPaths(v, path ? `${path}.${k}` : k))
      : [path]
  const paramRows = (params: DemandParams) =>
    buildReport(input({ params })).assumptions.rows.filter((row) => row[0] === 'Demande et choix modal' && row[3] !== 'Constante du modèle')
  const landuseKinds = fc.dictionary(fc.string({ minLength: 1 }), fc.constantFrom<BuildingKind>('residential', 'commercial', 'industrial', 'other'))

  it('labels every default parameter in French, never with its path', () => {
    const paths = leafPaths(DEFAULT_DEMAND)
    for (const path of ['attraction.school', 'poleProfiles.hospital', 'landuseKinds.retail', 'throughShare', 'calmingSpeedKmh.chicane', 'levelCrossingDelayS', 'valueOfTime.carCostPerKm']) {
      expect(paths).toContain(path)
    }
    const labels = paramRows(DEFAULT_DEMAND).map((row) => String(row[1]))
    expect(labels.filter((label) => paths.includes(label) || label.startsWith('Autre paramètre'))).toEqual([])
  })

  it('labels a parameter with any landuse key by its meaning, and keeps one row per parameter', async () => {
    await fc.assert(
      fc.property(landuseKinds, (kinds) => {
        const params = { ...DEFAULT_DEMAND, landuseKinds: kinds }
        const paths = new Set(leafPaths(params))
        const rows = paramRows(params)
        expect(rows.filter((row) => paths.has(String(row[1])))).toEqual([])
        expect(rows).toHaveLength(leafPaths(params).length)
      }),
    )
  })

  it('reuses the panel labels for the through share, level crossings and value of time', () => {
    const labels = paramRows(DEFAULT_DEMAND).map((row) => row[1])
    for (const label of [
      'Part du trafic de bord qui traverse le secteur (0 à 1)',
      'Attente à un passage à niveau (s)',
      'Valeur d’une heure de conducteur ($/h)',
      'Valeur d’une heure de passager ($/h)',
      'Coût par kilomètre d’une voiture ($/km)',
    ]) {
      expect(labels).toContain(label)
    }
  })

  it('exports the assumptions to CSV without a raw parameter path', () => {
    const csv = toCsv(buildReport(input()).assumptions)
    const fields = csv.split(/[;\r\n]/).map((f) => f.replace(/^"|"$/g, ''))
    expect(leafPaths(DEFAULT_DEMAND).filter((path) => fields.includes(path))).toEqual([])
    expect(csv).not.toContain('hcm.adjust')
  })

  it('reports the formula constants with their value and the GTFS import ones as import only', () => {
    const rows = buildReport(input()).assumptions.rows
    const expected: [string, number][] = [
      ['Coefficient α de la fonction temps-débit BPR', BPR_ALPHA],
      ['Exposant β de la fonction temps-débit BPR', BPR_BETA],
      ['Seuil de convergence : rapport débit/capacité en dessous duquel l’affectation s’arrête', CONVERGENCE_VC],
      ['Attente d’un autobus : demi-intervalle de 60 min (min, divisé par les passages par heure)', BUS_WAIT_HALF_INTERVAL_MIN],
      ['Facteur de capacité d’une bretelle', RAMP_CAPACITY_FACTOR],
      ['Borne inférieure des facteurs de calibration', CALIBRATION_FACTOR_MIN],
      ['Borne supérieure des facteurs de calibration', CALIBRATION_FACTOR_MAX],
      ['Distance d’accrochage d’un arrêt au réseau (m)', STOP_SNAP_M],
      ['Part d’arrêts proches du réseau pour qu’une ligne s’y appuie', SHARE_NEAR_STOPS],
    ]
    for (const [name, value] of expected) {
      const row = rows.find((r) => r[1] === name)!
      expect(row[2]).toBe(value)
      expect(String(row[3])).toContain('Constante du modèle')
    }
    expect(String(rows.find((r) => r[1] === 'Distance d’accrochage d’un arrêt au réseau (m)')![3])).toContain('seulement à l’import')
  })

  it('reports both calibration factor series, the grid rotation and the signal source', () => {
    const rows = buildReport(input()).assumptions.rows
    expect(rows.find((row) => row[1] === 'Facteurs de calibration du trafic de transit (0 h à 23 h)')![2]).toBe(Array(24).fill(1).join(' | '))
    expect(rows.find((row) => row[1] === 'Facteurs de calibration des déplacements locaux (0 h à 23 h)')![2]).toBe(Array(24).fill(2).join(' | '))
    const rotation = rows.find((row) => row[1] === 'Rotation de la grille de rues (°)')!
    expect(rotation[2]).toBe(57)
    expect(rotation[3]).toContain('Montréal')
    expect(rotation[3]).toContain('codes de mouvement dans l’agglomération')
    expect(rows.find((row) => row[0] === 'Feux' && row[1] !== 'Valeurs par défaut')![3]).toContain('source : OpenStreetMap')
    expect(rows.find((row) => row[1] === 'Autoroute (motorway)')![2]).toContain('vélo interdit')
  })

  it('writes decimal series, road class efforts and numeric parameters with a decimal comma, on screen and in the CSV', async () => {
    const decimal = fc.double({ min: 0.001, max: 10, noNaN: true }).filter((x) => !Number.isInteger(x))
    const day = fc.array(decimal, { minLength: 24, maxLength: 24 })
    await fc.assert(
      fc.property(day, day, decimal, (through, local, throughShare) => {
        const base = { ...run(1), calibrationFactors: { through, local } }
        const params = { ...DEFAULT_DEMAND, throughShare }
        const table = buildReport(input({ base, params })).assumptions
        // Values and notes only: labels hold node coordinates (lat, lon) with a point, and the licence row names « ODbL 1.0 », a version.
        const rows = table.rows.filter((row) => row[0] !== 'Sources').map((row) => row.slice(2))
        expect(rows.flat().filter((cell) => typeof cell === 'string' && /\d\.\d/.test(cell))).toEqual([])
        const fields = toCsv({ ...table, columns: table.columns.slice(2), rows }).split(/[;\r\n]/)
        expect(fields.filter((f) => /\d\.\d/.test(f))).toEqual([])
        expect(table.rows.find((row) => row[1] === 'Part du trafic de bord qui traverse le secteur (0 à 1)')![2]).toBe(throughShare)
      }),
      { numRuns: 30 },
    )
  })

  it('keeps every numeric parameter a number in the table, formatting it only for display and export', async () => {
    const scalarPaths = leafPaths(DEFAULT_DEMAND).filter((path) => !path.includes('.') && typeof (DEFAULT_DEMAND as unknown as Record<string, unknown>)[path] === 'number')
    expect(scalarPaths.length).toBeGreaterThan(3)
    await fc.assert(
      fc.property(fc.constantFrom(...scalarPaths), fc.double({ min: -1e6, max: 1e6, noNaN: true }), (path, value) => {
        const params = { ...DEFAULT_DEMAND, [path]: value } as DemandParams
        const rows = paramRows(params)
        const row = rows[leafPaths(params).indexOf(path)]
        expect(typeof row[2]).toBe('number')
        expect(Object.is(row[2], value)).toBe(true)
      }),
      { numRuns: 50 },
    )
  })

  it('gives a null relative change when the base is 0', () => {
    expect(relativeChange(0, 5)).toBeNull()
    expect(relativeChange(0, 0)).toBeNull()
    expect(relativeChange(200, 100)).toBe(-50)
    const r = buildReport(input({ sector: { ...input().sector, edits: [{ kind: 'close', segId: 0 }] }, scenario: run(2) }))
    const bike = r.comparison!.rows.find((row) => row[0] === 'Vélo : déplacements')!
    expect(bike[4]).toBeNull()
  })

  it('reports every demand parameter, signals with default marks, stops and turn bans', () => {
    const r = buildReport(input())
    const names = r.assumptions.rows.map((row) => row[1])
    expect(names).toContain('Constante du choix modal : vélo')
    expect(names).toContain('Attraction : un commerce ou bureau cartographié')
    const signals = r.assumptions.rows.filter((row) => row[0] === 'Feux' && String(row[3]).startsWith('Valeur'))
    expect(signals.map((s) => s[3])).toEqual(['Valeur par défaut, source : OpenStreetMap', 'Valeur ajustée, source : OpenStreetMap'])
    expect(r.assumptions.rows.some((row) => row[0] === 'Arrêts')).toBe(true)
    expect(r.assumptions.rows.some((row) => row[0] === 'Virages interdits')).toBe(true)
  })

  it('tells the approaches that yield from those that stop', () => {
    const shown = (control: Partial<Network['stops'][number]>) => {
      const stops = [{ node: 1, segIds: [0], ...control }]
      const r = buildReport(input({ sector: { ...input().sector, network: { ...network, stops } } }))
      return r.assumptions.rows.find((row) => row[0] === 'Arrêts' && String(row[1]).startsWith('Rue Principale'))![2]
    }
    expect(shown({})).toBe('1 approche à l’arrêt')
    expect(shown({ segIds: [0, 1] })).toBe('2 approches à l’arrêt')
    expect(shown({ segIds: [0, 1], yield: true })).toBe('2 approches en cédez-le-passage')
    expect(shown({ segIds: [0, 1, 2], yieldSegIds: [2] })).toBe('2 approches à l’arrêt, 1 approche en cédez-le-passage')
  })

  it('has no validation table for a sector without counts', () => {
    expect(buildReport(input()).validation).toBeNull()
  })

  it('leaves a cell empty where a site has no observation, and flags unmatched sites', () => {
    const geh = Array.from({ length: 24 }, (_, h) => (h === 8 ? 3 : h === 9 ? 7 : null))
    const fits: RunResult['fits'] = [
      { siteId: 'A', matched: true, distanceM: 12, model: null, geh, modelThrough: null, approaches: [] },
      { siteId: 'B', matched: false, distanceM: 900, model: null, geh: null, modelThrough: null, approaches: [] },
    ]
    const r = buildReport(input({ sector: { ...input().sector, sites: [site('A'), site('B', null)] }, base: run(1, fits) }))
    const v = r.validation!
    const rowA = v.table.rows[0]
    expect(rowA.slice(7).filter((c) => c === null)).toHaveLength(22)
    expect(rowA[7 + 8]).toBe(3)
    expect(rowA.some((c) => Number.isNaN(c))).toBe(false)
    expect(v.hoursCompared).toBe(2)
    expect(v.hoursUnder5).toBe(1)
    expect(v.unmatchedSites).toEqual(['B'])
    expect(r.header.countYears).toEqual([2025])
    expect(r.header.undatedCounts).toBe(true)
  })

  it('gives the source, date, method and confidence of each count, on screen and in the CSV, by the rule of the project', () => {
    const provenance = { reference: 'r', licence: 'l', date: '2025-12-06', method: 'tube' as const, author: 'a' }
    const sites: CountSite[] = [
      { ...site('A'), source: 'montreal', date: '2025-12-06' },
      { ...site('B', 2016), source: 'mtmd' },
      site('C', null),
      { ...site('D'), source: 'communaute', provenance },
    ]
    const table = (params = DEFAULT_DEMAND) => buildReport(input({ sector: { ...input().sector, sites }, params })).validation!.table
    expect(table().columns.slice(0, 5).map((c) => c.label)).toEqual(['Site', 'Source', 'Date du comptage', 'Méthode', 'Confiance'])
    const expected = [
      ['A', 'Ville de Montréal', '2025-12-06', 'inconnue', 'élevée (78 %)'],
      ['B', 'MTMD', '2016', 'inconnue', 'faible (21 %)'],
      ['C', 'Fichier importé', 'date inconnue', 'inconnue', 'faible (31 %)'],
      ['D', 'Communauté', '2025-12-06', 'tube pneumatique', 'élevée (74 %)'],
    ]
    expect(table().rows.map((row) => row.slice(0, 5))).toEqual(expected)
    const csv = csvRecords(toCsv(table()))
    for (const row of expected) expect(csv.map((r) => r.slice(0, 5))).toContainEqual(row)
    const strict = { ...DEFAULT_DEMAND, countConfidence: { ...DEFAULT_DEMAND.countConfidence, high: 0.9 } }
    expect(table(strict).rows[0][4]).toBe('moyenne (78 %)')
  })

  it('gives in the header the years of the dates shown, whatever year the project saved beside them', () => {
    const provenance = { reference: 'r', licence: 'l', date: '2023-05-14', method: 'tube' as const, author: 'a' }
    const sites: CountSite[] = [
      { ...site('A', null), date: '2025-05-14' },
      { ...site('B', 2019), date: '2024-05-14' },
      { ...site('C', 2018), date: '2024-05-14', source: 'communaute', provenance },
      { ...site('D', 2016), date: 'mai 2025' },
      site('E', null),
    ]
    const r = buildReport(input({ sector: { ...input().sector, sites } }))
    expect(r.header.countYears).toEqual([2016, 2023, 2024, 2025])
    expect(r.header.undatedCounts).toBe(true)
    // A day without a saved year dates the count, as in the validation table.
    const dayOnly = buildReport(input({ sector: { ...input().sector, sites: [sites[0]] } })).header
    expect(dayOnly.countYears).toEqual([2025])
    expect(dayOnly.undatedCounts).toBe(false)
    expect(r.validation!.table.rows.map((row) => row[2])).toEqual(['2025-05-14', '2024-05-14', '2023-05-14', '2016', 'date inconnue'])
  })

  it('lists every value of the confidence rule in the assumptions, with a readable label and the formula', () => {
    const countConfidence = {
      halfLifeYears: 11, undatedFactor: 0.12, high: 0.13, medium: 0.14,
      source: { montreal: 0.15, mtmd: 0.16, communaute: 0.17, csv: 0.18 },
      method: { camera: 0.19, tube: 0.21, manuel: 0.22, inconnue: 0.23 },
    }
    const rows = buildReport(input({ params: { ...DEFAULT_DEMAND, countConfidence } })).assumptions.rows.filter((row) => String(row[1]).startsWith('Confiance d’un comptage : '))
    expect(Object.fromEntries(rows.map((row) => [String(row[1]).slice('Confiance d’un comptage : '.length), row[2]]))).toEqual({
      'demi-vie d’un comptage (ans)': 11,
      'facteur d’âge d’un comptage sans date (0 à 1)': 0.12,
      'seuil de la confiance élevée (0 à 1)': 0.13,
      'seuil de la confiance moyenne (0 à 1)': 0.14,
      'poids de la source : Ville de Montréal (0 à 1)': 0.15,
      'poids de la source : MTMD (0 à 1)': 0.16,
      'poids de la source : Communauté (0 à 1)': 0.17,
      'poids de la source : Fichier importé (0 à 1)': 0.18,
      'poids de la méthode : caméra (0 à 1)': 0.19,
      'poids de la méthode : tube pneumatique (0 à 1)': 0.21,
      'poids de la méthode : comptage manuel (0 à 1)': 0.22,
      'poids de la méthode : inconnue (0 à 1)': 0.23,
    })
    for (const row of rows) expect(row[3]).toContain('0,5^(âge en années / demi-vie)')
  })
})

describe('node labels in the assumptions', () => {
  const seg = (id: number, from: number, to: number, name = ''): Network['segments'][number] => ({ ...network.segments[0], id, from, to, name })
  // Node 0 at the crossing of two named streets, node 3 at the end of an unnamed one, both at (lat, lon).
  const labelled = (lat: number, lon: number, a = 'Rue A', b = 'Rue B'): Network => ({
    ...network,
    nodes: [
      { lon, lat, gateway: false },
      { lon: -73.599, lat: 45.5, gateway: false },
      { lon: -73.598, lat: 45.501, gateway: false },
      { lon, lat, gateway: false },
    ],
    segments: [seg(0, 0, 1, a), seg(1, 2, 0, b), seg(2, 1, 3)],
    signals: [
      { node: 0, cycleS: 90, mainGreenShare: 0.6 },
      { node: 3, cycleS: 90, mainGreenShare: 0.6 },
    ],
    stops: [],
    turnBans: [],
  })
  const report = (n: Network) => buildReport(input({ sector: { ...input().sector, network: n } }))
  const signalRows = (n: Network) => report(n).assumptions.rows.filter((r) => r[0] === 'Feux' && r[1] !== 'Valeurs par défaut')

  it('names a signal at a crossing "Rue A / Rue B (lat, lon)" with a decimal point, on screen and in the CSV', () => {
    const n = labelled(45.5, -73.6)
    expect(signalRows(n)[0][1]).toBe('Rue A / Rue B (45.50000, -73.60000)')
    expect(toCsv(report(n).assumptions)).toContain(';Rue A / Rue B (45.50000, -73.60000);')
  })

  it('names a node without a named street by its coordinates, and a missing node by its id', () => {
    const n = labelled(45.5, -73.6)
    expect(signalRows(n)[1][1]).toBe('45.50000, -73.60000')
    const missing: Network = { ...n, signals: [{ node: 9, cycleS: 90, mainGreenShare: 0.6 }] }
    expect(signalRows(missing)[0][1]).toBe('nœud 9')
  })

  it('writes coordinates that read back unambiguously: two numbers, 5 decimals, decimal point', async () => {
    await fc.assert(
      fc.property(fc.double({ min: -90, max: 90, noNaN: true }), fc.double({ min: -180, max: 180, noNaN: true }), (lat, lon) => {
        const [named, unnamed] = signalRows(labelled(lat, lon)).map((r) => String(r[1]))
        expect(named.startsWith('Rue A / Rue B (')).toBe(true)
        for (const where of [named.slice(named.lastIndexOf('(') + 1, -1), unnamed]) {
          const parts = where.split(', ')
          expect(parts).toHaveLength(2)
          for (const p of parts) expect(p).toMatch(/^-?\d+\.\d{5}$/)
          // toFixed(5) rounds to the nearest 0.00001; the slack absorbs the binary representation of the bound.
          expect(Math.abs(Number(parts[0]) - lat)).toBeLessThanOrEqual(0.000005 + 1e-12)
          expect(Math.abs(Number(parts[1]) - lon)).toBeLessThanOrEqual(0.000005 + 1e-12)
        }
      }),
    )
  })

  it('keeps a node label in a single CSV cell whatever the street names', async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.string({ minLength: 1 }), (a, b) => {
        const table = report(labelled(45.5, -73.6, a, b)).assumptions
        const label = String(table.rows.find((r) => r[0] === 'Feux' && r[1] !== 'Valeurs par défaut')![1])
        const row = csvRecords(toCsv(table)).find((r) => r[0] === 'Feux' && r[1] === asExported(label))
        expect(row).toBeDefined()
        expect(row).toHaveLength(table.columns.length)
      }),
    )
  })
})

describe('CSV', () => {
  it('writes every finite number to the CSV with a decimal comma and no point', async () => {
    await fc.assert(fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (n) => !csvField(n).includes('.')))
  })

  it('escapes the separator, quotes and line breaks', () => {
    expect(csvField('a;b')).toBe('"a;b"')
    expect(csvField('dit "oui"')).toBe('"dit ""oui"""')
    expect(csvField('ligne\nsuivante')).toBe('"ligne\nsuivante"')
    expect(csvField('simple')).toBe('simple')
    expect(csvField(null)).toBe('')
    expect(csvField(NaN)).toBe('')
  })

  it('uses a decimal comma and keeps full precision', () => {
    expect(csvField(1.23456789)).toBe('1,23456789')
  })

  it('starts with a BOM, keeps accents, and ends rows with CRLF', () => {
    const csv = toCsv({ id: 't', title: 't', columns: [{ label: 'Durée', format: 'text' }, { label: 'Note', format: 'text' }], rows: [['é;à', 2.5]] })
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(csv.slice(1)).toBe('Durée;Note\r\n"é;à";2,5\r\n')
  })

  // Any text, with the characters that matter to a CSV file or to Excel drawn often.
  const text = fc.string({
    unit: fc.oneof(fc.constantFrom(...FORMULA_STARTS, ';', '"', "'", ' ', 'a', 'é'), fc.string({ unit: 'binary', minLength: 1, maxLength: 1 })),
  })
  const formula = fc.tuple(fc.constantFrom(...FORMULA_STARTS), text).map(([start, rest]) => start + rest)
  const readBack = (cell: Cell) => csvRecords(`\uFEFF${csvField(cell)}\r\n`)[0][0]

  it('puts an apostrophe before a text that Excel would read as a formula, inside the quotes', () => {
    for (const start of FORMULA_STARTS) expect(readBack(`${start}1`)).toBe(`'${start}1`)
    expect(csvField('=1+1')).toBe("'=1+1")
    expect(csvField('=A1;B1')).toBe('"\'=A1;B1"')
    expect(csvField('-"x"')).toBe('"\'-""x"""')
  })

  it('starts every field read back from a formula-like text with an apostrophe', async () => {
    await fc.assert(fc.property(formula, (t) => readBack(t).startsWith("'")))
  })

  it('reads back any text unchanged, or after one apostrophe when it starts like a formula', async () => {
    await fc.assert(
      fc.property(fc.oneof(text, formula), (t) => {
        expect(csvRecords(`\uFEFF${csvField(t)}\r\n`)).toEqual([[asExported(t)]])
      }),
    )
  })

  it('writes numbers without an apostrophe, and an empty field for a missing or infinite one', async () => {
    expect(csvField(-1.5)).toBe('-1,5')
    for (const empty of [null, NaN, Infinity, -Infinity]) expect(csvField(empty)).toBe('')
    await fc.assert(
      fc.property(fc.double(), (n) => {
        expect(csvField(n)).toBe(Number.isFinite(n) ? decimalComma(n) : '')
      }),
    )
  })

  it('keeps the rows and columns of any table, with no text cell left starting like a formula', async () => {
    const cell: fc.Arbitrary<Cell> = fc.oneof(text, formula, fc.constantFrom('a;=1', '"=1', 'a\r\n=1'), fc.double(), fc.constant(null))
    const table = fc.integer({ min: 1, max: 5 }).chain((width) =>
      fc.record({
        labels: fc.array(fc.oneof(text, formula), { minLength: width, maxLength: width }),
        rows: fc.array(fc.array(cell, { minLength: width, maxLength: width }), { maxLength: 5 }),
      }),
    )
    await fc.assert(
      fc.property(table, ({ labels, rows }) => {
        const records = csvRecords(toCsv({ id: 't', title: 't', columns: labels.map((label) => ({ label, format: 'text' })), rows }))
        const written = (c: Cell) => (typeof c === 'string' ? asExported(c) : csvField(c))
        expect(records).toEqual([labels, ...rows].map((r) => r.map(written)))
        const texts = [labels, ...rows].flatMap((r, i) => r.flatMap((c, j) => (typeof c === 'string' ? [records[i][j]] : [])))
        for (const t of texts) expect(FORMULA_STARTS).not.toContain(t.charAt(0))
      }),
    )
  })

  it('names files <secteur>-<tableau>-<date>.csv without accents or spaces', () => {
    expect(csvFileName('Plateau-Mont-Royal / Été', 'geh', '2026-12-06')).toBe('plateau-mont-royal-ete-geh-2026-12-06.csv')
  })

})

describe('Origin-Destination matrix in the assumptions', () => {
  const SIZE = 7
  const STEP = 0.0015
  const LAT0 = 45.5
  const LON0 = -73.6
  const grid = (): OverpassResponse => {
    const elements: OverpassResponse['elements'] = []
    const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
    const point = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
    const way = (wid: number, cells: [number, number][]) =>
      elements.push({ type: 'way', id: wid, nodes: cells.map(([r, c]) => id(r, c)), geometry: cells.map(([r, c]) => point(r, c)), tags: { highway: 'residential' } })
    for (let r = 0; r < SIZE; r++) way(1000 + r, Array.from({ length: SIZE + 2 }, (_, k) => [r, k - 1]))
    for (let c = 0; c < SIZE; c++) way(2000 + c, Array.from({ length: SIZE + 2 }, (_, k) => [k - 1, c]))
    let bid = 5000
    for (let r = 1; r < SIZE - 1; r++)
      for (let c = 0; c < SIZE - 1; c++) {
        const a = point(r + 0.2, c + 0.2)
        const b = point(r + 0.8, c + 0.8)
        elements.push({ type: 'way', id: bid++, nodes: [1, 2, 3, 4, 1], geometry: [a, { lat: a.lat, lon: b.lon }, b, { lat: b.lat, lon: a.lon }, a], tags: { building: r < 4 ? 'retail' : 'apartments', 'building:levels': '3' } })
      }
    return { elements }
  }
  const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + (SIZE - 0.5) * STEP, LAT0 + (SIZE - 0.5) * STEP]
  const gridNetwork = buildNetwork(grid(), bbox)
  const split = LAT0 + 2.5 * STEP
  const box = (w: number, s: number, e: number, n: number) => [[w, s], [e, s], [e, n], [w, n], [w, s]]
  const od: OdMatrix = clipOdMatrix(
    parseOdFile(
      JSON.stringify({
        format: 'trafficity-od',
        version: 1,
        source: 'Jeu d’essai synthétique',
        year: 2023,
        zones: [
          { id: 'S', ring: box(bbox[0], bbox[1], bbox[2], split) },
          { id: 'N', ring: box(bbox[0], split, bbox[2], bbox[3] + 4 * STEP) },
          { id: 'E', ring: box(LON0 + 20 * STEP, LAT0 + 2 * STEP, LON0 + 25 * STEP, LAT0 + 4 * STEP) },
        ],
        rows: [
          { origin: 'N', destination: 'S', hour: 8, purpose: 'travail', mode: 'carDriver', trips: 100 },
          { origin: 'N', destination: 'S', hour: 8, purpose: 'travail', mode: 'walk', trips: 30 },
          { origin: 'E', destination: 'N', hour: 8, purpose: 'travail', mode: 'carDriver', trips: 50 },
        ],
      }),
    ),
    [bbox],
  )
  const withNetwork = (extra: Partial<ReportInput['sector']>) => input({ sector: { ...input().sector, network: gridNetwork, ...extra } })
  const value = (rows: Cell[][], label: string) => rows.find((r) => r[0] === 'Demande' && r[1] === label)?.[2]

  it('gives the source, the counts and the daily totals the panel shows', () => {
    const r = buildReport(withNetwork({ od }))
    const totals = odTotals(referenceZones(gridNetwork, DEFAULT_DEMAND), od, [gridNetwork.bbox])
    const rows = r.assumptions.rows
    expect(value(rows, 'Matrice Origine-Destination : source')).toBe('Jeu d’essai synthétique')
    expect(value(rows, 'Matrice Origine-Destination : année de l’enquête')).toBe(2023)
    expect(value(rows, 'Matrice Origine-Destination : date d’import')).toBe(localDateOf(od.importedAt))
    expect(value(rows, 'Matrice Origine-Destination : zones')).toBe(3)
    expect(value(rows, 'Matrice Origine-Destination : lignes')).toBe(3)
    expect(totals.persons).toBeGreaterThan(0)
    expect(value(rows, 'Déplacements entre cellules du secteur (personnes)')).toBe(Math.round(totals.persons))
    expect(value(rows, 'Voitures échangées avec l’extérieur')).toBe(Math.round(totals.cars))
    expect(value(rows, 'Déplacements écartés')).toBe(Math.round(totals.ignored))
    expect(r.csvTables.find((t) => t.id === 'hypotheses')?.rows.some((row) => row[1] === 'Matrice Origine-Destination : source')).toBe(true)
  })

  it('flags the zones the sector edge cuts', () => {
    const cut = value(buildReport(withNetwork({ od })).assumptions.rows, 'Zones coupées par le bord du secteur (part gardée)')
    expect(cut).toEqual(expect.stringContaining('N 50,0'))
  })

  it('says the demand is all gravity without a matrix', () => {
    const rows = buildReport(input()).assumptions.rows
    expect(rows.filter((r) => r[0] === 'Demande')).toEqual([['Demande', 'Matrice Origine-Destination', 'aucune', expect.stringContaining('modèle gravitaire')]])
  })
})

describe('streetsAt', () => {
  // A name with a slash would make the joined text ambiguous to split.
  const name = fc.oneof(fc.constantFrom('', 'Rue A', 'Rue B', 'Rue C', 'Rue D', 'Rue E'), fc.string().filter((s) => !s.includes('/')))
  const segment = fc.record({ from: fc.nat(3), to: fc.nat(3), name })

  it('gives three distinct names at most, each from a street of the node, and nothing only when none is named', async () => {
    await fc.assert(
      fc.property(fc.array(segment, { maxLength: 20 }), fc.nat(3), (streets, node) => {
        const net: Network = { ...network, segments: streets.map((s, id) => ({ ...network.segments[0], id, ...s })) }
        const named = new Set(streets.filter((s) => (s.from === node || s.to === node) && s.name).map((s) => s.name))
        const text = streetsAt(net, node)
        const parts = text === '' ? [] : text.split(' / ')
        expect(parts).toHaveLength(Math.min(3, named.size))
        expect(new Set(parts).size).toBe(parts.length)
        for (const part of parts) expect(named).toContain(part)
        expect(text === '').toBe(named.size === 0)
      }),
    )
  })
})
