import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseCommunityEntry } from '../engine/communityCounts'
import { calibrationFactors, CALIBRATION_FACTOR_MAX, CALIBRATION_FACTOR_MIN, fitSites, fitTurns, keepRingSites, matchSites, parseGenericCounts, parseMontrealCounts, parseMtmdEdgeSections, parseMtmdSections, type SiteMatch } from '../engine/counts'
import { localDateOf } from '../engine/localDate'
import { BUILDING_KIND_LABELS, buildZones, DEFAULT_DEMAND } from '../engine/demand'
import { applyGtfs, applyGtfsFeeds, carryGtfs, type GtfsRoute } from '../engine/gtfs'
import { applyEdits, buildGraph, signalApproaches } from '../engine/graph'
import { addContext, buildGroupNetwork, buildNetwork, MAX_MAXSPEED_KMH, MIN_MAXSPEED_KMH, osmBusStops, parseMaxspeed } from '../engine/osm'
import { PARAM_LIMITS } from '../engine/paramLimits'
import { buildReport, describeEdit } from '../engine/report'
import { BIKE_INFRA, ROAD_CLASSES } from '../engine/roadClasses'
import { planSignalEdits } from '../engine/signalPlans'
import { busLines, edgeVolumes, sampleTrips, simulate } from '../engine/simulate'
import { COMPASS, MODES, type BuildingKind, type CountSite, type Crossing, type EdgeSection, type Edit, type Mode, type RoadClass, type TransitLine, type TurnResult } from '../engine/types'
import inspectorSource from '../ui/Inspector.tsx?raw'
import mapViewSource from '../ui/MapView.tsx?raw'
import { controlHandles, shownSignals } from '../ui/controlHandles'
import { crossingFeatures, crossingSummary } from '../ui/crossingLayer'
import { addLanduse, clamp, removeLanduse, renameLanduse, setLanduseKind } from '../ui/assumptions'
import { escapeHtml } from '../ui/format'
import { siteQuality, siteTipHtml } from '../ui/siteQuality'
import { contiguous, groupId, MAX_NOTICE_LENGTH, MAX_NOTICES, remapEdits } from './group'
import { parseProject, PROJECT_FILE_VERSION, repairBuildings, repairCrossings, repairGtfs, repairSavedLanduse, repairParkingLots, repairSavedLimits, repairSavedSpeeds, repairSignals, serializeProject, withDefaultParams } from './projectFile'
import type { Project, Sector, SectorGroup } from './store'
import { tileBbox, tileKey, type Tile } from './tiles'

const network = {
  nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [],
  bbox: [0, 0, 1, 1], importedAt: '2026-01-01', contextLoaded: true,
}
const sector = { id: '1:2', name: 'Rue A et Rue B', tile: { x: 1, y: 2 }, edits: [], sites: [], network }
const project = { sectors: [sector], groups: [], activeId: '1:2', params: DEFAULT_DEMAND, calibrate: true } as unknown as Project
const wrap = (p: unknown, version: unknown = PROJECT_FILE_VERSION) => JSON.stringify({ format: 'trafficity', version, project: p })
const without = (o: object, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key))

// The test street and bus relation 24 on it, shared by several describes. The last describe checks that no test changed them.
const testStreet = buildNetwork(
  { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lat: 45.5, lon: -73.6 }, { lat: 45.5, lon: -73.597 }], tags: { highway: 'residential' } }] },
  [-73.601, 45.499, -73.596, 45.502],
)
const line24 = { elements: [{ type: 'relation' as const, id: 7, members: [{ type: 'way' as const, ref: 1, role: '' }], tags: { route: 'bus', ref: '24' } }] }
// Read before any test runs.
const untouchedShared = structuredClone({ testStreet, line24 })
const untouchedProject = structuredClone({ project, sector, network })
// The test street after a GTFS import at a fixed instant, and a network saved in the project then opened again.
const imported = (list: GtfsRoute[]) => applyGtfs(testStreet, { serviceDate: '2026-01-06', routes: list }, 'essai', new Date('2026-01-01T00:00:00Z'))
const reopened = (net: unknown) => parseProject(serializeProject({ ...project, sectors: [{ ...sector, network: net }] } as unknown as Project)).sectors[0].network
// The bus lines and the GTFS notice of a network once the context arrives.
const timetables = (net: ReturnType<typeof imported>, context: Parameters<typeof addContext>[1] = line24) => {
  const { transitLines, gtfs } = addContext(net, context)
  return { transitLines, gtfs }
}

describe('bus lines with their network and operator', () => {
  const line = { id: 7, ref: '1', name: 'Ligne 1', wayIds: [1] }
  const open = (lines: object[]) => reopened({ ...testStreet, transitLines: lines })
  const tags = fc.record({ network: fc.string(), operator: fc.string() }, { requiredKeys: [] })

  it('property: saved and opened again, a line keeps them and gives the same buses', async () => {
    await fc.assert(
      fc.property(fc.array(tags, { minLength: 1, maxLength: 4 }), (drawn) => {
        const net = { ...testStreet, transitLines: drawn.map((t, i) => ({ ...line, id: i + 1, ...t })) }
        const again = open(net.transitLines)
        expect(again.transitLines).toEqual(net.transitLines)
        expect(busLines(applyEdits(again, []))).toEqual(busLines(applyEdits(net, [])))
      }),
    )
  })

  it('property: drops a tag that is not a text and still opens, as a line saved without it', async () => {
    const notText = fc.oneof(fc.integer(), fc.boolean(), fc.constant(null), fc.array(fc.string()), fc.dictionary(fc.string(), fc.string()))
    await fc.assert(
      fc.property(notText, notText, (network, operator) => {
        expect(open([{ ...line, network, operator }]).transitLines).toEqual([line])
      }),
    )
  })
})

describe('project file', () => {
  it('round-trips the project', () => {
    expect(parseProject(serializeProject(project))).toEqual(project)
  })

  it('round-trips right-on-red rules and protected left phases', () => {
    const edits = [
      { kind: 'signal', node: 4, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare: 0.15 },
      { kind: 'rightOnRed', node: 4, allowed: false },
    ]
    const withEdits = { ...project, sectors: [{ ...sector, edits }] } as unknown as Project
    expect(parseProject(serializeProject(withEdits))).toEqual(withEdits)
  })

  it('opens a project saved before the confidence rule with its defaults, and refuses a value outside its limits', () => {
    const { countConfidence, ...oldParams } = DEFAULT_DEMAND
    expect(parseProject(wrap({ ...project, params: oldParams })).params.countConfidence).toEqual(countConfidence)
    const partial = { ...oldParams, countConfidence: { halfLifeYears: 8, source: { csv: 0.2 } } }
    expect(parseProject(wrap({ ...project, params: partial })).params.countConfidence).toEqual({ ...countConfidence, halfLifeYears: 8, source: { ...countConfidence.source, csv: 0.2 } })
    const outside: [string, object][] = [
      ['halfLifeYears', { halfLifeYears: 0 }],
      ['undatedFactor', { undatedFactor: -0.1 }],
      ['high', { high: 1.1 }],
      ['medium', { medium: 2 }],
      ['source.mtmd', { source: { mtmd: 2 } }],
      ['method.inconnue', { method: { inconnue: -1 } }],
    ]
    for (const [path, patch] of outside) {
      expect(() => parseProject(wrap({ ...project, params: { ...oldParams, countConfidence: patch } })), path).toThrow(`countConfidence.${path}`)
      const saved = withDefaultParams({ ...oldParams, countConfidence: patch })
      expect(repairSavedLimits(saved).countConfidence, path).toEqual(countConfidence)
    }
  })

  it('keeps an edited confidence rule', () => {
    const edited = { ...project, params: { ...DEFAULT_DEMAND, countConfidence: { ...DEFAULT_DEMAND.countConfidence, halfLifeYears: 9, high: 0.85 } } } as Project
    expect(parseProject(serializeProject(edited)).params.countConfidence).toEqual(edited.params.countConfidence)
  })

  it('keeps only the fields saved in IndexedDB', () => {
    const extra = { ...project, job: { kind: 'idle' } } as Project
    expect(Object.keys(JSON.parse(serializeProject(extra)).project).sort()).toEqual(['activeId', 'calibrate', 'params', 'sectors'])
  })

  it('reads a project saved before places were typed', () => {
    const { attraction, poleProfiles, ...oldParams } = DEFAULT_DEMAND
    const { school, college, university, hospital, ...oldAttraction } = attraction
    const old = {
      ...project,
      sectors: [{ ...sector, network: { ...network, activityPoints: [[-73.6, 45.5], [-73.61, 45.51]] } }],
      params: { ...oldParams, attraction: oldAttraction },
    }
    const read = parseProject(wrap(old))
    expect(read.sectors[0].network.activityPoints).toEqual([
      { at: [-73.6, 45.5], kind: 'other' },
      { at: [-73.61, 45.51], kind: 'other' },
    ])
    expect(read.params.attraction.school).toBe(attraction.point)
    expect(read.params.attraction.point).toBe(attraction.point)
    expect(read.params.poleProfiles).toEqual(poleProfiles)
  })

  it('falls back to the first sector when none is active', () => {
    expect(parseProject(serializeProject({ ...project, activeId: null })).activeId).toBe('1:2')
  })

  it('rejects other files', () => {
    expect(() => parseProject('pas du json')).toThrow('pas un projet')
    expect(() => parseProject('{"a":1}')).toThrow('pas un projet')
  })

  it('rejects a newer version and an empty project', () => {
    const newer = JSON.stringify({ format: 'trafficity', version: PROJECT_FILE_VERSION + 1, project })
    expect(() => parseProject(newer)).toThrow('plus récente')
    expect(() => parseProject(serializeProject({ ...project, sectors: [] }))).toThrow('aucun secteur')
  })

  it('rejects a truncated file', () => {
    const text = serializeProject(project)
    expect(() => parseProject(text.slice(0, text.length / 2))).toThrow('pas un projet')
  })

  it('rejects a bad version', () => {
    for (const version of ['1', 0, -1, 1.5]) expect(() => parseProject(wrap(project, version))).toThrow('pas un projet')
  })

  it('rejects sectors that are not a list', () => {
    expect(() => parseProject(wrap({ ...project, sectors: { a: 1 } }))).toThrow('aucun secteur')
  })

  it('names the sector field that is missing or wrong', () => {
    const cases: [string, object][] = [
      ['Secteur 1 : réseau illisible', without(sector, 'network')],
      ['Secteur 1 : réseau illisible (segments)', { ...sector, network: { ...network, segments: {} } }],
      ['Secteur 1 : zone du réseau', { ...sector, network: { ...network, bbox: [0, 1] } }],
      ['Secteur 1 : tuile', without(sector, 'tile')],
      ['Secteur 1 : modifications', without(sector, 'edits')],
      ['Secteur 1 : sites', without(sector, 'sites')],
      ['Secteur 1 : identifiant ou nom', { ...sector, id: 5 }],
    ]
    for (const [message, bad] of cases) expect(() => parseProject(wrap({ ...project, sectors: [bad] }))).toThrow(message)
  })

  it('opens a sector saved without MTMD sections, and round-trips one with them', () => {
    const opened = parseProject(serializeProject(project))
    expect(opened.sectors[0].network.edgeSections).toBeUndefined()
    const edgeSections = [{ id: 'mtmd:1', name: 'A-640', daily: 74000, year: 2025, lines: [[[-73.6, 45.7], [-73.59, 45.71]]] }]
    const withSections = { ...project, sectors: [{ ...sector, network: { ...network, edgeSections } }] } as unknown as Project
    expect(parseProject(serializeProject(withSections)).sectors[0].network.edgeSections).toEqual(edgeSections)
  })

  it('refuses MTMD sections it cannot read', () => {
    for (const edgeSections of [{}, [{ daily: 'beaucoup', lines: [] }], [{ daily: 1000, lines: [[['a', 1]]] }]]) {
      expect(() => parseProject(wrap({ ...project, sectors: [{ ...sector, network: { ...network, edgeSections } }] }))).toThrow('Secteur 1 : débits du MTMD illisibles')
    }
  })

  it('numbers the faulty sector', () => {
    expect(() => parseProject(wrap({ ...project, sectors: [sector, { ...sector, id: 'b', network: null }] }))).toThrow('Secteur 2 : réseau illisible')
  })

  it('rejects duplicate sector ids', () => {
    expect(() => parseProject(wrap({ ...project, sectors: [sector, sector] }))).toThrow('Secteur 2 : identifiant en double')
  })

  it('rejects params that are missing or not finite numbers', () => {
    expect(() => parseProject(wrap(without(project, 'params')))).toThrow('Paramètres')
    expect(() => parseProject(wrap({ ...project, params: { ...DEFAULT_DEMAND, zoneSizeM: 'x' } }))).toThrow('(zoneSizeM)')
    expect(() => parseProject(wrap({ ...project, params: { ...DEFAULT_DEMAND, timeWeightPerMin: null } }))).toThrow('(timeWeightPerMin)')
    expect(parseProject(wrap({ ...project, params: without(DEFAULT_DEMAND, 'timeWeightPerMin') })).params.timeWeightPerMin).toBe(DEFAULT_DEMAND.timeWeightPerMin)
    expect(() => parseProject(wrap({ ...project, params: { ...DEFAULT_DEMAND, attraction: { ...DEFAULT_DEMAND.attraction, point: 'x' } } }))).toThrow('(attraction.point)')
    expect(() => parseProject(wrap({ ...project, params: { ...DEFAULT_DEMAND, hourlyProfile: [1, null] } }))).toThrow('(hourlyProfile)')
    expect(() => parseProject(wrap({ ...project, params: { ...DEFAULT_DEMAND, hourlyProfile: [1, 2, 3] } }))).toThrow('(hourlyProfile)')
    expect(() => parseProject(wrap({ ...project, params: { ...DEFAULT_DEMAND, poleProfiles: { ...DEFAULT_DEMAND.poleProfiles, school: [1, 2, 3] } } }))).toThrow('(poleProfiles.school)')
  })

  it('falls back to the first sector when the active id is unknown', () => {
    expect(parseProject(wrap({ ...project, activeId: 'absent' })).activeId).toBe('1:2')
  })
})

describe('projects saved before calming settings', () => {
  it('gets the default calming speeds and crossing delay', () => {
    const { calmingSpeedKmh, levelCrossingDelayS, ...old } = DEFAULT_DEMAND
    const parsed = parseProject(wrap({ ...project, params: old }))
    expect(parsed.params.calmingSpeedKmh).toEqual(calmingSpeedKmh)
    expect(parsed.params.levelCrossingDelayS).toBe(levelCrossingDelayS)
  })
})

describe('project file without the land-use table', () => {
  it('opens and takes the default table', () => {
    const { landuseKinds: _omit, ...old } = DEFAULT_DEMAND
    expect(parseProject(wrap({ ...project, params: old })).params.landuseKinds).toEqual(DEFAULT_DEMAND.landuseKinds)
  })
})

describe('project file with an Origin-Destination matrix', () => {
  const od = {
    source: 'Jeu d’essai synthétique',
    year: 2023,
    importedAt: '2026-12-06T00:00:00.000Z',
    zones: [{ id: 'A', ring: [[0, 0], [1, 0], [1, 1], [0, 0]] }],
    rows: [{ origin: 'A', destination: 'A', hour: 8, purpose: 'travail', mode: 'carDriver', trips: 3 }],
  }
  const withOd = (value: unknown) => ({ ...project, sectors: [{ ...sector, od: value }] })

  it('round-trips the matrix', () => {
    const saved = withOd(od) as unknown as Project
    expect(parseProject(serializeProject(saved))).toEqual(saved)
  })

  it('opens a sector without a matrix', () => {
    expect(parseProject(wrap(withOd(null))).sectors[0]).not.toHaveProperty('od')
  })

  it('drops the keys the matrix does not know', () => {
    const extra = { ...od, note: 1, zones: [{ ...od.zones[0], name: 'x' }], rows: [{ ...od.rows[0], weight: 2 }] }
    expect(parseProject(wrap(withOd(extra))).sectors[0].od).toEqual(od)
  })

  it('refuses a broken matrix and names it', () => {
    const cases: [string, unknown][] = [
      ['Secteur 1 : matrice Origine-Destination illisible (Ligne 1 : heure illisible (entier de 0 à 23))', { ...od, rows: [{ ...od.rows[0], hour: 24 }] }],
      ['Secteur 1 : matrice Origine-Destination illisible (date d’import manquante)', without(od, 'importedAt')],
      ['Secteur 1 : matrice Origine-Destination illisible (date d’import manquante)', 'x'],
      ['Secteur 1 : matrice Origine-Destination illisible (Zone 1 (A) : contour illisible', { ...od, zones: [{ id: 'A', ring: [[0, 0], [1, 0], [0, 0]] }] }],
    ]
    for (const [message, bad] of cases) expect(() => parseProject(wrap(withOd(bad)))).toThrow(message)
  })
})

describe('project saved before the value of time', () => {
  it('opens with the default values', () => {
    const { valueOfTime, ...old } = DEFAULT_DEMAND
    const parsed = parseProject(wrap({ ...project, params: old }))
    expect(parsed.params.valueOfTime).toEqual(valueOfTime)
    expect(parsed.params.valueOfTime.carCostPerKm).toBe(0)
  })

  it('keeps the saved values and fills the ones it lacks', () => {
    const { passengerPerHour, carCostPerKm, ...saved } = DEFAULT_DEMAND.valueOfTime
    const parsed = parseProject(wrap({ ...project, params: { ...DEFAULT_DEMAND, valueOfTime: { ...saved, driverPerHour: 30 } } }))
    expect(parsed.params.valueOfTime).toEqual({ driverPerHour: 30, passengerPerHour, carCostPerKm })
  })

  it('rejects a value of time that is not a number', () => {
    expect(() => parseProject(wrap({ ...project, params: { ...DEFAULT_DEMAND, valueOfTime: { ...DEFAULT_DEMAND.valueOfTime, driverPerHour: 'x' } } }))).toThrow('(valueOfTime.driverPerHour)')
  })
})

describe('withDefaultParams', () => {
  it('fills every table, at any depth, and keeps arrays and saved values', () => {
    const filled = withDefaultParams({ attraction: { point: 9 }, modeConstants: { bike: 2 }, hourlyProfile: [1], valueOfTime: { carCostPerKm: 0.3 } })
    expect(filled.attraction).toEqual({ ...DEFAULT_DEMAND.attraction, point: 9 })
    expect(filled.modeConstants).toEqual({ ...DEFAULT_DEMAND.modeConstants, bike: 2 })
    expect(filled.valueOfTime).toEqual({ ...DEFAULT_DEMAND.valueOfTime, carCostPerKm: 0.3 })
    expect(filled.hourlyProfile).toEqual([1])
    expect(filled.zoneSizeM).toBe(DEFAULT_DEMAND.zoneSizeM)
  })

  it('returns what is not an object as it is', () => {
    expect(withDefaultParams(undefined)).toBeUndefined()
  })
})

describe('project file saved with UTC import instants', () => {
  it('opens and shows the local import dates', () => {
    vi.stubEnv('TZ', 'America/Toronto')
    const evening = '2026-12-07T01:28:43.000Z'
    const od = { source: 'Essai', year: 2023, importedAt: evening, zones: [{ id: 'A', ring: [[0, 0], [1, 0], [1, 1], [0, 0]] }], rows: [{ origin: 'A', destination: 'A', hour: 8, purpose: 'travail', mode: 'carDriver', trips: 3 }] }
    const saved = { ...project, sectors: [{ ...sector, network: { ...network, importedAt: evening }, od }] }
    const opened = parseProject(wrap(saved)).sectors[0]
    expect(opened.network.importedAt).toBe(evening)
    expect(localDateOf(opened.network.importedAt)).toBe('2026-12-06')
    expect(localDateOf(opened.od!.importedAt)).toBe('2026-12-06')
    vi.unstubAllEnvs()
  })
})

/** Cells of a group, as `buildGroupNetwork` sorts them: by south, then west. */
const cellsOf = (tiles: Tile[]) => tiles.map(tileBbox).sort((a, b) => a[1] - b[1] || a[0] - b[0])
const sectorAt = (tile: Tile, name = `Secteur ${tileKey(tile)}`) => ({ ...sector, id: tileKey(tile), name, tile })
const groupOf = (tiles: Tile[], extra: Partial<SectorGroup> = {}): SectorGroup => {
  const members = tiles.map(tileKey).sort()
  const cells = cellsOf(tiles)
  return {
    id: groupId(members),
    name: 'Groupe de 2 secteurs : Rue A et Rue B',
    tile: tiles[0],
    network: { ...network, bbox: [cells[0][0], cells[0][1], cells.at(-1)![2], cells.at(-1)![3]], cells },
    edits: [{ kind: 'close', segId: 3 }],
    sites: [],
    members,
    notices: ['Secteur Rue A : « Fermer Rue C » non reportée dans le groupe.'],
    ...extra,
  } as SectorGroup
}

describe('project file with a group of sectors', () => {
  const left = { x: 1, y: 2 }
  const right = { x: 2, y: 2 }
  const sectors = [sectorAt(left), sectorAt(right)]
  const group = groupOf([left, right])
  const withGroup = { ...project, sectors, groups: [group], activeId: group.id } as unknown as Project

  beforeEach(() => vi.stubEnv('VITE_SECTOR_GROUPS', '1'))
  afterEach(() => vi.unstubAllEnvs())

  it('is written in version 2, and a project without groups in version 1 without the field', () => {
    expect(JSON.parse(serializeProject(withGroup))).toMatchObject({ version: 2, project: { groups: [group] } })
    const plain = JSON.parse(serializeProject({ ...withGroup, groups: [], activeId: sectors[0].id }))
    expect(plain.version).toBe(1)
    expect(plain.project).not.toHaveProperty('groups')
  })

  it('round-trips the group, active', () => {
    expect(parseProject(serializeProject(withGroup))).toEqual(withGroup)
  })

  it('round-trips a group of 10 sectors, the most a group holds', () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ x: 1 + i, y: 2 }))
    const big = groupOf(ten)
    const saved = { ...project, sectors: ten.map((t) => sectorAt(t)), groups: [big], activeId: big.id } as unknown as Project
    expect(parseProject(serializeProject(saved))).toEqual(saved)
  })

  it('opens a version 1 file without groups, even if one is written in it', () => {
    expect(parseProject(wrap({ ...withGroup, groups: undefined, activeId: sectors[0].id }, 1)).groups).toEqual([])
    expect(parseProject(wrap(withGroup, 1))).toMatchObject({ groups: [], activeId: sectors[0].id })
  })

  it('recomputes the cells of the group from its members', () => {
    const saved = { ...group, network: { ...group.network, cells: group.network.cells!.map((c) => c.map((v) => v + 1e-10)).reverse() } }
    expect(parseProject(wrap({ ...withGroup, groups: [saved] }, 2)).groups[0].network.cells).toEqual(cellsOf([left, right]))
  })

  it('refuses a group it cannot read, or whose cell is missing, and names it', () => {
    const far = { x: 4, y: 2 }
    const cases: [string, unknown, object[]?][] = [
      ['Groupes de secteurs illisibles', {}],
      ['Groupe 1 : illisible', [null]],
      ['Groupe 1 : réseau illisible', [{ ...group, network: null }]],
      ['Groupe 1 : secteurs membres illisibles', [{ ...group, members: 'a' }]],
      ['Groupe 1 : il faut de 2 à 10 secteurs membres', [{ ...group, members: ['1:2'], id: groupId(['1:2']) }]],
      ['Groupe 1 : il faut de 2 à 10 secteurs membres', [{ ...group, members: ['1:2', '1:2'], id: groupId(['1:2', '1:2']) }]],
      ['Groupe 1 : il faut de 2 à 10 secteurs membres', [groupOf(Array.from({ length: 11 }, (_, i) => ({ x: 1 + i, y: 2 })))]],
      ['Groupe 1 : secteur membre absent du projet (9:9)', [groupOf([left, { x: 9, y: 9 }])]],
      ['Groupe 1 : identifiant différent de ses secteurs membres', [{ ...group, id: 'groupe:autre' }]],
      ['Groupe 1 : cases qui ne se touchent pas par un bord', [groupOf([left, far])], [...sectors, sectorAt(far)]],
      ['Groupe 1 : cases du réseau différentes de ses secteurs membres', [{ ...group, network: { ...group.network, cells: [tileBbox(left), tileBbox(far)] } }]],
      ['Groupe 1 : cases du réseau différentes de ses secteurs membres', [{ ...group, network: { ...group.network, cells: undefined } }]],
      ['Groupe 1 : avis illisibles', [{ ...group, notices: Array(MAX_NOTICES + 1).fill('Avis') }]],
      ['Groupe 1 : avis illisibles', [{ ...group, notices: ['x'.repeat(MAX_NOTICE_LENGTH + 1)] }]],
      ['Groupe 1 : avis illisibles', [{ ...group, notices: [3] }]],
      ['Groupe 2 : identifiant en double', [group, group]],
    ]
    for (const [message, groups, inFile = sectors] of cases) expect(() => parseProject(wrap({ ...withGroup, sectors: inFile, groups }, 2)), message).toThrow(message)
  })

  it('propriété : écrire puis relire un projet avec groupe redonne le même projet', async () => {
    const tile = fc.record({ x: fc.integer({ min: 0, max: 3 }), y: fc.integer({ min: 0, max: 2 }) })
    // A group is a walk from cell to neighbouring cell, so its cells always touch.
    const step = fc.constantFrom([1, 0], [-1, 0], [0, 1], [0, -1])
    const walk = fc
      .tuple(tile, fc.array(step, { minLength: 1, maxLength: 3 }))
      .map(([first, steps]) => {
        const cells: Tile[] = [first]
        for (const [dx, dy] of steps) {
          const next = { x: cells.at(-1)!.x + dx, y: cells.at(-1)!.y + dy }
          if (!cells.some((c) => tileKey(c) === tileKey(next))) cells.push(next)
        }
        return cells
      })
      .filter((cells) => cells.length >= 2)
    const edit = fc.constantFrom<Edit>({ kind: 'close', segId: 0 }, { kind: 'node', ref: 1_000_000, lon: 0.5, lat: 0.5, onSeg: null }, { kind: 'signal', node: 2, cycleS: 90, mainGreenShare: 0.6 })
    const projects = fc.record({
      picks: fc.uniqueArray(walk, { minLength: 1, maxLength: 3, selector: (cells) => groupId(cells.map(tileKey)) }),
      extra: fc.uniqueArray(tile, { maxLength: 3, selector: tileKey }),
      names: fc.array(fc.string({ maxLength: 30 }), { minLength: 8, maxLength: 8 }),
      notices: fc.array(fc.string({ maxLength: 120 }), { maxLength: MAX_NOTICES }),
      edits: fc.array(edit, { maxLength: 4 }),
      active: fc.nat(),
      calibrate: fc.boolean(),
    })
    await fc.assert(
      fc.property(projects, ({ picks, extra, names, notices, edits, active, calibrate }) => {
        expect(picks.every(contiguous)).toBe(true)
        const tiles = [...new Map([...picks.flat(), ...extra].map((t) => [tileKey(t), t])).values()]
        const groups = picks.map((members) => groupOf(members, { notices, edits }))
        const ids = [...tiles.map(tileKey), ...groups.map((g) => g.id)]
        const saved = { sectors: tiles.map((t, i) => sectorAt(t, names[i % names.length])), groups, activeId: ids[active % ids.length], params: DEFAULT_DEMAND, calibrate } as unknown as Project
        expect(parseProject(serializeProject(saved))).toEqual(saved)
      }),
      { numRuns: 200 },
    )
  })
})

describe('count sites of a project file', () => {
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  // A small pool of ids, so that lists repeat them, within a unit and from one unit to another.
  const site = fc.record({
    id: fc.constantFrom('communaute:x', 'mtmd:1', 'csv:a'),
    source: fc.constant('csv'),
    name: fc.string({ maxLength: 10 }),
    lon: fc.constant(0),
    lat: fc.constant(0),
    target: fc.constant('node'),
    hourly: fc.constant({}),
    daily: fc.option(fc.integer({ min: 1, max: 100_000 })),
    year: fc.constant(null),
  })
  const sites = fc.array(site, { maxLength: 8 })
  const uniqueSites = fc.uniqueArray(site, { maxLength: 3, selector: (s) => s.id })
  /** A project of two sectors and their group, with these count sites in each of the three. */
  const withSites = (a: unknown, b: unknown, g: unknown) =>
    ({
      ...project,
      sectors: [{ ...sectorAt(tiles[0]), sites: a }, { ...sectorAt(tiles[1]), sites: b }],
      groups: [groupOf(tiles, { sites: g as SectorGroup['sites'] })],
      activeId: '1:2',
    }) as unknown as Project
  const sitesOf = (p: Project) => [...p.sectors, ...(p.groups ?? [])].map((unit) => unit.sites)
  const firstOfEachId = <T extends { id: string }>(list: T[]) => list.filter((s, i) => list.findIndex((o) => o.id === s.id) === i)

  it('propriété : un id répété dans un secteur ou un groupe ne ressort qu’une fois, avec la première copie', async () => {
    await fc.assert(
      fc.property(sites, sites, sites, (a, b, g) => {
        expect(sitesOf(parseProject(serializeProject(withSites(a, b, g))))).toEqual([a, b, g].map(firstOfEachId))
      }),
    )
  })

  it('propriété : des id uniques par unité ressortent identiques et dans l’ordre, et relire ne change plus rien', async () => {
    await fc.assert(
      fc.property(uniqueSites, uniqueSites, uniqueSites, (a, b, g) => {
        // The first site is also in the other sector and in the group: ids are unique per unit only.
        const shared = (list: typeof a) => [...a.slice(0, 1), ...list.filter((s) => s.id !== a[0]?.id)]
        const saved = withSites(a, shared(b), shared(g))
        const read = parseProject(serializeProject(saved))
        expect(read).toEqual(saved)
        expect(parseProject(serializeProject(read))).toEqual(read)
      }),
    )
  })

  it('propriété : un site illisible est refusé avec un message qui nomme le secteur ou le groupe', async () => {
    const notAnId = fc.oneof(fc.integer(), fc.boolean(), fc.constant(null), fc.array(fc.string()), fc.object())
    const unreadable = fc.oneof(
      fc.constantFrom<unknown>(null, {}),
      fc.integer(),
      fc.string(),
      fc.boolean(),
      fc.array(site),
      fc.record({ id: notAnId }),
    )
    await fc.assert(
      fc.property(uniqueSites, unreadable, fc.nat(), fc.constantFrom('Secteur 1', 'Secteur 2', 'Groupe 1'), (list, bad, at, label) => {
        const broken = list.toSpliced(at % (list.length + 1), 0, bad as (typeof list)[number])
        const saved = withSites(...(['Secteur 1', 'Secteur 2', 'Groupe 1'].map((l) => (l === label ? broken : list)) as [unknown, unknown, unknown]))
        expect(() => parseProject(serializeProject(saved))).toThrow(`${label} : sites de comptage illisibles.`)
      }),
    )
  })

  it('propriété : une copie hors règle d’un id déjà pris fait quand même refuser le fichier', async () => {
    const flaw = fc.constantFrom<object>({ name: 5 }, { source: 'autre' }, { lon: null }, { lat: '0' }, { target: 'rue' }, { year: '2025' }, { provenance: {} }, { daily: -1 })
    const list = fc.uniqueArray(site, { minLength: 1, maxLength: 3, selector: (s) => s.id })
    await fc.assert(
      fc.property(list, fc.nat(), flaw, fc.constantFrom('Secteur 1', 'Secteur 2', 'Groupe 1'), (sound, at, patch, label) => {
        const broken = [...sound, { ...sound[at % sound.length], ...patch }]
        const saved = withSites(...(['Secteur 1', 'Secteur 2', 'Groupe 1'].map((l) => (l === label ? broken : sound)) as [unknown, unknown, unknown]))
        expect(() => parseProject(serializeProject(saved))).toThrow(`${label} : sites de comptage illisibles.`)
      }),
    )
  })
})

