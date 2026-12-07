import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localDateOf } from '../engine/localDate'
import { DEFAULT_DEMAND } from '../engine/demand'
import type { Edit } from '../engine/types'
import { contiguous, groupId, MAX_NOTICE_LENGTH, MAX_NOTICES } from './group'
import { parseProject, PROJECT_FILE_VERSION, serializeProject, withDefaultParams } from './projectFile'
import type { Project, SectorGroup } from './store'
import { tileBbox, tileKey, type Tile } from './tiles'

const network = {
  nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [],
  bbox: [0, 0, 1, 1], importedAt: '2026-01-01', contextLoaded: true,
}
const sector = { id: '1:2', name: 'Rue A et Rue B', tile: { x: 1, y: 2 }, edits: [], sites: [], network }
const project = { sectors: [sector], groups: [], activeId: '1:2', params: DEFAULT_DEMAND, calibrate: true } as unknown as Project
const wrap = (p: unknown, version: unknown = PROJECT_FILE_VERSION) => JSON.stringify({ format: 'trafficity', version, project: p })
const without = (o: object, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key))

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
      ['Groupe 1 : il faut de 2 à 4 secteurs membres', [{ ...group, members: ['1:2'], id: groupId(['1:2']) }]],
      ['Groupe 1 : il faut de 2 à 4 secteurs membres', [{ ...group, members: ['1:2', '1:2'], id: groupId(['1:2', '1:2']) }]],
      ['Groupe 1 : il faut de 2 à 4 secteurs membres', [groupOf([left, right, { x: 3, y: 2 }, { x: 1, y: 3 }, { x: 2, y: 3 }])]],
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

  it('propriété : écrire puis relire un projet avec groupe redonne le même projet', () => {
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
    fc.assert(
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
  const site = fc.record({ id: fc.constantFrom('communaute:x', 'mtmd:1', 'csv:a'), name: fc.string({ maxLength: 10 }), daily: fc.option(fc.nat()) })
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

  it('propriété : un id répété dans un secteur ou un groupe ne ressort qu’une fois, avec la première copie', () => {
    fc.assert(
      fc.property(sites, sites, sites, (a, b, g) => {
        expect(sitesOf(parseProject(serializeProject(withSites(a, b, g))))).toEqual([a, b, g].map(firstOfEachId))
      }),
    )
  })

  it('propriété : des id uniques par unité ressortent identiques et dans l’ordre, et relire ne change plus rien', () => {
    fc.assert(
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

  it('propriété : un site illisible est refusé avec un message qui nomme le secteur ou le groupe', () => {
    const notAnId = fc.oneof(fc.integer(), fc.boolean(), fc.constant(null), fc.array(fc.string()), fc.object())
    const unreadable = fc.oneof(
      fc.constantFrom<unknown>(null, {}),
      fc.integer(),
      fc.string(),
      fc.boolean(),
      fc.array(site),
      fc.record({ id: notAnId }),
    )
    fc.assert(
      fc.property(uniqueSites, unreadable, fc.nat(), fc.constantFrom('Secteur 1', 'Secteur 2', 'Groupe 1'), (list, bad, at, label) => {
        const broken = list.toSpliced(at % (list.length + 1), 0, bad as (typeof list)[number])
        const saved = withSites(...(['Secteur 1', 'Secteur 2', 'Groupe 1'].map((l) => (l === label ? broken : list)) as [unknown, unknown, unknown]))
        expect(() => parseProject(serializeProject(saved))).toThrow(`${label} : sites de comptage illisibles.`)
      }),
    )
  })
})