describe('volumes and counts of a project file', () => {
  const MAX_DAILY = Number.MAX_SAFE_INTEGER
  /** Added up rows pass `MAX_DAILY`: the series have their own, higher bound. */
  const MAX_SERIES = Number.MAX_SAFE_INTEGER * 2 ** 32
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const site = { id: 's', source: 'csv', name: 's', lon: 0, lat: 0, target: 'node', hourly: {}, daily: null, year: null }
  const section = { id: 'mtmd:1', name: 'A-640', daily: 1000, year: 2025, lines: [] }
  const UNITS = ['Secteur 1', 'Groupe 1'] as const
  type Unit = (typeof UNITS)[number]
  /** Reads a project of two sectors and their group, with `patch` applied to one sector or to the group. Written by hand, so `1e308` or an absent key reach the reader. */
  const readWith = (unit: Unit, patch: { sites?: unknown[]; edgeSections?: unknown[] }) => {
    const patched = <T extends { network: object }>(u: T, label: Unit) =>
      label !== unit ? u : { ...u, ...(patch.sites ? { sites: patch.sites } : {}), network: { ...u.network, ...(patch.edgeSections ? { edgeSections: patch.edgeSections } : {}) } }
    const read = parseProject(wrap({ ...project, sectors: [patched(sectorAt(tiles[0]), 'Secteur 1'), sectorAt(tiles[1])], groups: [patched(groupOf(tiles), 'Groupe 1')] }, 2))
    return unit === 'Secteur 1' ? read.sectors[0] : read.groups![0]
  }
  const hours = (at7: unknown) => Array.from({ length: 24 }, (_, h) => (h === 7 ? at7 : null))
  const refuses = (unit: Unit, patch: Parameters<typeof readWith>[1], what: string, label?: string) =>
    expect(() => readWith(unit, patch), label).toThrow(`${unit} : ${what} illisibles.`)

  it.each(UNITS)('%s : le DJMA d’une section MTMD va de plus que 0 à Number.MAX_SAFE_INTEGER', (unit) => {
    expect(readWith(unit, { edgeSections: [{ ...section, daily: MAX_DAILY }] }).network.edgeSections![0].daily).toBe(MAX_DAILY)
    for (const daily of [0, -5, 9007199254740992, 1e308, null]) refuses(unit, { edgeSections: [section, { ...section, daily }] }, 'débits du MTMD', String(daily))
  })

  it.each(UNITS)('%s : le DJMA d’un site est null ou va de plus que 0 à Number.MAX_SAFE_INTEGER', (unit) => {
    for (const daily of [null, MAX_DAILY]) expect(readWith(unit, { sites: [{ ...site, daily }] }).sites[0].daily).toBe(daily)
    for (const daily of [undefined, 'beaucoup', 0, -5, 9007199254740992, 1e308]) refuses(unit, { sites: [{ ...site, daily }] }, 'sites de comptage', String(daily))
  })

  it.each(UNITS)('%s : les séries d’un site ont 24 entrées, null ou au plus la borne des séries', (unit) => {
    for (const value of [null, 0, MAX_SERIES]) {
      const read = readWith(unit, { sites: [{ ...site, hourly: { car: hours(value) }, approaches: { N: hours(value) }, turns: { NBLT: hours(value) } }] }).sites[0]
      expect([read.hourly.car![7], read.approaches!.N![7], read.turns!.NBLT[7]]).toEqual([value, value, value])
    }
    for (const hourly of [undefined, null, 5, 'x', []]) refuses(unit, { sites: [{ ...site, hourly }] }, 'sites de comptage', `hourly ${JSON.stringify(hourly)}`)
    const badSeries = [5, null, {}, [], [1e308, -1, 'x'], hours(0).slice(1), [...hours(0), 0], hours(-1).slice(1), hours(-1).with(8, 'x'), hours(-1).with(8, true), hours(-1).with(8, MAX_SERIES * 2), hours('x'), hours(true), hours(MAX_SERIES * 2), hours(1e308)]
    for (const [field, key] of [['hourly', 'car'], ['approaches', 'N'], ['turns', 'NBLT']]) {
      for (const series of badSeries) refuses(unit, { sites: [{ ...site, [field]: { [key]: series } }] }, 'sites de comptage', `${field} ${JSON.stringify(series)}`)
      if (field !== 'hourly') for (const value of [null, 5, []]) refuses(unit, { sites: [{ ...site, [field]: value }] }, 'sites de comptage', `${field} ${JSON.stringify(value)}`)
    }
  })

  it.each(UNITS)('%s : une entrée de série négative est lue comme une heure non comptée', (unit) => {
    for (const value of [-1, -5, -Number.MIN_VALUE, -MAX_SERIES, -1e308]) {
      const series = hours(value).with(8, 100)
      const read = readWith(unit, { sites: [{ ...site, hourly: { car: series }, approaches: { N: series }, turns: { NBLT: series } }] }).sites[0]
      for (const out of [read.hourly.car, read.approaches!.N, read.turns!.NBLT]) expect(out, String(value)).toEqual(hours(null).with(8, 100))
    }
  })

  it.each(UNITS)('%s : une entrée négative ne fait pas passer un site mal formé', (unit) => {
    const negative = { ...site, hourly: { car: hours(-1) } }
    for (const patch of [{ daily: -5 }, { name: 5 }, { approaches: { N: hours('x') } }, { turns: { NBLT: hours(-1).slice(1) } }]) {
      refuses(unit, { sites: [{ ...negative, ...patch }] }, 'sites de comptage', JSON.stringify(patch))
    }
    refuses(unit, { sites: [negative], edgeSections: [{ ...section, daily: -5 }] }, 'débits du MTMD')
  })

  const provenance = { reference: 'ref', licence: 'CC0', date: '2026-05-12', method: 'manuel', author: 'a' }
  /** An object that no template literal or `Number()` can convert. */
  const unconvertible = { toString: 1, valueOf: 1 }

  it.each(UNITS)('%s : le nom, la source, la position, la cible, l’année et la provenance d’un site sont vérifiés', (unit) => {
    const good: object[] = [
      ...['montreal', 'mtmd', 'csv', 'communaute'].map((source) => ({ source })),
      ...['manuel', 'tube', 'camera'].map((method) => ({ provenance: { ...provenance, method } })),
      { name: '' },
      { target: 'segment' },
      { year: 2025 },
      { date: '2025-05-14' },
      { date: 'mai 2025' },
    ]
    for (const patch of good) expect(readWith(unit, { sites: [{ ...site, ...patch }] }).sites[0]).toEqual({ ...site, ...patch })
    const bad: Record<string, unknown[]> = {
      name: [undefined, null, 5, unconvertible],
      source: [undefined, null, 'autre', 'toString', unconvertible],
      lon: [undefined, null, '0', unconvertible],
      lat: [undefined, null, '0', unconvertible],
      target: [undefined, null, 'noeud', unconvertible],
      year: [undefined, '2025', unconvertible],
      date: [null, 2025, unconvertible],
      provenance: [
        null,
        'ref',
        [],
        {},
        ...Object.keys(provenance).flatMap((key) => [without(provenance, key), { ...provenance, [key]: unconvertible }]),
        { ...provenance, method: 'toString' },
      ],
    }
    for (const [field, values] of Object.entries(bad)) {
      for (const value of values) refuses(unit, { sites: [{ ...site, [field]: value }] }, 'sites de comptage', `${field} ${JSON.stringify(value)}`)
    }
  })

  /** A site whose descriptive fields are mostly sound, else any JSON value, an unconvertible object or nothing. */
  const anySite = (() => {
    const field = (sound: fc.Arbitrary<unknown>) =>
      fc.oneof({ weight: 12, arbitrary: sound }, { weight: 1, arbitrary: fc.jsonValue() }, { weight: 1, arbitrary: fc.constantFrom<unknown>(unconvertible, undefined) })
    const coordinate = (centre: number) => fc.oneof(fc.constantFrom(centre, centre + 0.003, 0), fc.double({ noNaN: true, noDefaultInfinity: true }))
    const hourlyCar = fc.constantFrom<object>({}, { car: Array(24).fill(120) })
    return fc.record({
      name: field(fc.string({ maxLength: 10 })),
      source: field(fc.constantFrom('montreal', 'mtmd', 'csv', 'communaute')),
      lon: field(coordinate(-73.65)),
      lat: field(coordinate(45.7)),
      target: field(fc.constantFrom('node', 'segment')),
      year: field(fc.option(fc.oneof(fc.integer({ min: 2000, max: 2030 }), fc.double({ noNaN: true, noDefaultInfinity: true })))),
      provenance: field(
        fc.option(fc.record({ reference: field(fc.string()), licence: field(fc.string()), date: field(fc.string()), method: field(fc.constantFrom('manuel', 'tube', 'camera')), author: field(fc.string()) }), { nil: undefined }),
      ),
      daily: fc.option(fc.oneof(fc.constantFrom(Number.MIN_VALUE, MAX_DAILY), fc.integer({ min: 1, max: 100_000 }))),
      hourly: hourlyCar,
    })
  })()
  const numbered = (sites: object[]) => sites.map((s, i) => ({ ...s, id: `s${i}` }))
  const acceptedIn = (unit: Unit, written: object) => {
    try {
      readWith(unit, { sites: [written] })
      return true
    } catch (error) {
      expect((error as Error).message).toBe(`${unit} : sites de comptage illisibles.`)
      return false
    }
  }

  it('propriété : tout site accepté passe dans l’appariement, siteQuality, siteTipHtml et buildReport', async () => {
    const [lat, lon, d] = [45.7, -73.65, 0.003]
    const way = (id: number, nodes: number[], points: [number, number][]) => ({ type: 'way' as const, id, nodes, geometry: points.map(([x, y]) => ({ lon: x, lat: y })), tags: { highway: 'primary', name: `Route ${id}` } })
    const steps = [-2, -0.5, 0, 0.5, 2]
    const crossing = buildNetwork(
      { elements: [way(1, [11, 12, 1, 13, 14], steps.map((k) => [lon + k * d, lat])), way(2, [21, 22, 1, 23, 24], steps.map((k) => [lon, lat + k * d]))] },
      [lon - d, lat - d, lon + d, lat + d],
    )
    const net = applyEdits(crossing, [])
    const base = simulate({ scenarioKey: 'k', network: crossing, edits: [], params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false }).result
    const volumes = { car: base.car, bike: base.bike, transit: base.bus, truck: base.car, through: base.car }
    await fc.assert(
      fc.property(fc.array(anySite, { minLength: 1, maxLength: 6 }), fc.constantFrom(...UNITS), fc.nat(23), (raw, unit, hour) => {
        const written = numbered(raw).filter((s) => acceptedIn(unit, s))
        const read = readWith(unit, { sites: written })
        const sites = read.sites
        keepRingSites(net, sites)
        const matches = matchSites(net, sites)
        const forced = matches.map((m) => ({ ...m, slots: [0, 1], directions: undefined, distanceM: 1 }))
        const fits = [matches, forced].map((list) => fitSites(sites, list, volumes))
        for (const [i, s] of sites.entries()) {
          for (const fit of [undefined, fits[0][i], fits[1][i]]) siteTipHtml(s, siteQuality(s, fit, hour, DEFAULT_DEMAND.countConfidence, new Date(0)))
        }
        for (const f of fits) buildReport({ sector: { ...read, network: crossing, edits: [] }, base: { ...base, fits: f }, scenario: null, params: DEFAULT_DEMAND, calibrate: true, now: new Date(0) })
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : un projet accepté puis réécrit se relit identique', async () => {
    await fc.assert(
      fc.property(fc.array(anySite, { minLength: 1, maxLength: 6 }), fc.constantFrom(...UNITS), (raw, unit) => {
        const written = numbered(raw).filter((s) => acceptedIn(unit, s))
        const read = parseProject(wrap({ ...project, sectors: [{ ...sectorAt(tiles[0]), sites: written }, sectorAt(tiles[1])], groups: [groupOf(tiles, { sites: written as CountSite[] })] }, 2))
        expect(parseProject(serializeProject(read))).toEqual(read)
      }),
    )
  })

  it('une ligne de Montréal tronquée avant son nom donne un nom vide et se rouvre', () => {
    const movements = ['N', 'S', 'E', 'W'].flatMap((d) => ['LT', 'T', 'RT'].map((turn) => `${d}B${turn}`))
    const header = ['Id_Reference', 'Id_Intersection', 'Date', 'Heure', 'Minute', 'Code_Banque', 'Longitude', 'Latitude', ...movements, 'Nom_Intersection']
    const row = ['1', '1', '2026-05-12', '7', '0', '0', '-73.6', '45.5', ...movements.map(() => '1')]
    const sites = parseMontrealCounts(`${header.join(',')}\n${row.join(',')}`, null)
    expect(sites.map((s) => s.name)).toEqual([''])
    const saved = { ...project, sectors: [{ ...sector, sites }] } as unknown as Project
    expect(parseProject(serializeProject(saved))).toEqual(saved)
  })

  it('propriété : un DJMA de section, de site ou une entrée de série hors règle refuse le fichier, un autre passe', async () => {
    const value = fc.oneof(
      fc.constantFrom(1e308, -1e308, -5, -1, 0, 1, MAX_DAILY, MAX_DAILY + 1, MAX_SERIES, MAX_SERIES * 2),
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.integer(),
    )
    await fc.assert(
      fc.property(value, fc.constantFrom(...UNITS), (v, unit) => {
        const daily = v > 0 && v <= MAX_DAILY
        const cases: [boolean, Parameters<typeof readWith>[1], string][] = [
          [daily, { edgeSections: [{ ...section, daily: v }] }, 'débits du MTMD'],
          [daily, { sites: [{ ...site, daily: v }] }, 'sites de comptage'],
          [v <= MAX_SERIES, { sites: [{ ...site, hourly: { car: hours(v) } }] }, 'sites de comptage'],
        ]
        for (const [accepted, patch, what] of cases) {
          if (accepted) expect(() => readWith(unit, patch)).not.toThrow()
          else refuses(unit, patch, what)
        }
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : les comptages et sections sortis des lecteurs de l’application se rouvrent identiques', async () => {
    const count = fc.oneof(fc.constantFrom(1, MAX_DAILY - 1, MAX_DAILY), fc.nat(MAX_DAILY))
    const hour = fc.constantFrom(0, 7, 23)
    const movements = ['N', 'S', 'E', 'W'].flatMap((d) => ['LT', 'T', 'RT'].map((turn) => `${d}B${turn}`))
    // Rows of one CSV point and of one Montréal quarter hour add up, past the bound of a single value.
    const csvRow = fc.record({ hour, count, mode: fc.constantFrom('auto', 'velo', 'bus', 'camion') })
    const montrealRow = fc.record({ hour, code: fc.constantFrom('0', '15', '11', '12'), counts: fc.array(count, { minLength: 12, maxLength: 12 }) })
    const series = fc.array(fc.option(count), { minLength: 24, maxLength: 24 }).map((s) => s.with(7, MAX_DAILY))
    const text = fc.string({ maxLength: 10 }).map((s) => s.replace(/[\r\n]/g, ' '))
    const year = fc.oneof(fc.constantFrom('', '0', 'Infinity', '-Infinity', '1e999', '2025'), fc.integer().map(String), text)
    /** A first DJMA the reader may have to pass over for the second one. */
    const anyDjma = fc.oneof(fc.constantFrom('', '0', '-1', 'Infinity', '1e300', String(MAX_DAILY * 2)), count.map(String), text)
    const quoted = (s: string) => `"${s.replaceAll('"', '""')}"`
    const names = fc.record({ name: text, year, anyDjma, communityYear: fc.integer({ min: 0, max: 9999 }).map((y) => String(y).padStart(4, '0')) })
    const inputs = fc.record({ csv: fc.array(csvRow, { minLength: 1, maxLength: 20 }), montreal: fc.array(montrealRow, { minLength: 1, maxLength: 8 }), community: series, djma: count.filter((n) => n > 0), names })
    await fc.assert(
      fc.property(inputs, ({ csv, montreal, community, djma, names: { name, year, anyDjma, communityYear } }) => {
        const csvText = ['lat,lon,heure,vehicules,mode,nom', ...csv.map((r) => `45.5,-73.6,${r.hour},${r.count},${r.mode},${quoted(name)}`)].join('\n')
        const header = ['Id_Reference', 'Id_Intersection', 'Nom_Intersection', 'Date', 'Heure', 'Minute', 'Code_Banque', 'Longitude', 'Latitude', ...movements].join(',')
        const montrealText = [header, ...montreal.flatMap((r) => [0, 15, 30, 45].map((minute) => `1,1,${quoted(name)},${quoted(year)},${r.hour},${minute},${r.code},-73.6,45.5,${r.counts.join(',')}`))].join('\n')
        const entry = { nom: `C${name}`, lat: 45.5, lon: -73.6, type: 'segment', source: 'ref', licence: 'CC0', date: `${communityYear}-05-12`, methode: 'manuel', auteur: 'a', debits: { auto: community } }
        const mtmd = { features: [{ id: 1, properties: { ide_sectn_trafc: 1, val_djma_annee_1: anyDjma, djma_annee_1: year, val_djma_annee_2: String(djma), djma_annee_2: year, des_debut_sous_route: name }, geometry: { type: 'LineString' as const, coordinates: [[-73.6, 45.5], [-73.59, 45.5]] as [number, number][] } }] }
        const sites = [...parseGenericCounts(csvText), ...parseMontrealCounts(montrealText, null), parseCommunityEntry('c.json', JSON.stringify(entry)), ...parseMtmdSections(mtmd)]
        expect(sites.map((s) => s.source)).toEqual(['csv', 'montreal', 'communaute', 'mtmd'])
        const saved = { ...project, sectors: [{ ...sector, sites, network: { ...network, edgeSections: parseMtmdEdgeSections(mtmd) } }] } as unknown as Project
        expect(parseProject(serializeProject(saved))).toEqual(saved)
      }),
    )
  })

  /** Any value the reader takes, the ends of each range first. */
  const daily = fc.oneof(fc.constantFrom(Number.MIN_VALUE, 1, MAX_DAILY), fc.double({ min: Number.MIN_VALUE, max: MAX_DAILY, noNaN: true }))
  const entry = fc.option(
    fc.oneof(fc.constantFrom(0, Number.MIN_VALUE, 1, MAX_SERIES, -Number.MIN_VALUE, -1, -MAX_SERIES, -1e308), fc.double({ min: -Number.MAX_VALUE, max: MAX_SERIES, noNaN: true }), fc.integer({ min: -2000, max: 2000 })),
  )
  const anySeries = fc.array(entry, { minLength: 24, maxLength: 24 })
  const byKey = (keys: string[]) => fc.dictionary(fc.constantFrom(...keys), anySeries, { maxKeys: 3, noNullPrototype: true })

  it('propriété : tout site accepté passe dans fitSites et siteQuality, avec des GEH finis et des facteurs bornés', async () => {
    const accepted = fc.record(
      {
        source: fc.constantFrom('montreal', 'mtmd', 'csv', 'communaute'),
        hourly: byKey(MODES),
        approaches: byKey(COMPASS),
        turns: byKey(['NBLT', 'NBT', 'SBRT']),
        daily: fc.option(daily),
        year: fc.option(fc.integer({ min: 2000, max: 2030 })),
      },
      { requiredKeys: ['source', 'hourly', 'daily', 'year'] },
    )
    const modelled = fc.array(fc.float({ min: 0, noNaN: true, noDefaultInfinity: true }), { minLength: 4, maxLength: 4 })
    const hourly = fc.array(modelled, { minLength: 24, maxLength: 24 }).map((h) => h.map((v) => Float32Array.from(v)))
    const volumes = fc.record({ car: hourly, bike: hourly, transit: hourly, truck: hourly, through: hourly })
    const match = fc.uniqueArray(fc.tuple(fc.nat(3), fc.constantFrom(...COMPASS)), { maxLength: 4, selector: ([slot]) => slot })
    const finiteOrNull = (values: (number | null)[]) => expect(values.filter((v) => v !== null && !Number.isFinite(v))).toEqual([])
    await fc.assert(
      fc.property(fc.array(fc.tuple(accepted, match), { minLength: 1, maxLength: 4 }), volumes, fc.nat(23), (picks, v, hour) => {
        const written = picks.map(([s], i) => ({ ...s, id: `s${i}`, name: 'x', lon: 0, lat: 0, target: 'node' }))
        const sites = readWith('Secteur 1', { sites: written }).sites as CountSite[]
        const matches: SiteMatch[] = picks.map(([, slots], i) => ({ siteId: `s${i}`, slots: slots.map(([slot]) => slot), directions: slots.map(([, d]) => d), distanceM: 1 }))
        const fits = fitSites(sites, matches, v as Record<Mode, Float32Array[]> & { through: Float32Array[] })
        const turns: TurnResult[] = matches.flatMap((m) => m.slots.map((slot) => ({ inSlot: slot, kind: 1, vph: Array.from(v.car, (c) => c[slot]) }) as unknown as TurnResult))
        fits.forEach((fit, i) => {
          finiteOrNull([...(fit.geh ?? []), ...(fit.gehTruck ?? []), ...fit.approaches.flatMap((a) => a.geh ?? [])])
          finiteOrNull(fitTurns(sites[i], matches[i], turns).flatMap((t) => t.geh))
          finiteOrNull([siteQuality(sites[i], fit, hour, DEFAULT_DEMAND.countConfidence, new Date(0)).geh])
        })
        const { through, local } = calibrationFactors(sites, fits)
        expect([...through, ...local].filter((f) => !(f >= CALIBRATION_FACTOR_MIN && f <= CALIBRATION_FACTOR_MAX))).toEqual([])
      }),
    )
  })

  /** A count site with series in all three fields, negative entries included. `-0` is written as such, which `JSON.stringify` cannot do. */
  const MINUS_ZERO = '"-0"'
  const seriesWithZeros = fc.array(fc.oneof({ weight: 9, arbitrary: entry }, { weight: 1, arbitrary: fc.constant('-0') }), { minLength: 24, maxLength: 24 })
  const zerosByKey = (keys: string[]) => fc.dictionary(fc.constantFrom(...keys), seriesWithZeros, { maxKeys: 3, noNullPrototype: true })
  const counted = fc.record({ id: fc.constantFrom('a', 'b', 'c'), hourly: zerosByKey(MODES), approaches: zerosByKey(COMPASS), turns: zerosByKey(['NBLT', 'NBT', 'SBRT']) }).map((s) => ({ ...site, ...s }))
  /** Reads `sites` written in both a sector and a group. */
  const readCounted = (sites: object[]) =>
    parseProject(wrap({ ...project, sectors: [{ ...sectorAt(tiles[0]), sites }, sectorAt(tiles[1])], groups: [groupOf(tiles, { sites: sites as CountSite[] })] }, 2).replaceAll(MINUS_ZERO, '-0'))
  /** What the reader must give back for `sites`: the first copy of each id, its negative entries null and every other one as written. */
  const expected = (sites: (typeof site)[]) =>
    sites
      .filter((s, i) => sites.findIndex((other) => other.id === s.id) === i)
      .map((s) => JSON.parse(JSON.stringify(s), (_, v) => (v === '-0' ? -0 : typeof v === 'number' && v < 0 ? null : v)))

  it('propriété : l’ouverture ne change que les entrées de série négatives et garde la première copie d’un id', async () => {
    await fc.assert(
      fc.property(fc.array(counted, { minLength: 1, maxLength: 5 }), (sites) => {
        const read = readCounted(sites)
        for (const unit of [read.sectors[0], read.groups![0]]) expect(unit.sites).toStrictEqual(expected(sites))
      }),
    )
  })

  it('propriété : un projet à comptages négatifs, ouvert puis réécrit, se relit sans négative et identique', async () => {
    await fc.assert(
      fc.property(fc.array(counted, { minLength: 1, maxLength: 5 }), (sites) => {
        const read = readCounted(sites)
        const again = parseProject(serializeProject(read))
        // `-0` is written `0`, the one difference allowed: both sides go through JSON.
        const unsigned = (p: Project) => JSON.parse(JSON.stringify(p))
        expect(unsigned(again)).toStrictEqual(unsigned(read))
        const entries = [...again.sectors, ...again.groups!].flatMap((u) => u.sites).flatMap((s) => [s.hourly, s.approaches!, s.turns!].flatMap((byKey) => Object.values(byKey).flat()))
        expect(entries.filter((v) => v !== null && v < 0)).toEqual([])
      }),
    )
  })

  it('propriété : une copie mal formée d’un id fait refuser le fichier, même avec des négatives', async () => {
    const flaw = fc.constantFrom<object>({ daily: -5 }, { name: 5 }, { hourly: { car: hours('x') } }, { turns: { NBLT: hours(-1).slice(1) } }, { approaches: { N: hours(MAX_SERIES * 2) } })
    await fc.assert(
      fc.property(counted, flaw, fc.boolean(), (sound, patch, first) => {
        const broken = { ...sound, ...patch }
        expect(() => readCounted(first ? [broken, sound] : [sound, broken])).toThrow('Secteur 1 : sites de comptage illisibles.')
      }),
    )
  })

  it('propriété : des DJMA de section acceptés donnent des demandes aux portes et des voitures finies, nulles ou positives', async () => {
    const [lat, lon, d] = [45.7, -73.65, 0.002]
    const way = (id: number, nodes: number[], points: [number, number][]) => ({ type: 'way' as const, id, nodes, geometry: points.map(([x, y]) => ({ lon: x, lat: y })), tags: { highway: 'primary', name: `Route ${id}` } })
    const steps = [-2, -0.5, 0, 0.5, 2]
    const crossing = buildNetwork(
      { elements: [way(1, [11, 12, 1, 13, 14], steps.map((k) => [lon + k * d, lat])), way(2, [21, 22, 1, 23, 24], steps.map((k) => [lon, lat + k * d]))] },
      [lon - d, lat - d, lon + d, lat + d],
    )
    const lines = [[[lon - 3 * d, lat], [lon + 3 * d, lat]], [[lon, lat - 3 * d], [lon, lat + 3 * d]]]
    await fc.assert(
      fc.property(daily, daily, daily, fc.boolean(), (eastWest, northSouth, counted, calibrate) => {
        const edgeSections = [eastWest, northSouth].map((value, i) => ({ id: `mtmd:${i}`, name: 'x', daily: value, year: 2025, lines: [lines[i]] })) as EdgeSection[]
        const sites = [{ id: 'mtmd:s', source: 'mtmd', name: 'x', lon: lon + d / 4, lat, target: 'segment', hourly: {}, daily: counted, year: 2025 }]
        const read = parseProject(wrap({ ...project, sectors: [{ ...sector, sites, network: { ...crossing, edgeSections } }] })).sectors[0]
        const volumes = [...edgeVolumes(applyEdits(read.network, []), DEFAULT_DEMAND).values()]
        expect(volumes.filter((v) => v.section)).toHaveLength(4)
        const { result } = simulate({ scenarioKey: 'k', network: read.network, edits: [], params: DEFAULT_DEMAND, sites: read.sites, factors: null, calibrate })
        const all = [...volumes.map((v) => v.daily), ...result.car.flatMap((hour) => Array.from(hour))]
        expect(all.filter((v) => !(v >= 0 && v < Infinity))).toEqual([])
      }),
      { numRuns: 25 },
    )
  })
})

describe('parameters outside the bounds of the panel', () => {
  const HOURS = Array.from({ length: 24 }, (_, h) => String(h))
  const each = (path: string, keys: string[], min: number, max: number): [string, number, number][] => keys.map((key) => [`${path}.${key}`, min, max])
  /** The bounds of the panel, written here on their own: the loader must refuse what these exclude. */
  const bounds: [string, number, number][] = [
    ['hcm.baseSaturation', 100, 3000],
    ['hcm.allWayStopFlow', 100, 4000],
    ['hcm.referenceLaneWidthM', 2.4, 4.8],
    ['hcm.parkingManeuversPerHour', 0, 180],
    ...['right', 'through', 'left'].flatMap((move): [string, number, number][] => [
      [`hcm.stopGaps.${move}.criticalGapS`, 1, 15],
      [`hcm.stopGaps.${move}.followUpS`, 1, 10],
    ]),
    ['levelCrossingDelayS', 0, 3600],
    ['tripsPer100m2Home', 0, 1e6],
    ['maxBuildingFloorM2', 0, 1e9],
    ['edgeTrafficFactor', 0, 1e6],
    ['rampEdgeFactor', 0, 1e6],
    ['throughShare', 0, 1],
    ['odWholeZoneShare', 0, 1],
    ['otherHomeShare', 0, 1],
    ['outlierRatio', 1, Number.MAX_VALUE],
    ['distanceDecayPerKm', 0, Number.MAX_VALUE],
    ['zoneSizeM', 10, Number.MAX_VALUE],
    ...each('attraction', Object.keys(DEFAULT_DEMAND.attraction), 0, 1e6),
    ...Object.keys(DEFAULT_DEMAND.poleProfiles).flatMap((pole) => each(`poleProfiles.${pole}`, HOURS, 0, Number.MAX_VALUE)),
    ...each('truckShare', Object.keys(ROAD_CLASSES), 0, 0.5),
    ...each('truckHourly', HOURS, 0, Number.MAX_VALUE),
    ...each('hourlyProfile', HOURS, 0, Number.MAX_VALUE),
    ...each('outboundShare', HOURS, 0, 1),
    ...each('busesPerHour', HOURS, 0, 1e6),
    ...each('valueOfTime', Object.keys(DEFAULT_DEMAND.valueOfTime), 0, Number.MAX_VALUE),
    ['bikeSpeedKmh', 1, 100],
    ['timeWeightPerMin', 0, 100],
    ...each('modeConstants', Object.keys(DEFAULT_DEMAND.modeConstants), -1000, 1000),
    ['walkAccessM', 0, Number.MAX_VALUE],
    ['truckPce', 1, 100],
  ]
  const paramsWith = (values: [string, number][]) => {
    const params = structuredClone(DEFAULT_DEMAND)
    for (const [path, value] of values) {
      const keys = path.split('.')
      const last = keys.pop()!
      keys.reduce((o, k) => o[k] as Record<string, unknown>, params as unknown as Record<string, unknown>)[last] = value
    }
    return params
  }
  const outside = fc.constantFrom(...bounds).chain(([path, min, max]) => {
    const below = fc.double({ min: -Number.MAX_VALUE, max: min, noNaN: true }).filter((v) => v < min)
    const values = max === Number.MAX_VALUE ? below : fc.oneof(below, fc.double({ min: max, minExcluded: true, max: Number.MAX_VALUE, noNaN: true }))
    return fc.tuple(fc.constant(path), values)
  })
  const inside = fc.tuple(...bounds.map(([path, min, max]) => fc.oneof(fc.constantFrom(min, max), fc.double({ min, max, noNaN: true })).map((v): [string, number] => [path, v === 0 ? 0 : v])))

  it('propriété : un fichier avec un paramètre hors bornes est refusé et le message nomme le paramètre', async () => {
    await fc.assert(
      fc.property(outside, ([path, value]) => {
        expect(() => parseProject(wrap({ ...project, params: paramsWith([[path, value]]) }))).toThrow(`(${path} :`)
      }),
      { numRuns: 500 },
    )
  })

  it('refuse chaque paramètre, chaque clé et chaque heure juste hors de ses bornes', () => {
    for (const [path, min, max] of bounds) {
      const beyond = max === Number.MAX_VALUE ? [min - 1] : [min - 1, max + 0.001]
      for (const value of beyond) expect(() => parseProject(wrap({ ...project, params: paramsWith([[path, value]]) })), path).toThrow(`(${path} :`)
    }
  })

  it('propriété : toute valeur saisie, ramenée dans les bornes comme au panneau, revient sans changement', async () => {
    const typed = fc.double({ noNaN: true, noDefaultInfinity: true })
    await fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom(...bounds), typed), { minLength: 1, maxLength: 20 }), (inputs) => {
        const params = paramsWith(inputs.map(([[path, min, max], v]) => [path, clamp(v, { min, max }) || 0]))
        expect(parseProject(serializeProject({ ...project, params })).params).toEqual(params)
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : la réparation d’une sauvegarde donne un projet qui s’ouvre, sans toucher son entrée ni les défauts, et ne change plus au second passage', async () => {
    const defaults = structuredClone(DEFAULT_DEMAND)
    await fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom(...bounds), fc.double()), { maxLength: 20 }), (inputs) => {
        const saved = paramsWith(inputs.map(([[path], v]) => [path, v]))
        const before = structuredClone(saved)
        const repaired = repairSavedLimits(saved)
        expect(saved).toEqual(before)
        expect(DEFAULT_DEMAND).toEqual(defaults)
        expect(repairSavedLimits(repaired)).toEqual(repaired)
        expect(() => parseProject(serializeProject({ ...project, params: repaired }))).not.toThrow()
      }),
      { numRuns: 300 },
    )
  })

  it('refuse une vitesse à vélo nulle, négative ou démesurée en nommant le champ', () => {
    for (const bikeSpeedKmh of [-1, 0, 1e300]) {
      expect(() => parseProject(wrap({ ...project, params: { ...DEFAULT_DEMAND, bikeSpeedKmh } }))).toThrow('(bikeSpeedKmh : de 1 à 100)')
    }
  })

  it('ouvre un fichier sans les hypothèses de la demande avec les valeurs par défaut', () => {
    const omitted = new Set(bounds.map(([path]) => path.split('.')[0]))
    const old = Object.fromEntries(Object.entries(DEFAULT_DEMAND).filter(([key]) => !omitted.has(key)))
    expect(parseProject(wrap({ ...project, params: old })).params).toEqual(DEFAULT_DEMAND)
  })

  it('accepte les valeurs égales aux bornes', () => {
    for (const [path, min, max] of bounds) {
      for (const value of [min, max]) expect(() => parseProject(wrap({ ...project, params: paramsWith([[path, value]]) }))).not.toThrow()
    }
  })

  it('propriété : des valeurs dans les bornes reviennent sans changement après enregistrement et ouverture', async () => {
    await fc.assert(
      fc.property(inside, (values) => {
        const params = paramsWith(values)
        expect(parseProject(serializeProject({ ...project, params })).params).toEqual(params)
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : la réparation de la sauvegarde ne change que les paramètres hors bornes, et une seule fois', async () => {
    const saved = fc.tuple(...bounds.map(([path, min, max]) => fc.oneof(fc.constantFrom(min, max), fc.double({ min, max, noNaN: true }), fc.double()).map((v): [string, number] => [path, v])))
    await fc.assert(
      fc.property(saved, (values) => {
        const repaired = repairSavedLimits(paramsWith(values))
        const expected = values.map(([path, v], i): [string, number] => {
          const [, min, max] = bounds[i]
          const fallback = path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], DEFAULT_DEMAND) as number
          return [path, v >= min && v <= max ? v : fallback]
        })
        expect(repaired).toEqual(paramsWith(expected))
        expect(repairSavedLimits(repaired)).toEqual(repaired)
      }),
      { numRuns: 500 },
    )
  })

  it('ouvre un fichier sans hcm ni levelCrossingDelayS avec les valeurs par défaut', () => {
    const { hcm, levelCrossingDelayS, ...old } = DEFAULT_DEMAND
    const { params } = parseProject(wrap({ ...project, params: old }))
    expect(params.hcm).toEqual(hcm)
    expect(params.levelCrossingDelayS).toBe(levelCrossingDelayS)
  })
})

describe('level crossings of a project file', () => {
  const ABSENT = Symbol('absent')
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const crossed = (levelCrossings: unknown) => ({
    ...network,
    nodes: [{ lon: -73.6, lat: 45.5, gateway: false }, { lon: -73.59, lat: 45.5, gateway: false }],
    segments: [
      { id: 0, from: 0, to: 1, coords: [[-73.6, 45.5], [-73.59, 45.5]], name: '', roadClass: 'residential', bike: 'none', speedKmh: 50, lanesForward: 1, lanesBackward: 1, ...(levelCrossings === ABSENT ? {} : { levelCrossings }) },
    ],
  })
  /** A project with the same street in two sectors and in their group. */
  const withCrossings = (levelCrossings: unknown, levelCrossingDelayS: number) => {
    const sectors = tiles.map((tile) => ({ ...sector, id: tileKey(tile), tile, network: crossed(levelCrossings) }))
    const members = sectors.map((s) => s.id).sort()
    const cells = tiles.map((t) => tileBbox(t))
    const groups = [{ ...sector, id: groupId(members), tile: tiles[0], members, notices: [], network: { ...crossed(levelCrossings), cells } }]
    return { ...project, sectors, groups, activeId: sectors[0].id, params: { ...DEFAULT_DEMAND, levelCrossingDelayS } } as unknown as Project
  }
  /** Free-flow car times of the two sectors and of the group, both directions. */
  const times = ({ sectors, groups = [], params }: Project) => [...sectors, ...groups].flatMap((unit) => Array.from(buildGraph(applyEdits(unit.network, []), 'car', 16, params).freeTime))

  const { min, max } = PARAM_LIMITS.levelCrossingDelayS
  const delayInside = fc.oneof(fc.constantFrom(min, max), fc.double({ min, max, noNaN: true }))

  it('propriété : tout délai et tout compte d’un fichier accepté donnent un temps libre fini, au moins égal à celui sans passage', async () => {
    const delay = fc.oneof(delayInside, fc.constantFrom(-1, 1e39, 1e308), fc.double({ noNaN: true, noDefaultInfinity: true }))
    const broken = [-5, 1.5, 'x', '2', null, {}, [3], 1e39, 1e308, Number.MAX_SAFE_INTEGER, ABSENT]
    const count = fc.oneof(fc.constantFrom<unknown>(...broken), fc.nat(), fc.double(), fc.jsonValue())
    const plain = times(parseProject(serializeProject(withCrossings(ABSENT, 0))))
    expect(plain).toHaveLength(6)
    await fc.assert(
      fc.property(count, delay, (levelCrossings, levelCrossingDelayS) => {
        let read: Project
        try {
          read = parseProject(serializeProject(withCrossings(levelCrossings, levelCrossingDelayS)))
        } catch (error) {
          expect((error as Error).message).toContain('(levelCrossingDelayS :')
          expect(levelCrossingDelayS < min || levelCrossingDelayS > max).toBe(true)
          return
        }
        for (const [i, time] of times(read).entries()) expect(Number.isFinite(time) && time >= plain[i], `freeTime ${time}`).toBe(true)
      }),
      { numRuns: 500, examples: [[2, 1e39], [1e308, 30], [-5, 30], ['x', 30], [Number.MAX_SAFE_INTEGER, max]] },
    )
  })

  it('propriété : les comptes que l’import écrit reviennent identiques et chacun ajoute le délai', async () => {
    const count = fc.oneof(fc.constant<number | typeof ABSENT>(ABSENT), fc.integer({ min: 1, max: 1000 }))
    const plain = times(parseProject(serializeProject(withCrossings(ABSENT, 0))))
    await fc.assert(
      fc.property(count, delayInside, (levelCrossings, delayS) => {
        const written = withCrossings(levelCrossings, delayS === 0 ? 0 : delayS)
        const read = parseProject(serializeProject(written))
        expect(read).toEqual(written)
        const added = levelCrossings === ABSENT ? 0 : levelCrossings * delayS
        for (const [i, time] of times(read).entries()) expect(Math.abs(time - (plain[i] + added))).toBeLessThanOrEqual(1e-6 * (plain[i] + added))
      }),
    )
  })
})

describe('speeds of a project file', () => {
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const CLASSES = Object.keys(ROAD_CLASSES) as RoadClass[]
  const TARGETS = ['segment', 'speed', 'add', 'calming'] as const
  const UNITS = ['Secteur 1', 'Groupe 1'] as const
  const ABSENT = Symbol('absent')
  interface Speeds {
    segment?: unknown
    speed?: unknown
    add?: unknown
    calming?: unknown
    roadClass?: unknown
    ramp?: boolean
  }

  /** `value` under `key`, or no key at all. */
  const keyed = (key: string, value: unknown) => (value === ABSENT ? {} : { [key]: value })
  /** A street of about 390 m with a speed bump, plus a speed change on it and a new street beside it. */
  const parts = ({ segment = 50, speed = 30, add = 40, roadClass = 'residential', ramp = false }: Speeds) => ({
    network: {
      ...network,
      nodes: [{ lon: -73.6, lat: 45.5, gateway: false }, { lon: -73.595, lat: 45.5, gateway: false }],
      segments: [{ id: 0, from: 0, to: 1, coords: [[-73.6, 45.5], [-73.595, 45.5]], wayId: 1, name: 'Rue A', roadClass, ramp, lanesForward: roadClass === 'cycleway' ? 0 : 1, lanesBackward: roadClass === 'cycleway' ? 0 : 1, bike: 'none', bikeContraflow: false, calming: 'bump', ...keyed('speedKmh', segment) }],
    },
    edits: [
      { kind: 'speed', segId: 0, ...keyed('speedKmh', speed) },
      { kind: 'add', segId: 1_000_000, from: 0, to: 1, via: [], roadClass, lanes: 1, ...keyed('speedKmh', add) },
    ],
  })
  /** A file of two sectors and their group, with these speeds in one sector or in the group. */
  const fileWith = (speeds: Speeds, unit: (typeof UNITS)[number] = 'Secteur 1', withEdits = true) => {
    const { network: streets, edits } = parts(speeds)
    const put = <T extends { network: object }>(u: T, label: string) => (label === unit ? { ...u, network: { ...u.network, ...streets, ...('cells' in u.network ? { cells: u.network.cells } : {}) }, edits: withEdits ? edits : [] } : u)
    const calming = speeds.calming === undefined ? {} : { calmingSpeedKmh: { ...DEFAULT_DEMAND.calmingSpeedKmh, ...keyed('bump', speeds.calming) } }
    const params = speeds.calming === ABSENT ? { ...DEFAULT_DEMAND, calmingSpeedKmh: without(DEFAULT_DEMAND.calmingSpeedKmh, 'bump') } : { ...DEFAULT_DEMAND, ...calming }
    return wrap({ ...project, sectors: [put(sectorAt(tiles[0]), 'Secteur 1'), sectorAt(tiles[1])], groups: [put(groupOf(tiles, { edits: [] }), 'Groupe 1')], params }, 2)
  }
  const unitOf = (p: Project, unit: (typeof UNITS)[number]) => (unit === 'Secteur 1' ? p.sectors[0] : p.groups[0])
  const expectUsableTimes = (p: Project, unit: (typeof UNITS)[number]) => {
    const { network: streets, edits } = unitOf(p, unit)
    for (const list of [[], edits]) {
      for (const time of buildGraph(applyEdits(streets, list), 'car', 16, p.params).freeTime) {
        expect(Number.isFinite(time) && time > 0, `freeTime ${time}`).toBe(true)
      }
    }
  }

  /** The values of the issue, each one run for sure, then any number, text or other JSON value. */
  const BROKEN: unknown[] = [0, -50, null, 'abc', '50', {}, ABSENT, 1e-38, 1e60, MIN_MAXSPEED_KMH - 0.001, MAX_MAXSPEED_KMH + 0.001]
  const anyValue = fc.oneof(fc.constantFrom(...BROKEN), fc.double(), fc.integer({ min: -200, max: 300 }), fc.jsonValue())
  const validSpeed = fc.double({ min: MIN_MAXSPEED_KMH, max: MAX_MAXSPEED_KMH, noNaN: true })
  const target = fc.constantFrom(...TARGETS)
  const unit = fc.constantFrom(...UNITS)
  const roadClass = fc.constantFrom(...CLASSES)
  const examples = TARGETS.flatMap((t) => BROKEN.map((v): [(typeof TARGETS)[number], unknown, (typeof UNITS)[number], RoadClass, boolean] => [t, v, 'Secteur 1', 'residential', false]))

  it('propriété : chaque arc voiture a un temps libre fini et positif, ou le fichier est refusé avec un message', async () => {
    await fc.assert(
      fc.property(target, anyValue, unit, roadClass, fc.boolean(), (t, value, u, c, ramp) => {
        let opened: Project
        try {
          opened = parseProject(fileWith({ [t]: value, roadClass: c, ramp }, u))
        } catch (error) {
          expect((error as Error).message).toMatch(/^(Secteur 1|Groupe 1|Paramètres)/)
          return
        }
        expectUsableTimes(opened, u)
      }),
      { examples, numRuns: 500 },
    )
  })

  it('répare la vitesse d’un tronçon par le défaut de sa classe, bretelle plafonnée à 60', () => {
    for (const u of UNITS) {
      for (const value of BROKEN) {
        for (const c of CLASSES) {
          for (const ramp of [false, true]) {
            const read = parseProject(fileWith({ segment: value, roadClass: c, ramp }, u))
            expect(unitOf(read, u).network.segments[0].speedKmh).toBe(ramp ? Math.min(ROAD_CLASSES[c].speedKmh, 60) : ROAD_CLASSES[c].speedKmh)
          }
        }
      }
    }
  })

  it('refuse une modification ou une vitesse apaisée invalide, en nommant le secteur, le groupe ou le paramètre', () => {
    for (const value of BROKEN) {
      for (const u of UNITS) {
        for (const t of ['speed', 'add'] as const) expect(() => parseProject(fileWith({ [t]: value }, u))).toThrow(`${u} : vitesse d’une modification hors de 5 à 130 km/h.`)
      }
    }
    for (const value of [0, -30, 1e-38, 4.999]) expect(() => parseProject(fileWith({ calming: value }))).toThrow('sous 5 km/h (calmingSpeedKmh.bump).')
    for (const value of [null, 'abc', {}]) expect(() => parseProject(fileWith({ calming: value }))).toThrow('(calmingSpeedKmh.bump)')
    expect(parseProject(fileWith({ calming: ABSENT })).params.calmingSpeedKmh).toEqual(DEFAULT_DEMAND.calmingSpeedKmh)
    expect(parseProject(fileWith({ calming: 1e60 })).params.calmingSpeedKmh.bump).toBe(1e60)
  })

  it('met en rue non classée un tronçon de classe inconnue', () => {
    const placed = { from: 0, to: 0, coords: [[0, 0], [0, 0]], name: '' }
    const streets = [{ ...placed, speedKmh: 0 }, { ...placed, speedKmh: 0, roadClass: 'toString' }, { ...placed, speedKmh: 0, roadClass: { toString: 1 } }]
    const read = parseProject(wrap({ ...project, sectors: [{ ...sector, network: { ...network, nodes: [{ lon: 0, lat: 0 }], segments: streets } }] }))
    const repaired = { speedKmh: 50, roadClass: 'unclassified', bike: 'none', lanesForward: 0, lanesBackward: 0 }
    expect(read.sectors[0].network.segments).toEqual(streets.map((_, id) => ({ ...placed, ...repaired, id })))
  })

  it('propriété : un projet aux vitesses valides ressort identique de l’ouverture', async () => {
    await fc.assert(
      fc.property(validSpeed, validSpeed, validSpeed, fc.double({ min: MIN_MAXSPEED_KMH, noNaN: true, noDefaultInfinity: true }), unit, roadClass, fc.boolean(), (segment, speed, add, calming, u, c, ramp) => {
        const text = fileWith({ segment, speed, add, calming, roadClass: c, ramp }, u)
        expect(parseProject(text)).toEqual({ ...JSON.parse(text).project, activeId: '1:2' })
      }),
    )
  })

  it('propriété : un projet ouvert, réécrit puis relu, est identique', async () => {
    await fc.assert(
      fc.property(anyValue, unit, roadClass, fc.boolean(), fc.boolean(), (segment, u, c, ramp, withEdits) => {
        const opened = parseProject(fileWith({ segment, roadClass: c, ramp }, u, withEdits))
        expect(parseProject(serializeProject(opened))).toEqual(opened)
      }),
      { examples: BROKEN.map((v) => [v, 'Secteur 1', 'residential', false, true]) },
    )
  })

  /** Unknown classes of every kind, each one run for sure. */
  const UNKNOWN: unknown[] = ['zzz', '', 'Residential', 42, null, true, {}, [], ['residential'], { toString: 1 }, ABSENT, ...Object.getOwnPropertyNames(Object.prototype)]
  const anyClass = fc.oneof(fc.constantFrom(...UNKNOWN), roadClass, fc.string(), fc.jsonValue())
  const isKnown = (v: unknown) => (CLASSES as unknown[]).includes(v)
  /** `fileWith` takes `residential` for a class left undefined, so an absent one is removed from the written file. */
  const fileWithClass = (c: unknown, u: (typeof UNITS)[number], target: 'segment' | 'add', speeds: Speeds = {}) => {
    const file = JSON.parse(fileWith(speeds, u))
    const holder = u === 'Secteur 1' ? file.project.sectors[0] : file.project.groups[0]
    const street = target === 'segment' ? holder.network.segments[0] : holder.edits[1]
    if (c === ABSENT) delete street.roadClass
    else street.roadClass = c
    return JSON.stringify(file)
  }
  const classTarget = fc.constantFrom('segment' as const, 'add' as const)
  const classExamples = (['segment', 'add'] as const).flatMap((t) => UNKNOWN.flatMap((c) => UNITS.map((u): [unknown, 'segment' | 'add', (typeof UNITS)[number]] => [c, t, u])))

  it('propriété : une classe inconnue refuse la modification et répare le tronçon, et le réseau se calcule', async () => {
    await fc.assert(
      fc.property(anyClass, classTarget, unit, (c, t, u) => {
        const text = fileWithClass(c, u, t)
        if (t === 'add' && !isKnown(c)) {
          expect(() => parseProject(text)).toThrow(`${u} : classe de rue d’une modification inconnue.`)
          return
        }
        const opened = parseProject(text)
        const { network: streets, edits } = unitOf(opened, u)
        const [segment] = streets.segments
        expect(segment.roadClass).toBe(t === 'segment' ? (isKnown(c) ? c : 'unclassified') : 'residential')
        expect([segment.lanesForward, segment.lanesBackward]).toEqual(segment.roadClass === 'cycleway' ? [0, 0] : [1, 1])
        for (const edit of edits) if (edit.kind === 'add') expect(isKnown(edit.roadClass)).toBe(true)
        for (const mode of ['car', 'bike'] as const) buildGraph(applyEdits(streets, edits), mode, 16, opened.params)
      }),
      { examples: classExamples, numRuns: 500 },
    )
  })

  it('donne à un tronçon de classe et de vitesse invalides la vitesse de la rue non classée', () => {
    for (const u of UNITS) {
      for (const c of UNKNOWN) {
        for (const ramp of [false, true]) {
          const read = parseProject(fileWithClass(c, u, 'segment', { segment: 0, ramp }))
          expect(unitOf(read, u).network.segments[0]).toMatchObject({ roadClass: 'unclassified', speedKmh: 50, lanesForward: 1, lanesBackward: 1 })
        }
      }
    }
  })

  it('propriété : un projet aux classes connues et aux vitesses valides garde ses tronçons et modifications', async () => {
    await fc.assert(
      fc.property(roadClass, unit, fc.boolean(), validSpeed, validSpeed, (c, u, ramp, segment, add) => {
        const text = fileWith({ segment, add, roadClass: c, ramp }, u)
        const written = JSON.parse(text).project
        const before = u === 'Secteur 1' ? written.sectors[0] : written.groups[0]
        const after = unitOf(parseProject(text), u)
        expect(after.network.segments).toEqual(before.network.segments)
        expect(after.edits).toEqual(before.edits)
      }),
      { examples: CLASSES.map((c) => [c, 'Secteur 1', false, 50, 40]) },
    )
  })

  it('propriété : un projet aux classes réparées, réécrit puis relu, est identique', async () => {
    await fc.assert(
      fc.property(anyClass, unit, anyValue, fc.boolean(), (c, u, speed, ramp) => {
        const opened = parseProject(fileWithClass(c, u, 'segment', { segment: speed, ramp }))
        expect(parseProject(serializeProject(opened))).toEqual(opened)
      }),
      { examples: UNKNOWN.map((c) => [c, 'Secteur 1', 0, false]) },
    )
  })

  it('la classe d’une nouvelle rue est connue', () => {
    expect(CLASSES).toContain(/kind: 'add',[^}]*roadClass: '([^']*)'/.exec(mapViewSource)![1])
  })

  const BIKES = Object.keys(BIKE_INFRA)
  /** Unknown cycling facilities of every kind, each one run for sure. */
  const UNKNOWN_BIKES: unknown[] = ['zzz', '', 'Lane', 42, null, true, {}, [], ['lane'], { toString: 1 }, ABSENT, ...Object.getOwnPropertyNames(Object.prototype)]
  const knownBike = fc.constantFrom(...BIKES)
  const anyBike = fc.oneof(fc.constantFrom(...UNKNOWN_BIKES), knownBike, fc.string(), fc.jsonValue())
  const isKnownBike = (v: unknown) => (BIKES as unknown[]).includes(v)
  type BikeTarget = 'segment' | 'edit'
  const bikeTarget = fc.constantFrom<BikeTarget>('segment', 'edit')
  /** The file of `fileWith`, with this facility on its street, or in a `bike` change added after the other changes. */
  const fileWithBike = (bike: unknown, u: (typeof UNITS)[number], target: BikeTarget, speeds: Speeds = {}) => {
    const file = JSON.parse(fileWith(speeds, u))
    const holder = u === 'Secteur 1' ? file.project.sectors[0] : file.project.groups[0]
    if (target === 'edit') holder.edits.push({ kind: 'bike', segId: 0, ...keyed('bike', bike) })
    else if (bike === ABSENT) delete holder.network.segments[0].bike
    else holder.network.segments[0].bike = bike
    return JSON.stringify(file)
  }
  const bikeExamples = (['segment', 'edit'] as const).flatMap((t) => UNKNOWN_BIKES.flatMap((b) => UNITS.map((u): [unknown, BikeTarget, (typeof UNITS)[number], RoadClass] => [b, t, u, 'residential'])))
  const expectKnownBikes = ({ network: streets, edits }: Pick<Sector, 'network' | 'edits'>) => {
    for (const sg of streets.segments) expect(isKnownBike(sg.bike), `tronçon ${String(sg.bike)}`).toBe(true)
    for (const edit of edits) if (edit.kind === 'bike') expect(isKnownBike(edit.bike), `modification ${String(edit.bike)}`).toBe(true)
  }

  it('propriété : un aménagement inconnu refuse la modification et répare le tronçon, et le réseau vélo se calcule', async () => {
    await fc.assert(
      fc.property(anyBike, bikeTarget, unit, roadClass, (bike, t, u, c) => {
        const text = fileWithBike(bike, u, t, { roadClass: c })
        if (t === 'edit' && !isKnownBike(bike)) {
          expect(() => parseProject(text)).toThrow(`${u} : aménagement cyclable d’une modification inconnu.`)
          return
        }
        const opened = parseProject(text)
        const read = unitOf(opened, u)
        const repaired = c === 'cycleway' ? 'path' : 'none'
        expect(read.network.segments[0].bike).toBe(t === 'edit' ? 'none' : isKnownBike(bike) ? bike : repaired)
        expectKnownBikes(read)
        for (const list of [[], read.edits]) buildGraph(applyEdits(read.network, list), 'bike', 16, opened.params)
      }),
      { examples: bikeExamples, numRuns: 500 },
    )
  })

  it('choisit l’aménagement d’un tronçon d’après sa classe réparée', () => {
    for (const u of UNITS) {
      for (const [c, expected] of [...CLASSES.map((c): [unknown, string] => [c, c === 'cycleway' ? 'path' : 'none']), ['zzz', 'none']]) {
        const file = JSON.parse(fileWithBike('zzz', u, 'segment'))
        const holder = u === 'Secteur 1' ? file.project.sectors[0] : file.project.groups[0]
        holder.network.segments[0].roadClass = c
        expect(unitOf(parseProject(JSON.stringify(file)), u).network.segments[0].bike).toBe(expected)
      }
    }
  })

  it('propriété : un projet aux aménagements connus garde ses tronçons et modifications', async () => {
    await fc.assert(
      fc.property(knownBike, knownBike, unit, roadClass, (segment, edit, u, c) => {
        const file = JSON.parse(fileWithBike(edit, u, 'edit', { roadClass: c }))
        const before = u === 'Secteur 1' ? file.project.sectors[0] : file.project.groups[0]
        before.network.segments[0].bike = segment
        const after = unitOf(parseProject(JSON.stringify(file)), u)
        expect(after.network.segments).toEqual(before.network.segments)
        expect(after.edits).toEqual(before.edits)
      }),
    )
  })

  it('propriété : un projet aux aménagements réparés, réécrit puis relu, est identique', async () => {
    await fc.assert(
      fc.property(anyBike, unit, anyClass, (bike, u, c) => {
        const file = JSON.parse(fileWithBike(bike, u, 'segment'))
        const holder = u === 'Secteur 1' ? file.project.sectors[0] : file.project.groups[0]
        if (c !== ABSENT) holder.network.segments[0].roadClass = c
        const opened = parseProject(JSON.stringify(file))
        expectKnownBikes(unitOf(opened, u))
        expect(parseProject(serializeProject(opened))).toEqual(opened)
      }),
      { examples: UNKNOWN_BIKES.map((b) => [b, 'Secteur 1', 'cycleway']) },
    )
  })

  it('propriété : réparer deux fois une sauvegarde donne le même résultat qu’une fois', async () => {
    const change = fc.oneof(
      anyBike.map((bike) => ({ kind: 'bike', segId: 0, ...keyed('bike', bike) })),
      anyValue.map((speed) => ({ kind: 'speed', segId: 0, ...keyed('speedKmh', speed) })),
      fc.tuple(anyClass, anyValue).map(([c, speed]) => ({ kind: 'add', segId: 1_000_000, from: 0, to: 1, via: [], lanes: 1, ...keyed('roadClass', c), ...keyed('speedKmh', speed) })),
    )
    const street = fc.tuple(anyBike, anyClass, anyValue).map(([bike, c, speed]) => ({ ...keyed('bike', bike), ...keyed('roadClass', c), ...keyed('speedKmh', speed) }))
    await fc.assert(
      fc.property(fc.array(street, { maxLength: 4 }), fc.array(change, { maxLength: 6 }), (segments, edits) => {
        const saved = structuredClone({ network: { segments }, edits }) as unknown as Sector
        repairSavedSpeeds(saved)
        expectKnownBikes(saved)
        const once = structuredClone(saved)
        repairSavedSpeeds(saved)
        expect(saved).toStrictEqual(once)
      }),
    )
  })

  it('tout aménagement que l’application écrit est connu', async () => {
    const offered = [.../\(\[([^\]]*)\] as BikeInfra\[\]\)/.exec(inspectorSource)![1].matchAll(/'([^']*)'/g)].map((m) => m[1])
    expect(offered.length).toBeGreaterThan(0)
    for (const bike of offered) expect(BIKES).toContain(bike)
    const { network: streets, edits } = parts({ roadClass: 'cycleway' })
    for (const c of CLASSES) {
      const added = edits.map((e) => ({ ...e, roadClass: c })) as unknown as Edit[]
      const { segments } = applyEdits({ ...streets, segments: [] } as unknown as Sector['network'], added)
      expect(segments).toHaveLength(1)
      expect(BIKES).toContain(segments[0].bike)
    }
    const tag = fc.oneof(fc.constantFrom('lane', 'track', 'separate', 'share_busway', 'shared_lane', 'opposite_lane', 'no', ...Object.getOwnPropertyNames(Object.prototype)), fc.string())
    const highway = fc.constantFrom('cycleway', 'residential', 'primary', 'motorway')
    const keys = fc.constantFrom('cycleway', 'cycleway:both', 'cycleway:right', 'cycleway:left')
    await fc.assert(
      fc.property(highway, fc.dictionary(keys, tag), (value, tags) => {
        const imported = buildNetwork(
          { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lat: 45.5, lon: -73.6 }, { lat: 45.5, lon: -73.595 }], tags: { ...tags, highway: value } }] },
          [-73.61, 45.49, -73.59, 45.51],
        )
        expect(imported.segments).toHaveLength(1)
        expect(BIKES).toContain(imported.segments[0].bike)
      }),
    )
  })

  it('toute vitesse que l’application écrit est valide', async () => {
    const offered = JSON.parse(/const SPEEDS = (\[[^\]]*\])/.exec(inspectorSource)![1]) as number[]
    const newStreet = Number(/kind: 'add',[^}]*speedKmh: (\d+)/.exec(mapViewSource)![1])
    expect(offered.length).toBeGreaterThan(0)
    const valid = (v: number) => v >= MIN_MAXSPEED_KMH && v <= MAX_MAXSPEED_KMH
    const defaults = Object.values(ROAD_CLASSES).flatMap((spec) => [spec.speedKmh, Math.min(spec.speedKmh, 60)])
    for (const v of [...offered, newStreet, ...defaults]) expect(valid(v), `${v}`).toBe(true)
    const tag = fc.oneof(
      fc.string(),
      fc.tuple(fc.integer({ min: 0, max: 1000 }), fc.constantFrom('', ' mph', ' km/h', ' kmh')).map(([n, u]) => `${n}${u}`),
      fc.constantFrom('CA:urban', 'CA:rural', 'CA:QC:urban', 'CA:QC:rural', 'walk'),
    )
    await fc.assert(
      fc.property(tag, (value) => {
        const speed = parseMaxspeed(value)
        expect(speed === null || valid(speed), value).toBe(true)
      }),
      { numRuns: 1000 },
    )
  })
})

describe('project file with numbers or places it could not write back', () => {
  const NOT_FINITE = 'Ce fichier contient un nombre hors limites.'
  /** Number literals that `JSON.stringify` never writes, put in the text in place of these marks. */
  const LITERALS = { '"@+inf"': '1e999', '"@-inf"': '-1e999', '"@long"': `1${'0'.repeat(400)}`, '"@-0"': '-0' }
  const textOf = (p: unknown) => Object.entries(LITERALS).reduce((text, [mark, literal]) => text.replaceAll(mark, literal), wrap(p, 2))
  const tooBig = fc.constantFrom('@+inf', '@-inf', '@long')
  /** `-0` and `0` are the same value for JSON. Everything else is compared as it is, `undefined` and non-finite numbers included. */
  const unsigned = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(unsigned)
    if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, child]) => [k, unsigned(child)]))
    return v === 0 ? 0 : v
  }
  const expectStable = (read: Project) => expect(unsigned(parseProject(serializeProject(read)))).toStrictEqual(unsigned(read))

  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const od = { source: 'Essai', year: 2023, importedAt: '2026-12-06', zones: [{ id: 'A', ring: [[0, 0], [1, 0], [1, 1], [0, 0]] }], rows: [{ origin: 'A', destination: 'A', hour: 8, purpose: 'travail', mode: 'carDriver', trips: 3 }] }
  const rich = () =>
    structuredClone({
      ...project,
      sectors: [{ ...sectorAt(tiles[0]), od, edits: [{ kind: 'moveNode', node: 1, lon: 0, lat: 0 }], network: { ...network, nodes: [{ lon: 0, lat: 0 }] } }, sectorAt(tiles[1])],
      groups: [groupOf(tiles)],
    })

  /** Every object and array of a value, itself included. */
  const containers = (v: unknown): Record<string, unknown>[] =>
    typeof v === 'object' && v !== null ? [v as Record<string, unknown>, ...Object.values(v).flatMap(containers)] : []

  it('propriété : un nombre non fini, à n’importe quel chemin, fait refuser le fichier', async () => {
    // Replaces an existing value or adds an unknown one, then buries the number under more levels.
    await fc.assert(
      fc.property(fc.nat(), fc.nat(), fc.boolean(), tooBig, fc.array(fc.boolean(), { maxLength: 5 }), (at, pick, add, number, wraps) => {
        const saved = rich()
        const all = containers(saved)
        const target = all[at % all.length]
        const keys = Object.keys(target)
        const key = add || !keys.length ? (Array.isArray(target) ? String(target.length) : 'inconnu') : keys[pick % keys.length]
        target[key] = wraps.reduce<unknown>((value, inArray) => (inArray ? [value] : { a: value }), number)
        expect(() => parseProject(textOf(saved))).toThrow(NOT_FINITE)
      }),
      { numRuns: 500 },
    )
  })

  it('refuses a number too large wherever it is, even outside the project', () => {
    expect(() => parseProject('1e999')).toThrow(NOT_FINITE)
    expect(() => parseProject('{"format":"trafficity","version":1e999}')).toThrow(NOT_FINITE)
  })

  it.each([[[[]]], [[[1]]]])('refuses the activity points %j and names the sector or the group', (activityPoints) => {
    const inSector = rich()
    inSector.sectors[1].network.activityPoints = activityPoints as never
    expect(() => parseProject(textOf(inSector))).toThrow('Secteur 2 : points d’activité illisibles.')
    const inGroup = rich()
    inGroup.groups![0].network.activityPoints = activityPoints as never
    expect(() => parseProject(textOf(inGroup))).toThrow('Groupe 1 : points d’activité illisibles.')
  })

  /** Any JSON value, with `-0` and now and then a number too large. */
  const unchecked = fc.oneof(
    { weight: 6, arbitrary: fc.jsonValue({ maxDepth: 2 }) },
    { weight: 1, arbitrary: fc.constantFrom<unknown>('@-0', null, ['@-0'], { a: '@-0' }) },
    { weight: 1, arbitrary: tooBig },
  )
  const coordinate = fc.constantFrom<unknown>(-73.6, 45.5, 0, '@-0', null)
  const point = fc.oneof(
    { weight: 4, arbitrary: fc.array(coordinate, { minLength: 2, maxLength: 3 }) },
    { weight: 3, arbitrary: fc.record({ at: fc.tuple(coordinate, coordinate), kind: fc.constant('other') }) },
    { weight: 1, arbitrary: fc.array(coordinate, { maxLength: 1 }) },
  )

  it('propriété : un fichier ouvert revient identique après enregistrement, sinon il est refusé', async () => {
    const countSite = { id: 'csv:a', source: 'csv', name: 'a', lon: 0, lat: 0, target: 'node', hourly: {}, daily: null, year: null }
    const parts = fc.record({
      points: fc.array(point, { maxLength: 3 }),
      speed: fc.constantFrom<unknown>(50, 0, 1000, null, 'vite'),
      ramp: fc.boolean(),
      copies: fc.nat(3),
      missing: fc.subarray(Object.keys(DEFAULT_DEMAND)),
      extraKey: fc.boolean(),
      odValue: fc.constantFrom<unknown>(undefined, null, od, { ...od, note: 1, dropped: [{ zone: 'A', trips: '@-0', note: 2 }] }),
      activeId: fc.constantFrom<unknown>('1:2', '2:2', groupId(tiles.map(tileKey)), 'absent', null),
      inSector: unchecked,
      inEdit: unchecked,
      inParams: unchecked,
    })
    vi.stubEnv('VITE_SECTOR_GROUPS', '1')
    await fc.assert(
      fc.property(parts, ({ points, speed, ramp, copies, missing, extraKey, odValue, activeId, inSector, inEdit, inParams }) => {
        const saved = rich() as unknown as { sectors: Record<string, any>[]; groups: Record<string, any>[]; activeId: unknown; params: unknown }
        const [first] = saved.sectors
        first.inconnu = inSector
        first.edits[0].inconnu = inEdit
        first.od = odValue
        first.sites = Array(copies).fill(countSite)
        for (const unit of [first, saved.groups[0]]) {
          unit.network.activityPoints = points
          unit.network.nodes = [{ lon: 0, lat: 0 }]
          unit.network.segments = [{ from: 0, to: 0, coords: [[0, 0], [0, 0]], roadClass: 'residential', speedKmh: speed, ramp }]
        }
        saved.activeId = activeId
        saved.params = { ...DEFAULT_DEMAND, ...(extraKey ? { inconnu: inParams } : {}) }
        for (const key of missing) delete (saved.params as Record<string, unknown>)[key]
        const text = textOf(saved)
        const huge = /1e999|10{400}/.test(text)
        const short = points.some((p) => Array.isArray(p) && p.length < 2)
        if (huge) return void expect(() => parseProject(text)).toThrow(NOT_FINITE)
        if (short) return void expect(() => parseProject(text)).toThrow('Secteur 1 : points d’activité illisibles.')
        expectStable(parseProject(text))
      }),
      { numRuns: 500 },
    )
    vi.unstubAllEnvs()
  })

  it('propriété : un fichier écrit par l’application s’ouvre, même avec Infinity ou NaN en mémoire', async () => {
    const number = fc.constantFrom(Infinity, -Infinity, NaN, -0, 1.5)
    await fc.assert(
      fc.property(number, number, number, number, number, (inNode, inEdit, inSector, inParams, inPoint) => {
        const saved = rich() as unknown as { sectors: Record<string, any>[]; params: unknown }
        const [first] = saved.sectors
        first.inconnu = inSector
        first.edits[0].inconnu = inEdit
        first.network.nodes[0].lon = inNode
        first.network.activityPoints = [{ at: [inPoint, 45.5], kind: 'other' }]
        saved.params = { ...DEFAULT_DEMAND, inconnu: inParams }
        expectStable(parseProject(serializeProject(saved as unknown as Project)))
      }),
      { numRuns: 200 },
    )
  })

  describe('imbrication profonde', () => {
    const TOO_DEEP = 'Ce fichier imbrique ses données sur plus de 64 niveaux.'
    const MARK = '"@nid"'
    /** `levels` arrays or objects one inside another, as text: `JSON.stringify` overflows on the deepest ones. */
    const nest = (levels: number, inArray: boolean) =>
      levels === 0 ? '0' : inArray ? `${'['.repeat(levels)}${']'.repeat(levels)}` : `${'{"a":'.repeat(levels)}0${'}'.repeat(levels)}`
    type Saved = { sectors: Record<string, any>[]; groups: Record<string, any>[]; params: any }
    const site = { id: 'csv:a', source: 'csv', name: 'a', lon: 0, lat: 0, target: 'node', hourly: {}, daily: null, year: null }
    const places: [string, (unit: Record<string, any>, saved: Saved) => void][] = [
      ['unité.extra', (unit) => (unit.extra = '@nid')],
      ['network.extra', (unit) => (unit.network.extra = '@nid')],
      ['network.nodes[0]', (unit) => (unit.network.nodes = ['@nid'])],
      ['edits[0]', (unit) => (unit.edits = ['@nid'])],
      ['sites[0].extra', (unit) => (unit.sites = [{ ...site, extra: '@nid' }])],
      ['coordonnée d’un ancien point d’activité', (unit) => (unit.network.activityPoints = [['@nid', 45.5]])],
      ['params.extra', (_unit, saved) => (saved.params.extra = '@nid')],
      ['params.landuseKinds.x', (_unit, saved) => (saved.params.landuseKinds.x = '@nid')],
    ]
    const textWith = (put: (saved: Saved) => void, levels: number, inArray: boolean) => {
      const saved = { ...rich(), params: structuredClone(DEFAULT_DEMAND) } as unknown as Saved
      put(saved)
      return wrap(saved, 2).replace(MARK, () => nest(levels, inArray))
    }
    const textAt = (place: number, inGroup: boolean, levels: number, inArray: boolean) =>
      textWith((saved) => places[place][1](inGroup ? saved.groups[0] : saved.sectors[0], saved), levels, inArray)

    /** Refused with a message of its own, never a `RangeError`; or opened, then copied, written and read back the same. */
    const expectRefusedOrKept = (text: string) => {
      let read: Project
      try {
        read = parseProject(text)
      } catch (error) {
        expect((error as Error).constructor).toBe(Error)
        return
      }
      structuredClone(read)
      serializeProject(read)
      expectStable(read)
    }

    // Around the bound, where an engine overflows (about 3,000 to 5,000), and far past it.
    const levels = fc.oneof(fc.nat(80), fc.integer({ min: 2_000, max: 8_000 }), fc.constant(100_000))

    beforeEach(() => vi.stubEnv('VITE_SECTOR_GROUPS', '1'))
    afterEach(() => vi.unstubAllEnvs())

    it('propriété : à chacun des endroits non vérifiés, le fichier est refusé ou le projet se copie et s’écrit', async () => {
      await fc.assert(
        fc.property(fc.nat(places.length - 1), fc.boolean(), levels, fc.boolean(), (place, inGroup, n, inArray) => {
          expectRefusedOrKept(textAt(place, inGroup, n, inArray))
        }),
        { numRuns: 200, examples: places.flatMap((_, i): [number, boolean, number, boolean][] => [[i, false, 100_000, true], [i, true, 100_000, true]]) },
      )
    })

    it('propriété : à n’importe quel chemin, même résultat', async () => {
      await fc.assert(
        fc.property(fc.nat(), fc.nat(), fc.boolean(), levels, fc.boolean(), (at, pick, add, n, inArray) => {
          const text = textWith((saved) => {
            const all = containers(saved)
            const target = all[at % all.length]
            const keys = Object.keys(target)
            target[add || !keys.length ? (Array.isArray(target) ? String(target.length) : 'inconnu') : keys[pick % keys.length]] = '@nid'
          }, n, inArray)
          expectRefusedOrKept(text)
        }),
        { numRuns: 300 },
      )
    })

    it('accepte 64 niveaux et refuse le 65e, en le disant', () => {
      // The file, its project, the sectors and the sector are the first four levels.
      expect(parseProject(textAt(0, false, 60, true)).sectors[0]).toHaveProperty('extra')
      expect(() => parseProject(textAt(0, false, 61, true))).toThrow(TOO_DEEP)
      expect(() => parseProject(nest(100_000, true))).toThrow(TOO_DEEP)
    })

    it.each([[[[1], 45.5]], [[-73.6, { a: 1 }]]])('refuses the old activity point %j', (legacy) => {
      const text = textWith((saved) => (saved.sectors[0].network.activityPoints = [legacy]), 0, true)
      expect(() => parseProject(text)).toThrow('Secteur 1 : points d’activité illisibles.')
    })

    it.each([1, 2])('ouvre un projet de version %i avec sites par approche et par virage, débits du MTMD et matrice', (version) => {
      const hours = Array.from({ length: 24 }, () => 1)
      const full = rich() as unknown as Omit<Saved, 'groups'> & { groups?: Saved['groups'] }
      for (const unit of [...full.sectors, ...full.groups!]) {
        unit.od = od
        unit.sites = [{ ...site, hourly: { car: hours }, approaches: { N: hours }, turns: { NBLT: hours } }]
        unit.edits = [{ kind: 'add', segId: 9, from: 1, to: 2, via: [[0, 0]], roadClass: 'residential', lanes: 1, speedKmh: 50 }]
        unit.network.edgeSections = [{ id: 'mtmd:1', name: 'A-640', daily: 1000, year: 2025, lines: [[[0, 0], [1, 1]]] }]
      }
      if (version === 1) delete full.groups
      const read = parseProject(wrap(full, version))
      structuredClone(read)
      expect(read.sectors).toEqual(full.sectors)
      expect(read.groups).toHaveLength(version === 1 ? 0 : 1)
      expectStable(read)
    })
  })
})

describe('project file saved between the GTFS import and the context', () => {
  // On the street, far from it, or outside the sector.
  const stop = fc.tuple(fc.constantFrom(-73.6, -73.5985, -73.597), fc.constantFrom(45.5, 45.501, 46))
  const route = fc.record({
    shortName: fc.constantFrom('', '24', '25'),
    longName: fc.constantFrom('', 'Avenue'),
    passagesByHour: fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 24, maxLength: 24 }),
    minPerKm: fc.option(fc.integer({ min: 1, max: 9 })),
    stops: fc.array(stop, { maxLength: 3 }),
  })
  const routes = fc.array(route, { maxLength: 5 }).map((list) => list.map((r, i): GtfsRoute => ({ ...r, id: `R${i}` })))
  const far: GtfsRoute = { id: 'R24', shortName: '24', longName: '', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: [[-73.6, 45.501], [-73.5985, 45.501]] }

  it('gives the same lines and the same notice as without saving', async () => {
    await fc.assert(
      fc.property(routes, (list) => {
        const before = imported(list)
        expect(timetables(reopened(structuredClone(before)))).toEqual(timetables(before))
      }),
      { numRuns: 300 },
    )
  })

  const alongStreet: [number, number][] = [[-73.6, 45.5], [-73.597, 45.5]]
  const twins = ['12E', '12O'].map((id, i): GtfsRoute => ({ id, shortName: '12', longName: '', passagesByHour: new Array(24).fill(4 + 2 * i), minPerKm: null, stops: alongStreet }))
  const busesOf = (network: ReturnType<typeof imported>) =>
    simulate({ scenarioKey: 'jumelles', network, edits: [], params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false }).result.bus

  it('gives the same buses once reopened for two lines sharing a number', () => {
    const before = imported(twins)
    const after = reopened(structuredClone(before))
    expect(after.transitLines).toStrictEqual(before.transitLines)
    expect(busesOf(after)).toEqual(busesOf(before))
    expect(Math.max(...busesOf(after)[7])).toBe(5)
  })

  it('keeps the timetable of a project saved without the number, with its buses added as before', () => {
    const before = imported(twins)
    const old = { ...before, transitLines: before.transitLines.map((line) => ({ ...line, gtfs: { ...line.gtfs!, shortName: undefined } })) }
    const opened = reopened(old)
    expect(opened.transitLines.map((l) => l.gtfs?.routeId)).toEqual(['12E', '12O'])
    expect(Math.max(...busesOf(opened)[7])).toBe(10)
  })

  it('drops a line timetable whose number is not text', () => {
    const before = imported(twins)
    const broken = { ...before, transitLines: before.transitLines.map((line) => ({ ...line, gtfs: { ...line.gtfs!, shortName: 12 } })) }
    expect(reopened(broken).transitLines.map((l) => l.gtfs)).toEqual([undefined, undefined])
  })

  it('opens a file without the kept routes as before', () => {
    const { waiting: _omit, ...gtfs } = imported([far]).gtfs!
    const opened = reopened({ ...imported([far]), gtfs })
    expect(opened.gtfs).toStrictEqual(gtfs)
    expect(addContext(opened, line24).gtfs).toMatchObject({ matched: 0, created: 0, unmatched: ['24'] })
  })

  const kept = () => imported([far]).gtfs!.waiting![0]
  const changed = (fields: object) => ({ ...kept(), ...fields })
  const timetable = (fields: object) => changed({ gtfs: { ...kept().gtfs, ...fields } })
  it.each([
    ['not a list', () => 'abc'],
    ['not an object', () => ({ 0: kept() })],
    ['an entry of another type', () => [null]],
    ['a place that is no index', () => [changed({ unmatchedAt: -1 })]],
    ['a place past the unmatched list', () => [changed({ unmatchedAt: 1 })]],
    ['the same place twice', () => [kept(), kept()]],
    ['a count of lines that is no index', () => [changed({ createdBefore: 0.5 })]],
    ['a number that is not text', () => [changed({ ref: 24 })]],
    ['a name that is not text', () => [changed({ name: null })]],
    ['no timetable', () => [changed({ gtfs: undefined })]],
    ['a route id that is not text', () => [timetable({ routeId: 1 })]],
    ['a series of 23 hours', () => [timetable({ passagesByHour: new Array(23).fill(1) })]],
    ['a series with text', () => [timetable({ passagesByHour: new Array(24).fill('1') })]],
    ['a pace that is text', () => [timetable({ minPerKm: '3' })]],
    ['stops that are no list', () => [timetable({ stops: {} })]],
    ['a stop with one coordinate', () => [timetable({ stops: [[-73.6]] })]],
    ['a stop with text coordinates', () => [timetable({ stops: [['-73.6', '45.5']] })]],
  ])('drops the kept routes when they hold %s, and the context is still added', (_name, waiting) => {
    const before = imported([far])
    const opened = reopened({ ...before, gtfs: { ...before.gtfs, waiting: waiting() } })
    expect('waiting' in opened.gtfs!).toBe(false)
    expect(addContext(opened, line24).gtfs).toMatchObject({ matched: 0, unmatched: ['24'] })
  })

  const fields = ['source', 'importedAt', 'serviceDate', 'matched', 'created', 'unmatched'] as const
  const isCount = (v: unknown) => Number.isInteger(v) && (v as number) >= 0
  const expectGtfsImport = (gtfs: NonNullable<ReturnType<typeof imported>['gtfs']>) => {
    for (const text of [gtfs.source, gtfs.importedAt, gtfs.serviceDate, ...gtfs.unmatched]) expect(typeof text).toBe('string')
    expect(Array.isArray(gtfs.unmatched)).toBe(true)
    expect([gtfs.matched, gtfs.created].every(isCount)).toBe(true)
  }
  // What the panel reads, then the context.
  const expectUsable = (net: ReturnType<typeof imported>) => {
    if (net.gtfs !== undefined) {
      expectGtfsImport(net.gtfs)
      localDateOf(net.gtfs.importedAt)
    }
    addContext(net, line24)
  }

  it.each([[{}], ['x'], [[]], [{ unmatched: 'abc' }], [0], [null], [false]])('drops %j in place of the timetables, in a sector and in a group', (gtfs) => {
    const tiles = [{ x: 0, y: 0 }, { x: 1, y: 0 }]
    const sectors = tiles.map((tile) => ({ ...sector, id: tileKey(tile), tile, network: { ...imported([far]), gtfs } }))
    const members = sectors.map((s) => s.id)
    const group = { ...sector, id: groupId(members), tile: tiles[0], members, notices: [], network: { ...imported([far]), gtfs, cells: tiles.map(tileBbox) } }
    const opened = parseProject(serializeProject({ ...project, sectors, groups: [group], activeId: members[0] } as unknown as Project))
    expect([opened.sectors.length, opened.groups!.length]).toEqual([2, 1])
    for (const { network: net } of [...opened.sectors, ...opened.groups!]) {
      expect('gtfs' in net).toBe(false)
      expectUsable(net)
    }
  })

  it('leaves the timetables absent or whole, whatever the file holds in their place', async () => {
    const valid = imported([far]).gtfs!
    const field = fc.constantFrom(...fields)
    const gtfs = fc.oneof(
      fc.jsonValue({ maxDepth: 3 }),
      field.map((key) => without(valid, key)),
      fc.tuple(field, fc.jsonValue({ maxDepth: 2 })).map(([key, value]) => ({ ...valid, [key]: value })),
    )
    await fc.assert(
      fc.property(gtfs, (value) => expectUsable(reopened({ ...imported([far]), gtfs: value }))),
      { numRuns: 500, examples: [[{}], [{ ...valid, matched: -1 }], [{ ...valid, created: 0.5 }], [{ ...valid, unmatched: [24] }]] },
    )
  })

  const onStreet: GtfsRoute = { id: 'R1', shortName: '1', longName: '', passagesByHour: new Array(24).fill(2), minPerKm: 3, stops: [[-73.6, 45.5], [-73.597, 45.5]] }
  const withLine = () => imported([onStreet])
  const lineWith = (gtfs: unknown) => ({ ...withLine(), transitLines: [{ ...withLine().transitLines[0], gtfs }] })
  const isRate = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
  // What the panel, the assignment, the animation, the bus stops and the arrival of the context read.
  const expectLinesUsable = (net: ReturnType<typeof imported>) => {
    for (const { gtfs } of net.transitLines) {
      if (gtfs === undefined) continue
      expect(typeof gtfs.routeId).toBe('string')
      expect(gtfs.passagesByHour).toHaveLength(24)
      expect(gtfs.passagesByHour.every(isRate)).toBe(true)
      expect(gtfs.minPerKm === null || isRate(gtfs.minPerKm)).toBe(true)
      expect(gtfs.stops.every((p) => p.length === 2 && p.every(Number.isFinite))).toBe(true)
    }
    const sim = simulate({ scenarioKey: 'k', network: net, edits: [], params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false })
    sampleTrips(sim, DEFAULT_DEMAND, 8, 20)
    osmBusStops(net)
    addContext(net, line24)
  }
  const timetableFields = ['routeId', 'passagesByHour', 'minPerKm', 'stops'] as const
  const anyTimetable = () => {
    const valid = withLine().transitLines[0].gtfs!
    const field = fc.constantFrom(...timetableFields)
    // A valid series with one hour changed, negative included.
    const series = fc.tuple(fc.nat(23), fc.oneof(fc.integer({ min: -9, max: 9 }), fc.constant(null))).map(([hour, v]) => ({ ...valid, passagesByHour: valid.passagesByHour.map((x, h) => (h === hour ? v : x)) }))
    return fc.oneof(
      fc.jsonValue({ maxDepth: 3 }),
      field.map((key) => without(valid, key)),
      fc.tuple(field, fc.jsonValue({ maxDepth: 2 })).map(([key, value]) => ({ ...valid, [key]: value })),
      series,
      fc.integer({ min: -9, max: 9 }).map((minPerKm) => ({ ...valid, minPerKm })),
    )
  }

  it('leaves the timetable of a line absent or readable, whatever the file holds in its place', async () => {
    const valid = withLine().transitLines[0].gtfs!
    await fc.assert(
      fc.property(anyTimetable(), (value) => expectLinesUsable(reopened(lineWith(value)))),
      { numRuns: 500, examples: [[{}], ['x'], [0], [[]], [null], [{ ...valid, passagesByHour: new Array(24).fill(-5) }], [{ ...valid, minPerKm: -1 }]] },
    )
  })

  it('keeps 1 000 000 passages in an hour and drops the timetable just above, on a line and on a kept route', async () => {
    await fc.assert(
      fc.property(fc.nat(23), fc.double({ min: 1e6, minExcluded: true, noNaN: true, noDefaultInfinity: true }), (hour, above) => {
        const at = (series: number[], value: number) => series.map((x, h) => (h === hour ? value : x))
        const line = withLine().transitLines[0].gtfs!
        const lineAt = (value: number) => reopened(lineWith({ ...line, passagesByHour: at(line.passagesByHour, value) })).transitLines[0].gtfs
        expect(lineAt(1e6)?.passagesByHour[hour]).toBe(1e6)
        expect(lineAt(above)).toBeUndefined()
        const before = imported([far])
        const waitingAt = (value: number) => reopened({ ...before, gtfs: { ...before.gtfs, waiting: [timetable({ passagesByHour: at(kept().gtfs.passagesByHour, value) })] } }).gtfs!
        expect(waitingAt(1e6).waiting![0].gtfs.passagesByHour[hour]).toBe(1e6)
        expect('waiting' in waitingAt(above)).toBe(false)
      }),
      { examples: [[8, 1e6 + 1], [8, 1e6 + 1e-9]] },
    )
  })

  it.each([
    ['present', (net: ReturnType<typeof imported>) => net],
    ['absent', (net: ReturnType<typeof imported>) => ({ ...net, gtfs: undefined })],
    ['dropped', (net: ReturnType<typeof imported>) => ({ ...net, gtfs: 'x' })],
  ])('drops the unreadable timetable of a line, in a sector and in a group, with the import %s', (_name, withImport) => {
    const tiles = [{ x: 0, y: 0 }, { x: 1, y: 0 }]
    const line = withLine().transitLines[0]
    const net = withImport({ ...withLine(), transitLines: [{ ...line, gtfs: {} as never }, { ...line, id: line.id - 1 }] })
    const sectors = tiles.map((tile) => ({ ...sector, id: tileKey(tile), tile, network: structuredClone(net) }))
    const members = sectors.map((s) => s.id)
    const group = { ...sector, id: groupId(members), tile: tiles[0], members, notices: [], network: { ...structuredClone(net), cells: tiles.map(tileBbox) } }
    const opened = parseProject(serializeProject({ ...project, sectors, groups: [group], activeId: members[0] } as unknown as Project))
    expect([opened.sectors.length, opened.groups!.length]).toEqual([2, 1])
    const { gtfs: _dropped, ...bare } = line
    for (const { network: read } of [...opened.sectors, ...opened.groups!]) expect(read.transitLines).toStrictEqual([bare, { ...line, id: line.id - 1 }])
  })

  it('keeps the timetable of any line the import sets, opened once or twice', async () => {
    const passages = fc.oneof(fc.constant(1e6), fc.double({ min: 0, max: 1e6, noNaN: true }))
    const pace = fc.double({ min: 0, noNaN: true, noDefaultInfinity: true })
    const timed = fc.record({ id: fc.string(), passagesByHour: fc.array(passages, { minLength: 24, maxLength: 24 }), minPerKm: fc.option(pace) })
    const list = fc.array(fc.tuple(route, timed).map(([r, t]): GtfsRoute => ({ ...r, ...t })), { maxLength: 5 })
    await fc.assert(
      fc.property(list, fc.boolean(), (feed, contextLoaded) => {
        const before = applyGtfs({ ...testStreet, contextLoaded }, { serviceDate: '2026-01-06', routes: feed }, 'essai')
        const once = reopened(before)
        expect(once.transitLines).toStrictEqual(before.transitLines)
        expect(once.gtfs).toStrictEqual(before.gtfs)
        expect(reopened(once).transitLines).toStrictEqual(before.transitLines)
      }),
      { numRuns: 300 },
    )
  })

  const anyImport = fc.record({ list: routes, source: fc.string(), serviceDate: fc.string(), importedAt: fc.date({ noInvalidDate: true }), contextLoaded: fc.boolean() }).map(
    ({ list, source, serviceDate, importedAt, contextLoaded }) => applyGtfs({ ...testStreet, contextLoaded }, { serviceDate, routes: list }, source, importedAt),
  )
  const expectPlaces = ({ unmatched, waiting = [] }: NonNullable<ReturnType<typeof imported>['gtfs']>) => {
    const places = waiting.map((w) => w.unmatchedAt)
    expect(new Set(places).size).toBe(places.length)
    expect(places.every((i) => i < unmatched.length)).toBe(true)
  }

  it('keeps the timetables of any import as they are, opened once or twice', async () => {
    await fc.assert(
      fc.property(anyImport, (before) => {
        expectPlaces(before.gtfs!)
        const once = reopened(before)
        expect(once.gtfs).toStrictEqual(before.gtfs)
        expect(reopened(once).gtfs).toStrictEqual(before.gtfs)
      }),
      { numRuns: 300 },
    )
  })

  it('keeps one place per kept route, inside the unmatched list, whatever places the file holds', async () => {
    const entry = fc.record({ unmatchedAt: fc.nat(3), createdBefore: fc.nat(3), ref: fc.constant('24'), name: fc.string(), gtfs: fc.constant(kept().gtfs) })
    await fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 3 }), fc.array(entry, { maxLength: 4 }), (unmatched, waiting) => {
        const before = imported([far])
        expectPlaces(reopened({ ...before, gtfs: { ...before.gtfs, unmatched, waiting } }).gtfs!)
      }),
    )
  })

  it('keeps the source, the described day and the import date when the context arrives', async () => {
    const origin = ({ source, serviceDate, importedAt }: NonNullable<ReturnType<typeof imported>['gtfs']>) => ({ source, serviceDate, importedAt })
    await fc.assert(
      fc.property(anyImport, (before) => {
        expect(origin(addContext(before, line24).gtfs!)).toStrictEqual(origin(before.gtfs!))
      }),
    )
  })

  it('adds the context without error whatever the file holds in place of the kept routes', async () => {
    const entry = fc.record({ unmatchedAt: fc.nat(3), createdBefore: fc.nat(3), ref: fc.constant('24'), name: fc.string(), gtfs: fc.constant(kept().gtfs) })
    await fc.assert(
      fc.property(fc.oneof(fc.jsonValue({ maxDepth: 3 }), fc.array(entry)), (waiting) => {
        const before = imported([far])
        const after = addContext(reopened({ ...before, gtfs: { ...before.gtfs, waiting } }), line24)
        expect(after.gtfs!.matched + after.gtfs!.created + after.gtfs!.unmatched.length).toBe(1)
      }),
    )
  })
})

describe('volumes et temps des autobus d’un projet ouvert', () => {
  // A street of 10 pieces, so that a line passes within walking distance of both buildings.
  const way = (id: number, nodes: number[], at: [number, number][], tags: Record<string, string>) => ({ type: 'way' as const, id, nodes, geometry: at.map(([lon, lat]) => ({ lon, lat })), tags })
  const building = (id: number, lon: number, kind: string) =>
    way(id, [id * 10, id * 10 + 1, id * 10 + 2, id * 10], [[lon, 45.5002], [lon + 0.0002, 45.5002], [lon + 0.0002, 45.5004], [lon, 45.5002]], { building: kind })
  const town = buildNetwork(
    {
      elements: [
        ...Array.from({ length: 10 }, (_, i) => way(100 + i, [i + 1, i + 2], [[-73.6 + i * 0.002, 45.5], [-73.598 + i * 0.002, 45.5]], { highway: 'residential' })),
        building(2, -73.5995, 'apartments'),
        building(3, -73.5805, 'office'),
      ],
    },
    [-73.601, 45.499, -73.579, 45.502],
  )
  const stops = Array.from({ length: 10 }, (_, i): [number, number] => [-73.599 + i * 0.002, 45.5])
  const line = (id: string, passagesByHour: number[], minPerKm: number | null = 3): GtfsRoute => ({ id, shortName: id, longName: '', passagesByHour, minPerKm, stops })
  const opened = (routes: GtfsRoute[], params = DEFAULT_DEMAND) => {
    const net = applyGtfs(town, { serviceDate: '2026-01-06', routes }, 'essai')
    return parseProject(serializeProject({ ...project, sectors: [{ ...sector, network: net }], params } as unknown as Project))
  }
  const run = ({ sectors, params }: Project) => simulate({ scenarioKey: 'k', network: sectors[0].network, edits: [], params, sites: [], factors: null, calibrate: false }).result
  const finite = (series: ArrayLike<number>[]) => series.every((hour) => Array.from(hour).every(Number.isFinite))
  const rate = fc.oneof(fc.constantFrom(0, 1e6, 1e12, 1e308, Number.MAX_VALUE), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }))
  const day = (value: fc.Arbitrary<number>) => fc.array(value, { minLength: 24, maxLength: 24 })
  const expectFiniteBuses = (result: ReturnType<typeof run>) => {
    expect(result.hours).toHaveLength(24)
    expect(finite(result.bus)).toBe(true)
    expect(result.hours.every((h) => Number.isFinite(h.modes.transit.vehKm))).toBe(true)
  }

  it('propriété : tout horaire gardé à l’ouverture donne des volumes d’autobus finis', async () => {
    await fc.assert(
      fc.property(fc.oneof(day(rate), rate.map((v) => new Array<number>(24).fill(v))), (passages) => expectFiniteBuses(run(opened([line('1', passages)])))),
      { numRuns: 50, examples: [[new Array(24).fill(1e308)], [new Array(24).fill(1e6)]] },
    )
  })

  it('propriété : tout busesPerHour accepté donne des volumes d’autobus finis', async () => {
    await fc.assert(
      fc.property(rate, (value) => {
        const net = applyGtfs(town, { serviceDate: '2026-01-06', routes: [line('1', new Array(24).fill(1))] }, 'essai')
        const { gtfs: _bare, ...untimed } = net.transitLines[0]
        const params = { ...DEFAULT_DEMAND, busesPerHour: new Array<number>(24).fill(value) }
        let read: Project
        try {
          read = parseProject(serializeProject({ ...project, sectors: [{ ...sector, network: { ...net, transitLines: [untimed] } }], params } as unknown as Project))
        } catch (e) {
          expect(value).toBeGreaterThan(1e6)
          expect((e as Error).message).toContain('(busesPerHour.0 : de 0 à 1000000)')
          return
        }
        expectFiniteBuses(run(read))
      }),
      { numRuns: 50, examples: [[1e308], [1e6]] },
    )
  })

  it('propriété : plusieurs lignes au maximum sur la même rue gardent volumes et temps finis', async () => {
    const atMost = fc.oneof({ weight: 3, arbitrary: fc.constant(1e6) }, { weight: 1, arbitrary: fc.double({ min: 0, max: 1e6, noNaN: true }) })
    await fc.assert(
      fc.property(fc.array(day(atMost), { minLength: 2, maxLength: 8 }), (series) => {
        const result = run(opened(series.map((passages, i) => line(`R${i}`, passages))))
        expect(finite(result.bus)).toBe(true)
        expect(finite(result.car)).toBe(true)
        // NaN marks a slot without a link, the same ones at every hour.
        const linked = Array.from(result.carTime[0], (t) => !Number.isNaN(t))
        expect(linked).toContain(true)
        expect(finite(result.carTime.map((hour) => Array.from(hour).filter((_, slot) => linked[slot])))).toBe(true)
      }),
      { numRuns: 30, examples: [[Array.from({ length: 50 }, () => new Array(24).fill(1e6))]] },
    )
  })

  it('propriété : un minPerKm ou une fréquence extrême ne donne ni temps ni volume non fini', async () => {
    const huge = fc.oneof(fc.constantFrom(8e307, 1e308, Number.MAX_VALUE), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }))
    // A tiny frequency makes the wait as long as a huge pace makes the ride.
    const frequency = fc.oneof(fc.constantFrom(4, 2e-307, 5e-324), fc.double({ min: 0, max: 1e6, noNaN: true }))
    const weight = fc.constantFrom(0, 5e-324, DEFAULT_DEMAND.timeWeightPerMin)
    await fc.assert(
      fc.property(fc.option(huge), frequency, weight, (minPerKm, perHour, timeWeightPerMin) => {
        // Many trips, so that their minutes add up.
        const params = { ...DEFAULT_DEMAND, timeWeightPerMin, tripsPer100m2Home: 1e4 }
        const result = run(opened([line('1', new Array(24).fill(perHour), minPerKm)], params))
        const { car, bike, transit } = result.hours[8].modes
        expect(car.trips + bike.trips + transit.trips).toBeGreaterThan(100)
        for (const hour of result.hours) expect(Object.values(hour.modes).flatMap((mode) => Object.values(mode)).every(Number.isFinite)).toBe(true)
        for (const series of [result.car, result.bike, result.bus, result.truck]) expect(finite(series)).toBe(true)
      }),
      { numRuns: 50, examples: [[8e307, 4, 0], [3, 2e-307, 0], [1e308, 4, DEFAULT_DEMAND.timeWeightPerMin]] },
    )
  })

  it('prend l’autobus dans ce secteur d’essai', () => {
    expect(run(opened([line('1', new Array(24).fill(4))])).hours[8].modes.transit.trips).toBeGreaterThan(0)
  })
})

describe('table des types d’usage du sol', () => {
  type Table = Record<string, BuildingKind>
  const kinds = Object.keys(BUILDING_KIND_LABELS) as BuildingKind[]
  const kind = fc.constantFrom(...kinds)
  const name = fc.oneof(fc.constantFrom(...Object.keys(DEFAULT_DEMAND.landuseKinds), 'nouveau', '__proto__', 'constructor', 'toString', 'toJSON', '0', '12', '', ' '), fc.string())
  const table = fc.array(fc.tuple(name, kind), { maxLength: 8 }).map((rows): Table => Object.fromEntries(rows))
  const withTable = (landuseKinds: unknown) => ({ ...project, params: { ...DEFAULT_DEMAND, landuseKinds } }) as unknown as Project
  const reopen = (landuseKinds: unknown) => parseProject(serializeProject(withTable(landuseKinds))).params.landuseKinds

  it('rouvre à l’identique toute table obtenue par les actions de l’interface', async () => {
    // A row is picked by its position, so that removals and renames hit existing rows.
    const op = fc.record({ type: fc.constantFrom('add', 'remove', 'rename', 'kind'), row: fc.nat(), to: name, kind })
    await fc.assert(
      fc.property(fc.array(op, { maxLength: 20 }), (ops) => {
        let edited: Table = DEFAULT_DEMAND.landuseKinds
        for (const o of ops) {
          const names = Object.keys(edited)
          const from = names[o.row % names.length]
          if (o.type === 'add') edited = addLanduse(edited)
          else if (from === undefined) continue
          else if (o.type === 'remove') edited = removeLanduse(edited, from)
          else if (o.type === 'rename') edited = renameLanduse(edited, from, o.to)
          else edited = setLanduseKind(edited, from, o.kind)
        }
        expect(Object.entries(reopen(edited))).toEqual(Object.entries(edited))
      }),
      { examples: [[[0, 1, 2, 3].map(() => ({ type: 'remove', row: 0, to: '', kind: 'other' as const }))], [[{ type: 'rename', row: 2, to: 'mall', kind: 'other' }]]] },
    )
  })

  it('rouvre à l’identique toute table à noms quelconques et à types connus', async () => {
    await fc.assert(
      fc.property(table, (saved) => {
        expect(Object.entries(reopen(saved))).toEqual(Object.entries(saved))
      }),
      { examples: [[{}], [Object.fromEntries([['__proto__', 'commercial'], ['constructor', 'other'], ['7', 'industrial']])]] },
    )
  })

  it('ne fait pas revenir une ligne retirée, et donne la table par défaut à un fichier sans table', async () => {
    await fc.assert(
      fc.property(fc.subarray(Object.entries(DEFAULT_DEMAND.landuseKinds)), (rows) => {
        expect(Object.entries(reopen(Object.fromEntries(rows)))).toEqual(rows)
      }),
    )
    expect(reopen(undefined)).toEqual(DEFAULT_DEMAND.landuseKinds)
  })

  const unknownKind = fc.oneof(fc.constantFrom<unknown>('zzz', 'toString', '__proto__', 3, null), fc.jsonValue()).filter((v) => !(kinds as unknown[]).includes(v))

  it('refuse un type inconnu, sur une ligne par défaut ou ajoutée, avec le chemin de la ligne', async () => {
    await fc.assert(
      fc.property(table, name, unknownKind, (saved, row, bad) => {
        const broken = Object.fromEntries([...Object.entries(saved).filter(([k]) => k !== row), [row, bad]])
        expect(() => reopen(broken)).toThrow(`Paramètres du projet illisibles (landuseKinds.${row}).`)
      }),
      { examples: ['retail', 'farm'].flatMap((row) => ['zzz', 'toString', 3, null].map((bad): [Table, string, unknown] => [DEFAULT_DEMAND.landuseKinds, row, bad])) },
    )
  })

  it('refuse une table qui n’est pas un objet', () => {
    for (const bad of [[], ['other'], null, 'other', 3, true]) expect(() => reopen(bad)).toThrow('Paramètres du projet illisibles (landuseKinds).')
  })

  it('répare la sauvegarde sans toucher aux lignes ni aux types connus, une seule fois suffit', async () => {
    const rows = fc.uniqueArray(fc.tuple(name, fc.oneof(kind, unknownKind)), { maxLength: 8, selector: ([k]) => k })
    const defaults = structuredClone(DEFAULT_DEMAND)
    await fc.assert(
      fc.property(rows, (entries) => {
        const params = { ...DEFAULT_DEMAND, landuseKinds: Object.fromEntries(entries) as Table }
        const before = structuredClone(Object.entries(params.landuseKinds))
        const repaired = repairSavedLanduse(params)
        const fallback = (k: string) => (Object.hasOwn(defaults.landuseKinds, k) ? defaults.landuseKinds[k] : 'other')
        expect(Object.entries(repaired.landuseKinds)).toEqual(before.map(([k, v]) => [k, (kinds as unknown[]).includes(v) ? v : fallback(k)]))
        expect(Object.entries(params.landuseKinds)).toEqual(before)
        expect(DEFAULT_DEMAND).toEqual(defaults)
        expect(Object.entries(repairSavedLanduse(repaired).landuseKinds)).toEqual(Object.entries(repaired.landuseKinds))
      }),
    )
  })

  it('reprend des défauts toute clé retirée d’une autre table d’hypothèses', async () => {
    const isTable = (v: unknown): v is object => typeof v === 'object' && v !== null && !Array.isArray(v)
    const keyPaths = (value: object, at: string[]): string[][] =>
      Object.entries(value).flatMap(([k, v]) => [...(at.length ? [[...at, k]] : []), ...(isTable(v) ? keyPaths(v, [...at, k]) : [])])
    const paths = keyPaths({ ...DEFAULT_DEMAND, landuseKinds: undefined }, [])
    await fc.assert(
      fc.property(fc.constantFrom(...paths), (path) => {
        const params = structuredClone(DEFAULT_DEMAND)
        const holder = path.slice(0, -1).reduce<Record<string, unknown>>((o, k) => o[k] as Record<string, unknown>, params as unknown as Record<string, unknown>)
        delete holder[path[path.length - 1]]
        expect(parseProject(serializeProject({ ...project, params })).params).toEqual(DEFAULT_DEMAND)
      }),
      { numRuns: paths.length * 5 },
    )
  })
})

describe('project file with an edit that is not an object', () => {
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const withEdits = (inSector: unknown[], inGroup: unknown[]) =>
    ({
      ...project,
      sectors: [{ ...sectorAt(tiles[0]), edits: inSector }, sectorAt(tiles[1])],
      groups: [groupOf(tiles, { edits: inGroup as Edit[] })],
      activeId: tileKey(tiles[0]),
    }) as unknown as Project

  const id = fc.nat(1000)
  const coord = fc.double({ min: -180, max: 180, noNaN: true }).map((v) => v + 0) // JSON writes -0 as 0.
  const speed = fc.integer({ min: MIN_MAXSPEED_KMH, max: MAX_MAXSPEED_KMH })
  const via = fc.array(fc.tuple(coord, coord), { maxLength: 3 })
  const bool = fc.boolean()
  const ids = fc.array(id, { maxLength: 4 })
  const laneCount = fc.integer({ min: 1, max: 5 })
  const share = (min: number, max: number) => fc.double({ min, max, noNaN: true })
  const kind = <K extends Edit['kind']>(k: K) => fc.constant(k)
  const valid = fc.oneof(
    fc.record({ kind: kind('close'), segId: id }),
    fc.record({ kind: kind('delete'), segId: id }),
    fc.record({ kind: kind('direction'), segId: id, direction: fc.constantFrom('both' as const, 'forward' as const, 'backward' as const) }),
    fc.record({ kind: kind('lanes'), segId: id, lanes: laneCount }),
    fc.record({ kind: kind('turnLanes'), segId: id, forward: bool, left: id, through: id, right: id }),
    fc.record({ kind: kind('speed'), segId: id, speedKmh: speed }),
    fc.record({ kind: kind('bike'), segId: id, bike: fc.constantFrom(...(Object.keys(BIKE_INFRA) as (keyof typeof BIKE_INFRA)[])) }),
    fc.record({ kind: kind('rename'), segId: id, name: fc.string() }),
    fc.record({ kind: kind('reshape'), segId: id, via }),
    fc.record({ kind: kind('node'), ref: id, lon: coord, lat: coord, onSeg: fc.option(id) }),
    fc.record({ kind: kind('add'), segId: id, from: id, to: id, via, roadClass: fc.constantFrom(...(Object.keys(ROAD_CLASSES) as RoadClass[])), lanes: laneCount, speedKmh: speed }, { requiredKeys: ['kind', 'segId', 'from', 'to', 'roadClass', 'lanes', 'speedKmh'] }),
    fc.record({ kind: kind('moveNode'), node: id, lon: coord, lat: coord }),
    fc.record({ kind: kind('deleteNode'), node: id }),
    fc.record({ kind: kind('removeBuilding'), buildingId: id }),
    fc.record({ kind: kind('signal'), node: id, cycleS: fc.integer({ min: 40, max: 150 }), mainGreenShare: share(0.2, 0.8), leftPhaseShare: share(0, 0.3) }, { requiredKeys: ['kind', 'node', 'cycleS', 'mainGreenShare'] }),
    fc.record({ kind: kind('rightOnRed'), node: id, allowed: bool }),
    fc.record({ kind: kind('removeSignal'), node: id }),
    fc.record({ kind: kind('stops'), node: id, segIds: ids, yield: bool, yieldSegIds: ids }, { requiredKeys: ['kind', 'node', 'segIds'] }),
    fc.record({ kind: kind('turn'), node: id, fromSeg: id, toSeg: id, allowed: bool }),
  )
  const junk = fc.oneof(fc.constant(null), fc.integer(), fc.string(), fc.boolean(), fc.array(fc.jsonValue(), { maxLength: 3 }))
  const mixed = fc.array(fc.oneof(valid, junk), { maxLength: 8 })
  const isEntry = (e: unknown) => typeof e === 'object' && e !== null && !Array.isArray(e)
  const EXAMPLES: unknown[] = [null, 5, 'x', true, []]

  it('refuse le fichier et nomme le secteur ou le groupe', () => {
    for (const bad of EXAMPLES) {
      expect(() => parseProject(serializeProject(withEdits([bad], [])))).toThrow('Secteur 1 : modification illisible.')
      expect(() => parseProject(serializeProject(withEdits([], [bad])))).toThrow('Groupe 1 : modification illisible.')
    }
  })

  it('propriété : un fichier accepté n’a que des objets dans chaque liste edits, les autres sont refusés', async () => {
    await fc.assert(
      fc.property(mixed, mixed, (inSector, inGroup) => {
        const read = () => parseProject(serializeProject(withEdits(inSector, inGroup)))
        const faulty = !inSector.every(isEntry) ? 'Secteur 1' : !inGroup.every(isEntry) ? 'Groupe 1' : null
        if (faulty) {
          expect(read).toThrow(`${faulty} : modification illisible.`)
        } else {
          const { sectors, groups } = read()
          for (const { edits } of [...sectors, ...groups]) expect(edits.every(isEntry)).toBe(true)
        }
      }),
      { examples: EXAMPLES.flatMap((bad): [unknown[], unknown[]][] => [[[bad], []], [[], [bad]]]) as never },
    )
  })

  it('propriété : la reprise de la sauvegarde retire ces entrées, garde les autres dans l’ordre, et une fois suffit', async () => {
    await fc.assert(
      fc.property(mixed, mixed, (inSector, inGroup) => {
        const saved = structuredClone(withEdits(inSector, inGroup))
        for (const unit of [saved.sectors[0], saved.groups[0]]) {
          const kept = structuredClone(unit.edits.filter(isEntry))
          repairSavedSpeeds(unit)
          expect(unit.edits).toEqual(kept)
          repairSavedSpeeds(unit)
          expect(unit.edits).toEqual(kept)
        }
      }),
      { examples: [[EXAMPLES, EXAMPLES]] as never },
    )
  })

  it('propriété : la reprise donne le même résultat appliquée deux fois, quelles que soient les modifications', async () => {
    const damaged = fc.tuple(valid, fc.nat(), fc.jsonValue()).map(([edit, at, v]) => ({ ...edit, [Object.keys(edit)[at % Object.keys(edit).length]]: v }))
    const odd = fc.oneof(valid, junk, damaged, fc.record({ kind: fc.constantFrom('speed', 'add', 'bike'), speedKmh: fc.jsonValue(), roadClass: fc.jsonValue(), bike: fc.jsonValue() }, { requiredKeys: ['kind'] }))
    await fc.assert(
      fc.property(fc.array(odd, { maxLength: 8 }), (edits) => {
        const unit = structuredClone(withEdits(edits, []).sectors[0])
        repairSavedSpeeds(unit)
        expect(unit.edits.every(isEntry)).toBe(true)
        const once = structuredClone(unit)
        repairSavedSpeeds(unit)
        expect(unit).toEqual(once)
      }),
    )
  })

  it('propriété : des modifications valides traversent l’écriture, la lecture et la reprise sans changement', async () => {
    const list = fc.array(valid, { maxLength: 8 })
    await fc.assert(
      fc.property(list, list, (inSector, inGroup) => {
        const { sectors, groups } = parseProject(serializeProject(withEdits(inSector, inGroup)))
        for (const unit of [sectors[0], groups[0]]) repairSavedSpeeds(unit)
        expect(sectors[0].edits).toEqual(inSector)
        expect(groups[0].edits).toEqual(inGroup)
      }),
      { numRuns: 300 },
    )
  })
})

describe('stationnements hors rue d’un fichier projet', () => {
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const withLots = (inSector: unknown, inGroup: unknown = inSector) => {
    const group = groupOf(tiles)
    return {
      ...project,
      sectors: [{ ...sectorAt(tiles[0]), network: { ...network, parkingLots: inSector } }, sectorAt(tiles[1])],
      groups: [{ ...group, network: { ...group.network, parkingLots: inGroup } }],
      activeId: tileKey(tiles[0]),
    } as unknown as Project
  }
  const open = (inSector: unknown, inGroup?: unknown) => {
    const { sectors, groups } = parseProject(serializeProject(withLots(inSector, inGroup)))
    return [sectors[0].network.parkingLots, groups[0].network.parkingLots]
  }
  const isCapacity = (v: unknown) => Number.isInteger(v) && (v as number) >= 0

  const base = { id: 1, center: [-73.6, 45.5], kind: 'surface', access: '' }
  const OSM_TYPES = ['node', 'way']
  const flags = fc.record({ capacityEstimated: fc.boolean(), edited: fc.boolean(), osmType: fc.constantFrom(...OSM_TYPES) }, { requiredKeys: ['capacityEstimated'] })
  const KINDS = ['surface', 'multi-storey', 'underground', 'other']
  // `+ 0` turns -0 into 0, which is what JSON writes.
  const coordinate = fc.double({ noNaN: true, noDefaultInfinity: true }).map((v) => v + 0)
  // Few small ids, so that several car parks often share one.
  const goodId = fc.oneof(fc.nat(3), fc.maxSafeInteger().map((v) => v + 0))
  const goodCenter = fc.tuple(coordinate, coordinate)
  const head = fc.record({ id: goodId, center: goodCenter, kind: fc.constantFrom(...KINDS), access: fc.string() })
  const lotWith = (capacity: fc.Arbitrary<object>) => fc.tuple(head, flags, capacity).map(([h, f, c]) => ({ ...h, ...f, ...c }))
  const anyCapacity = fc.oneof(
    fc.constant({}),
    fc.oneof(fc.jsonValue(), fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true })).map((capacity) => ({ capacity })),
  )
  const anyLots = fc.array(lotWith(anyCapacity), { maxLength: 6 })
  const goodCapacity = fc.oneof(fc.nat(), fc.constantFrom(0, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE))
  const goodLots = fc.array(lotWith(goodCapacity.map((capacity) => ({ capacity }))), { maxLength: 6 })

  it('propriété : le fichier s’ouvre et chaque capacité est un entier fini, positif ou nul', async () => {
    const examples = [{ capacity: '12' }, { capacity: -5 }, { capacity: 2.5 }, { capacity: null }, {}].map((c): [object[], object[]] => [[{ ...base, ...c }], [{ ...base, ...c }]])
    await fc.assert(
      fc.property(anyLots, anyLots, (inSector, inGroup) => {
        for (const lots of open(inSector, inGroup)) for (const lot of lots!) expect(isCapacity(lot.capacity)).toBe(true)
      }),
      { examples: examples as never, numRuns: 300 },
    )
  })

  it('une capacité inutilisable vaut 0 estimé, une décimale est arrondie et garde ses marques', () => {
    const marked = { ...base, capacityEstimated: false, edited: true }
    for (const bad of [{ capacity: '12' }, { capacity: -5 }, { capacity: -0.2 }, { capacity: null }, {}, { capacity: true }, { capacity: {} }]) {
      for (const lots of open([{ ...marked, ...bad }])) expect(lots).toStrictEqual([{ ...base, capacity: 0, capacityEstimated: true }])
    }
    for (const lots of open([{ ...marked, capacity: 2.5 }])) expect(lots).toStrictEqual([{ ...marked, capacity: 3 }])
  })

  it('refuse une liste mal formée et nomme le secteur ou le groupe', () => {
    for (const bad of ['abc', {}, 5, true, [null], [5], ['x'], [[]]]) {
      expect(() => open(bad, [])).toThrow('Secteur 1 : réseau illisible (parkingLots).')
      expect(() => open([], bad)).toThrow('Groupe 1 : réseau illisible (parkingLots).')
    }
  })

  it('ouvre un réseau sans stationnements ou avec null', () => {
    expect(open(undefined)).toEqual([undefined, undefined])
    expect(open(null)).toEqual([null, null])
  })

  it('la sauvegarde du navigateur perd un champ ou un élément illisible et répare NaN et Infinity', () => {
    for (const bad of ['abc', {}, 5, true]) {
      const saved = { parkingLots: bad }
      repairParkingLots(saved)
      expect(saved).toStrictEqual({})
    }
    for (const parkingLots of [undefined, null]) {
      const saved = { parkingLots }
      repairParkingLots(saved)
      expect(saved).toStrictEqual({ parkingLots })
    }
    const saved = { parkingLots: [null, { ...base, capacity: NaN, capacityEstimated: false, edited: true }, 5, { ...base, capacity: Infinity }, []] }
    repairParkingLots(saved)
    const zero = { ...base, capacity: 0, capacityEstimated: true }
    expect(saved.parkingLots).toStrictEqual([zero, zero])
  })

  it('propriété : des stationnements conformes traversent l’écriture et la lecture sans changement, id en double compris', async () => {
    await fc.assert(
      fc.property(goodLots, goodLots, (inSector, inGroup) => {
        expect(open(inSector, inGroup)).toStrictEqual([inSector, inGroup])
      }),
    )
  })

  const savedCapacity = fc.oneof(anyCapacity, fc.constantFrom(NaN, Infinity, -Infinity).map((capacity) => ({ capacity })))

  it('propriété : la réparation garde le nombre, l’ordre, les id et les center, et une fois suffit', async () => {
    await fc.assert(
      fc.property(fc.array(lotWith(savedCapacity), { maxLength: 6 }), (lots) => {
        const saved = { parkingLots: structuredClone(lots) as { id: number; center: number[]; capacity?: unknown }[] }
        repairParkingLots(saved)
        expect(saved.parkingLots.map((l) => [l.id, l.center])).toEqual(lots.map((l) => [l.id, l.center]))
        expect(saved.parkingLots.every((l) => isCapacity(l.capacity))).toBe(true)
        const once = structuredClone(saved)
        repairParkingLots(saved)
        expect(saved).toStrictEqual(once)
      }),
    )
  })

  it('propriété : une capacité finie de 0 ou plus est arrondie, toute autre vaut 0 estimé sans edited', async () => {
    const capacity = fc.oneof(savedCapacity, fc.double({ min: 0, noNaN: true }).map((v) => ({ capacity: v as unknown })))
    await fc.assert(
      fc.property(lotWith(capacity), (lot) => {
        const saved = { parkingLots: [structuredClone(lot)] }
        repairParkingLots(saved)
        const v: unknown = (lot as { capacity?: unknown }).capacity
        const { edited: _, ...unedited } = lot as typeof lot & { edited?: boolean }
        const kept = typeof v === 'number' && Number.isFinite(v) && v >= 0
        expect(saved.parkingLots).toStrictEqual([kept ? { ...lot, capacity: Math.round(v) } : { ...unedited, capacity: 0, capacityEstimated: true }])
      }),
      { numRuns: 500 },
    )
  })

  /** Whether a car park holds what the `ParkingLot` type says. */
  const conforms = (lot: Record<string, unknown>) =>
    Number.isSafeInteger(lot.id) &&
    Array.isArray(lot.center) &&
    lot.center.length === 2 &&
    lot.center.every((v) => Number.isFinite(v)) &&
    KINDS.includes(lot.kind as string) &&
    typeof lot.access === 'string' &&
    isCapacity(lot.capacity) &&
    typeof lot.capacityEstimated === 'boolean' &&
    (!('osmType' in lot) || OSM_TYPES.includes(lot.osmType as string)) &&
    (!('edited' in lot) || typeof lot.edited === 'boolean')
  const located = (lot: Record<string, unknown>) => Number.isSafeInteger(lot.id) && Array.isArray(lot.center) && lot.center.length === 2 && lot.center.every((v) => Number.isFinite(v))
  /** A field that is usually good, sometimes any value, sometimes absent. */
  const field = (key: string, good: fc.Arbitrary<unknown>, bad: fc.Arbitrary<unknown>) =>
    fc.oneof(
      { weight: 6, arbitrary: good.map((v): Record<string, unknown> => ({ [key]: v })) },
      { weight: 2, arbitrary: bad.map((v): Record<string, unknown> => ({ [key]: v })) },
      { weight: 1, arbitrary: fc.constant<Record<string, unknown>>({}) },
    )
  const lotFrom = (bad: fc.Arbitrary<unknown>) =>
    fc
      .tuple(
        field('id', goodId, fc.oneof(bad, fc.constantFrom(1.5, 2 ** 53))),
        field('center', goodCenter, fc.oneof(bad, fc.array(fc.oneof(coordinate, bad), { maxLength: 3 }))),
        field('kind', fc.constantFrom(...KINDS), fc.oneof(bad, fc.constantFrom('toString', '__proto__', 'constructor'))),
        field('access', fc.string(), bad),
        field('capacity', goodCapacity, bad),
        field('capacityEstimated', fc.boolean(), bad),
        field('edited', fc.boolean(), bad),
        field('osmType', fc.constantFrom(...OSM_TYPES), fc.oneof(bad, fc.constantFrom('relation', 'toString'))),
      )
      .map((fields): Record<string, unknown> => Object.assign({}, ...fields))
  const jsonLots = fc.array(lotFrom(fc.oneof(fc.jsonValue(), fc.constant({ toString: 1 }))), { maxLength: 4 })
  const good = { ...base, capacity: 12, capacityEstimated: false, edited: true }
  const without = (...keys: string[]) => Object.fromEntries(Object.entries(good).filter(([key]) => !keys.includes(key)))

  it('propriété : le fichier est refusé pour un id ou un center illisible, sinon chaque stationnement est un ParkingLot', async () => {
    const examples = [without('center'), { ...good, kind: { toString: 1 } }, { ...good, access: { toString: 1 } }].map((lot): [object[], object[]] => [[lot], [lot]])
    await fc.assert(
      fc.property(jsonLots, jsonLots, (inSector, inGroup) => {
        const refused = !inSector.every(located) ? 'Secteur 1' : !inGroup.every(located) ? 'Groupe 1' : null
        if (refused) expect(() => open(inSector, inGroup)).toThrow(`${refused} : réseau illisible (parkingLots).`)
        else for (const lots of open(inSector, inGroup)) for (const lot of lots!) expect(conforms(lot as never), JSON.stringify(lot)).toBe(true)
      }),
      { examples: examples as never, numRuns: 500 },
    )
  })

  it('refuse un id ou un center illisible', () => {
    const { id, center } = good
    const rest = without('id', 'center')
    const badIds = [undefined, null, '1', 1.5, 2 ** 53, {}, [1], true]
    const badCenters = [undefined, null, 'ab', 5, [], [1], [1, 2, 3], {}, ['a', 'b'], [null, 45.5]]
    for (const bad of [...badIds.map((v) => ({ ...rest, center, id: v })), ...badCenters.map((v) => ({ ...rest, id, center: v }))]) {
      expect(() => open([bad], []), JSON.stringify(bad)).toThrow('Secteur 1 : réseau illisible (parkingLots).')
      expect(() => open([], [bad]), JSON.stringify(bad)).toThrow('Groupe 1 : réseau illisible (parkingLots).')
    }
  })

  it('garde un type OSM valide, retire une valeur illisible et accepte son absence, sans nouvelle version du fichier', () => {
    expect(PROJECT_FILE_VERSION).toBe(2)
    const cases: [object, object][] = [
      [{}, good],
      [{ osmType: 'node' }, { ...good, osmType: 'node' }],
      [{ osmType: 'way' }, { ...good, osmType: 'way' }],
      ...['relation', '', 1, null, true, {}, ['way']].map((osmType): [object, object] => [{ osmType }, good]),
    ]
    for (const [read, repaired] of cases) {
      const lot = { ...good, ...read }
      for (const lots of open([lot])) expect(lots, JSON.stringify(read)).toStrictEqual([repaired])
      const saved = { parkingLots: [structuredClone(lot)] }
      repairParkingLots(saved)
      expect(saved.parkingLots, JSON.stringify(read)).toStrictEqual([repaired])
    }
  })

  it('répare kind, access, edited et capacityEstimated, dans le fichier et dans la sauvegarde du navigateur', () => {
    const rest = without('kind', 'access', 'capacityEstimated', 'edited')
    const plain = { ...rest, kind: 'other', access: '', capacityEstimated: true }
    const cases: [object, object][] = [
      [{}, plain],
      [{ kind: 'garage', access: {}, edited: 0, capacityEstimated: 'x' }, plain],
      [{ kind: 'toString', access: 0, edited: 'x', capacityEstimated: null }, plain],
      [{ kind: { toString: 1 }, access: { toString: 1 }, edited: null, capacityEstimated: 0 }, plain],
      [{ edited: true, capacityEstimated: 'x' }, { ...plain, capacityEstimated: false, edited: true }],
      [{ edited: false }, { ...plain, edited: false }],
      [{ edited: 'x', capacityEstimated: false }, { ...plain, capacityEstimated: false }],
    ]
    for (const [read, repaired] of cases) {
      const lot = { ...rest, ...read }
      for (const lots of open([lot])) expect(lots, JSON.stringify(read)).toStrictEqual([repaired])
      const saved = { parkingLots: [structuredClone(lot)] }
      repairParkingLots(saved)
      expect(saved.parkingLots, JSON.stringify(read)).toStrictEqual([repaired])
    }
  })

  const savedLots = fc.array(
    fc.oneof(
      { weight: 5, arbitrary: lotFrom(fc.oneof(fc.anything(), fc.constantFrom(NaN, Infinity, -Infinity, [NaN, 45.5], [-73.6, Infinity]))) },
      { weight: 1, arbitrary: fc.oneof(fc.constant(null), fc.integer(), fc.string(), fc.constant([])) },
    ),
    { maxLength: 6 },
  )

  it('propriété : la sauvegarde ne retire que les stationnements sans id ou center lisible, garde l’ordre, et une fois suffit', async () => {
    const readable = (lot: unknown) => typeof lot === 'object' && lot !== null && !Array.isArray(lot) && located(lot as Record<string, unknown>)
    await fc.assert(
      fc.property(savedLots, (lots) => {
        const saved = { parkingLots: [...lots] as Record<string, unknown>[] }
        const kept = lots.filter(readable) as Record<string, unknown>[]
        const places = kept.map((l) => structuredClone([l.id, l.center]))
        repairParkingLots(saved)
        expect(saved.parkingLots).toHaveLength(kept.length)
        saved.parkingLots.forEach((lot, i) => expect(lot).toBe(kept[i]))
        expect(saved.parkingLots.map((l) => [l.id, l.center])).toStrictEqual(places)
        expect(saved.parkingLots.every(conforms)).toBe(true)
        const once = saved.parkingLots.map((l) => ({ ...l }))
        repairParkingLots(saved)
        expect(saved.parkingLots).toStrictEqual(once)
      }),
      { examples: [[[{ ...good, center: [NaN, 45.5] }, good, { ...good, center: [-73.6, Infinity] }]]], numRuns: 500 },
    )
  })

  it('propriété : la réparation ne change rien aux stationnements d’un secteur importé', async () => {
    const tag = fc.oneof(fc.string(), fc.integer().map(String), fc.double().map(String))
    const named = fc.oneof(fc.string(), fc.constantFrom('toString', '__proto__', 'constructor'))
    const parking = fc.oneof(fc.constantFrom('surface', 'multi-storey', 'underground'), named)
    const tags = fc.record({ parking, access: named, capacity: tag, 'parking:levels': tag }, { requiredKeys: [] })
    const side = fc.double({ min: 1e-6, max: 0.005, noNaN: true })
    await fc.assert(
      fc.property(tags, side, (drawn, d) => {
        const all = { amenity: 'parking', ...drawn } as Record<string, string>
        const geometry = [[0, 0], [0, d], [d, d], [d, 0], [0, 0]].map(([lat, lon]) => ({ lat: 45.5 + lat, lon: -73.6 + lon }))
        const imported = buildNetwork(
          {
            elements: [
              { type: 'way', id: 1, nodes: [1, 2, 3, 4, 1], geometry, tags: all },
              { type: 'node', id: 2, lat: 45.501, lon: -73.599, tags: all },
            ],
          },
          [-73.61, 45.49, -73.59, 45.51],
        )
        expect(imported.parkingLots).toHaveLength(2)
        const repaired = structuredClone(imported)
        repairParkingLots(repaired)
        expect(repaired.parkingLots).toStrictEqual(imported.parkingLots)
      }),
      { numRuns: 300 },
    )
  })
})

describe('surface de plancher des immeubles d’un fichier projet', () => {
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const withBuildings = (inSector: unknown[], inGroup: unknown[]) => {
    const group = groupOf(tiles)
    return {
      ...project,
      sectors: [{ ...sectorAt(tiles[0]), network: { ...network, buildings: inSector } }, sectorAt(tiles[1])],
      groups: [{ ...group, network: { ...group.network, buildings: inGroup } }],
      activeId: tileKey(tiles[0]),
    } as unknown as Project
  }
  const buildingsOf = ({ sectors, groups }: Project) => [sectors[0].network.buildings, groups![0].network.buildings] as unknown[][]
  const open = (inSector: unknown[], inGroup: unknown[] = inSector) => buildingsOf(parseProject(serializeProject(withBuildings(inSector, inGroup))))

  const usable = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
  const head = fc.record({
    id: fc.nat(1000),
    kind: fc.constantFrom(...(Object.keys(BUILDING_KIND_LABELS) as BuildingKind[])),
    center: fc.tuple(fc.double({ min: -73.61, max: -73.59, noNaN: true }), fc.double({ min: 45.49, max: 45.51, noNaN: true })),
    ring: fc.constant([]),
  })
  const buildingWith = (floorM2: fc.Arbitrary<object>) => fc.tuple(head, floorM2).map(([h, f]) => ({ ...h, ...f }))
  const anyArea = fc.oneof(fc.constant({}), fc.oneof(fc.jsonValue(), fc.double({ noNaN: true, noDefaultInfinity: true })).map((floorM2) => ({ floorM2 })))
  const anyBuildings = fc.uniqueArray(buildingWith(anyArea), { maxLength: 6, selector: (b) => (b as { id: number }).id })
  /** What the file gives back before any repair. */
  const written = <T,>(value: T): T => JSON.parse(JSON.stringify(value))
  const repaired = (buildings: object[]) => written(buildings).map((b) => ({ ...b, floorM2: usable((b as { floorM2?: unknown }).floorM2) ? (b as { floorM2?: unknown }).floorM2 : 0 }))
  const EXAMPLES = [{ floorM2: -1e6 }, { floorM2: 'abc' }, { floorM2: '500' }, { floorM2: null }, {}].map((area) => {
    const buildings = [{ id: 1, kind: 'residential', center: [-73.6, 45.5], ring: [], ...area }]
    return [buildings, buildings]
  })

  it('propriété : une surface qui n’est pas un nombre fini, positif ou nul vaut 0 ; le reste, le nombre et l’ordre des immeubles ne changent pas', async () => {
    await fc.assert(
      fc.property(anyBuildings, anyBuildings, (inSector, inGroup) => {
        expect(open(inSector, inGroup)).toStrictEqual([repaired(inSector), repaired(inGroup)])
      }),
      { examples: EXAMPLES as never, numRuns: 300 },
    )
  })

  it('propriété : une surface finie, positive ou nulle reste identique', async () => {
    const good = fc.uniqueArray(buildingWith(fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }).map((floorM2) => ({ floorM2 }))), { maxLength: 6, selector: (b) => (b as { id: number }).id })
    await fc.assert(
      fc.property(good, good, (inSector, inGroup) => {
        expect(open(inSector, inGroup)).toStrictEqual(written([inSector, inGroup]))
      }),
    )
  })

  it('propriété : ouvrir, enregistrer puis rouvrir donne le même projet', async () => {
    await fc.assert(
      fc.property(anyBuildings, anyBuildings, (inSector, inGroup) => {
        const opened = parseProject(serializeProject(withBuildings(inSector, inGroup)))
        expect(parseProject(serializeProject(opened))).toStrictEqual(opened)
      }),
    )
  })

  it('propriété : après l’ouverture, aucune zone n’a de logements ou d’activité négatifs ou illisibles', async () => {
    const bad = fc.constantFrom<unknown>(-1e6, -0.5, '500', 'abc', null, true, {}, [])
    const area = fc.oneof(fc.constant({}), fc.oneof(bad, fc.double({ min: 0, max: 1e9, noNaN: true })).map((floorM2) => ({ floorM2 })))
    await fc.assert(
      fc.property(fc.uniqueArray(buildingWith(area), { minLength: 1, maxLength: 12, selector: (b) => (b as { id: number }).id }), (buildings) => {
        const read = parseProject(serializeProject(withBuildings(buildings, buildings))).sectors[0].network
        const net = { ...read, nodes: [{ lon: -73.6, lat: 45.5, gateway: false }] }
        const zones = buildZones(net as never, Uint8Array.of(1), { entry: new Uint8Array(1), exit: new Uint8Array(1) }, DEFAULT_DEMAND, { entering: new Map(), leaving: new Map() })
        for (const { homes, activity } of zones) {
          expect(homes).toBeGreaterThanOrEqual(0)
          expect(activity).toBeGreaterThanOrEqual(0)
        }
      }),
    )
  })

  it('ne lève pas quand la liste des immeubles n’en est pas une', () => {
    for (const buildings of [undefined, null, 5, 'abc', {}]) expect(() => repairBuildings({ buildings })).not.toThrow()
  })
})

describe('immeubles illisibles d’un fichier projet', () => {
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const withBuildings = (inSector: unknown[], inGroup: unknown[]) => {
    const group = groupOf(tiles)
    return {
      ...project,
      sectors: [{ ...sectorAt(tiles[0]), network: { ...network, buildings: inSector } }, sectorAt(tiles[1])],
      groups: [{ ...group, network: { ...group.network, buildings: inGroup } }],
      activeId: tileKey(tiles[0]),
    } as unknown as Project
  }
  const open = (inSector: unknown[], inGroup: unknown[] = []) => parseProject(serializeProject(withBuildings(inSector, inGroup)))

  // Les centres restent près du réseau : un centre fini mais lointain fige le calcul.
  const point = fc.tuple(fc.double({ min: -73.61, max: -73.59, noNaN: true }), fc.double({ min: 45.49, max: 45.51, noNaN: true }))
  const readable = fc.record(
    {
      id: fc.nat(1000),
      kind: fc.constantFrom(...(Object.keys(BUILDING_KIND_LABELS) as BuildingKind[])),
      landuse: fc.string(),
      center: point,
      floorM2: fc.double({ min: 0, max: 1e9, noNaN: true }),
      ring: fc.array(point, { maxLength: 5 }),
    },
    { requiredKeys: ['id', 'kind', 'center', 'floorM2', 'ring'] },
  )
  const FIELDS = ['id', 'kind', 'landuse', 'center', 'floorM2', 'ring'] as const
  const ABSENT = Symbol('absent')
  const odd = fc.oneof(
    fc.constant(ABSENT),
    fc.jsonValue(),
    fc.constantFrom<unknown>(null, { toString: 1 }, 'zzz', 'constructor', '__proto__', 'ab', [], ['a', 'b'], [-73.6], [[-73.6, 45.5], [1]], [[-73.6, '45.5']], [null]),
  )
  /** A finite pair far from the network is left out of the generated centers. */
  const farCenter = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number') && !(v[0] >= -73.61 && v[0] <= -73.59 && v[1] >= 45.49 && v[1] <= 45.51)
  const damaged = fc.tuple(readable, fc.constantFrom(...FIELDS), odd).map(([building, field, value]) => {
    const entry: Record<string, unknown> = { ...building, [field]: value }
    if (value === ABSENT) delete entry[field]
    if (field === 'center' && farCenter(value)) entry.center = []
    return entry
  })
  const whole = fc.jsonValue().filter((v) => !farCenter((v as { center?: unknown } | null)?.center))
  const entry = fc.oneof({ weight: 6, arbitrary: damaged }, { weight: 2, arbitrary: readable }, { weight: 2, arbitrary: whole })
  const entries = fc.array(entry, { maxLength: 6 })

  const isPair = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((n) => Number.isFinite(n))
  const located = (b: unknown) => typeof b === 'object' && b !== null && !Array.isArray(b) && Number.isSafeInteger((b as { id?: unknown }).id) && isPair((b as { center?: unknown }).center)
  /** What the repair makes of a located entry, as the file writes it. */
  const expected = (b: object) => {
    const out = JSON.parse(JSON.stringify(b))
    if (!Object.hasOwn(BUILDING_KIND_LABELS, typeof out.kind === 'string' ? out.kind : '')) out.kind = 'other'
    if ('landuse' in out && typeof out.landuse !== 'string') delete out.landuse
    if (!(Array.isArray(out.ring) && out.ring.every(isPair))) out.ring = []
    if (!(typeof out.floorM2 === 'number' && out.floorM2 >= 0)) out.floorM2 = 0
    return out
  }
  const zonesOf = (read: Sector['network']) => {
    const net = applyEdits({ ...read, nodes: [{ lon: -73.6, lat: 45.5, gateway: false }] } as never, [])
    return buildZones(net, Uint8Array.of(1), { entry: new Uint8Array(1), exit: new Uint8Array(1) }, DEFAULT_DEMAND, { entering: new Map(), leaving: new Map() })
  }

  const accepted = (list: unknown[]) => list.every(located) && new Set(list.map((b) => (b as { id: number }).id)).size === list.length

  it('propriété : le fichier s’ouvre, réparé et prêt à calculer, ou est refusé pour ses immeubles', async () => {
    await fc.assert(
      fc.property(entries, entries, (inSector, inGroup) => {
        const refused = !accepted(inSector) ? 'Secteur 1' : !accepted(inGroup) ? 'Groupe 1' : null
        if (refused) {
          expect(() => open(inSector, inGroup)).toThrow(new Error(`${refused} : réseau illisible (buildings).`))
          return
        }
        const opened = open(inSector, inGroup)
        const read = [opened.sectors[0].network, opened.groups![0].network]
        expect(read.map((n) => n.buildings)).toStrictEqual([inSector, inGroup].map((list) => (list as object[]).map(expected)))
        for (const net of read) {
          for (const { homes, activity, center } of zonesOf(net)) {
            expect(Number.isFinite(homes) && homes >= 0).toBe(true)
            expect(Number.isFinite(activity) && activity >= 0).toBe(true)
            expect(center.every(Number.isFinite)).toBe(true)
          }
        }
        expect(parseProject(serializeProject(opened))).toStrictEqual(opened)
        const again = structuredClone(read[0])
        repairBuildings(again)
        expect(again).toStrictEqual(read[0])
      }),
      { numRuns: 500 },
    )
  })

  it('refuse, dans un secteur comme dans un groupe, un immeuble sans id entier sûr ou sans centre de deux nombres finis', () => {
    const good = { id: 1, kind: 'residential', center: [-73.6, 45.5], floorM2: 100, ring: [] }
    const bad: unknown[] = [null, 0, 'x', [], {}, { ...good, id: undefined }, { ...good, id: 1.5 }, { ...good, id: '1' }, { ...good, id: 2 ** 53 }, ...[undefined, null, [], 'ab', ['a', 'b'], [-73.6], [-73.6, 45.5, 0]].map((center) => ({ ...good, center }))]
    for (const b of bad) {
      expect(() => open([good, b]), JSON.stringify(b)).toThrow(new Error('Secteur 1 : réseau illisible (buildings).'))
      expect(() => open([], [good, b]), JSON.stringify(b)).toThrow(new Error('Groupe 1 : réseau illisible (buildings).'))
    }
  })

  it('propriété : un immeuble lisible reste identique, et l’ordre ne change pas', async () => {
    const list = fc.uniqueArray(readable, { maxLength: 6, selector: (b) => b.id })
    await fc.assert(
      fc.property(list, list, (inSector, inGroup) => {
        const opened = open(inSector, inGroup)
        expect([opened.sectors[0].network.buildings, opened.groups![0].network.buildings]).toStrictEqual(JSON.parse(JSON.stringify([inSector, inGroup])))
      }),
    )
  })
})

describe('immeubles de même id', () => {
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const withNetworks = (inSector: object, inOther: object, inGroup: object) => {
    const group = groupOf(tiles)
    return {
      ...project,
      sectors: [{ ...sectorAt(tiles[0]), network: { ...network, ...inSector } }, { ...sectorAt(tiles[1]), network: { ...network, ...inOther } }],
      groups: [{ ...group, network: { ...group.network, ...inGroup } }],
      activeId: tileKey(tiles[0]),
    } as unknown as Project
  }
  const open = (inSector: object, inOther: object = {}, inGroup: object = {}) => parseProject(serializeProject(withNetworks(inSector, inOther, inGroup)))
  const building = (id: number, floorM2 = 100) => ({ id, kind: 'residential', center: [-73.6, 45.5], floorM2, ring: [] })
  const distinct = fc.uniqueArray(fc.nat(1000), { maxLength: 8 }).map((ids) => ids.map((id, k) => building(id, k)))

  it('propriété : un fichier qui répète un id d’immeuble est refusé, où que soient les deux, en secteur comme en groupe', async () => {
    const repeated = fc
      .tuple(distinct.filter((list) => list.length > 0), fc.nat(), fc.nat())
      .map(([list, which, at]) => list.toSpliced(at % (list.length + 1), 0, building(list[which % list.length].id, 999)))
    await fc.assert(
      fc.property(repeated, (buildings) => {
        expect(() => open({ buildings })).toThrow(new Error('Secteur 1 : réseau illisible (buildings).'))
        expect(() => open({}, { buildings })).toThrow(new Error('Secteur 2 : réseau illisible (buildings).'))
        expect(() => open({}, {}, { buildings })).toThrow(new Error('Groupe 1 : réseau illisible (buildings).'))
      }),
    )
  })

  it('propriété : des id tous différents sortent de la réparation avec les mêmes immeubles, dans le même ordre, et une fois suffit', async () => {
    await fc.assert(
      fc.property(distinct, (buildings) => {
        const saved = { buildings: structuredClone(buildings) }
        repairBuildings(saved)
        expect(saved.buildings).toStrictEqual(buildings)
      }),
    )
    await fc.assert(
      fc.property(fc.array(fc.nat(3).map((id) => building(id)), { maxLength: 8 }), (buildings) => {
        const saved = { buildings: structuredClone(buildings) }
        repairBuildings(saved)
        const once = structuredClone(saved.buildings)
        repairBuildings(saved)
        expect(saved.buildings).toStrictEqual(once)
      }),
    )
  })

  it('propriété : le même immeuble dans deux secteurs et dans leur groupe reste accepté', async () => {
    await fc.assert(
      fc.property(distinct, (buildings) => {
        const { sectors, groups } = open({ buildings }, { buildings }, { buildings })
        for (const { network } of [...sectors, ...groups!]) expect(network.buildings).toStrictEqual(buildings)
      }),
    )
  })

  it('propriété : sur un réseau accepté, retirer un immeuble en enlève au plus un', async () => {
    const drawn = fc.array(fc.nat(5).map((id) => building(id)), { maxLength: 6 })
    await fc.assert(
      fc.property(drawn, fc.nat(5), (buildings, buildingId) => {
        let read: Sector['network']
        try {
          read = open({ buildings }).sectors[0].network
        } catch (error) {
          expect((error as Error).message).toBe('Secteur 1 : réseau illisible (buildings).')
          return
        }
        const left = applyEdits(read as never, [{ kind: 'removeBuilding', buildingId }]).buildings
        expect(read.buildings.length - left.length).toBeLessThanOrEqual(1)
      }),
      { examples: [[[building(0), building(0)], 0]] },
    )
  })

  it('propriété : deux stationnements de même id restent tous les deux, à l’ouverture et à la reprise', async () => {
    const lot = (id: number, capacity: number) => ({ id, kind: 'surface', access: '', center: [-73.6, 45.5], capacity, capacityEstimated: false })
    await fc.assert(
      fc.property(fc.nat(1000), fc.nat(500), fc.nat(500), (id, a, b) => {
        const parkingLots = [lot(id, a), lot(id, b)]
        const { sectors, groups } = open({ parkingLots }, {}, { parkingLots })
        expect(sectors[0].network.parkingLots).toStrictEqual(parkingLots)
        expect(groups![0].network.parkingLots).toStrictEqual(parkingLots)
        const saved = { parkingLots: structuredClone(parkingLots) }
        repairParkingLots(saved)
        expect(saved.parkingLots).toStrictEqual(parkingLots)
      }),
    )
  })
})

describe('champs des modifications', () => {
  const LON = -73.6
  const LAT = 45.5
  const segment = { id: 0, from: 0, to: 1, coords: [[LON, LAT], [LON + 0.005, LAT]], wayId: 1, name: 'Rue A', roadClass: 'residential', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 40, bike: 'none', bikeContraflow: false, calming: 'none' }
  const streets = {
    ...network,
    nodes: [{ lon: LON, lat: LAT, gateway: true }, { lon: LON + 0.005, lat: LAT, gateway: true }],
    segments: [segment],
    bbox: [LON - 0.01, LAT - 0.01, LON + 0.01, LAT + 0.01],
  }
  const NEW = 1_000_000
  const via = [[LON + 0.002, LAT + 0.001]]

  /** One valid change of each kind, with every optional field. The type asks for all the kinds. */
  const SAMPLES: { [K in Edit['kind']]: Extract<Edit, { kind: K }> } = {
    close: { kind: 'close', segId: 0 },
    delete: { kind: 'delete', segId: 0 },
    direction: { kind: 'direction', segId: 0, direction: 'forward' },
    lanes: { kind: 'lanes', segId: 0, lanes: 2 },
    turnLanes: { kind: 'turnLanes', segId: 0, forward: true, left: 1, through: 0, right: 0 },
    speed: { kind: 'speed', segId: 0, speedKmh: 30 },
    bike: { kind: 'bike', segId: 0, bike: 'lane' },
    rename: { kind: 'rename', segId: 0, name: 'Rue B' },
    reshape: { kind: 'reshape', segId: 0, via: via as [number, number][] },
    node: { kind: 'node', ref: NEW, lon: LON + 0.0025, lat: LAT, onSeg: 0 },
    add: { kind: 'add', segId: NEW + 2, from: 0, to: 1, via: via as [number, number][], roadClass: 'residential', lanes: 1, speedKmh: 40 },
    moveNode: { kind: 'moveNode', node: 1, lon: LON + 0.006, lat: LAT },
    deleteNode: { kind: 'deleteNode', node: 1 },
    removeBuilding: { kind: 'removeBuilding', buildingId: 7 },
    signal: { kind: 'signal', node: 1, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare: 0.1 },
    rightOnRed: { kind: 'rightOnRed', node: 1, allowed: false },
    removeSignal: { kind: 'removeSignal', node: 1 },
    stops: { kind: 'stops', node: 1, segIds: [0], yield: false, yieldSegIds: [0] },
    turn: { kind: 'turn', node: 1, fromSeg: 0, toSeg: 0, allowed: false },
  }
  const KINDS = Object.keys(SAMPLES) as Edit['kind'][]
  const OPTIONAL: Partial<Record<Edit['kind'], string[]>> = { add: ['via'], signal: ['leftPhaseShare'], stops: ['yield', 'yieldSegIds'] }
  const FIELDS = KINDS.flatMap((kind) => Object.keys(SAMPLES[kind]).map((field): [Edit['kind'], string] => [kind, field]))

  const MISSING = Symbol('absent')
  const BAD: unknown[] = [MISSING, null, 0, 7, -1, 1e308, '', '1', 'zzz', true, false, [], [null], [[null, null]], [[1e308, 0], [-1e308, 0]], [{ toString: 1 }], {}, { toString: 1 }, { length: 1 }]
  const value = fc.oneof(fc.constantFrom(...BAD), fc.jsonValue())
  const change = (edit: object, field: string, v: unknown): object => (v === MISSING ? without(edit, field) : { ...edit, [field]: v })

  const unit = (id: string, tile: Tile, edits: unknown[]) => ({ id, name: id, tile, edits, sites: [], network: structuredClone(streets) })
  const A: Tile = { x: 1, y: 2 }
  const B: Tile = { x: 2, y: 2 }
  const asSector = (edits: unknown[]) => wrap({ ...project, sectors: [unit('1:2', A, edits)] })
  const asGroup = (edits: unknown[]) => {
    const members = ['1:2', '2:2']
    const cells = [tileBbox(A), tileBbox(B)]
    const group = { ...unit(groupId(members), A, edits), members, notices: [], network: { ...structuredClone(streets), cells } }
    return wrap({ ...project, sectors: [unit('1:2', A, []), unit('2:2', B, [])], groups: [group] })
  }
  const repaired = (edits: unknown[]) => {
    const saved = unit('1:2', A, structuredClone(edits)) as unknown as Sector
    repairSavedSpeeds(saved)
    return saved.edits
  }
  const read = (text: string): Project | null => {
    try {
      return parseProject(text)
    } catch (error) {
      expect((error as Error).message).toMatch(/^(Secteur|Groupe) 1 : /)
      return null
    }
  }

  /** Everything that reads a kept change: the scenario, its name in the list, and the creation of a group. */
  const readAll = (kept: Sector) => {
    const scenario = applyEdits(kept.network, kept.edits)
    for (const edit of kept.edits) expect(typeof describeEdit(edit, kept.network)).toBe('string')
    remapEdits([kept], structuredClone(streets) as unknown as Sector['network'])
    for (const sg of scenario.segments) {
      expect([...sg.coords.flat(), sg.lanesForward, sg.lanesBackward].every((n) => Number.isFinite(n))).toBe(true)
    }
  }
  const calculate = (kept: Sector) => {
    try {
      simulate({ scenarioKey: 'k', network: kept.network, edits: kept.edits, params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false })
    } catch (error) {
      // A change that closes the only street leaves nothing to calculate.
      expect((error as Error).message).toContain('aucune rue ouverte')
    }
  }

  const AFTER_CUT: Edit[] = [SAMPLES.node]
  const check = ([kind, field]: [Edit['kind'], string], v: unknown) => {
    // Alone, then after a cut of the street, so that the change also meets created references.
    for (const before of [[], AFTER_CUT]) {
      const edits = JSON.parse(JSON.stringify([...before, change(SAMPLES[kind], field, v)])) as unknown[]
      for (const text of [asSector(edits), asGroup(edits)]) {
        const opened = read(text)
        if (opened) for (const kept of [opened.sectors[0], ...opened.groups!]) readAll(kept)
      }
      const kept = unit('1:2', A, repaired(edits)) as unknown as Sector
      readAll(kept)
    }
  }

  it('ne garde aucune modification qui fait lever applyEdits, describeEdit ou remapEdits, pour les valeurs connues pour casser', () => {
    for (const target of FIELDS) for (const v of BAD) check(target, v)
  })

  it('propriété : ni applyEdits, ni describeEdit, ni remapEdits ne lèvent sur ce qui est gardé, quelle que soit la valeur d’un champ', async () => {
    await fc.assert(fc.property(fc.constantFrom(...FIELDS), value, check), { numRuns: 300 })
  })

  it('calcule ce qu’il garde, pour chaque champ de chaque sorte', () => {
    for (const [kind, field] of FIELDS) {
      for (const v of [MISSING, null, 'zzz', [null], { toString: 1 }]) {
        const kept = unit('1:2', A, repaired(JSON.parse(JSON.stringify([change(SAMPLES[kind], field, v)])))) as unknown as Sector
        calculate(kept)
      }
    }
  })

  it('refuse un champ requis absent ou d’un autre type, dans un secteur et dans un groupe', () => {
    for (const [kind, field] of FIELDS) {
      if (OPTIONAL[kind]?.includes(field)) continue
      for (const v of [MISSING, { toString: 1 }]) {
        const edits = [change(SAMPLES[kind], field, v)]
        // A file repairs nothing here: `add` without its class or speed is refused with its own message.
        expect(() => parseProject(asSector(edits)), `${kind}.${field}`).toThrow(/^Secteur 1 : /)
        expect(() => parseProject(asGroup(edits)), `${kind}.${field}`).toThrow(/^Groupe 1 : /)
      }
    }
    expect(() => parseProject(asSector([{ kind: 'zzz', segId: 0 }]))).toThrow('Secteur 1 : modification illisible')
    expect(() => parseProject(asSector([{ kind: { toString: 1 } }]))).toThrow('Secteur 1 : modification illisible')
  })
})

describe('bornes des voies et des feux d’une modification', () => {
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const CLASSES = (Object.keys(ROAD_CLASSES) as RoadClass[]).filter((c) => ROAD_CLASSES[c].cars)
  const CLASS_LIMIT = Math.max(...Object.values(ROAD_CLASSES).map((c) => c.maxLanes))

  /** A network as the importer builds it: two streets that cross at a node, with the lane tags given. */
  const imported = (highway: RoadClass, tags: Record<string, string>) => {
    const way = (id: number, nodes: number[], points: [number, number][], extra: Record<string, string>) => ({
      type: 'way' as const,
      id,
      nodes,
      geometry: points.map(([lon, lat]) => ({ lon, lat })),
      tags: { highway, ...extra },
    })
    return buildNetwork(
      { elements: [way(1, [1, 2, 3], [[-73.6, 45.5], [-73.595, 45.5], [-73.59, 45.5]], tags), way(2, [4, 2, 5], [[-73.595, 45.497], [-73.595, 45.5], [-73.595, 45.503]], {})] },
      [-73.61, 45.49, -73.58, 45.51],
    )
  }
  type Streets = ReturnType<typeof imported>
  const saved = (streets: Streets, edits: unknown[]) => structuredClone({ network: streets, edits }) as unknown as Sector
  const asSector = (streets: Streets, edits: unknown[]) =>
    wrap({ ...project, sectors: [{ ...sectorAt(tiles[0]), network: streets, edits }, sectorAt(tiles[1])], activeId: tileKey(tiles[0]) })
  const asGroup = (streets: Streets, edits: unknown[]) => {
    const group = groupOf(tiles, { edits: edits as Edit[] })
    return wrap({ ...project, sectors: [sectorAt(tiles[0]), sectorAt(tiles[1])], groups: [{ ...group, network: { ...streets, cells: group.network.cells } }], activeId: tileKey(tiles[0]) })
  }
  const repaired = (streets: Streets, edits: unknown[]) => {
    const unit = saved(streets, edits)
    repairSavedSpeeds(unit)
    return unit.edits as unknown[]
  }
  const expectAccepted = (streets: Streets, edits: unknown[]) => {
    expect(parseProject(asSector(streets, edits)).sectors[0].edits).toEqual(edits)
    expect(parseProject(asGroup(streets, edits)).groups![0].edits).toEqual(edits)
    expect(repaired(streets, edits)).toEqual(edits)
  }

  /** Lane tags OpenStreetMap may hold, decimal and past what the widest class allows included. */
  const laneTag = fc.oneof(fc.integer({ min: 1, max: 12 }), fc.double({ min: 0.1, max: 12, noNaN: true }), fc.constantFrom(1.5, 4.5, 8))
  const street = fc.record({ highway: fc.constantFrom(...CLASSES), lanes: laneTag, oneway: fc.boolean() })
  const streetsOf = ({ highway, lanes, oneway }: { highway: RoadClass; lanes: number; oneway: boolean }) =>
    imported(highway, { 'lanes:forward': `${lanes}`, 'lanes:backward': `${lanes}`, oneway: oneway ? 'yes' : 'no' })
  const widestOf = (streets: Streets) => Math.max(...streets.segments.flatMap((sg) => [sg.lanesForward, sg.lanesBackward]))

  const signal = (field: string, v: number) => ({ kind: 'signal', node: 0, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare: 0.1, [field]: v })
  const add = (lanes: unknown) => ({ kind: 'add', segId: 1_000_000, from: 0, to: 1, via: [], roadClass: 'residential', lanes, speedKmh: 40 })
  // fast-check ranks -0 under 0: it would come back from the file as an accepted 0.
  const below = (limit: number) => fc.double({ max: limit, maxExcluded: true, noNaN: true, noDefaultInfinity: true }).filter((v) => v < limit)
  const above = (limit: number) => fc.double({ min: limit, minExcluded: true, noNaN: true, noDefaultInfinity: true })
  const outside = (min: number, max: number) => fc.oneof(below(min), above(max))
  /** A change outside the bounds, as a function of the widest street of the network. */
  const badChange = fc.oneof(
    fc.tuple(fc.constantFrom('lanes' as const, 'add' as const), fc.oneof(fc.double({ max: 0, noNaN: true, noDefaultInfinity: true }).map((v) => () => v), fc.double({ min: 0, max: 1e9, noNaN: true }).map((over) => (widest: number) => Math.max(widest + 0.001, CLASS_LIMIT + 1) + over))).map(
      ([k, lanes]) => (widest: number): Record<string, unknown> => (k === 'add' ? add(lanes(widest)) : { kind: 'lanes', segId: 0, lanes: lanes(widest) }),
    ),
    fc.oneof(outside(40, 150).map((v) => signal('cycleS', v)), outside(0.2, 0.8).map((v) => signal('mainGreenShare', v)), outside(0, 0.3).map((v) => signal('leftPhaseShare', v))).map(
      (edit) => (): Record<string, unknown> => edit,
    ),
  )

  it('propriété : hors bornes, le fichier est refusé, et la reprise retire la modification ou remet la nouvelle rue à 1 voie', async () => {
    const others = [{ kind: 'rename', segId: 0, name: 'Rue B' }, { kind: 'close', segId: 1 }]
    await fc.assert(
      fc.property(street, badChange, (s, bad) => {
        const streets = streetsOf(s)
        const edit = JSON.parse(JSON.stringify(bad(widestOf(streets))))
        const edits = [others[0], edit, others[1]]
        expect(() => parseProject(asSector(streets, edits))).toThrow('Secteur 1 : modification illisible.')
        expect(() => parseProject(asGroup(streets, edits))).toThrow('Groupe 1 : modification illisible.')
        expect(repaired(streets, edits)).toEqual(edit.kind === 'add' ? [others[0], { ...edit, lanes: 1 }, others[1]] : others)
      }),
      {
        examples: [{ kind: 'lanes', segId: 0, lanes: -1 }, { kind: 'lanes', segId: 0, lanes: 0 }, add(-1), signal('cycleS', -1), signal('mainGreenShare', 2), signal('leftPhaseShare', 0.31)].map(
          (edit): [{ highway: RoadClass; lanes: number; oneway: boolean }, () => Record<string, unknown>] => [{ highway: 'residential', lanes: 1, oneway: false }, () => edit],
        ),
      },
    )
  })

  it('propriété : toute suite de clics sur les voies et le sens reste acceptée', async () => {
    // The two buttons of the inspector, as it disables them and writes their change.
    expect(inspectorSource).toContain("disabled={lanes <= 1} onClick={() => addEdit({ kind: 'lanes', segId: sg.ref, lanes: lanes - 1 })}")
    expect(inspectorSource).toContain("disabled={lanes >= Math.max(lanes, ROAD_CLASSES[sg.roadClass].maxLanes)} onClick={() => addEdit({ kind: 'lanes', segId: sg.ref, lanes: lanes + 1 })}")
    const click = fc.constantFrom('+' as const, '-' as const, 'forward' as const, 'both' as const)
    await fc.assert(
      fc.property(street, fc.array(click, { maxLength: 14 }), (s, clicks) => {
        const streets = streetsOf(s)
        const edits: Edit[] = []
        for (const c of clicks) {
          const sg = applyEdits(streets, edits).segments[0]
          const lanes = Math.max(sg.lanesForward, sg.lanesBackward)
          if (c === 'forward' || c === 'both') edits.push({ kind: 'direction', segId: 0, direction: c })
          else if (c === '-' && !(lanes <= 1)) edits.push({ kind: 'lanes', segId: 0, lanes: lanes - 1 })
          else if (c === '+' && !(lanes >= Math.max(lanes, ROAD_CLASSES[sg.roadClass].maxLanes))) edits.push({ kind: 'lanes', segId: 0, lanes: lanes + 1 })
          else continue
          expectAccepted(streets, edits)
        }
      }),
      {
        examples: [
          [{ highway: 'motorway', lanes: 1.5, oneway: true }, ['+', '+', '+', '+']],
          [{ highway: 'residential', lanes: 8, oneway: false }, ['-', '+']],
          [{ highway: 'residential', lanes: 1.5, oneway: false }, ['-', '+']],
        ],
      },
    )
  })

  it('propriété : toute valeur des curseurs de feu, tout plan importé et toute nouvelle rue restent acceptés', async () => {
    expect(inspectorSource).toContain('min={40} max={150}')
    expect(inspectorSource).toContain('min={0.2} max={0.8}')
    expect(inspectorSource).toContain('min={0} max={MAX_LEFT_PHASE}')
    const newStreet = Number(/kind: 'add',[^}]*lanes: (\d+)/.exec(mapViewSource)![1])
    const streets = imported('residential', {})
    const between = (min: number, max: number) => fc.oneof(fc.constantFrom(min, max), fc.double({ min, max, noNaN: true }))
    await fc.assert(
      fc.property(between(40, 150), between(0.2, 0.8), fc.option(between(0, 0.3), { nil: undefined }), fc.integer({ min: 20, max: 80 }), (cycleS, mainGreenShare, left, pct) => {
        const plan = { kind: 'signal', node: 0, cycleS, mainGreenShare, ...(left === undefined ? {} : { leftPhaseShare: left }) }
        expectAccepted(streets, JSON.parse(JSON.stringify([plan, { ...plan, mainGreenShare: pct / 100 }, add(newStreet)])))
      }),
      { examples: [[40, 0.2, 0, 20], [150, 0.8, 0.3, 80], [90, 0.6, undefined, 60]] },
    )
  })

  /** A change the file accepts, whatever the network: the segments and nodes it names may or may not exist. */
  const ref = fc.integer({ min: 0, max: 5 })
  const count = fc.oneof(fc.constantFrom(Number.MIN_VALUE, 0.5, 1), fc.double({ min: Number.MIN_VALUE, max: CLASS_LIMIT, noNaN: true }))
  const anyNumber = fc.double({ noNaN: true, noDefaultInfinity: true })
  const accepted = fc.oneof(
    fc.record({ kind: fc.constant('lanes'), segId: ref, lanes: count }),
    fc.record({ kind: fc.constant('direction'), segId: ref, direction: fc.constantFrom('both', 'forward', 'backward') }),
    fc.record({ kind: fc.constant('turnLanes'), segId: ref, forward: fc.boolean(), left: anyNumber, through: anyNumber, right: anyNumber }),
    fc.record({ kind: fc.constant('node'), ref: fc.constant(1_000_000), lon: fc.constant(-73.597), lat: fc.constant(45.5), onSeg: ref }),
    fc.record({ kind: fc.constant('add'), segId: fc.constant(1_000_002), from: ref, to: ref, roadClass: fc.constantFrom(...CLASSES, 'cycleway' as RoadClass), lanes: count, speedKmh: fc.constant(40) }),
  )

  it('propriété : après des modifications acceptées, aucun nombre de voies n’est négatif', async () => {
    await fc.assert(
      fc.property(street, fc.array(accepted, { maxLength: 10 }), (s, list) => {
        const streets = streetsOf(s)
        const edits = JSON.parse(JSON.stringify(list)) as Edit[]
        const opened = parseProject(asSector(streets, edits)).sectors[0]
        for (const sg of applyEdits(opened.network, opened.edits).segments) {
          const turns = [sg.turnLanesForward, sg.turnLanesBackward].flatMap((t) => (t ? [t.left, t.through, t.right] : []))
          for (const n of [sg.lanesForward, sg.lanesBackward, ...turns]) expect(n).toBeGreaterThanOrEqual(0)
        }
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : avec un feu accepté, les parts de vert et de gauche restent entre 0 et 1 et le début est fini', async () => {
    const streets = imported('residential', {})
    const crossing = streets.nodes.findIndex((_, n) => streets.segments.filter((sg) => sg.from === n || sg.to === n).length === 4)
    const between = (min: number, max: number) => fc.oneof(fc.constantFrom(min, max), fc.double({ min, max, noNaN: true }))
    await fc.assert(
      fc.property(between(40, 150), between(0.2, 0.8), between(0, 0.3), (cycleS, mainGreenShare, leftPhaseShare) => {
        const edits: Edit[] = [{ kind: 'signal', node: crossing, cycleS, mainGreenShare, leftPhaseShare }]
        const approaches = signalApproaches(applyEdits(streets, edits)).get(crossing)!
        expect(approaches.size).toBe(4)
        for (const { green, left, start } of approaches.values()) {
          for (const part of [green, left]) {
            expect(part).toBeGreaterThanOrEqual(0)
            expect(part).toBeLessThanOrEqual(1)
          }
          expect(Number.isFinite(start)).toBe(true)
        }
      }),
    )
  })

  it('propriété : la reprise ne change rien à ce que le fichier accepte, le fichier accepte ce qu’elle garde, et une fois suffit', async () => {
    const edge = fc.constantFrom<unknown>(-1, 0, Number.MIN_VALUE, 0.2, 0.3, 0.8, 1, CLASS_LIMIT, CLASS_LIMIT + 0.5, CLASS_LIMIT + 1, 8, 12, 13, 39, 40, 150, 151, null, 'x')
    const value = fc.oneof(edge, fc.double(), fc.jsonValue())
    const any = fc.oneof(
      accepted,
      fc.record({ kind: fc.constant('lanes'), segId: ref, lanes: value }),
      value.map(add),
      fc.record({ kind: fc.constant('signal'), node: ref, cycleS: value, mainGreenShare: value, leftPhaseShare: value }, { requiredKeys: ['kind', 'node'] }),
    )
    await fc.assert(
      fc.property(street, fc.array(any, { maxLength: 6 }), (s, list) => {
        const streets = streetsOf(s)
        const edits = JSON.parse(JSON.stringify(list)) as unknown[]
        for (const edit of edits) {
          let opens = true
          try {
            parseProject(asSector(streets, [edit]))
          } catch {
            opens = false
          }
          if (opens) expect(repaired(streets, [edit])).toEqual([edit])
        }
        const once = repaired(streets, edits)
        expect(parseProject(asSector(streets, once)).sectors[0].edits).toEqual(once)
        expect(repaired(streets, once)).toEqual(once)
      }),
      { numRuns: 300 },
    )
  })
})

describe('voies et feux du réseau', () => {
  const nodes = [0, 1, 2].map((k) => ({ lon: -73.6 + k * 0.002, lat: 45.5 + (k % 2) * 0.002, gateway: k !== 1 }))
  const streetOf = (id: number, extra: object) => ({
    id, from: id, to: id + 1, coords: [[nodes[id].lon, nodes[id].lat], [nodes[id + 1].lon, nodes[id + 1].lat]], wayId: id, name: `Rue ${id}`,
    roadClass: id ? 'residential' : 'primary', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 50, bike: 'none', bikeContraflow: false, ...extra,
  })
  const netOf = (segments: object[], signals: unknown[]) => ({ ...network, nodes, segments, signals })
  /** The network of a sector and of a group, once the file is opened. */
  const opened = (net: object) => {
    const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
    const sectors = tiles.map((t) => ({ ...sectorAt(t), network: { ...net } }))
    const group = groupOf(tiles)
    Object.assign(group.network, { ...net, cells: group.network.cells })
    const read = parseProject(JSON.stringify({ format: 'trafficity', version: PROJECT_FILE_VERSION, project: { ...project, sectors, groups: [group], activeId: sectors[0].id } }))
    const { cells: _cells, ...ofGroup } = read.groups![0].network as unknown as Record<string, unknown>
    return [read.sectors[0].network, ofGroup as unknown as typeof read.sectors[0]['network']]
  }
  /** The repairs of the browser save, on a copy. */
  const resumed = (net: object) => {
    const unit = { edits: [], network: structuredClone(net) } as unknown as Sector
    repairSavedSpeeds(unit)
    repairSignals(unit.network)
    return unit.network
  }
  const within = (v: unknown, min: number, max: number) => typeof v === 'number' && v >= min && v <= max
  const readableLanes = (v: unknown) => within(v, 0, Number.MAX_VALUE)
  /** Any value a file can hold: one with an infinite number is refused before any repair. */
  const raw = fc.oneof(fc.jsonValue(), fc.double({ noNaN: true, noDefaultInfinity: true }), fc.constantFrom(-1, 0, 2, 39, 40, 150, 151, 0.2, 0.8, 0.3, 0.31, undefined))
  /** Plus what only the browser save can hold. */
  const saved = fc.oneof(raw, fc.constantFrom(Infinity, -Infinity, NaN))
  const written = <T,>(value: T): T => JSON.parse(JSON.stringify(value))
  const signalOf = (value: fc.Arbitrary<unknown>) =>
    fc.oneof(
      fc.record({ node: fc.constantFrom(0, 1, 2), cycleS: value, mainGreenShare: value, leftPhaseShare: value, source: fc.constant('osm') }, { requiredKeys: ['node'] }),
      fc.constantFrom<unknown>(null, 5, 'x', true, [], {}, { node: '1' }, { node: null }),
    )
  const twoStreets = ([a, b, c, d]: unknown[], signals: unknown[]) => netOf([streetOf(0, { lanesForward: a, lanesBackward: b }), streetOf(1, { lanesForward: c, lanesBackward: d })], signals)
  const withWidths = (net: ReturnType<typeof netOf>, widths: unknown[]) => ({ ...net, segments: net.segments.map((sg, k) => ({ ...sg, laneWidthM: widths[k] })) })
  const readableWidth = (v: unknown) => within(v, 2.4, 4.8)
  const repairedWidth = ({ laneWidthM, ...sg }: Record<string, unknown>) => ({ ...sg, ...(readableWidth(laneWidthM) ? { laneWidthM } : {}) })
  /** Widths around the range the import writes, plus anything else. */
  const widthOf = (value: fc.Arbitrary<unknown>) => fc.oneof(value, fc.double({ min: 2.4, max: 4.8, noNaN: true }), fc.constantFrom(-10, -5.4, 2.39, 2.4, 3.6, 4.8, 4.81, 'x', '3', true, null, [], {}))
  const withParkings = (net: ReturnType<typeof netOf>, parkings: unknown[]) => ({ ...net, segments: net.segments.map((sg, k) => ({ ...sg, parking: parkings[k] })) })
  const SIDES = ['none', 'parallel', 'diagonal', 'perpendicular']
  const SOURCES = ['osm', 'default', 'edited']
  const side = fc.constantFrom(...SIDES)
  /** Every on-street parking the app writes, or none. */
  const writtenParking = fc.option(fc.record({ left: side, right: side, source: fc.constantFrom(...SOURCES) }), { nil: undefined })
  /** Parking around what the app writes, plus anything else. */
  const parkingOf = (value: fc.Arbitrary<unknown>) => {
    const sideOr = fc.oneof({ weight: 3, arbitrary: side }, { weight: 1, arbitrary: value })
    return fc.oneof(
      value,
      fc.record({ left: sideOr, right: sideOr, source: fc.oneof(fc.constantFrom(...SOURCES), value) }, { requiredKeys: [] }),
      fc.constantFrom<unknown>(null, 5, 'x', true, [], {}, { left: 'parallel' }, { source: 'edited' }, { left: 'zzz', right: 'none', source: 'osm' }),
    )
  }
  const repairedParking = ({ parking, ...sg }: Record<string, unknown>) => {
    const p = parking as Record<string, unknown> | null | undefined
    if (!SIDES.includes(p?.left as string) || !SIDES.includes(p?.right as string)) return sg
    return { ...sg, parking: { ...p, source: SOURCES.includes(p!.source as string) ? p!.source : 'default' } }
  }
  const anyNet = fc
    .tuple(fc.tuple(raw, raw, raw, raw), fc.tuple(widthOf(raw), widthOf(raw)), fc.tuple(parkingOf(raw), parkingOf(raw)), fc.array(signalOf(raw), { maxLength: 4 }))
    .map(([lanes, widths, parkings, signals]) => written(withParkings(withWidths(twoStreets(lanes, signals), widths), parkings)))
  const expectedSignals = (signals: unknown[]) =>
    (signals as Record<string, unknown>[])
      .filter((s) => typeof s === 'object' && s !== null && !Array.isArray(s) && Number.isFinite(s.node))
      .map(({ leftPhaseShare, ...s }) => ({
        ...s,
        cycleS: within(s.cycleS, 40, 150) ? s.cycleS : 90,
        mainGreenShare: within(s.mainGreenShare, 0.2, 0.8) ? s.mainGreenShare : 0.6,
        ...(within(leftPhaseShare, 0, 0.3) ? { leftPhaseShare } : {}),
      }))

  it('propriété : à l’ouverture et à la reprise, la largeur de voie est absente ou un nombre de 2,4 à 4,8', async () => {
    const check = (widths: unknown[], read: ReturnType<typeof resumed>[]) => {
      const expected = withWidths(twoStreets([1, 1, 1, 1], []), widths).segments.map(repairedWidth)
      for (const net of read) expect(net.segments).toStrictEqual(expected)
    }
    await fc.assert(
      fc.property(widthOf(raw), widthOf(raw), (a, b) => {
        const net = written(withWidths(twoStreets([1, 1, 1, 1], []), [a, b]))
        const widths = (net.segments as Record<string, unknown>[]).map((sg) => sg.laneWidthM)
        check(widths, [...opened(net), resumed(net)])
      }),
      { examples: [[-10, -5.4], ['x', 3]], numRuns: 300 },
    )
    // Only the browser save can hold these.
    await fc.assert(
      fc.property(widthOf(saved), widthOf(saved), (a, b) => check([a, b], [resumed(withWidths(twoStreets([1, 1, 1, 1], []), [a, b]))])),
      { examples: [[NaN, Infinity], [-Infinity, undefined]], numRuns: 300 },
    )
  })

  it('propriété : à l’ouverture et à la reprise, le stationnement est absent ou a deux côtés et une source connus', async () => {
    const check = (parkings: unknown[], read: ReturnType<typeof resumed>[]) => {
      const expected = withParkings(twoStreets([1, 1, 1, 1], []), parkings).segments.map(repairedParking)
      for (const net of read) expect(net.segments).toStrictEqual(expected)
    }
    await fc.assert(
      fc.property(parkingOf(raw), parkingOf(raw), (a, b) => {
        const net = written(withParkings(twoStreets([1, 1, 1, 1], []), [a, b]))
        check((net.segments as Record<string, unknown>[]).map((sg) => sg.parking), [...opened(net), resumed(net)])
      }),
      { examples: [[{}, 'x'], [{ left: 'parallel' }, { left: 'diagonal', right: 'none', source: 'zzz' }], [{ source: 'edited' }, { left: 'none', right: 'perpendicular' }]], numRuns: 300 },
    )
    // Only the browser save can hold these.
    await fc.assert(
      fc.property(parkingOf(saved), parkingOf(saved), (a, b) => check([a, b], [resumed(withParkings(twoStreets([1, 1, 1, 1], []), [a, b]))])),
      { numRuns: 300 },
    )
  })

  /**
   * The capacity of each car link by result slot, every node signalled and the HCM adjustments on. The lowest saturation
   * flow keeps each link under the capacity of its class, which would hide the parking factor.
   */
  const adjustedCapacities = (read: ReturnType<typeof resumed>) => {
    const graph = buildGraph(applyEdits(read, []), 'car', undefined, undefined, { ...DEFAULT_DEMAND.hcm, adjust: 1, baseSaturation: PARAM_LIMITS['hcm.baseSaturation'].min })
    return Object.fromEntries([...graph.slot].map((slot, i) => [slot, graph.capacity[i]]))
  }
  /** Two streets closed by a third one without parking: a signal only works where two streets meet, so every direction arrives at one. */
  const signalled = (lanes: unknown[], parkings: unknown[]) => {
    const net = withParkings(twoStreets(lanes, [{ node: 0 }, { node: 1 }, { node: 2 }]), parkings)
    const closing = { ...streetOf(1, {}), id: 2, from: 2, to: 0, coords: [[nodes[2].lon, nodes[2].lat], [nodes[0].lon, nodes[0].lat]] }
    return { ...net, segments: [...net.segments, closing] }
  }

  it('propriété : un stationnement illisible donne les mêmes capacités qu’un stationnement absent', async () => {
    const unreadable = parkingOf(raw).filter((p) => !('parking' in repairedParking(written({ parking: p }))))
    const bare = adjustedCapacities(resumed(written(signalled([1, 1, 1, 1], []))))
    await fc.assert(
      fc.property(unreadable, unreadable, (a, b) => {
        const net = written(signalled([1, 1, 1, 1], [a, b]))
        for (const read of [...opened(net), resumed(net)]) expect(adjustedCapacities(read)).toStrictEqual(bare)
      }),
      { examples: [[{}, 'x'], [5, true], [{ left: 'parallel' }, { source: 'edited' }], [{ left: 'zzz', right: 'none', source: 'osm' }, null]], numRuns: 200 },
    )
  })

  it('propriété : à double sens, chaque sens lit son côté droit de marche ; à sens unique, l’un ou l’autre côté compte', async () => {
    const lanes = fc.constantFrom([1, 1], [1, 0], [0, 1])
    const street = fc.tuple(lanes, writtenParking)
    await fc.assert(
      fc.property(street, street, (a, b) => {
        const streets = [a, b]
        const counts = streets.map(([c]) => c)
        const read = resumed(written(signalled(counts.flat(), streets.map(([, p]) => p))))
        const without = adjustedCapacities(resumed(written(signalled(counts.flat(), []))))
        const slowed = Object.entries(adjustedCapacities(read)).map(([slot, capacity]) => [slot, capacity < without[slot]])
        const expected = Object.keys(without).map((slot) => {
          const [[forward, backward], parking] = streets[Number(slot) >> 1] ?? [[1, 1], undefined]
          const oneWay = !forward || !backward
          const curb = oneWay ? [parking?.left, parking?.right] : [Number(slot) % 2 ? parking?.left : parking?.right]
          return [slot, curb.some((s) => s !== undefined && s !== 'none')]
        })
        expect(slowed).toStrictEqual(expected)
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : après réparation, tout lien auto d’au moins 0,001 voie a une capacité finie au-dessus de 0, avec ou sans ajustement HCM', async () => {
    const lanes = fc.oneof(fc.constant(0), fc.double({ min: 1e-3, noNaN: true, noDefaultInfinity: true }))
    const limited = (key: keyof typeof PARAM_LIMITS) => fc.double({ min: PARAM_LIMITS[key].min, max: PARAM_LIMITS[key].max, noNaN: true })
    const hcm = fc.record({
      adjust: fc.constantFrom(0, 1),
      baseSaturation: limited('hcm.baseSaturation'),
      referenceLaneWidthM: limited('hcm.referenceLaneWidthM'),
      parkingManeuversPerHour: limited('hcm.parkingManeuversPerHour'),
    })
    await fc.assert(
      fc.property(
        fc.tuple(lanes, lanes, lanes, lanes),
        fc.tuple(widthOf(raw), widthOf(raw)),
        fc.tuple(writtenParking, writtenParking),
        fc.array(signalOf(raw), { maxLength: 3 }),
        hcm,
        (counts, widths, parkings, signals, values) => {
          const base = withWidths(twoStreets(counts, [{ node: 1 }, ...signals]), widths)
          const net = written(withParkings(base, parkings))
          for (const read of [...opened(net), resumed(net)]) {
            const graph = buildGraph(applyEdits(read, []), 'car', undefined, undefined, { ...DEFAULT_DEMAND.hcm, ...values })
            expect(graph.nLinks).toBe(counts.filter((n) => n > 0).length)
            expect([...graph.capacity].filter((v) => !(Number.isFinite(v) && v > 0))).toEqual([])
          }
        },
      ),
      { numRuns: 300 },
    )
  })

  it('propriété : à l’ouverture d’un secteur et d’un groupe, voies illisibles à 0, largeurs, stationnements et feux illisibles réparés ou retirés, le reste identique', async () => {
    await fc.assert(
      fc.property(anyNet, (net) => {
        const expected = {
          segments: (net.segments as Record<string, unknown>[]).map(repairedWidth).map(repairedParking).map((sg: Record<string, unknown>) => ({ ...sg, lanesForward: readableLanes(sg.lanesForward) ? sg.lanesForward : 0, lanesBackward: readableLanes(sg.lanesBackward) ? sg.lanesBackward : 0 })),
          signals: expectedSignals(net.signals),
        }
        for (const read of opened(net)) expect({ segments: read.segments, signals: read.signals }).toStrictEqual(expected)
      }),
      {
        examples: [[netOf([streetOf(0, { lanesForward: -1, lanesBackward: -1 })], [null, { node: 1, cycleS: -1, mainGreenShare: 2 }]) as never]],
        numRuns: 300,
      },
    )
  })

  const anyClass = fc.constantFrom(...(Object.keys(ROAD_CLASSES) as RoadClass[]))

  it('propriété : à l’ouverture et à la reprise, une classe sans autos n’a ni voie d’auto ni voie de virage', async () => {
    const count = fc.oneof(fc.constantFrom(0, 1, 8), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }))
    const turns = fc.option(fc.record({ left: fc.nat(3), through: fc.nat(3), right: fc.nat(3), source: fc.constantFrom('osm', 'default', 'edit') }), { nil: undefined })
    const anyStreet = fc.record({ roadClass: anyClass, lanesForward: count, lanesBackward: count, turnLanesForward: turns, turnLanesBackward: turns })
    await fc.assert(
      fc.property(anyStreet, anyStreet, (a, b) => {
        const net = written(netOf([streetOf(0, a), streetOf(1, b)], []))
        const expected = (net.segments as Record<string, unknown>[]).map((sg) => {
          if (ROAD_CLASSES[sg.roadClass as RoadClass].cars) return sg
          const { turnLanesForward: _forward, turnLanesBackward: _backward, ...rest } = sg
          return { ...rest, lanesForward: 0, lanesBackward: 0 }
        })
        for (const read of [...opened(net), resumed(net)]) expect(read.segments).toStrictEqual(expected)
      }),
      {
        examples: [[{ roadClass: 'cycleway', lanesForward: 1, lanesBackward: 0, turnLanesForward: { left: 1, through: 1, right: 1, source: 'osm' }, turnLanesBackward: undefined }, { roadClass: 'residential', lanesForward: 1, lanesBackward: 1, turnLanesForward: undefined, turnLanesBackward: undefined }]],
      },
    )
  })

  it('propriété : les voies écrites sur une piste cyclable ne relèvent pas la borne des modifications, et le projet ouvert se rouvre', async () => {
    const lanes = fc.integer({ min: 1, max: 20 })
    await fc.assert(
      fc.property(lanes, lanes, lanes, (onPath, onStreet, asked) => {
        const net = netOf([streetOf(0, { roadClass: 'cycleway', lanesForward: onPath, lanesBackward: onPath }), streetOf(1, { lanesForward: onStreet, lanesBackward: onStreet })], [])
        const edits: Edit[] = [{ kind: 'lanes', segId: 1, lanes: asked }]
        const text = wrap({ ...project, sectors: [{ ...sector, edits, network: net }] })
        const unit = structuredClone({ edits, network: net }) as unknown as Sector
        repairSavedSpeeds(unit)
        // 5 lanes on a motorway is the widest class, and a street imported with 1.5 lanes goes up to 5.5.
        if (asked <= onStreet || asked < 6) {
          const read = parseProject(text)
          expect(parseProject(serializeProject(read))).toEqual(read)
          expect(unit.edits).toEqual(edits)
        } else {
          expect(() => parseProject(text)).toThrow('Secteur 1 : modification illisible.')
          expect(unit.edits).toEqual([])
        }
      }),
      { examples: [[8, 1, 8]] },
    )
  })

  it('propriété : un réseau écrit par l’import reste inchangé', async () => {
    const lanes = fc.oneof(fc.constant(0), fc.double({ min: 1, max: 40, noNaN: true }))
    const signal = fc.record({ node: fc.nat(2), cycleS: fc.constant(90), mainGreenShare: fc.constant(0.6), source: fc.constantFrom('osm', 'montreal') })
    // The import writes no field when it knows no width.
    const width = fc.option(fc.double({ min: 2.4, max: 4.8, noNaN: true }), { nil: undefined })
    await fc.assert(
      fc.property(fc.tuple(lanes, lanes, lanes, lanes), fc.tuple(width, width), fc.tuple(writtenParking, writtenParking), fc.array(signal, { maxLength: 3 }), ([a, b, c, d], widths, parkings, signals) => {
        const net = written(withParkings(withWidths(twoStreets([a, b, c, d], signals), widths), parkings))
        for (const read of [...opened(net), resumed(net)]) expect({ segments: read.segments, signals: read.signals }).toStrictEqual({ segments: net.segments, signals: net.signals })
      }),
      { examples: [[[1, 1, 1, 1], [2.4, 4.8], [{ left: 'parallel', right: 'none', source: 'edited' }, undefined], []]], numRuns: 200 },
    )
  })

  it('propriété : la réparation est idempotente, et l’ouverture et la reprise donnent le même réseau', async () => {
    await fc.assert(
      fc.property(anyNet, (net) => {
        const source = opened(net)[0]
        const once = resumed(net)
        expect(resumed(once)).toStrictEqual(once)
        expect({ segments: once.segments, signals: once.signals }).toStrictEqual({ segments: source.segments, signals: source.signals })
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : après réparation et modifications acceptées, voies, capacités et volumes de bord finis et positifs ou nuls', async () => {
    const lanes = fc.oneof(saved, fc.constantFrom(1e36, Number.MAX_VALUE), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }))
    const change = fc.oneof(
      fc.record({ kind: fc.constant('lanes'), segId: fc.nat(1), lanes }),
      fc.record({ kind: fc.constant('direction'), segId: fc.nat(1), direction: fc.constantFrom('both', 'forward', 'backward') }),
      fc.record({ kind: fc.constant('add'), segId: fc.constant(1_000_000), from: fc.constant(0), to: fc.constant(2), roadClass: fc.constant('residential'), lanes, speedKmh: fc.constant(40) }),
    )
    await fc.assert(
      fc.property(fc.tuple(lanes, lanes, lanes, lanes), fc.array(change, { maxLength: 4 }), fc.array(signalOf(saved), { maxLength: 3 }), (counts, edits, signals) => {
        const unit = { edits: structuredClone(edits), network: structuredClone(twoStreets(counts, signals)) } as unknown as Sector
        repairSavedSpeeds(unit)
        repairSignals(unit.network)
        const scenario = applyEdits(unit.network, unit.edits)
        const graph = buildGraph(scenario, 'car')
        const numbers = [
          ...scenario.segments.flatMap((sg) => [sg.lanesForward, sg.lanesBackward]),
          ...graph.capacity,
          ...graph.lanes,
          ...graph.leftLanes,
          ...[...edgeVolumes(scenario, DEFAULT_DEMAND).values()].map((v) => v.daily),
        ]
        expect(numbers.filter((v) => !(Number.isFinite(v) && v >= 0))).toEqual([])
      }),
      { examples: [[[Infinity, -1, NaN, 1], [{ kind: 'lanes', segId: 0, lanes: Infinity }], []], [[1e36, 1, 1, 1], [], []]], numRuns: 300 },
    )
  })

  it('propriété : tout lien auto d’un fichier ou de la sauvegarde a une capacité et des voies au-dessus de 0', async () => {
    const positive = fc.oneof(fc.double({ min: 0, minExcluded: true, noNaN: true, noDefaultInfinity: true }), fc.double({ min: 0, minExcluded: true, max: 1e-3, noNaN: true }), fc.constantFrom(Number.MIN_VALUE, 1e-50, 1e-47, 1e-3, 1))
    const lanes = fc.oneof(fc.constant(0), positive)
    // A file refuses a change wider than the app can set: the top of that range is tested elsewhere.
    const edited = fc.oneof(fc.double({ min: 0, minExcluded: true, max: 1, noNaN: true }), fc.constantFrom(Number.MIN_VALUE, 1e-50, 1e-3, 1))
    const change = fc.oneof(
      fc.record({ kind: fc.constant('lanes' as const), segId: fc.nat(1), lanes: edited }),
      fc.record({ kind: fc.constant('add' as const), segId: fc.constant(1_000_000), from: fc.constant(0), to: fc.constant(2), roadClass: fc.constant('residential' as const), lanes: edited, speedKmh: fc.constant(40) }),
    )
    const stop = fc.record({ node: fc.constantFrom(1, 2), segIds: fc.subarray([0, 1]), yield: fc.boolean() })
    const parked = { left: 'parallel', right: 'parallel', source: 'osm' }
    await fc.assert(
      fc.property(fc.tuple(lanes, lanes, lanes, lanes), fc.array(change, { maxLength: 2 }), fc.array(signalOf(raw), { maxLength: 3 }), fc.array(stop, { maxLength: 2 }), fc.boolean(), ([a, b, c, d], drawn, signals, stops, parking) => {
        const edits = written(drawn)
        const extra = parking ? { parking: parked } : {}
        const segments = [streetOf(0, { lanesForward: a, lanesBackward: b, ...extra }), streetOf(1, { lanesForward: c, lanesBackward: d, ...extra })]
        const net = written({ ...netOf(segments, signals), stops })
        const save = { edits: structuredClone(edits), network: structuredClone(net) } as unknown as Sector
        repairSavedSpeeds(save)
        repairSignals(save.network)
        const file = parseProject(serializeProject({ ...project, sectors: [{ ...sectorAt({ x: 1, y: 2 }), network: net, edits } as unknown as Sector], groups: [], activeId: null })).sectors[0]
        expect([file.edits, save.edits]).toStrictEqual([edits, edits])
        // `opened` adds the network of a group.
        for (const unit of [file, save, ...opened(net).map((read) => ({ network: read, edits: file.edits }))]) {
          const scenario = applyEdits(unit.network, unit.edits)
          const graph = buildGraph(scenario, 'car')
          expect(graph.nLinks).toBe(scenario.segments.flatMap((sg) => [sg.lanesForward, sg.lanesBackward]).filter((n) => n > 0).length)
          expect([...graph.capacity, ...graph.lanes].filter((v) => !(v > 0))).toEqual([])
        }
      }),
      { examples: [[[1e-50, 1e-50, 1, 1], [], [], [], false], [[1, 1, 1, 1], [{ kind: 'lanes', segId: 0, lanes: 1e-50 }], [], [], true], [[1, 1, 1, 1], [{ kind: 'add', segId: 1_000_000, from: 0, to: 2, roadClass: 'residential', lanes: 1e-50, speedKmh: 40 }], [], [], false]], numRuns: 300 },
    )
  })

  it('propriété : avec les feux réparés, parts de vert et de virage entre 0 et 1, début du vert fini', async () => {
    await fc.assert(
      fc.property(fc.array(signalOf(saved), { maxLength: 4 }), (signals) => {
        const read = resumed(twoStreets([1, 1, 1, 1], signals))
        for (const approaches of signalApproaches(applyEdits(read, [])).values()) {
          for (const { green, left, start } of approaches.values()) {
            expect(within(green, 0, 1) && within(left, 0, 1) && Number.isFinite(start)).toBe(true)
          }
        }
      }),
      { examples: [[[{ node: 1, cycleS: -1, mainGreenShare: 0.6 }]], [[{ node: 1, cycleS: 0, mainGreenShare: 2 }]], [[null]]], numRuns: 300 },
    )
  })
})

describe('identifiants des tronçons d’un fichier de projet', () => {
  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const UNITS = ['Secteur 1', 'Groupe 1'] as const
  type Unit = (typeof UNITS)[number]
  const unit = fc.constantFrom(...UNITS)
  const NOT_OBJECTS: unknown[] = [null, 5, 'x', true, [], [{ id: 0 }]]

  /** `count` streets end to end, numbered by their place. */
  const chain = (count: number) => ({
    nodes: Array.from({ length: count + 1 }, (_, i) => ({ lon: -73.6 + i * 0.001, lat: 45.5, gateway: false })),
    segments: Array.from({ length: count }, (_, i): Record<string, unknown> => ({
      id: i, from: i, to: i + 1, coords: [[-73.6 + i * 0.001, 45.5], [-73.6 + (i + 1) * 0.001, 45.5]], wayId: i + 1, name: `Rue ${i}`,
      roadClass: 'residential', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 40, bike: 'none', bikeContraflow: false,
    })),
  })
  /** A file of two sectors and their group, with these streets and changes in one sector or in the group. */
  const fileWith = (streets: object, u: Unit, edits: unknown[] = []) => {
    const put = <T extends { network: object }>(holder: T, label: Unit) => (label === u ? { ...holder, network: { ...holder.network, ...streets }, edits } : holder)
    return wrap({ ...project, sectors: [put(sectorAt(tiles[0]), 'Secteur 1'), sectorAt(tiles[1])], groups: [put(groupOf(tiles, { edits: [] }), 'Groupe 1')] }, 2)
  }
  const unitOf = (p: Project, u: Unit) => (u === 'Secteur 1' ? p.sectors[0] : p.groups[0])
  const places = (list: unknown[]) => list.map((_, i) => i)
  const idsOf = (list: { id: unknown }[]) => list.map((sg) => sg.id)

  const ABSENT = Symbol('absent')
  /** Repeated, shifted, missing, non whole and textual ids. */
  const anyId = fc.oneof(fc.constant<unknown>(ABSENT), fc.nat({ max: 8 }), fc.integer(), fc.double(), fc.nat({ max: 8 }).map(String), fc.jsonValue())
  const numbered = (ids: unknown[]) => {
    const streets = chain(ids.length)
    for (const [i, id] of ids.entries()) {
      if (id === ABSENT) delete streets.segments[i].id
      else streets.segments[i].id = id
    }
    return streets
  }
  /** Cuts of a street (`node`), each followed or not by a new street to the new point (`add`). */
  const changes = fc.array(fc.record({ on: fc.nat({ max: 12 }), add: fc.boolean() }), { maxLength: 5 }).map((list) =>
    list.flatMap(({ on, add }, k): Edit[] => {
      const ref = 1_000_000 + k * 10
      const cut: Edit = { kind: 'node', ref, lon: -73.6 + (on + 0.5) * 0.001, lat: 45.5, onSeg: on }
      return add ? [cut, { kind: 'add', segId: ref + 5, from: 0, to: ref, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 }] : [cut]
    }),
  )

  it('propriété : chaque tronçon ressort avec sa place pour identifiant, aussi après les coupes et les ajouts', async () => {
    await fc.assert(
      fc.property(fc.array(anyId, { minLength: 1, maxLength: 6 }), unit, changes, (ids, u, edits) => {
        const read = unitOf(parseProject(fileWith(numbered(ids), u, edits)), u)
        expect(idsOf(read.network.segments)).toEqual(places(ids))
        const { segments } = applyEdits(read.network, read.edits)
        expect(idsOf(segments)).toEqual(places(segments))
        // A change still reaches the street of its place.
        expect(segments.slice(0, ids.length).map((sg) => sg.name)).toEqual(ids.map((_, i) => `Rue ${i}`))
      }),
      { examples: [[[7, 7], 'Secteur 1', []], [[1, 2], 'Groupe 1', []], [[ABSENT], 'Secteur 1', []], [[0.5], 'Secteur 1', []], [['0'], 'Groupe 1', []]] },
    )
  })

  it('refuse un tronçon qui n’est pas un objet, en nommant le secteur ou le groupe', () => {
    for (const u of UNITS) {
      for (const value of NOT_OBJECTS) expect(() => parseProject(fileWith({ ...chain(2), segments: [chain(1).segments[0], value] }, u))).toThrow(`${u} : réseau illisible (segments).`)
    }
  })

  it('propriété : une entrée qui n’est pas un objet, à toute place, fait refuser le fichier', async () => {
    const notObject = fc.jsonValue().filter((v) => typeof v !== 'object' || v === null || Array.isArray(v))
    await fc.assert(
      fc.property(notObject, fc.nat({ max: 3 }), unit, (value, at, u) => {
        const streets = chain(3)
        const segments = streets.segments.toSpliced(at, 0, value as unknown as Record<string, unknown>)
        expect(() => parseProject(fileWith({ ...streets, segments }, u))).toThrow(`${u} : réseau illisible (segments).`)
      }),
    )
  })

  it('propriété : un réseau numéroté par ses places ressort inchangé, et une seconde réparation ne change rien', async () => {
    await fc.assert(
      fc.property(fc.array(anyId, { maxLength: 6 }), unit, (ids, u) => {
        const written = fileWith(chain(ids.length), u)
        expect(unitOf(parseProject(written), u).network).toEqual(unitOf(JSON.parse(written).project, u).network)
        const opened = parseProject(fileWith(numbered(ids), u))
        expect(parseProject(serializeProject(opened))).toEqual(opened)
        const saved = structuredClone({ ...unitOf(opened, u), network: { ...unitOf(opened, u).network, ...numbered(ids) } }) as unknown as Sector
        repairSavedSpeeds(saved)
        const once = structuredClone(saved)
        repairSavedSpeeds(saved)
        expect(saved).toEqual(once)
        expect(idsOf(saved.network.segments)).toEqual(places(ids))
      }),
    )
  })

  it('garde tel quel un réseau importé d’OpenStreetMap', () => {
    const way = (id: number, nodes: number[], points: [number, number][]) => ({ type: 'way' as const, id, nodes, geometry: points.map(([lon, lat]) => ({ lon, lat })), tags: { highway: 'residential' } })
    const imported = buildNetwork(
      { elements: [way(1, [1, 2, 3], [[-73.601, 45.5], [-73.6, 45.5], [-73.599, 45.5]]), way(2, [4, 2, 5], [[-73.6, 45.499], [-73.6, 45.5], [-73.6, 45.501]])] },
      [-73.61, 45.49, -73.59, 45.51],
    )
    expect(imported.segments.length).toBeGreaterThan(1)
    expect(idsOf(imported.segments)).toEqual(places(imported.segments))
    for (const u of UNITS) {
      const streets = { nodes: imported.nodes, segments: imported.segments }
      expect(unitOf(parseProject(fileWith(streets, u)), u).network.segments).toEqual(JSON.parse(JSON.stringify(imported.segments)))
    }
  })
})

describe('pedestrian crossings of a project file', () => {
  const tiles: Tile[] = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  /** A file of two sectors and their group, with these crossings in one sector and in the group. */
  const fileWith = (crossings: unknown) => {
    const put = <T extends { network: object }>(u: T) => ({ ...u, network: { ...u.network, crossings } })
    return wrap({ ...project, sectors: [put(sectorAt(tiles[0])), sectorAt(tiles[1])], groups: [put(groupOf(tiles))] }, 2)
  }
  const networksOf = (p: Project) => [p.sectors[0].network, p.groups[0].network]
  const good: Crossing = { at: [-73.6, 45.5], kind: 'marked', signalised: true, segId: 2 }
  const bare = { at: good.at, signalised: false, segId: -1 }

  const degrees = fc.tuple(fc.double({ min: -180, max: 180, noNaN: true }), fc.double({ min: -90, max: 90, noNaN: true }))
  const index = fc.oneof(fc.constant(-1), fc.nat())
  /** A `Crossing` as `JSON.parse` gives it back: no `-0`, and no `kind` key when unmapped. */
  const valid = fc
    .record({ at: degrees, kind: fc.string(), signalised: fc.boolean(), segId: index }, { requiredKeys: ['at', 'signalised', 'segId'] })
    .map((c): Crossing => JSON.parse(JSON.stringify(c)))
  /** A crossing with any JSON value in some of its fields, so that the repairs of an entry are reached. */
  const damaged = fc
    .tuple(valid, fc.record({ at: fc.jsonValue(), kind: fc.jsonValue(), signalised: fc.jsonValue(), node: fc.jsonValue(), segId: fc.jsonValue() }, { requiredKeys: [] }))
    .map(([c, bad]): unknown => ({ ...c, ...bad }))
  const entry = fc.oneof<fc.Arbitrary<unknown>[]>(valid, damaged, fc.jsonValue())
  const anyCrossings = fc.oneof<fc.Arbitrary<unknown>[]>(fc.jsonValue(), fc.array(entry, { maxLength: 6 }))

  it.each([null, {}, 'abc', 5, false])('drops a list of crossings that is %j', (crossings) => {
    for (const network of networksOf(parseProject(fileWith(crossings)))) expect(network).not.toHaveProperty('crossings')
  })

  it('keeps a missing list of crossings missing, and an empty one empty', () => {
    for (const network of networksOf(parseProject(fileWith(undefined)))) expect(network).not.toHaveProperty('crossings')
    for (const network of networksOf(parseProject(fileWith([])))) expect(network.crossings).toEqual([])
  })

  it('drops each crossing that is not an object with a point in degrees', () => {
    const at = [undefined, null, 'abc', {}, [], [1], [1, 2, 3], ['-73.6', 45.5], [181, 45], [-181, 45], [-73, 91], [-73, -91]]
    const bad = [null, 5, 'abc', [], { signalised: true, segId: 0 }, ...at.map((v) => ({ ...good, at: v }))]
    for (const network of networksOf(parseProject(fileWith([...bad, good])))) expect(network.crossings).toStrictEqual([good])
  })

  it('repairs the unreadable fields of a crossing', () => {
    const crossings = [
      { ...good, kind: 5, signalised: 'yes', segId: 1.5 },
      { at: good.at, kind: null },
    ]
    for (const network of networksOf(parseProject(fileWith(crossings)))) expect(network.crossings).toStrictEqual([bare, bare])
  })

  it('propriété : le champ node d’un ancien fichier est retiré, quelle que soit sa valeur, sans avis', async () => {
    const old = fc.array(fc.tuple(valid, fc.oneof(index, fc.jsonValue())), { maxLength: 6 })
    await fc.assert(
      fc.property(old, (list) => {
        const plain = list.map(([c]) => c)
        // Same file read with and without the field: nothing else differs, notices included.
        expect(parseProject(fileWith(list.map(([c, node]) => ({ ...c, node }))))).toStrictEqual(parseProject(fileWith(plain)))
        for (const network of networksOf(parseProject(fileWith(list.map(([c, node]) => ({ ...c, node })))))) expect(network.crossings).toStrictEqual(plain)
      }),
    )
  })

  it('propriété : toute valeur JSON dans les passages ouvre le fichier, qui se dessine et se résume', async () => {
    await fc.assert(
      fc.property(anyCrossings, (crossings) => {
        for (const network of networksOf(parseProject(fileWith(crossings)))) {
          crossingFeatures(network.crossings, network.segments)
          crossingSummary(network.crossings)
        }
      }),
    )
  })

  it('propriété : des passages valides ressortent identiques de l’écriture puis de la lecture', async () => {
    await fc.assert(
      fc.property(fc.array(valid, { maxLength: 6 }), (crossings) => {
        const opened = parseProject(fileWith(crossings))
        for (const network of networksOf(parseProject(serializeProject(opened)))) expect(network.crossings).toStrictEqual(crossings)
      }),
    )
  })

  it('propriété : réparer deux fois donne le même résultat qu’une fois', async () => {
    await fc.assert(
      fc.property(anyCrossings, (crossings) => {
        const holder = structuredClone({ crossings })
        repairCrossings(holder)
        const once = structuredClone(holder)
        repairCrossings(holder)
        expect(holder).toStrictEqual(once)
      }),
    )
  })

  it('propriété : les entrées gardées conservent leur ordre, avec un point dessiné par entrée', async () => {
    // Each entry carries its place, so the kept ones can be told apart.
    const marked = fc.array(entry, { maxLength: 8 }).map((list) => list.map((c, place) => (typeof c === 'object' && c !== null && !Array.isArray(c) ? { ...c, place } : c)))
    await fc.assert(
      fc.property(marked, (list) => {
        const readable = (c: unknown) => {
          const at = (c as { at?: unknown } | null)?.at
          return !Array.isArray(c) && Array.isArray(at) && at.length === 2 && at.every((v, k) => typeof v === 'number' && Math.abs(v) <= [180, 90][k])
        }
        const [network] = networksOf(parseProject(fileWith(list)))
        const places = (items: unknown[]) => items.map((c) => (c as { place: number }).place)
        expect(places(network.crossings!)).toEqual(places(list.filter(readable)))
        expect(crossingFeatures(network.crossings, network.segments).map((f) => f.geometry.coordinates)).toEqual(network.crossings!.map((c) => c.at))
      }),
    )
  })
})

describe('références du réseau d’un fichier de projet', () => {
  const LON = -73.6
  const LAT = 45.5
  const at = (i: number): [number, number] => [LON + i * 0.002, LAT]
  const street = (id: number) => ({ id, from: id, to: id + 1, coords: [at(id), at(id + 1)], wayId: id + 1, name: `Rue ${id}`, roadClass: 'residential', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 40, bike: 'none', bikeContraflow: false })
  /** 3 nodes, 2 streets, and one valid entry of each list that refers to them. */
  const base = () => ({
    ...network,
    nodes: [0, 1, 2].map((i) => ({ lon: at(i)[0], lat: LAT, gateway: i !== 1 })),
    segments: [street(0), street(1)],
    signals: [{ node: 1, cycleS: 90, mainGreenShare: 0.6 }],
    stops: [{ node: 2, segIds: [1], yieldSegIds: [1] }],
    turnBans: [{ node: 1, fromSeg: 0, toSeg: 1 }],
    rightOnRed: [{ node: 1, allowed: false }],
    bbox: [LON - 0.01, LAT - 0.01, LON + 0.01, LAT + 0.01],
  })
  type Net = ReturnType<typeof base>
  type Unit = 'Secteur 1' | 'Groupe 1'
  const UNITS: Unit[] = ['Secteur 1', 'Groupe 1']
  const unitName = fc.constantFrom(...UNITS)
  const tiles: Tile[] = [{ x: 1, y: 2 }, { x: 2, y: 2 }]

  const fileWith = (net: object, u: Unit) => {
    const group = groupOf(tiles, { edits: [] })
    const sectors = tiles.map((t) => sectorAt(t))
    if (u === 'Secteur 1') return wrap({ ...project, sectors: [{ ...sectors[0], network: net }, sectors[1]] })
    return wrap({ ...project, sectors, groups: [{ ...group, network: { ...net, bbox: group.network.bbox, cells: group.network.cells } }] }, 2)
  }
  const open = (net: object, u: Unit) => {
    const read = parseProject(fileWith(net, u))
    return u === 'Secteur 1' ? read.sectors[0] : read.groups![0]
  }
  /** What the file opens to, or null when it is refused with the message about the streets. */
  const tryOpen = (net: object, u: Unit) => {
    try {
      return open(net, u)
    } catch (error) {
      expect((error as Error).message).toBe(`${u} : réseau illisible (segments).`)
      return null
    }
  }
  /** A new intersection on each street, a bend on each, and a new road: what reads the streets and their shape. */
  const EDITS: Edit[] = [
    { kind: 'node', ref: 1_000_000, lon: LON + 0.001, lat: LAT, onSeg: 0 },
    { kind: 'reshape', segId: 1, via: [[LON + 0.003, LAT + 0.001]] },
    { kind: 'node', ref: 1_000_002, lon: LON + 0.003, lat: LAT, onSeg: 1 },
    { kind: 'add', segId: 1_000_004, from: 1_000_000, to: 1_000_002, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 },
  ]
  const PLANS = `longitude,latitude,cycle_s,vert_principal_pct\n${at(1)[0]},${LAT},90,60`
  const compute = (net: Sector['network']) => {
    for (const edits of [[], EDITS]) {
      const applied = applyEdits(net, edits)
      buildGraph(applied, 'car')
      buildGraph(applied, 'bike')
      planSignalEdits(applied, PLANS)
      shownSignals(applied)
      controlHandles(applied, 'addStop')
      controlHandles(applied, 'addSignal')
      const { result } = simulate({ scenarioKey: 'k', network: net, edits, params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false })
      buildReport({ sector: { ...sectorAt(tiles[0]), network: net, edits } as unknown as Sector, scenario: result, base: result, params: DEFAULT_DEMAND, calibrate: false, now: new Date(0) })
    }
  }

  const withStreet = (change: object | null) => (net: Net) => ({ ...net, segments: [change === null ? {} : { ...net.segments[0], ...change }, net.segments[1]] })
  const set = (key: string, value: unknown) => (net: Net) => ({ ...net, [key]: value })
  /** The table of counterexamples of the issue. */
  const REFUSED: [string, (net: Net) => object][] = [
    ['from: 9', withStreet({ from: 9 })],
    ['to: -1', withStreet({ to: -1 })],
    ['from: 0.5', withStreet({ from: 0.5 })],
    ['from: "length"', withStreet({ from: 'length' })],
    ['from: "0"', withStreet({ from: '0' })],
    ['{}', withStreet(null)],
    ['sans coords', withStreet({ coords: undefined })],
    ['coords avec null', withStreet({ coords: [at(0), null, at(1)] })],
    ['coords vide', withStreet({ coords: [] })],
    ['coords [null, null]', withStreet({ coords: [null, null] })],
    ['coords textuel', withStreet({ coords: 'ab' })],
  ]
  const REPAIRED: [string, (net: Net) => object, string, unknown][] = [
    ['arrêt segIds: [5]', set('stops', [{ node: 0, segIds: [5] }]), 'stops', [{ node: 0, segIds: [] }]],
    ['arrêt segIds: 5', set('stops', [{ node: 1, segIds: 5 }]), 'stops', []],
    ['arrêt sans segIds', set('stops', [{ node: 1 }]), 'stops', []],
    ['stops: [null]', set('stops', [null]), 'stops', []],
    ['turnBans: [null]', set('turnBans', [null]), 'turnBans', []],
    ['rightOnRed: [null]', set('rightOnRed', [null]), 'rightOnRed', []],
    ['rightOnRed: 5', set('rightOnRed', 5), 'rightOnRed', undefined],
    ['signals: [{ node: 9 }]', set('signals', [{ node: 9, cycleS: 90, mainGreenShare: 0.6 }]), 'signals', []],
    ['yieldSegIds: 5', set('stops', [{ node: 2, segIds: [1], yieldSegIds: 5 }]), 'stops', [{ node: 2, segIds: [1] }]],
  ]

  it.each(REFUSED)('refuse le tronçon %s dans un secteur comme dans un groupe', (_, change) => {
    for (const u of UNITS) expect(() => open(change(base()), u)).toThrow(`${u} : réseau illisible (segments).`)
  })

  it.each(REPAIRED)('répare %s, puis le calcul passe', (_, change, key, expected) => {
    for (const u of UNITS) {
      const { network: read } = open(change(base()), u)
      expect(read[key as keyof typeof read]).toEqual(expected)
      expect(() => compute(read)).not.toThrow()
    }
  })

  const place = fc.oneof(fc.integer({ min: -2, max: 6 }), fc.constantFrom<unknown>(0.5, '0', 'length', null, {}, [], 1_000_000, 1_000_001))
  const point = fc.oneof({ weight: 5, arbitrary: fc.constantFrom<unknown>(at(0), at(1), at(2)) }, { weight: 1, arbitrary: fc.constantFrom<unknown>(null, [], [LON], ['a', 'b'], 5, [1e300, 0]) })
  const shape = fc.oneof({ weight: 5, arbitrary: fc.array(point, { maxLength: 4 }) }, { weight: 1, arbitrary: fc.constantFrom<unknown>(undefined, null, 'ab', 5, {}) })
  const places = fc.oneof(fc.array(place, { maxLength: 3 }), place)
  const maybe = <T>(arbitrary: fc.Arbitrary<T>) => fc.option(arbitrary, { nil: undefined, freq: 3 })
  /** A network whose references are changed at random, in any list. */
  const anyNetwork = fc
    .record({
      from: maybe(place),
      to: maybe(place),
      coords: maybe(shape),
      signal: maybe(fc.record({ node: place, cycleS: fc.constant(90), mainGreenShare: fc.constant(0.6) })),
      stop: maybe(fc.record({ node: place, segIds: places, yieldSegIds: places }, { requiredKeys: ['node'] })),
      ban: maybe(fc.record({ node: place, fromSeg: place, toSeg: place })),
      red: maybe(fc.record({ node: place, allowed: fc.boolean() })),
    })
    .map(({ from, to, coords, signal, stop, ban, red }) => {
      const net = base() as Record<string, any>
      Object.assign(net.segments[0], from === undefined ? {} : { from }, to === undefined ? {} : { to }, coords === undefined ? {} : { coords })
      for (const [key, entry] of [['signals', signal], ['stops', stop], ['turnBans', ban], ['rightOnRed', red]] as const) if (entry !== undefined) net[key].push(entry)
      return net as Net
    })

  const isPlace = (v: unknown, length: number) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < length
  const expectInRange = (net: Sector['network']) => {
    const node = (v: unknown) => expect(isPlace(v, net.nodes.length)).toBe(true)
    const seg = (v: unknown) => expect(isPlace(v, net.segments.length)).toBe(true)
    for (const sg of net.segments) {
      node(sg.from)
      node(sg.to)
      expect(sg.coords.length).toBeGreaterThanOrEqual(2)
      for (const p of sg.coords) expect(p.length === 2 && p.every(Number.isFinite)).toBe(true)
    }
    for (const e of [...net.signals, ...net.stops, ...net.turnBans, ...(net.rightOnRed ?? [])]) node(e.node)
    for (const st of net.stops) for (const id of [...st.segIds, ...(st.yieldSegIds ?? [])]) seg(id)
    for (const ban of net.turnBans) {
      seg(ban.fromSeg)
      seg(ban.toSeg)
    }
  }

  it('propriété : un fichier est refusé, ou ouvert avec des références dans le réseau et un calcul qui passe', async () => {
    await fc.assert(
      fc.property(anyNetwork, unitName, (net, u) => {
        const read = tryOpen(net, u)
        if (!read) return
        // Neither list moves: same length, same ends in the same order.
        expect(read.network.nodes).toEqual(net.nodes)
        expect(read.network.segments.map((sg) => [sg.from, sg.to])).toEqual(net.segments.map((sg) => [sg.from, sg.to]))
        // In range of the imported lists, so no reference names what a change creates.
        expectInRange(read.network)
        compute(read.network)
        const again = open(read.network, u)
        expect(again.network).toEqual(read.network)
      }),
      { numRuns: 300, examples: [[set('turnBans', [{ node: 9, fromSeg: 0, toSeg: 1 }])(base()) as Net, 'Secteur 1']] },
    )
  })

  /** One reference of each kind, past the end of its list: the first places a change fills. */
  const OUTSIDE: [string, (v: number) => [string, object], number][] = [
    ['signals[].node', (v) => ['signals', { node: v, cycleS: 90, mainGreenShare: 0.6 }], 3],
    ['stops[].node', (v) => ['stops', { node: v, segIds: [0] }], 3],
    ['turnBans[].node', (v) => ['turnBans', { node: v, fromSeg: 0, toSeg: 1 }], 3],
    ['turnBans[].fromSeg', (v) => ['turnBans', { node: 1, fromSeg: v, toSeg: 1 }], 2],
    ['turnBans[].toSeg', (v) => ['turnBans', { node: 1, fromSeg: 0, toSeg: v }], 2],
    ['rightOnRed[].node', (v) => ['rightOnRed', { node: v, allowed: true }], 3],
  ]

  it.each(OUTSIDE)('propriété : %s hors du réseau retire l’entrée, comme si elle n’était pas écrite', async (_, entry, length) => {
    await fc.assert(
      fc.property(fc.oneof(fc.integer({ min: length, max: length + 3 }), fc.integer({ max: -1 })), unitName, (v, u) => {
        const [key, added] = entry(v)
        const net = base() as Record<string, any>
        net[key].push(added)
        expect(open(net, u).network).toEqual(open(base(), u).network)
      }),
      { numRuns: 30 },
    )
  })

  it('propriété : stops[].segIds et yieldSegIds ne gardent que les tronçons du réseau, dans leur ordre', async () => {
    const ids = fc.array(fc.integer({ min: -3, max: 6 }), { maxLength: 6 })
    await fc.assert(
      fc.property(ids, ids, unitName, (segIds, yieldSegIds, u) => {
        const [stop] = open(set('stops', [{ node: 1, segIds, yieldSegIds }])(base()), u).network.stops
        const kept = (list: number[]) => list.filter((id) => id === 0 || id === 1)
        expect(stop).toEqual({ node: 1, segIds: kept(segIds), yieldSegIds: kept(yieldSegIds) })
      }),
    )
  })

  /** A signal, stop signs and a turn ban entered on the middle node: the report names that node. */
  const ON_NODE: Edit[] = [
    { kind: 'signal', node: 1, cycleS: 90, mainGreenShare: 0.6 },
    { kind: 'stops', node: 1, segIds: [0] },
    { kind: 'turn', node: 1, fromSeg: 0, toSeg: 1, allowed: false },
  ]
  /** Unreadable nodes, then a finite latitude no map holds. */
  const BAD_NODES: [string, unknown][] = [
    ['{}', {}],
    ['5', 5],
    ['sans lat', { lon: at(1)[0], gateway: false }],
    ['lon textuel', { lon: 'x', lat: LAT, gateway: false }],
    ['lon en texte numérique', { lon: String(at(1)[0]), lat: LAT, gateway: false }],
    ['lat: null', { lon: at(1)[0], lat: null, gateway: false }],
    ['null', null],
    ['lat: 1e308', { lon: at(1)[0], lat: 1e308, gateway: false }],
  ]
  const withNode = (node: unknown) => (net: Net) => ({ ...net, nodes: [net.nodes[0], node, net.nodes[2]] })

  it.each(BAD_NODES)('répare le nœud %s à sa place, secteur et groupe, puis le calcul et le rapport passent', (_, node) => {
    for (const u of UNITS) {
      const { network: read } = open(withNode(node)(base()), u)
      expect(read.nodes).toHaveLength(3)
      expect([read.nodes[0], read.nodes[2]]).toEqual([base().nodes[0], base().nodes[2]])
      expect([read.nodes[1].lon, read.nodes[1].lat]).toEqual(at(1))
      const lengths = applyEdits(read, []).segments.map((sg) => sg.lengthM)
      expect(lengths).toEqual(applyEdits(open(base(), u).network, []).segments.map((sg) => sg.lengthM))
      const { result } = simulate({ scenarioKey: 'k', network: read, edits: ON_NODE, params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false })
      const unit = { ...sectorAt(tiles[0]), network: read, edits: ON_NODE } as unknown as Sector
      expect(() => buildReport({ sector: unit, scenario: result, base: result, params: DEFAULT_DEMAND, calibrate: false, now: new Date(0) })).not.toThrow()
    }
  })

  const coordinate = fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom<unknown>(at(1)[0], LAT) },
    { weight: 1, arbitrary: fc.double({ min: -360, max: 360, noNaN: true }) },
    { weight: 2, arbitrary: fc.oneof(fc.constantFrom<unknown>(null, undefined, '45.5', 360.5, -361, 1e308), fc.jsonValue()) },
  )
  const anyNode = fc.oneof(
    { weight: 5, arbitrary: fc.record({ lon: coordinate, lat: coordinate, gateway: fc.boolean() }, { requiredKeys: [] }) },
    { weight: 1, arbitrary: fc.jsonValue() },
  )
  const isDegrees = (v: unknown) => typeof v === 'number' && Math.abs(v) <= 360
  const isNode = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v) && isDegrees((v as { lon?: unknown }).lon) && isDegrees((v as { lat?: unknown }).lat)

  it('propriété : chaque nœud ouvert garde sa place et a une position, celle du fichier ou du bout d’un tronçon', async () => {
    await fc.assert(
      fc.property(fc.array(anyNode, { minLength: 3, maxLength: 5 }), unitName, (nodes, u) => {
        const written = JSON.parse(JSON.stringify(nodes)) as unknown[]
        const read = open({ ...base(), nodes }, u).network
        expect(read.nodes).toHaveLength(nodes.length)
        written.forEach((node, i) => {
          expect(isNode(read.nodes[i])).toBe(true)
          if (isNode(node)) expect(read.nodes[i]).toEqual(node)
          // The streets of `base` join nodes 0, 1 and 2 where `at` places them.
          else if (i < 3) expect([read.nodes[i].lon, read.nodes[i].lat]).toEqual(at(i))
        })
        // Saved then opened again: the same nodes.
        expect(open(read, u).network.nodes).toEqual(read.nodes)
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : un gateway absent ou non booléen ne fait lever ni le calcul ni le rapport', async () => {
    const gateway = fc.oneof(fc.constant<object>({}), fc.jsonValue().map((v) => ({ gateway: v })))
    await fc.assert(
      fc.property(fc.array(gateway, { minLength: 3, maxLength: 3 }), unitName, (gateways, u) => {
        const net = base()
        const nodes = net.nodes.map(({ lon, lat }, i) => ({ lon, lat, ...gateways[i] }))
        expect(() => compute(open({ ...net, nodes }, u).network)).not.toThrow()
      }),
      { numRuns: 60 },
    )
  })

  it('propriété : un réseau importé d’OpenStreetMap, d’un secteur ou d’un groupe, ressort inchangé', async () => {
    const grid = (i: number, j: number) => ({ id: 1 + i * 4 + j, lon: LON + (j - 1.5) * 0.002, lat: LAT + (i - 1.5) * 0.002 })
    const way = (id: number, points: ReturnType<typeof grid>[]) => ({ type: 'way' as const, id, nodes: points.map((p) => p.id), geometry: points.map(({ lon, lat }) => ({ lon, lat })), tags: { highway: 'residential' } })
    const line = [0, 1, 2, 3]
    const ways = line.flatMap((i) => [way(10 + i, line.map((j) => grid(i, j))), way(20 + i, line.map((j) => grid(j, i)))])
    const sign = fc.record({ i: fc.nat(3), j: fc.nat(3), highway: fc.constantFrom('traffic_signals', 'stop', 'give_way') })
    const ban = fc.record({ i: fc.nat(3), j: fc.nat(3), restriction: fc.constantFrom('no_left_turn', 'only_straight_on') })
    const LISTS = ['nodes', 'segments', 'signals', 'stops', 'turnBans', 'rightOnRed'] as const
    const seen = new Set<string>()
    await fc.assert(
      fc.property(fc.array(sign, { maxLength: 6 }), fc.array(ban, { maxLength: 3 }), fc.boolean(), unitName, (signs, bans, grouped, u) => {
        const elements = [
          ...ways,
          ...signs.map(({ i, j, highway }) => ({ type: 'node' as const, ...grid(i, j), tags: { highway } })),
          ...bans.map(({ i, j, restriction }, k) => ({ type: 'relation' as const, id: 100 + k, tags: { type: 'restriction', restriction }, members: [{ type: 'way' as const, ref: 10 + i, role: 'from' }, { type: 'node' as const, ref: grid(i, j).id, role: 'via' }, { type: 'way' as const, ref: 20 + j, role: 'to' }] })),
        ]
        const answer = { elements }
        const imported = grouped
          ? buildGroupNetwork([answer, answer], [[LON - 0.01, LAT - 0.01, LON, LAT + 0.01], [LON, LAT - 0.01, LON + 0.01, LAT + 0.01]])
          : buildNetwork(answer, [LON - 0.01, LAT - 0.01, LON + 0.01, LAT + 0.01])
        const read = open(imported, u).network
        const written = JSON.parse(JSON.stringify(imported))
        // A node is where the streets that reach it end.
        for (const sg of read.segments) {
          expect(sg.coords[0]).toEqual([read.nodes[sg.from].lon, read.nodes[sg.from].lat])
          expect(sg.coords.at(-1)).toEqual([read.nodes[sg.to].lon, read.nodes[sg.to].lat])
        }
        for (const key of LISTS) {
          expect(read[key]).toEqual(written[key])
          if (written[key]?.length) seen.add(key)
        }
      }),
      { numRuns: 100 },
    )
    expect([...seen]).toEqual(expect.arrayContaining(['nodes', 'segments', 'signals', 'stops', 'turnBans']))
  })
})

describe('date d’import du réseau d’un fichier de projet', () => {
  const tiles: Tile[] = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const imported = buildNetwork(
    { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lon: -73.6, lat: 45.5 }, { lon: -73.599, lat: 45.5 }], tags: { highway: 'residential' } }] },
    [-73.61, 45.49, -73.59, 45.51],
  )
  const base = simulate({ scenarioKey: 'k', network: imported, edits: [], params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false }).result
  /** `JSON.stringify` leaves out an undefined value: the field is then absent from the file. */
  const date = fc.oneof(fc.constantFrom<unknown>(undefined, null, 0, 5, 1e20, true, [], {}, ''), fc.string(), fc.date({ noInvalidDate: true }).map((d) => d.toISOString()), fc.jsonValue())
  /** The first sector and the group of a file, both with this date. */
  const open = (importedAt: unknown) => {
    const put = <T extends { network: object }>(u: T) => ({ ...u, network: { ...u.network, importedAt } })
    return parseProject(wrap({ ...project, sectors: [put(sectorAt(tiles[0])), sectorAt(tiles[1])], groups: [put(groupOf(tiles))] }, 2))
  }
  const unitsOf = (p: Project) => [p.sectors[0], p.groups[0]]

  it('propriété : toute date acceptée est un texte, un texte est gardé tel quel et le rapport se produit', async () => {
    await fc.assert(
      fc.property(date, (importedAt) => {
        const written = JSON.parse(JSON.stringify({ importedAt })).importedAt as unknown
        for (const unit of unitsOf(open(importedAt))) {
          const read = unit.network.importedAt
          expect(read).toBe(typeof written === 'string' ? written : '')
          const report = buildReport({ sector: { ...unit, network: { ...imported, importedAt: read }, edits: [] }, base, scenario: null, params: DEFAULT_DEMAND, calibrate: true, now: new Date(0) })
          expect(typeof report.header.importedAt).toBe('string')
        }
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : rouvrir un projet ouvert puis réécrit ne change plus la date', async () => {
    await fc.assert(
      fc.property(date, (importedAt) => {
        const read = open(importedAt)
        const again = parseProject(serializeProject(read))
        expect(unitsOf(again).map((u) => u.network.importedAt)).toStrictEqual(unitsOf(read).map((u) => u.network.importedAt))
      }),
    )
  })
})

describe('voies réservées aux autobus d’un fichier projet', () => {
  const FIELDS = ['busLanesForward', 'busLanesBackward'] as const
  const CLASSES = Object.keys(ROAD_CLASSES) as RoadClass[]
  const OPEN = CLASSES.filter((c) => ROAD_CLASSES[c].cars)
  const MISSING = Symbol('absent')
  const count = fc.oneof(fc.constantFrom(0, 1, 2), fc.nat(), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }))
  /** What a file can hold: JSON has no `NaN` nor infinity. */
  const written = fc.oneof(fc.constant(MISSING), count, fc.constantFrom<unknown>(-1, '2', '', null, true, {}, [], [1]), fc.jsonValue())
  /** A browser save can hold them too. */
  const saved = fc.oneof(written, fc.constantFrom<unknown>(NaN, Infinity, -Infinity, undefined))
  const streetOf = (roadClass: unknown, forward: unknown, backward: unknown) => ({
    from: 0,
    to: 1,
    coords: [[0, 0], [0, 1]],
    ...Object.fromEntries(Object.entries({ roadClass, busLanesForward: forward, busLanesBackward: backward }).filter(([, v]) => v !== MISSING)),
  })
  const anyClass = fc.oneof(fc.constantFrom<unknown>(...CLASSES, 'zzz', MISSING), fc.string())
  const streetsWith = (value: fc.Arbitrary<unknown>) => fc.array(fc.tuple(anyClass, value, value).map(([c, f, b]) => streetOf(c, f, b)), { minLength: 1, maxLength: 4 })

  const tiles = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const nodes = [{ lon: 0, lat: 0 }, { lon: 0, lat: 1 }]
  /** A project whose first sector and group both have these streets. */
  const projectWith = (segments: unknown[]) => {
    const group = groupOf(tiles, { edits: [] })
    return structuredClone({
      ...project,
      sectors: [{ ...sectorAt(tiles[0]), network: { ...network, nodes, segments } }, sectorAt(tiles[1])],
      groups: [{ ...group, network: { ...group.network, nodes, segments } }],
      activeId: tileKey(tiles[0]),
    }) as unknown as Project
  }
  const open = (segments: unknown[]) => parseProject(serializeProject(projectWith(segments)))
  const unitsOf = (p: Project) => [p.sectors[0], p.groups[0]]
  const repairedSave = (segments: unknown[]) => {
    const unit = structuredClone({ network: { segments }, edits: [] }) as unknown as Sector
    repairSavedSpeeds(unit)
    return unit
  }
  const lanesOf = (sg: object) => FIELDS.map((key) => (key in sg ? (sg as Record<string, unknown>)[key] : MISSING))

  const expectValid = ({ network: streets }: Sector) => {
    for (const sg of streets.segments) {
      for (const key of FIELDS) {
        if (!(key in sg)) continue
        expect(ROAD_CLASSES[sg.roadClass].cars, `${key} sur ${sg.roadClass}`).toBe(true)
        expect(Number.isFinite(sg[key]) && sg[key]! >= 0, `${key} ${String(sg[key])}`).toBe(true)
      }
    }
  }

  it('propriété : un fichier ouvert ne garde de voies d’autobus que lisibles et sur une rue ouverte aux autos', async () => {
    await fc.assert(
      fc.property(streetsWith(written), (segments) => {
        for (const unit of unitsOf(open(segments))) expectValid(unit)
      }),
      { examples: [[[streetOf('cycleway', 1, 1)]], [[streetOf('residential', '2', -1)]]] },
    )
  })

  it('propriété : une sauvegarde du navigateur réparée de même', async () => {
    await fc.assert(
      fc.property(streetsWith(saved), (segments) => expectValid(repairedSave(segments))),
      { examples: [[[streetOf('cycleway', 1, 1)]], [[streetOf('residential', NaN, Infinity)]]] },
    )
  })

  it('propriété : sur une rue ouverte aux autos, une valeur finie de 0 ou plus ou un champ absent reste tel quel', async () => {
    const value = fc.oneof(fc.constant(MISSING), count)
    const street = fc.tuple(fc.constantFrom(...OPEN), value, value).map(([c, f, b]) => streetOf(c, f, b))
    await fc.assert(
      fc.property(fc.array(street, { minLength: 1, maxLength: 4 }), (segments) => {
        for (const unit of [...unitsOf(open(segments)), repairedSave(segments)]) {
          // JSON writes `-0` as `0`: both are the same lane count.
          expect(unit.network.segments.map(lanesOf)).toEqual(segments.map(lanesOf))
        }
      }),
      { examples: [[[streetOf('residential', 2, 0)]], [[streetOf('primary', 0, MISSING)]]] },
    )
  })

  it('propriété : une seconde réparation et une réouverture ne changent rien', async () => {
    await fc.assert(
      fc.property(streetsWith(written), streetsWith(saved), (inFile, inSave) => {
        const opened = open(inFile)
        expect(parseProject(serializeProject(opened))).toEqual(opened)
        const once = repairedSave(inSave)
        const twice = structuredClone(once)
        repairSavedSpeeds(twice)
        expect(twice).toStrictEqual(once)
      }),
    )
  })

  it('propriété : les voies d’autobus lues d’OpenStreetMap ressortent identiques, et aucune sans autos', async () => {
    const highway = fc.constantFrom('cycleway', 'residential', 'primary', 'secondary', 'tertiary', 'motorway')
    const lanes = fc.oneof(fc.constantFrom('lane', 'opposite_lane', 'no', '0', '-1', '1e999'), fc.nat(9).map(String), fc.string())
    const keys = fc.constantFrom('busway', 'busway:both', 'busway:right', 'busway:left', 'lanes:bus', 'lanes:bus:forward', 'lanes:bus:backward')
    const oneway = fc.constantFrom('yes', 'no', '-1')
    await fc.assert(
      fc.property(highway, oneway, fc.dictionary<string, string>(keys, lanes), (value, direction, tags) => {
        const imported = buildNetwork(
          { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lat: 45.5, lon: -73.6 }, { lat: 45.5, lon: -73.595 }], tags: { ...tags, oneway: direction, highway: value } }] },
          [-73.61, 45.49, -73.59, 45.51],
        )
        expect(imported.segments).toHaveLength(1)
        const before = lanesOf(imported.segments[0])
        if (!ROAD_CLASSES[imported.segments[0].roadClass].cars) expect(before).toEqual([MISSING, MISSING])
        const text = serializeProject({ ...project, sectors: [{ ...sector, network: imported }] } as unknown as Project)
        expect(lanesOf(parseProject(text).sectors[0].network.segments[0])).toEqual(before)
        expect(lanesOf(repairedSave(imported.segments).network.segments[0])).toEqual(before)
      }),
      { examples: [['residential', 'no', { 'lanes:bus:forward': '1' }], ['cycleway', 'no', { busway: 'lane' }]] },
    )
  })
})

describe('noms de rue', () => {
  const street = { from: 0, to: 1, coords: [[-73.6, 45.5], [-73.595, 45.5]], wayId: 1, roadClass: 'residential', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 40, bike: 'none', bikeContraflow: false }
  const nodes = [{ lon: -73.6, lat: 45.5, gateway: true }, { lon: -73.595, lat: 45.5, gateway: true }]
  const tiles: Tile[] = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  /** A file whose first sector and whose group both hold one street per entry, without a `name` key where the entry has none. */
  const fileWith = (names: { name?: unknown }[]) => {
    const segments = names.map((entry, id) => ({ ...street, id, ...entry }))
    const sectors = tiles.map((t) => sectorAt(t))
    const group = groupOf(tiles, { edits: [] })
    const first = { ...sectors[0], network: { ...network, nodes, segments } }
    return wrap({ ...project, sectors: [first, sectors[1]], groups: [{ ...group, network: { ...group.network, nodes, segments } }] }, 2)
  }
  const streetsOf = (read: Project) => [read.sectors[0], read.groups![0]].map((unit) => unit.network.segments)
  const open = (names: { name?: unknown }[]) => streetsOf(parseProject(fileWith(names)))

  const text = fc.oneof(fc.constant(''), fc.string({ unit: 'binary' }))
  const anyName: fc.Arbitrary<{ name?: unknown }> = fc.oneof(fc.constant({}), fc.record({ name: fc.oneof(text, fc.jsonValue()) }))
  const anyNames = fc.array(anyName, { minLength: 1, maxLength: 6 })

  it.each<[string, { name?: unknown }]>([
    ['absent', {}],
    ['null', { name: null }],
    ['5', { name: 5 }],
    ['0', { name: 0 }],
    ['true', { name: true }],
    ['{}', { name: {} }],
    ['[]', { name: [] }],
  ])('un nom %s devient vide, dans un secteur et dans un groupe', (_, entry) => {
    for (const segments of open([entry])) expect(segments[0].name).toBe('')
  })

  it('propriété : après lecture, chaque nom est un texte que les infobulles échappent', async () => {
    await fc.assert(
      fc.property(anyNames, (names) => {
        for (const segments of open(names)) {
          for (const { name } of segments) {
            expect(typeof name).toBe('string')
            expect(() => escapeHtml(name)).not.toThrow()
          }
        }
      }),
      { examples: [[[{ name: 5 }]], [[{ name: true }]], [[{ name: {} }]], [[{}]]] },
    )
  })

  it('propriété : un nom textuel reste identique, et relire le projet réécrit ne change plus rien', async () => {
    await fc.assert(
      fc.property(anyNames, (names) => {
        const read = parseProject(fileWith(names))
        for (const segments of streetsOf(read)) {
          names.forEach(({ name }, i) => expect(segments[i].name).toBe(typeof name === 'string' ? name : ''))
        }
        expect(parseProject(serializeProject(read))).toStrictEqual(read)
      }),
      { examples: [[[{ name: '' }, { name: 'Rue A' }]]] },
    )
  })

  it('propriété : réparer les noms ne retire ni ne déplace aucun tronçon', async () => {
    await fc.assert(
      fc.property(anyNames, (names) => {
        // `wayId` marks each street, to tell one from another once read.
        const marked = names.map((entry, i) => ({ ...entry, id: 99, wayId: 100 + i }))
        for (const segments of open(marked)) {
          expect(segments.map(({ id, wayId }) => [id, wayId])).toEqual(marked.map(({ wayId }, i) => [i, wayId]))
        }
      }),
    )
  })
})

// Stops on the street of the two describes below, and stops far from it.
const near: GtfsRoute['stops'] = [[-73.599, 45.5], [-73.598, 45.5]]
const far: GtfsRoute['stops'] = [[-73.599, 45.501], [-73.598, 45.501]]

describe('lignes d’autobus illisibles', () => {
  const timetable = { routeId: 'R', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: [[-73.599, 45.5], [-73.598, 45.5]] }
  const line = (id: number, fields: object = {}) => ({ id, ref: '24', name: 'Avenue', wayIds: [1], ...fields })
  const info = { source: 'essai', importedAt: '2026-01-01T00:00:00.000Z', serviceDate: '2026-01-06', matched: 1, created: 0, unmatched: [] }
  const tiles: Tile[] = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  /** A file whose first sector and whose group both hold these lines, opened: the networks of the two. */
  const open = (transitLines: unknown[], gtfs: unknown = info) => {
    const net = { ...testStreet, transitLines, gtfs }
    const sectors = tiles.map((t) => sectorAt(t))
    const group = groupOf(tiles, { edits: [] })
    const grouped = { ...net, bbox: group.network.bbox, cells: group.network.cells }
    const read = parseProject(wrap({ ...project, sectors: [{ ...sectors[0], network: net }, sectors[1]], groups: [{ ...group, network: grouped }] }, 2))
    return [read.sectors[0].network, read.groups![0].network]
  }

  it.each<[string, unknown]>([
    ['null', null],
    ['un nombre', 0],
    ['un texte', 'x'],
    ['une liste', []],
    ['un objet vide', {}],
    ['sans id', { ref: '', name: '', wayIds: [1] }],
    ['à id textuel', line(2, { id: '2' })],
    ['à wayIds textuel', line(2, { wayIds: 'ab' })],
    ['à wayIds numérique', line(2, { wayIds: 5 })],
    ['à wayIds mêlé', line(2, { wayIds: [null, 'a'] })],
  ])('retire une ligne %s et garde les autres', (_, broken) => {
    for (const { transitLines } of open([line(1), broken, line(3)])) expect(transitLines).toEqual([line(1), line(3)])
  })

  it('remplace un ref ou un name qui n’est pas un texte', () => {
    for (const { transitLines } of open([line(1, { ref: {}, name: {} }), { id: 2, wayIds: [] }])) {
      expect(transitLines).toEqual([line(1, { ref: '', name: 'Ligne' }), { id: 2, ref: '', name: 'Ligne', wayIds: [] }])
    }
  })

  const anyLine = fc.oneof(
    fc.jsonValue(),
    fc.tuple(fc.integer({ min: -1_000_003, max: 3 }), fc.constantFrom('id', 'ref', 'name', 'wayIds', 'gtfs'), fc.jsonValue()).map(([id, field, value]) => line(id, { gtfs: timetable, [field]: value })),
  )

  it('propriété : après lecture, le calcul, l’import GTFS, l’arrivée du contexte et la carte ne lèvent pas', async () => {
    const feed = { serviceDate: '2026-01-06', routes: [{ ...timetable, id: 'R', shortName: '24', longName: '' }] as unknown as GtfsRoute[] }
    await fc.assert(
      fc.property(fc.array(anyLine, { maxLength: 4 }), (lines) => {
        for (const net of open(lines)) {
          busLines(applyEdits(net, []))
          applyGtfs(net, feed, 'essai')
          carryGtfs(net, testStreet)
          osmBusStops({ ...net, busStops: [{ at: [-73.599, 45.5], name: '' }] })
          for (const l of net.transitLines) expect([typeof l.ref, typeof l.name]).toEqual(['string', 'string'])
        }
      }),
      { examples: [[[null]], [[line(1, { wayIds: 5 })]], [[line(1, { wayIds: 'ab' })]]] },
    )
  })

  const readable = fc.record({ id: fc.integer({ min: -1_000_003, max: 3 }), ref: fc.string(), name: fc.string(), wayIds: fc.array(fc.nat(), { maxLength: 3 }) }, { noNullPrototype: true })

  it('propriété : les lignes lisibles d’id distincts restent identiques et dans leur ordre, et relire ne change rien', async () => {
    await fc.assert(
      fc.property(fc.uniqueArray(readable, { selector: (l) => l.id, maxLength: 6 }), fc.array(fc.tuple(fc.nat(6), fc.constantFrom(null, {}, 'x')), { maxLength: 3 }), (lines, junk) => {
        const mixed: unknown[] = [...lines]
        for (const [at, entry] of junk) mixed.splice(at, 0, entry)
        const [net] = open(mixed)
        expect(net.transitLines).toEqual(lines)
        const read = parseProject(serializeProject({ ...project, sectors: [{ ...sector, network: net }] } as unknown as Project))
        expect(read.sectors[0].network).toEqual(net)
      }),
    )
  })

  it('propriété : les id des lignes ouvertes sont uniques, la première de chaque id gardée', async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 8 }), (ids) => {
        const lines = ids.map((id, i) => line(id, { name: `${i}` }))
        for (const net of open(lines)) expect(net.transitLines).toEqual(lines.filter((l, i) => ids.indexOf(l.id) === i))
      }),
      { examples: [[[1, 1]]] },
    )
  })

  // -999_999 sits just above the ids of the lines the import creates. A route is on one line or on several.
  const countedLine = fc.record({
    id: fc.constantFrom(-1_000_003, -1_000_001, -1_000_000, -999_999, 1, 2),
    routeId: fc.constantFrom('A', 'B', 'C'),
    damage: fc.constantFrom('none', 'wayIds', 'gtfs', 'null', 'saved'),
  })
  const anyCount = fc.record({ lines: fc.uniqueArray(countedLine, { selector: (l) => l.id }), matched: fc.nat(8), created: fc.nat(8) })
  const counted = (lines: [number, string, string][], matched: number) => [{ lines: lines.map(([id, routeId, damage]) => ({ id, routeId, damage })), matched, created: 0 }] as const

  it('propriété : les comptes des lignes reliées et créées ne dépassent pas ce qui reste, et rouvrir ne les change plus', async () => {
    await fc.assert(
      fc.property(anyCount, ({ lines, matched, created }) => {
        const damaged = lines.map(({ id, routeId, damage }) => {
          if (damage === 'null') return null
          const whole = line(id, { gtfs: { ...timetable, routeId } })
          if (damage === 'saved') return line(id)
          return damage === 'none' ? whole : { ...whole, [damage]: 5 }
        })
        const createdLeft = lines.filter((l) => l.id <= -1_000_000 && ['none', 'gtfs', 'saved'].includes(l.damage)).length
        // `matched` counts routes of the feed, not lines.
        const routesLeft = new Set(lines.filter((l) => l.id > -1_000_000 && l.damage === 'none').map((l) => l.routeId)).size
        for (const net of open(damaged, { ...info, matched, created })) {
          expect(net.gtfs!.created).toBe(Math.min(created, createdLeft))
          expect(net.gtfs!.matched).toBe(Math.min(matched, routesLeft))
          const read = parseProject(serializeProject({ ...project, sectors: [{ ...sector, network: net }] } as unknown as Project))
          expect(read.sectors[0].network.gtfs).toEqual(net.gtfs)
        }
      }),
      {
        numRuns: 500,
        examples: [
          [{ lines: [{ id: -1_000_000, routeId: 'A', damage: 'wayIds' }], matched: 0, created: 1 }],
          [...counted([[1, 'A', 'wayIds']], 1)],
          [...counted([[1, 'A', 'gtfs']], 1)],
          [...counted([[1, 'A', 'none'], [2, 'A', 'none'], [-999_999, 'B', 'wayIds']], 2)],
        ],
      },
    )
  })

  const routes = fc
    .array(fc.record({ shortName: fc.constantFrom('', '24', '25'), stops: fc.constantFrom(near, far) }), { maxLength: 6 })
    .map((list) => list.map((r, i): GtfsRoute => ({ ...r, id: `R${i}`, longName: `L${i}`, passagesByHour: new Array(24).fill(i), minPerKm: null })))

  // Several relations of one number are one line per direction.
  const relations = fc.array(fc.constantFrom('', '24', '25'), { maxLength: 4 }).map((refs) => ({
    elements: refs.map((ref, i) => ({ ...line24.elements[0], id: 7 + i, tags: { route: 'bus', ref } })),
  }))

  it('propriété : un import intact garde son compte à l’ouverture, avant comme après le contexte', async () => {
    await fc.assert(
      fc.property(routes, relations, fc.boolean(), (list, osm, contextLoaded) => {
        const before = applyGtfs({ ...testStreet, contextLoaded: false }, { serviceDate: '2026-01-06', routes: list }, 'essai')
        const imported = contextLoaded ? addContext(before, osm) : before
        const [net] = open(structuredClone(imported.transitLines), structuredClone(imported.gtfs))
        expect(net.gtfs).toEqual(imported.gtfs)
      }),
    )
  })
})

describe('project file with preloaded timetables', () => {
  const street = buildNetwork(
    { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lat: 45.5, lon: -73.6 }, { lat: 45.5, lon: -73.597 }], tags: { highway: 'residential' } }] },
    [-73.601, 45.499, -73.596, 45.502],
  )
  const context = { elements: [{ type: 'relation' as const, id: 7, members: [{ type: 'way' as const, ref: 1, role: '' }], tags: { route: 'bus', ref: '24', network: 'STM', operator: 'STM' } }] }
  const route = (id: string, shortName: string, stops: [number, number][]): GtfsRoute => ({ id, shortName, longName: '', passagesByHour: new Array(24).fill(4), minPerKm: null, stops })
  const agency = (id: string, fileDate: string, routes: GtfsRoute[]) => ({ id, name: `Société ${id}`, attribution: `Mention ${id}`, fileDate, serviceDate: '2026-11-04', routes })
  const preloaded = applyGtfsFeeds(
    addContext(street, context),
    [agency('stm', '2026-11-03', [route('24', '24', [[-73.6, 45.5], [-73.598, 45.5]])]), agency('rtl', '2026-11-02', [route('8', '8', [[-73.5995, 45.5], [-73.5975, 45.5]])])],
    new Date('2026-12-07T00:00:00Z'),
  )
  const saved = (net: unknown, extra: object = {}) => serializeProject({ ...project, sectors: [{ ...sector, network: net, ...extra }] } as unknown as Project)

  it('keeps the format version: a project of before still opens as it was saved', () => {
    expect(PROJECT_FILE_VERSION).toBe(2)
    // A file written before this version: no tags on its lines, no origin, no agency, no removal.
    const before = applyGtfs(addContext(street, { elements: [{ ...context.elements[0], tags: { route: 'bus', ref: '24' } }] }), { serviceDate: '2026-01-06', routes: [route('24', '24', [[-73.6, 45.5], [-73.598, 45.5]])] }, 'stm.zip', new Date('2026-01-01T00:00:00Z'))
    const text = saved(before)
    expect(text).not.toMatch(/"origin"|"agencies"|"gtfsRemoved"|"network":"|"operator"/)
    const opened = parseProject(text).sectors[0]
    expect(opened.network).toEqual(JSON.parse(JSON.stringify(before)))
    expect(opened.gtfsRemoved).toBeUndefined()
  })

  it('saves and reopens the agencies and dates of a preload, the tags of the lines and the removal', () => {
    const opened = parseProject(saved(preloaded)).sectors[0].network
    expect(opened).toEqual(JSON.parse(JSON.stringify(preloaded)))
    expect(opened.gtfs).toMatchObject({ origin: 'preload', source: 'Préchargé : Société stm, fichier du 2026-11-03 ; Société rtl, fichier du 2026-11-02' })
    expect(opened.gtfs!.agencies!.map((a) => [a.id, a.name, a.fileDate, a.serviceDate, a.attribution])).toEqual([
      ['stm', 'Société stm', '2026-11-03', '2026-11-04', 'Mention stm'],
      ['rtl', 'Société rtl', '2026-11-02', '2026-11-04', 'Mention rtl'],
    ])
    expect(opened.transitLines[0]).toMatchObject({ network: 'STM', operator: 'STM' })
    expect(parseProject(saved(street, { gtfsRemoved: true })).sectors[0].gtfsRemoved).toBe(true)
  })

  it.each([
    ['not a list', 'stm'],
    ['an agency that is not an object', [null]],
    ['a name that is not text', [{ ...preloaded.gtfs!.agencies![0], name: 3 }]],
    ['a date that is not text', [{ ...preloaded.gtfs!.agencies![0], fileDate: null }]],
    ['a negative count', [{ ...preloaded.gtfs!.agencies![0], matched: -1 }]],
  ])('ignores agencies that hold %s, and the project opens with the rest of its timetables', (_name, agencies) => {
    const opened = parseProject(saved({ ...preloaded, gtfs: { ...preloaded.gtfs, agencies } })).sectors[0].network
    expect(opened.gtfs).toBeDefined()
    expect('agencies' in opened.gtfs!).toBe(false)
    expect(opened.gtfs).toMatchObject({ origin: 'preload', matched: 1, created: 1 })
    expect(opened.transitLines.map((l) => l.gtfs?.routeId)).toEqual(['stm:24', 'rtl:8'])
  })

  it('reads an unknown origin, a tag that is not text and a removal other than true as absent', () => {
    const lines = preloaded.transitLines.map((l, i) => (i === 0 ? { ...l, network: 7, operator: ['STM'] } : l))
    const opened = parseProject(saved({ ...preloaded, transitLines: lines, gtfs: { ...preloaded.gtfs, origin: 'web' } }, { gtfsRemoved: 'oui' })).sectors[0]
    expect('origin' in opened.network.gtfs!).toBe(false)
    expect('network' in opened.network.transitLines[0]).toBe(false)
    expect('operator' in opened.network.transitLines[0]).toBe(false)
    expect('gtfsRemoved' in opened).toBe(false)
  })
})

describe('horaire illisible d’une ligne créée, avant le contexte', () => {
  // On the street, far from it (`near` and `far` above), or outside the sector.
  const outside: GtfsRoute['stops'] = [[-73.599, 46], [-73.598, 46]]
  const numbered = (list: { shortName: string; stops: GtfsRoute['stops'] }[]) =>
    list.map((r, i): GtfsRoute => ({ ...r, id: `R${i}`, longName: `L${i}`, passagesByHour: new Array(24).fill(i + 1), minPerKm: null }))
  const feed = fc.array(fc.record({ shortName: fc.constantFrom('', '24', '25'), stops: fc.constantFrom(near, far, outside) }), { maxLength: 6 }).map(numbered)

  /** What happens to each created line: kept, timetable unreadable in the file, timetable already dropped by an earlier save, or whole line unreadable. */
  const DAMAGE = {
    kept: (line: TransitLine): unknown => line,
    empty: (line: TransitLine) => ({ ...line, gtfs: { ...line.gtfs, passagesByHour: [] } }),
    huge: (line: TransitLine) => ({ ...line, gtfs: { ...line.gtfs, passagesByHour: new Array(24).fill(1e6 + 1) } }),
    pace: (line: TransitLine) => ({ ...line, gtfs: { ...line.gtfs, minPerKm: -1 } }),
    stops: (line: TransitLine) => ({ ...line, gtfs: { ...line.gtfs, stops: 'x' } }),
    saved: ({ gtfs: _dropped, ...line }: TransitLine) => line,
    line: (line: TransitLine) => ({ ...line, wayIds: 5 }),
  }
  const kind = fc.constantFrom(...(Object.keys(DAMAGE) as (keyof typeof DAMAGE)[]))
  const damages = fc.array(fc.oneof(fc.constant('kept' as const), kind), { minLength: 6, maxLength: 6 })
  const osm = fc.array(fc.constantFrom('', '24', '25'), { maxLength: 3 }).map((refs) => ({
    elements: refs.map((ref, i) => ({ type: 'relation' as const, id: 7 + i, members: [{ type: 'way' as const, ref: 1, role: '' }], tags: { route: 'bus', ref } })),
  }))

  /** A feed imported, its created lines damaged, then saved and opened `times` times; and the routes that still have a timetable. */
  const damagedImport = (list: GtfsRoute[], kinds: (keyof typeof DAMAGE)[], times: number) => {
    const before = imported(list)
    const gone = new Set(before.transitLines.flatMap((l, i) => (kinds[i] === 'kept' ? [] : [l.gtfs!.routeId])))
    let net = reopened({ ...before, transitLines: before.transitLines.map((l, i) => DAMAGE[kinds[i]](l)) })
    for (let i = 1; i < times; i++) net = reopened(net)
    return { net, left: list.filter((r) => !gone.has(r.id)) }
  }

  // A created line of the same number as a route kept before it must not pass ahead of it.
  const ahead = numbered([{ shortName: '25', stops: near }, { shortName: '24', stops: far }, { shortName: '24', stops: near }])
  const firstDamaged: (keyof typeof DAMAGE)[] = ['empty', 'kept', 'kept', 'kept', 'kept', 'kept']
  // A whole line removed and a timetable dropped, both before the waiting route.
  const both = numbered([{ shortName: '25', stops: near }, { shortName: '', stops: near }, { shortName: '24', stops: far }, { shortName: '24', stops: near }])
  const bothDamaged: (keyof typeof DAMAGE)[] = ['line', 'empty', 'kept', 'kept', 'kept', 'kept']

  it('propriété : au contexte, mêmes lignes et même avis que pour un flux sans les routes abîmées, ouvert une ou plusieurs fois', async () => {
    await fc.assert(
      fc.property(feed, damages, osm, fc.integer({ min: 1, max: 3 }), (list, kinds, context, times) => {
        const { net, left } = damagedImport(list, kinds, times)
        expect(timetables(net, context)).toStrictEqual(timetables(imported(left), context))
      }),
      { numRuns: 500, examples: [[ahead, firstDamaged, line24, 1], [ahead, firstDamaged, line24, 2], [both, bothDamaged, line24, 2]] },
    )
  })

  it('un projet déjà enregistré sans l’horaire d’une ligne créée donne au contexte le même résultat qu’un flux sans cette route', () => {
    const before = imported(ahead)
    const [first, ...others] = before.transitLines
    const { gtfs: _dropped, ...bare } = first
    expect(before.gtfs!.waiting).toMatchObject([{ createdBefore: 1, gtfs: { routeId: 'R1' } }])
    const after = timetables(reopened({ ...before, transitLines: [bare, ...others] }), line24)
    expect(after).toStrictEqual(timetables(imported(ahead.slice(1)), line24))
    // R2 stops on the street of the relation, R1 waits far from it: R2 wins, though R1 comes first in the feed.
    expect(after.transitLines.find((l) => l.id === 7)!.gtfs!.routeId).toBe('R2')
  })

  it('propriété : chaque route tirée porte les arrêts `near`, `far` ou `outside` eux-mêmes, pas une copie', async () => {
    // `replayed`, below, compares them with ===.
    await fc.assert(
      fc.property(feed, (list) => {
        for (const { stops } of list) expect([near, far, outside]).toContain(stops)
      }),
    )
  })

  // Read before any test runs.
  const untouched = structuredClone([near, far])

  it('propriété : l’import GTFS, l’arrivée du contexte et le report ne modifient pas les arrêts partagés', async () => {
    await fc.assert(
      fc.property(feed, osm, (list, context) => {
        const before = imported(list)
        carryGtfs(addContext(before, context), testStreet)
        carryGtfs(before, testStreet)
        expect([near, far]).toStrictEqual(untouched)
      }),
      { examples: [[ahead, line24]] },
    )
  })

  it('propriété : chaque ligne créée avec un horaire et chaque route en attente est rejouée une fois, dans l’ordre du flux', async () => {
    // Without any street, every replayed route ends in the unmatched list, in the order of the replay.
    const label = (r: GtfsRoute) => [r.shortName, r.longName].filter(Boolean).join(' ')
    // A route on the street makes a line, one far from it waits if it has a number. The others get no line anyway.
    const replayed = (r: GtfsRoute) => r.stops === near || (r.stops === far && r.shortName !== '')
    const bare = { ...testStreet, segments: [], contextLoaded: true }
    await fc.assert(
      fc.property(feed, damages, (list, kinds) => {
        const { net, left } = damagedImport(list, kinds, 1)
        const { unmatched } = carryGtfs(net, bare).gtfs!
        const expected = left.filter(replayed).map(label)
        expect(unmatched.filter((text) => expected.includes(text))).toEqual(expected)
        // Nor is any other route lost or repeated.
        expect([...unmatched].sort()).toEqual(left.map(label).sort())
      }),
      { numRuns: 500, examples: [[ahead, firstDamaged], [both, bothDamaged]] },
    )
  })
})

describe('numbers of 0 or more read from a project', () => {
  const accepted = fc.oneof(fc.constantFrom(0, -0, 0.5, Number.MIN_VALUE, Number.MAX_VALUE), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }))
  const negative = fc.double({ max: -Number.MIN_VALUE, noNaN: true })
  const value = fc.oneof(accepted, negative, fc.constantFrom<unknown>(Infinity, -Infinity, NaN, null, undefined, '', '3', true, [], [3], {}), fc.jsonValue())
  const LANES = ['lanesForward', 'lanesBackward', 'busLanesForward', 'busLanesBackward'] as const

  it('propriété : voies, surface et minPerKm ne gardent qu’un nombre fini de 0 ou plus, et minPerKm aussi null', async () => {
    await fc.assert(
      fc.property(value, (v) => {
        const kept = typeof v === 'number' && Number.isFinite(v) && v >= 0
        const segment: Record<string, unknown> = { roadClass: 'residential', ...Object.fromEntries(LANES.map((field) => [field, v])) }
        repairSavedSpeeds({ network: { segments: [segment] }, edits: [] } as unknown as Sector)
        expect(LANES.map((field) => segment[field])).toStrictEqual([kept ? v : 0, kept ? v : 0, kept ? v : undefined, kept ? v : undefined])

        const town = { buildings: [{ id: 1, kind: 'residential', center: [-73.6, 45.5], floorM2: v, ring: [] }] }
        repairBuildings(town)
        expect(town.buildings[0].floorM2).toStrictEqual(kept ? v : 0)

        const timetable = { routeId: 'R', passagesByHour: new Array(24).fill(1), minPerKm: v, stops: [] }
        const transit = { transitLines: [{ gtfs: timetable }] }
        repairGtfs(transit)
        expect('gtfs' in transit.transitLines[0]).toBe(kept || v === null)
      }),
      { numRuns: 500, examples: [[-0], [0.5], [-1], [Infinity], [null], ['3']] },
    )
  })
})

// Last in the file: it also sees what the tests above did to the shared values.
describe('rue d’essai et relation de la ligne 24 partagées', () => {
  const stops = fc.constantFrom<GtfsRoute['stops']>(near, far, [[-73.599, 46], [-73.598, 46]])
  const feed = fc
    .array(fc.record({ shortName: fc.constantFrom('', '24', '25'), stops }), { maxLength: 6 })
    .map((list) => ({ serviceDate: '2026-01-06', routes: list.map((r, i): GtfsRoute => ({ ...r, id: `R${i}`, longName: `L${i}`, passagesByHour: new Array(24).fill(1), minPerKm: null })) }))
  // The shared relation itself, and copies of another number that share its `members`.
  const relation = fc.oneof(
    fc.constant(line24.elements[0]),
    fc.constantFrom('', '25').map((ref) => ({ ...line24.elements[0], id: 8, tags: { ...line24.elements[0].tags, ref } })),
  )
  const osm = fc.oneof(fc.constant(line24), fc.array(relation, { maxLength: 3 }).map((elements) => ({ elements })))

  it('propriété : l’import GTFS, l’arrivée du contexte et le report ne modifient ni la rue ni la relation', async () => {
    expect({ testStreet, line24 }).toStrictEqual(untouchedShared)
    await fc.assert(
      fc.property(feed, osm, (list, context) => {
        const before = applyGtfs(testStreet, list, 'essai')
        carryGtfs(addContext(before, context), testStreet)
        carryGtfs(before, testStreet)
        addContext(testStreet, context)
        expect({ testStreet, line24 }).toStrictEqual(untouchedShared)
      }),
    )
  })

  it('propriété : `imported` donne le même réseau pour la même liste, sans modifier la liste ni la rue', async () => {
    await fc.assert(
      fc.property(feed, ({ routes }) => {
        const list = structuredClone(routes)
        const first = structuredClone(imported(routes))
        expect(imported(routes)).toStrictEqual(first)
        expect(routes).toStrictEqual(list)
        expect({ testStreet, line24 }).toStrictEqual(untouchedShared)
      }),
    )
  })

  it('propriété : `reopened` ne modifie ni le réseau reçu, ni le projet, le secteur et le réseau partagés', async () => {
    // The shared network itself, an import before and after the context, and one whose lines or notice are unreadable.
    const net = fc.oneof(
      fc.constant(network),
      feed.map(({ routes }) => imported(routes)),
      fc.tuple(feed, osm).map(([{ routes }, context]) => addContext(imported(routes), context)),
      fc.tuple(feed, fc.jsonValue()).map(([{ routes }, junk]) => ({ ...imported(routes), gtfs: junk })),
      feed.map(({ routes }) => {
        const before = imported(routes)
        return { ...before, transitLines: before.transitLines.map((l) => ({ ...l, gtfs: { ...l.gtfs, passagesByHour: [] } })) }
      }),
    )
    await fc.assert(
      fc.property(net, (value) => {
        const given = structuredClone(value)
        reopened(value)
        expect(value).toStrictEqual(given)
        expect({ project, sector, network }).toStrictEqual(untouchedProject)
      }),
    )
  })

  it('propriété : `timetables` donne le même résultat pour le même réseau et le même contexte, sans les modifier', async () => {
    // Before the context, after it, and saved then opened again.
    const net = fc.oneof(
      feed.map(({ routes }) => imported(routes)),
      fc.tuple(feed, osm).map(([{ routes }, context]) => addContext(imported(routes), context)),
      feed.map(({ routes }) => reopened(imported(routes))),
    )
    await fc.assert(
      fc.property(net, osm, (value, context) => {
        const given = structuredClone({ value, context })
        const first = structuredClone(timetables(value, context))
        expect(timetables(value, context)).toStrictEqual(first)
        expect({ value, context }).toStrictEqual(given)
        expect({ testStreet, line24 }).toStrictEqual(untouchedShared)
      }),
    )
  })
})
