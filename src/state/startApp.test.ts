import * as fc from 'fast-check'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CountSite, TurnResult } from '../engine/types'

const idb = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }))
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), setTimeout: vi.fn(), clearTimeout: vi.fn() })
vi.mock('idb-keyval', () => idb)
vi.mock('../sim/client', () => ({ simulationClient: {} }))
vi.mock('./files', () => ({ openProjectFile: vi.fn(), saveProjectFile: vi.fn(), saveUnreadableFile: vi.fn(), confirmReplace: vi.fn(), confirmReset: vi.fn(async () => true) }))

const { startApp } = await import('./actions')
const { useStore } = await import('./store')
const { DEFAULT_DEMAND } = await import('../engine/demand')
const { applyEdits, buildGraph } = await import('../engine/graph')
const { parseProject, serializeProject } = await import('./projectFile')
const { calibrationFactors, CALIBRATION_FACTOR_MAX, CALIBRATION_FACTOR_MIN, fitSites, fitTurns } = await import('../engine/counts')
const { COMPASS, MODES } = await import('../engine/types')
const { siteQuality } = await import('../ui/siteQuality')
const { groupId } = await import('./group')
const { tileBbox } = await import('./tiles')

/** Starts the app on the mocked save and returns once its `count` sectors are in the store. */
const startAndWait = async (count: number) => {
  // A sector left by an earlier run would satisfy the wait before this save is read.
  useStore.setState({ sectors: [], groups: [], activeId: null })
  startApp()
  // The default interval of 50 ms would add 5 s to each property of 100 runs.
  await vi.waitFor(() => expect(useStore.getState().sectors).toHaveLength(count), { interval: 1 })
}

describe('startApp', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('says once that the automatic save fails, again after a save that worked, and that the saved project cannot be read', async () => {
    const notice = () => {
      const { job } = useStore.getState()
      return job.kind === 'failed' ? job.message : null
    }
    const save = async () => {
      useStore.setState({ job: { kind: 'idle' }, calibrate: !useStore.getState().calibrate })
      vi.mocked(window.setTimeout).mock.calls.filter(([, ms]) => ms === 800).forEach(([run]) => (run as () => void)())
      vi.mocked(window.setTimeout).mockClear()
      await new Promise((resolve) => setTimeout(resolve))
      return notice()
    }
    idb.get.mockRejectedValueOnce(new Error('refused'))
    startApp()
    await vi.waitFor(() => expect(notice()).toContain('n’a pas pu être lu'), { interval: 1 })
    idb.set.mockRejectedValue(new Error('QuotaExceededError'))
    expect(await save()).toContain('L’enregistrement automatique dans ce navigateur a échoué')
    expect(await save()).toBeNull()
    idb.set.mockResolvedValue(undefined)
    expect(await save()).toBeNull()
    idb.set.mockRejectedValue(new Error('QuotaExceededError'))
    expect(await save()).toContain('a échoué')
    idb.set.mockReset()
  })

  it('propriété : l’attente rend la main avec les secteurs de la sauvegarde, en moins de 25 ms au mieux', async () => {
    const durations: number[] = []
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 }), async (count) => {
        const sectors = ['a', 'b'].slice(0, count).map((id) => ({ id, network: { contextLoaded: true, activityPoints: [] } }))
        idb.get.mockResolvedValue({ sectors, activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
        const start = performance.now()
        await startAndWait(count)
        durations.push(performance.now() - start)
        expect(useStore.getState().sectors.map((s) => s.id)).toEqual(sectors.map((s) => s.id))
      }),
      // Few runs: at 50 ms each, the shortest fails before the test timeout does.
      { numRuns: 20 },
    )
    // The shortest, not the median: a loaded machine slows most runs, while an interval of 50 ms slows them all.
    expect(Math.min(...durations)).toBeLessThan(25)
  })

  it('propriété : quoi que le magasin contienne avant, l’attente rend la main avec les secteurs, les groupes et le secteur actif de la sauvegarde', async () => {
    const unit = (id: string) => ({ id, network: { contextLoaded: true, activityPoints: [], segments: [] }, edits: [] })
    const left = fc.record({
      sectors: fc.array(fc.string(), { maxLength: 3 }),
      groups: fc.array(fc.string(), { maxLength: 2 }),
      activeId: fc.option(fc.string()),
    })
    const save = fc.record({ ids: fc.constantFrom(['a'], ['a', 'b']), grouped: fc.boolean(), last: fc.boolean() })
    // As many sectors left as the save holds: the wait would accept them.
    const stale = { sectors: ['x', 'y'], groups: ['z'], activeId: 'x' }
    await fc.assert(
      fc.property(left, save, async (before, { ids, grouped, last }) => {
        useStore.setState({ sectors: before.sectors.map(unit), groups: before.groups.map((id) => ({ ...unit(id), members: [] })), activeId: before.activeId } as never)
        const activeId = ids[last ? ids.length - 1 : 0]
        const groups = grouped ? [{ ...unit('g'), members: ids }] : []
        // Read after a timer, as IndexedDB is: a promise already resolved would replace the leftovers before the test resumes.
        idb.get.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 0, { sectors: ids.map(unit), groups, activeId, params: DEFAULT_DEMAND, calibrate: false })))
        await startAndWait(ids.length)
        const state = useStore.getState()
        expect(state.sectors.map((s) => s.id)).toEqual(ids)
        expect(state.groups?.map((g) => g.id)).toEqual(groups.map((g) => g.id))
        expect(state.activeId).toBe(activeId)
      }),
      { examples: [[stale, { ids: ['a', 'b'], grouped: true, last: true }]] },
    )
  })

  it('propriété : la reprise arrive en un seul changement, avec ses groupes, ses hypothèses et son secteur actif', async () => {
    const unit = (id: string) => ({ id, network: { contextLoaded: true, activityPoints: [], segments: [] }, edits: [] })
    const save = fc.record({
      ids: fc.constantFrom(['a'], ['a', 'b']),
      last: fc.boolean(),
      delay: fc.integer({ min: 0, max: 3600 }).filter((v) => v !== DEFAULT_DEMAND.levelCrossingDelayS),
    })
    await fc.assert(
      fc.property(save, async ({ ids, last, delay }) => {
        useStore.setState({ params: DEFAULT_DEMAND })
        const activeId = ids[last ? ids.length - 1 : 0]
        const params = { ...DEFAULT_DEMAND, levelCrossingDelayS: delay }
        idb.get.mockResolvedValue({ sectors: ids.map(unit), groups: [{ ...unit('g'), members: ids }], activeId, params, calibrate: false })
        const filled: ReturnType<typeof useStore.getState>[] = []
        const stop = useStore.subscribe((state) => {
          if (state.sectors.length) filled.push(state)
        })
        await startAndWait(ids.length)
        stop()
        const [first] = filled
        expect(first.sectors.map((s) => s.id)).toEqual(ids)
        expect(first.groups?.map((g) => g.id)).toEqual(['g'])
        expect(first.params).toEqual(params)
        expect(first.activeId).toBe(activeId)
      }),
    )
  })

  it('opens the project saved in the browser before the value of time existed, with the default values', async () => {
    const { valueOfTime: _omit, ...old } = DEFAULT_DEMAND
    const sector = { id: 'a', network: { contextLoaded: true, activityPoints: [] } }
    idb.get.mockResolvedValue({ sectors: [sector], activeId: 'a', params: old, calibrate: false })
    await startAndWait(1)
    expect(useStore.getState().params.valueOfTime).toEqual(DEFAULT_DEMAND.valueOfTime)
  })

  it('puts back the default of each parameter saved outside its bounds, and keeps the others', async () => {
    const params = structuredClone(DEFAULT_DEMAND)
    params.hcm.baseSaturation = -1
    params.hcm.allWayStopFlow = 3000
    params.hcm.stopGaps.through = { criticalGapS: 8, followUpS: -3.5 }
    params.levelCrossingDelayS = -100
    const sector = { id: 'a', network: { contextLoaded: true, activityPoints: [] } }
    idb.get.mockResolvedValue({ sectors: [sector], activeId: 'a', params, calibrate: false })
    await startAndWait(1)
    const expected = structuredClone(DEFAULT_DEMAND)
    expected.hcm.allWayStopFlow = 3000
    expected.hcm.stopGaps.through.criticalGapS = 8
    expect(useStore.getState().params).toEqual(expected)
  })

  it('remet la valeur par défaut d’une hypothèse du choix modal ou des camions hors bornes, et garde les autres', async () => {
    const saved = { ...structuredClone(DEFAULT_DEMAND), bikeSpeedKmh: -1, timeWeightPerMin: -1000, truckPce: -9, walkAccessM: 250, modeConstants: { car: 0.5, bike: 1e300, transit: -2 } }
    const sector = { id: 'a', network: { contextLoaded: true, activityPoints: [] } }
    idb.get.mockResolvedValue({ sectors: [sector], activeId: 'a', params: saved, calibrate: false })
    await startAndWait(1)
    const { bikeSpeedKmh, timeWeightPerMin, truckPce } = DEFAULT_DEMAND
    const modeConstants = { car: 0.5, bike: DEFAULT_DEMAND.modeConstants.bike, transit: -2 }
    expect(useStore.getState().params).toEqual({ ...saved, bikeSpeedKmh, timeWeightPerMin, truckPce, modeConstants })
  })

  it('puts back the default crossing delay when the saved one is above its maximum, and nothing else', async () => {
    const params = { ...structuredClone(DEFAULT_DEMAND), levelCrossingDelayS: 3601, throughShare: 0.5 }
    const sector = { id: 'a', network: { contextLoaded: true, activityPoints: [] } }
    idb.get.mockResolvedValue({ sectors: [sector], activeId: 'a', params, calibrate: false })
    await startAndWait(1)
    expect(useStore.getState().params).toEqual({ ...params, levelCrossingDelayS: DEFAULT_DEMAND.levelCrossingDelayS })
  })

  it('remet la valeur par défaut de chaque entrée de la demande hors bornes, par clé et par heure, et garde les autres', async () => {
    const params = structuredClone(DEFAULT_DEMAND)
    const expected = structuredClone(DEFAULT_DEMAND)
    Object.assign(params, { tripsPer100m2Home: -1, edgeTrafficFactor: 1e300, rampEdgeFactor: -0.3, throughShare: 1.5, odWholeZoneShare: -0.1, otherHomeShare: 2, outlierRatio: 0.5, distanceDecayPerKm: -1, zoneSizeM: 0 })
    for (const p of [params, expected]) {
      p.attraction.commercial = 7
      p.hourlyProfile[9] = 12
      p.outboundShare[9] = 1
      p.truckShare.primary = 0.5
    }
    params.attraction.point = -3
    params.poleProfiles.school[8] = -4
    params.truckShare.residential = 0.6
    params.truckHourly[0] = -1
    params.hourlyProfile[8] = -5
    params.outboundShare[7] = 1.2
    params.busesPerHour[23] = -2
    params.busesPerHour[22] = 1e6 + 1
    params.busesPerHour[21] = expected.busesPerHour[21] = 1e6
    params.valueOfTime.driverPerHour = -10
    const sector = { id: 'a', network: { contextLoaded: true, activityPoints: [] } }
    idb.get.mockResolvedValue({ sectors: [sector], activeId: 'a', params, calibrate: false })
    await startAndWait(1)
    expect(useStore.getState().params).toEqual(expected)
  })

  it('repairs the unusable speeds of the saved project without losing a sector', async () => {
    const BROKEN: unknown[] = [0, -50, null, 'abc', '50', {}, undefined, NaN, Infinity, 1e-38, 1e60]
    const value = fc.oneof(fc.constantFrom(...BROKEN), fc.double(), fc.anything())
    const unit = (id: string, segment: unknown, speed: unknown, add: unknown) => ({
      id,
      network: {
        contextLoaded: true,
        activityPoints: [],
        signals: [],
        buildings: [],
        nodes: [{ lon: -73.6, lat: 45.5, gateway: false }, { lon: -73.595, lat: 45.5, gateway: false }],
        segments: [{ id: 0, from: 0, to: 1, coords: [[-73.6, 45.5], [-73.595, 45.5]], roadClass: 'motorway', ramp: true, lanesForward: 1, lanesBackward: 1, calming: 'bump', speedKmh: segment }],
      },
      edits: [
        { kind: 'speed', segId: 0, speedKmh: speed },
        { kind: 'add', segId: 1_000_000, from: 0, to: 1, via: [], roadClass: 'residential', lanes: 1, speedKmh: add },
      ],
    })
    const usable = (v: unknown): v is number => typeof v === 'number' && v >= 5 && v <= 130
    await fc.assert(
      fc.property(value, value, value, value, async (segment, speed, add, calming) => {
        idb.get.mockResolvedValue({
          sectors: [unit('a', segment, speed, add), unit('b', segment, speed, add)],
          groups: [{ ...unit('g', segment, speed, add), members: ['a', 'b'] }],
          activeId: 'a',
          params: { ...DEFAULT_DEMAND, calmingSpeedKmh: { ...DEFAULT_DEMAND.calmingSpeedKmh, bump: calming } },
          calibrate: false,
        })
        await startAndWait(2)
        const { sectors, groups, params } = useStore.getState()
        expect(groups).toHaveLength(1)
        const keptCalming = typeof calming === 'number' && Number.isFinite(calming) && calming >= 5
        expect(params.calmingSpeedKmh.bump).toBe(keptCalming ? calming : DEFAULT_DEMAND.calmingSpeedKmh.bump)
        for (const { network, edits } of [...sectors, ...groups]) {
          expect(network.segments[0].speedKmh).toBe(usable(segment) ? segment : 60)
          expect(edits.map((e) => [e.kind, 'speedKmh' in e && e.speedKmh])).toEqual([...(usable(speed) ? [['speed', speed]] : []), ['add', usable(add) ? add : 50]])
          for (const time of buildGraph(applyEdits(network, edits), 'car', 16, params).freeTime) expect(Number.isFinite(time) && time > 0, `freeTime ${time}`).toBe(true)
        }
      }),
      { examples: BROKEN.map((v) => [v, v, v, v]) },
    )
  })
  it('remplace les classes inconnues de la sauvegarde sans perdre un secteur ni un groupe', async () => {
    const { ROAD_CLASSES } = await import('../engine/roadClasses')
    const UNKNOWN: unknown[] = ['zzz', '', 42, null, {}, undefined, ...Object.getOwnPropertyNames(Object.prototype)]
    const value = fc.oneof(fc.constantFrom(...UNKNOWN), fc.constantFrom(...Object.keys(ROAD_CLASSES)), fc.string(), fc.anything())
    const known = (v: unknown) => typeof v === 'string' && Object.keys(ROAD_CLASSES).includes(v)
    const unit = (id: string, segment: unknown, add: unknown, speed: number) => ({
      id,
      network: {
        contextLoaded: true,
        activityPoints: [],
        signals: [],
        buildings: [],
        nodes: [{ lon: -73.6, lat: 45.5, gateway: false }, { lon: -73.595, lat: 45.5, gateway: false }],
        segments: [{ id: 0, from: 0, to: 1, coords: [[-73.6, 45.5], [-73.595, 45.5]], roadClass: segment, ramp: false, lanesForward: 2, lanesBackward: 1, bike: 'none', calming: 'none', speedKmh: speed }],
      },
      edits: [{ kind: 'add', segId: 1_000_000, from: 0, to: 1, via: [], roadClass: add, lanes: 1, speedKmh: speed }],
    })
    await fc.assert(
      fc.property(value, value, fc.constantFrom(0, 30), async (segment, add, speed) => {
        idb.get.mockResolvedValue({
          sectors: [unit('a', segment, add, speed), unit('b', segment, add, speed)],
          groups: [{ ...unit('g', segment, add, speed), members: ['a', 'b'] }],
          activeId: 'a',
          params: DEFAULT_DEMAND,
          calibrate: false,
        })
        await startAndWait(2)
        const { sectors, groups, params } = useStore.getState()
        expect(groups).toHaveLength(1)
        for (const { network, edits } of [...sectors, ...groups]) {
          expect(network.segments[0]).toMatchObject({ roadClass: known(segment) ? segment : 'unclassified', lanesForward: segment === 'cycleway' ? 0 : 2, lanesBackward: segment === 'cycleway' ? 0 : 1 })
          expect(edits).toHaveLength(1)
          expect(edits[0]).toMatchObject({ kind: 'add', roadClass: known(add) ? add : 'residential' })
          expect(network.segments[0].speedKmh).toBeGreaterThanOrEqual(5)
          expect((edits[0] as { speedKmh: number }).speedKmh).toBeGreaterThanOrEqual(5)
          for (const mode of ['car', 'bike'] as const) buildGraph(applyEdits(network, edits), mode, 16, params)
        }
      }),
      { examples: UNKNOWN.map((v) => [v, v, 0]) },
    )
  })

  it('drops the unreadable GTFS routes kept for the context, and keeps the readable ones', async () => {
    const entry = { unmatchedAt: 0, createdBefore: 0, ref: '24', name: '', gtfs: { routeId: 'R24', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: [[-73.6, 45.501]] } }
    const timetables = { source: 'essai', importedAt: '2026-01-01T00:00:00.000Z', serviceDate: '2026-01-06', matched: 0, created: 0, unmatched: ['24'] }
    const unit = (id: string, waiting: unknown) => ({ id, edits: [], network: { contextLoaded: true, activityPoints: [], segments: [], gtfs: { ...timetables, waiting } } })
    const above = new Array(24).fill(1e6 + 1)
    const atMax = { ...entry, gtfs: { ...entry.gtfs, passagesByHour: new Array(24).fill(1e6) } }
    const broken = ['abc', [null], [{ ...entry, gtfs: { ...entry.gtfs, passagesByHour: above } }], [{ ...entry, gtfs: { ...entry.gtfs, passagesByHour: [1] } }], [{ ...entry, gtfs: { ...entry.gtfs, stops: [[NaN, 45.5]] } }]]
    for (const waiting of broken) {
      idb.get.mockResolvedValue({ sectors: [unit('a', waiting), unit('b', [atMax])], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
      await startAndWait(2)
      const [a, b] = useStore.getState().sectors
      expect(a.network.gtfs).toStrictEqual(timetables)
      expect(b.network.gtfs!.waiting).toEqual([atMax])
    }
  })

  it('drops the unreadable timetables of the save, without losing a sector or a group', async () => {
    const timetables = { source: 'essai', importedAt: '2026-01-01T00:00:00.000Z', serviceDate: '2026-01-06', matched: 0, created: 0, unmatched: ['24'] }
    const unit = (id: string, gtfs: unknown) => ({ id, members: ['a', 'b'], edits: [], network: { contextLoaded: true, activityPoints: [], segments: [], gtfs } })
    for (const broken of [{}, 'x', [], { unmatched: 'abc' }, 0, null, { ...timetables, matched: NaN }]) {
      idb.get.mockResolvedValue({ sectors: [unit('a', broken), unit('b', timetables)], groups: [unit('a+b', broken)], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
      await startAndWait(2)
      const { sectors, groups } = useStore.getState()
      expect(groups).toHaveLength(1)
      for (const { network } of [sectors[0], ...groups!]) expect('gtfs' in network).toBe(false)
      expect(sectors[1].network.gtfs).toEqual(timetables)
    }
  })

  it('retire les lignes illisibles ou en double de la sauvegarde et répare les textes, sans perdre de secteur ni de groupe', async () => {
    const line = (id: number, fields: object = {}) => ({ id, ref: '1', name: 'Un', wayIds: [1], ...fields })
    const unit = (id: string, transitLines: unknown) => ({ id, members: ['a', 'b'], edits: [], network: { contextLoaded: true, activityPoints: [], segments: [], transitLines } })
    await fc.assert(
      fc.property(fc.jsonValue(), fc.constantFrom('id', 'wayIds', 'ref', 'name', 'ligne', 'liste'), async (value, field) => {
        const lines = () => (field === 'liste' ? value : [line(1), field === 'ligne' ? value : line(2, { [field]: value }), line(1, { name: 'double' })])
        idb.get.mockResolvedValue({ sectors: [unit('a', lines()), unit('b', [line(3)])], groups: [unit('a+b', lines())], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
        await startAndWait(2)
        const { sectors, groups } = useStore.getState()
        expect(groups).toHaveLength(1)
        expect(sectors[1].network.transitLines).toEqual([line(3)])
        for (const { network } of [sectors[0], ...groups!]) {
          const kept = network.transitLines
          expect(Array.isArray(kept)).toBe(true)
          if (field !== 'liste') expect(kept[0]).toEqual(line(1))
          expect(new Set(kept.map((l) => l.id)).size).toBe(kept.length)
          for (const l of kept) {
            expect([typeof l.id, typeof l.ref, typeof l.name]).toEqual(['number', 'string', 'string'])
            expect(l.wayIds.every((w) => typeof w === 'number')).toBe(true)
          }
        }
      }),
      { numRuns: 30, examples: [[null, 'liste'], ['abc', 'liste'], [5, 'liste'], [null, 'ligne'], [5, 'wayIds'], [{}, 'ref'], [{}, 'name']] },
    )
  })

  it('borne les comptes des lignes reliées et créées par le GTFS à ce qui reste dans la sauvegarde, secteurs et groupes', async () => {
    const line = (id: number, wayIds: unknown = [1]) => ({ id, ref: '1', name: 'Un', wayIds })
    // Two OSM lines of one route, one per direction.
    const matched = (id: number, wayIds: unknown = [1]) => ({ ...line(id, wayIds), gtfs: { routeId: 'A', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: [] } })
    const gtfs = (matched: number, created: number) => ({ source: 'essai', importedAt: '2026-01-01T00:00:00.000Z', serviceDate: '2026-01-06', matched, created, unmatched: [] })
    const unit = (id: string, transitLines: unknown[], matched: number, created: number) => ({ id, members: ['a', 'b'], edits: [], network: { contextLoaded: true, activityPoints: [], segments: [], transitLines, gtfs: gtfs(matched, created) } })
    // Sector a holds unreadable lines; sector b was already saved without its lines, with the old counts.
    idb.get.mockResolvedValue({
      sectors: [unit('a', [line(-1_000_000, 5), line(-1_000_001), matched(1), matched(2), matched(3, 5)], 2, 2), unit('b', [], 1, 1)],
      groups: [unit('a+b', [line(-1_000_000, 5), matched(1, 5)], 1, 1)],
      activeId: 'a',
      params: DEFAULT_DEMAND,
      calibrate: false,
    })
    await startAndWait(2)
    const { sectors, groups } = useStore.getState()
    expect([...sectors, ...groups!].map(({ network }) => network.gtfs)).toEqual([gtfs(1, 1), gtfs(0, 0), gtfs(0, 0)])
  })

  it('drops the unreadable timetables of the saved lines, without losing a readable line, a sector or a group', async () => {
    const gtfs = { routeId: 'R1', passagesByHour: new Array(24).fill(1), minPerKm: null, stops: [[-73.6, 45.5]] }
    const line = (id: number, timetable: unknown) => ({ id, ref: '1', name: '', wayIds: [1], gtfs: timetable })
    const unit = (id: string, transitLines: unknown) => ({ id, members: ['a', 'b'], edits: [], network: { contextLoaded: true, activityPoints: [], segments: [], transitLines } })
    const atMax = { ...gtfs, passagesByHour: new Array(24).fill(1e6) }
    for (const broken of [{}, 'x', [], 0, null, { ...gtfs, passagesByHour: new Array(24).fill(-5) }, { ...gtfs, passagesByHour: new Array(24).fill(1e6 + 1) }, { ...gtfs, minPerKm: -1 }]) {
      const lines = () => [null, line(1, broken), line(2, atMax)]
      idb.get.mockResolvedValue({ sectors: [unit('a', lines()), unit('b', 'abc')], groups: [unit('a+b', lines())], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
      await startAndWait(2)
      const { sectors, groups } = useStore.getState()
      expect(groups).toHaveLength(1)
      const { gtfs: _dropped, ...bare } = line(1, gtfs)
      for (const { network } of [sectors[0], ...groups!]) expect(network.transitLines).toStrictEqual([bare, line(2, atMax)])
      expect(sectors[1].network.transitLines).toEqual([])
    }
  })

  it('propriété : chaque date d’import de la sauvegarde devient un texte, secteurs et groupes, et un texte est gardé', async () => {
    const unit = (id: string, importedAt: unknown) => ({ id, members: ['a', 'b'], edits: [], network: { contextLoaded: true, activityPoints: [], segments: [], importedAt } })
    // The browser save holds more than JSON does: an undefined field, a Date.
    const value = fc.oneof(fc.constantFrom<unknown>(undefined, null, 0, new Date(0), ''), fc.string(), fc.anything())
    await fc.assert(
      fc.property(value, value, async (a, b) => {
        idb.get.mockResolvedValue({ sectors: [unit('a', a), unit('b', '2026-01-01')], groups: [unit('a+b', b)], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
        await startAndWait(2)
        const { sectors, groups } = useStore.getState()
        const kept = (v: unknown) => (typeof v === 'string' ? v : '')
        expect([sectors[0], sectors[1], groups![0]].map((u) => u.network.importedAt)).toStrictEqual([kept(a), '2026-01-01', kept(b)])
      }),
    )
  })

  it('répare les aménagements cyclables inconnus de la sauvegarde, sans perdre un secteur, un groupe ni une autre modification', async () => {
    const { BIKE_INFRA } = await import('../engine/roadClasses')
    const UNKNOWN: unknown[] = ['zzz', '', 42, null, {}, undefined, ...Object.getOwnPropertyNames(Object.prototype)]
    const value = fc.oneof(fc.constantFrom(...UNKNOWN), fc.constantFrom(...Object.keys(BIKE_INFRA)), fc.string(), fc.anything())
    const known = (v: unknown) => typeof v === 'string' && Object.keys(BIKE_INFRA).includes(v)
    const unit = (id: string, roadClass: string, segment: unknown, change: unknown) => ({
      id,
      network: {
        contextLoaded: true,
        activityPoints: [],
        signals: [],
        buildings: [],
        nodes: [{ lon: -73.6, lat: 45.5, gateway: false }, { lon: -73.595, lat: 45.5, gateway: false }],
        segments: [{ id: 0, from: 0, to: 1, coords: [[-73.6, 45.5], [-73.595, 45.5]], roadClass, ramp: false, lanesForward: 1, lanesBackward: 1, bike: segment, calming: 'none', speedKmh: 50 }],
      },
      edits: [
        { kind: 'speed', segId: 0, speedKmh: 30 },
        { kind: 'bike', segId: 0, bike: change },
        { kind: 'rename', segId: 0, name: 'Rue B' },
        { kind: 'bike', segId: 0, bike: 'lane' },
      ],
    })
    await fc.assert(
      fc.property(value, value, fc.constantFrom('residential', 'cycleway'), async (segment, change, roadClass) => {
        idb.get.mockResolvedValue({
          sectors: [unit('a', roadClass, segment, change), unit('b', roadClass, segment, change)],
          groups: [{ ...unit('g', roadClass, segment, change), members: ['a', 'b'] }],
          activeId: 'a',
          params: DEFAULT_DEMAND,
          calibrate: false,
        })
        await startAndWait(2)
        const { sectors, groups, params } = useStore.getState()
        expect(groups).toHaveLength(1)
        for (const { network, edits } of [...sectors, ...groups]) {
          expect(network.segments[0].bike).toBe(known(segment) ? segment : roadClass === 'cycleway' ? 'path' : 'none')
          expect(edits.map((e) => (e.kind === 'bike' ? e.bike : e.kind))).toEqual(['speed', ...(known(change) ? [change] : []), 'rename', 'lane'])
          for (const list of [[], edits]) buildGraph(applyEdits(network, list), 'bike', 16, params)
        }
      }),
      { examples: UNKNOWN.map((v) => [v, v, 'residential']) },
    )
  })

  it('charge une sauvegarde dont une modification n’est pas un objet, et applyEdits passe partout', async () => {
    const network = { nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [], bbox: [0, 0, 1, 1], contextLoaded: true }
    const unit = (id: string) => ({ id, name: id, tile: { x: 1, y: 2 }, edits: [null, { kind: 'close', segId: 0 }, 5, 'x', true, []], sites: [], network: structuredClone(network) })
    idb.get.mockResolvedValue({ sectors: [unit('a'), unit('b')], groups: [{ ...unit('g'), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(2)
    const { sectors, groups } = useStore.getState()
    expect(groups).toHaveLength(1)
    for (const { network, edits } of [...sectors, ...groups]) {
      expect(edits).toEqual([{ kind: 'close', segId: 0 }])
      expect(() => applyEdits(network, edits)).not.toThrow()
    }
  })

  it('charge une sauvegarde dont des modifications ont un champ absent ou faux, les retire et calcule', async () => {
    const { simulate } = await import('../engine/simulate')
    const segment = { id: 0, from: 0, to: 1, coords: [[-73.6, 45.5], [-73.595, 45.5]], wayId: 1, name: 'Rue A', roadClass: 'residential', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 40, bike: 'none', bikeContraflow: false, calming: 'none' }
    const network = { nodes: [{ lon: -73.6, lat: 45.5, gateway: true }, { lon: -73.595, lat: 45.5, gateway: true }], signals: [], stops: [], turnBans: [], segments: [segment], buildings: [], activityPoints: [], transitLines: [], bbox: [-73.61, 45.49, -73.59, 45.51], contextLoaded: true }
    const good = [{ kind: 'rename', segId: 0, name: 'Rue B' }, { kind: 'add', segId: 1_000_000, from: 0, to: 1, roadClass: 'residential', lanes: 1, speedKmh: 40 }]
    const bad = [
      { kind: 'reshape', segId: 0 },
      { kind: 'add', segId: 1_000_002, from: 0, to: 1, via: [null], roadClass: 'residential', lanes: 1, speedKmh: 40 },
      { kind: 'stops', node: 1 },
      { kind: 'stops', node: 1, segIds: [0], yieldSegIds: 'x' },
      { kind: 'close', segId: { toString: 1 } },
      { kind: 'lanes', segId: 0 },
    ]
    const unit = (id: string) => ({ id, name: id, tile: { x: 1, y: 2 }, edits: structuredClone([good[0], ...bad, good[1]]), sites: [], network: structuredClone(network) })
    idb.get.mockResolvedValue({ sectors: [unit('a'), unit('b')], groups: [{ ...unit('g'), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(2)
    const { sectors, groups, params } = useStore.getState()
    expect(groups).toHaveLength(1)
    for (const { network, edits } of [...sectors, ...groups]) {
      expect(edits).toStrictEqual(good)
      expect(() => simulate({ scenarioKey: 'k', network, edits, params, sites: [], factors: null, calibrate: false })).not.toThrow()
    }
  })

  it('retire les voies et les feux hors bornes de la sauvegarde, remet la nouvelle rue à 1 voie et garde le reste', async () => {
    const segment = { id: 0, from: 0, to: 1, coords: [[-73.6, 45.5], [-73.595, 45.5]], roadClass: 'residential', ramp: false, lanesForward: 8, lanesBackward: 1, speedKmh: 40, bike: 'none', calming: 'none' }
    const network = { nodes: [{ lon: -73.6, lat: 45.5, gateway: true }, { lon: -73.595, lat: 45.5, gateway: true }], signals: [], buildings: [], segments: [segment], activityPoints: [], contextLoaded: true }
    const plan = { kind: 'signal', node: 1, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare: 0.3 }
    const add = { kind: 'add', segId: 1_000_000, from: 0, to: 1, roadClass: 'residential', lanes: 1, speedKmh: 40 }
    const edits = [
      { kind: 'lanes', segId: 0, lanes: -1 },
      { kind: 'lanes', segId: 0, lanes: 8 },
      { kind: 'lanes', segId: 0, lanes: 9 },
      { ...plan, cycleS: -1 },
      plan,
      { ...plan, mainGreenShare: 2 },
      { ...plan, leftPhaseShare: 0.5 },
      { ...add, lanes: -1 },
      { kind: 'rename', segId: 0, name: 'Rue B' },
    ]
    const unit = (id: string) => structuredClone({ id, network, edits })
    idb.get.mockResolvedValue({ sectors: [unit('a'), unit('b')], groups: [{ ...unit('g'), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(2)
    const { sectors, groups } = useStore.getState()
    expect(groups).toHaveLength(1)
    for (const unit of [...sectors, ...groups]) expect(unit.edits).toStrictEqual([edits[1], plan, add, edits[8]])
  })

  it('répare un type d’usage du sol inconnu de la sauvegarde, et le fichier enregistré ensuite s’ouvre', async () => {
    const network = { nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [], bbox: [0, 0, 1, 1], contextLoaded: true }
    const sector = { id: 'a', name: 'a', tile: { x: 1, y: 2 }, edits: [], sites: [], network }
    const landuseKinds = { retail: 'zzz', industrial: 'residential', farm: 3 }
    idb.get.mockResolvedValue({ sectors: [sector], activeId: 'a', params: { ...DEFAULT_DEMAND, landuseKinds }, calibrate: false })
    await startAndWait(1)
    const { sectors, groups, activeId, params, calibrate } = useStore.getState()
    const repaired = { retail: 'commercial', industrial: 'residential', farm: 'other' }
    expect(params.landuseKinds).toEqual(repaired)
    expect(parseProject(serializeProject({ sectors, groups, activeId, params, calibrate })).params.landuseKinds).toEqual(repaired)
  })

  it('remplace par 0 chaque surface de plancher inutilisable de la sauvegarde, dans les secteurs et les groupes', async () => {
    const BROKEN: unknown[] = [NaN, Infinity, -Infinity, -1e6, 'abc', '500', null, undefined, true, {}, []]
    const area = fc.oneof(fc.constantFrom(...BROKEN), fc.double(), fc.anything()).map((floorM2) => ({ floorM2 }))
    const buildings = fc.array(fc.oneof(area, fc.constant({})), { maxLength: 6 })
    const unit = (id: string, list: unknown[]) => ({
      id,
      network: { contextLoaded: true, activityPoints: [], segments: [], buildings: list.map((b, k) => ({ id: k, kind: 'residential', center: [-73.6, 45.5], ring: [], ...(b as object) })) },
      edits: [],
    })
    const expected = (list: unknown[]) =>
      unit('', list).network.buildings.map((b) => {
        const { floorM2 } = b as { floorM2?: unknown }
        return { ...b, floorM2: typeof floorM2 === 'number' && Number.isFinite(floorM2) && floorM2 >= 0 ? floorM2 : 0 }
      })
    await fc.assert(
      fc.property(buildings, buildings, async (inSector, inGroup) => {
        idb.get.mockResolvedValue({ sectors: [unit('a', inSector)], groups: [{ ...unit('g', inGroup), members: ['a'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
        await startAndWait(1)
        const { sectors, groups } = useStore.getState()
        expect(sectors[0].network.buildings).toStrictEqual(expected(inSector))
        expect(groups![0].network.buildings).toStrictEqual(expected(inGroup))
      }),
      { examples: BROKEN.map((floorM2): [unknown[], unknown[]] => [[{ floorM2 }], [{ floorM2 }]]) as never },
    )
  })

  it('retire de la sauvegarde les immeubles sans id ou sans centre, répare les autres champs et calcule', async () => {
    const { simulate } = await import('../engine/simulate')
    const segment = { id: 0, from: 0, to: 1, coords: [[-73.6, 45.5], [-73.595, 45.5]], wayId: 1, name: 'Rue A', roadClass: 'residential', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 40, bike: 'none', bikeContraflow: false, calming: 'none' }
    const network = { nodes: [{ lon: -73.6, lat: 45.5, gateway: true }, { lon: -73.595, lat: 45.5, gateway: true }], signals: [], stops: [], turnBans: [], segments: [segment], buildings: [], activityPoints: [], transitLines: [], bbox: [-73.61, 45.49, -73.59, 45.51], contextLoaded: true }
    const good = { id: 1, kind: 'other', landuse: 'retail', center: [-73.598, 45.5001], floorM2: 200, ring: [[-73.598, 45.5001]] }
    const last = { id: 3, kind: 'residential', center: [-73.597, 45.5001], floorM2: 100, ring: [] }
    const lost = [null, 0, 'x', [], {}, { ...good, id: '1' }, { ...good, center: undefined }, { ...good, center: [NaN, 45.5] }, { ...good, center: 'ab' }]
    const damaged = { ...good, id: 2, kind: { toString: 1 }, landuse: { toString: 1 }, ring: [[-73.6, Infinity]] }
    const unit = (id: string) => ({ id, name: id, tile: { x: 1, y: 2 }, edits: [], sites: [], network: structuredClone({ ...network, buildings: [good, ...lost, damaged, last] }) })
    idb.get.mockResolvedValue({ sectors: [unit('a'), unit('b')], groups: [{ ...unit('g'), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(2)
    const { sectors, groups, params } = useStore.getState()
    expect(groups).toHaveLength(1)
    const repaired = { id: 2, kind: 'other', center: good.center, floorM2: 200, ring: [] }
    for (const { network, edits } of [...sectors, ...groups]) {
      expect(network.buildings).toStrictEqual([good, repaired, last])
      expect(() => simulate({ scenarioKey: 'k', network, edits, params, sites: [], factors: null, calibrate: false })).not.toThrow()
    }
  })

  it('propriété : la reprise garde le premier immeuble lisible de chaque id, sans perdre de secteur, de groupe ni d’autre id', async () => {
    const drawn = fc.record({ id: fc.nat(3), readable: fc.boolean() })
    const list = fc.array(drawn, { maxLength: 8 })
    const buildingsOf = (entries: { id: number; readable: boolean }[]) =>
      entries.map(({ id, readable }, k) => ({ id, kind: 'residential', center: readable ? [-73.6, 45.5] : null, floorM2: k, ring: [] }))
    // La surface de plancher porte la place de l’entrée : elle dit laquelle a été gardée.
    const expected = (entries: { id: number; readable: boolean }[]) =>
      buildingsOf(entries).filter((b, k) => b.center && !entries.slice(0, k).some((e) => e.readable && e.id === b.id))
    const unit = (id: string, entries: { id: number; readable: boolean }[]) => ({ id, network: { contextLoaded: true, activityPoints: [], segments: [], buildings: buildingsOf(entries) }, edits: [] })
    const first = [{ id: 0, readable: false }, { id: 0, readable: true }, { id: 0, readable: true }, { id: 1, readable: true }]
    await fc.assert(
      fc.property(list, list, list, async (a, b, g) => {
        idb.get.mockResolvedValue({ sectors: [unit('a', a), unit('b', b)], groups: [{ ...unit('g', g), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
        await startAndWait(2)
        const { sectors, groups } = useStore.getState()
        expect(groups).toHaveLength(1)
        expect([...sectors, ...groups].map((u) => u.network.buildings)).toStrictEqual([a, b, g].map(expected))
      }),
      { examples: [[first, first, first]] },
    )
  })

  it('propriété : aucun contenu d’un immeuble de la sauvegarde ne fait lever la reprise ni les zones', async () => {
    const { buildZones } = await import('../engine/demand')
    const good = { id: 1, kind: 'residential', landuse: 'retail', center: [-73.6, 45.5], floorM2: 100, ring: [] }
    // Les centres générés restent près du réseau : un centre lointain fige le calcul.
    const near = (b: unknown) => {
      const center = (b as { center?: unknown } | null | undefined)?.center
      return !Array.isArray(center) || center.length !== 2 || !center.every((n) => Number.isFinite(n)) || (center[0] === -73.6 && center[1] === 45.5)
    }
    const damaged = fc.tuple(fc.constantFrom('id', 'kind', 'landuse', 'center', 'floorM2', 'ring'), fc.anything()).map(([field, value]) => ({ ...good, [field]: value }))
    const list = fc.array(fc.oneof(damaged, fc.anything()).filter(near), { maxLength: 6 })
    await fc.assert(
      fc.property(list, async (buildings) => {
        const network = { contextLoaded: true, activityPoints: [], segments: [], transitLines: [], nodes: [{ lon: -73.6, lat: 45.5, gateway: false }], bbox: [-73.61, 45.49, -73.59, 45.51], buildings }
        idb.get.mockResolvedValue({ sectors: [{ id: 'a', network, edits: [] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
        await startAndWait(1)
        const read = useStore.getState().sectors[0].network
        const net = applyEdits({ ...read, signals: [], stops: [], turnBans: [] }, [])
        expect(() => buildZones(net, Uint8Array.of(1), { entry: new Uint8Array(1), exit: new Uint8Array(1) }, DEFAULT_DEMAND, { entering: new Map(), leaving: new Map() })).not.toThrow()
      }),
      { examples: [[[null]], [[{ ...good, kind: { toString: 1 } }]], [[{}]]] },
    )
  })

  it('répare les voies et les feux du réseau sauvegardé, secteurs et groupe, et garde les autres feux', async () => {
    const segment = { id: 0, from: 0, to: 1, name: '', roadClass: 'residential', speedKmh: 40, bike: 'none', lanesForward: -1, lanesBackward: Number.NaN }
    const good = { node: 0, cycleS: 120, mainGreenShare: 0.5, leftPhaseShare: 0.1, source: 'osm' }
    const signals = [good, null, { node: 'x' }, { node: 1, cycleS: -1, mainGreenShare: 2, leftPhaseShare: 0.5 }]
    const unit = (id: string) => ({ id, name: id, tile: { x: 1, y: 2 }, edits: [], sites: [], network: structuredClone({ contextLoaded: true, activityPoints: [], segments: [segment], signals }) })
    idb.get.mockResolvedValue({ sectors: [unit('a'), unit('b')], groups: [{ ...unit('g'), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(2)
    const { sectors, groups } = useStore.getState()
    expect(groups).toHaveLength(1)
    for (const { network } of [...sectors, ...groups]) {
      expect(network.segments).toStrictEqual([{ ...segment, lanesForward: 0, lanesBackward: 0 }])
      expect(network.signals).toStrictEqual([good, { node: 1, cycleS: 90, mainGreenShare: 0.6 }])
    }
  })

  it('répare les passages piétons (crossings) du réseau sauvegardé, secteurs et groupe', async () => {
    const good = { at: [-73.6, 45.5], kind: 'marked', signalised: true, segId: 0 }
    const unit = (id: string, crossings: unknown) => ({ id, name: id, tile: { x: 1, y: 2 }, edits: [], sites: [], network: structuredClone({ contextLoaded: true, activityPoints: [], segments: [], crossings }) })
    // A save of an earlier version also carries `node`.
    const entries = [{ ...good, node: 0 }, null, { signalised: true }, { ...good, node: -1, kind: 5 }]
    idb.get.mockResolvedValue({ sectors: [unit('a', entries), unit('b', {})], groups: [{ ...unit('g', entries), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(2)
    const { sectors, groups } = useStore.getState()
    const { kind: _omit, ...unmapped } = good
    for (const { network } of [sectors[0], ...groups!]) expect(network.crossings).toStrictEqual([good, unmapped])
    expect(sectors[1].network).not.toHaveProperty('crossings')
  })

  it('donne à chaque tronçon sauvegardé sa place pour identifiant, secteurs et groupe, et garde à leur place les entrées illisibles', async () => {
    const segment = { from: 0, to: 1, name: '', roadClass: 'residential', speedKmh: 40, bike: 'none', lanesForward: 1, lanesBackward: 1 }
    const segments = [{ ...segment, id: 7 }, { ...segment, id: 7 }, null, { ...segment }, { ...segment, id: 0.5 }, 5, { ...segment, id: '0' }]
    const unit = (id: string) => ({ id, name: id, tile: { x: 1, y: 2 }, edits: [], sites: [], network: structuredClone({ contextLoaded: true, activityPoints: [], segments }) })
    idb.get.mockResolvedValue({ sectors: [unit('a'), unit('b')], groups: [{ ...unit('g'), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(2)
    const { sectors, groups } = useStore.getState()
    expect(groups).toHaveLength(1)
    const expected = segments.map((sg, i) => (typeof sg === 'object' && sg ? { ...sg, id: i } : sg))
    for (const { network } of [...sectors, ...groups!]) expect(network.segments).toStrictEqual(expected)
  })

  it('répare les nœuds illisibles de la sauvegarde à leur place, secteurs et groupe, sans envoyer un tracé vers [0, 0]', async () => {
    const at = (i: number) => [-73.6 + i * 0.002, 45.5]
    const node = (i: number) => ({ lon: at(i)[0], lat: at(i)[1], gateway: i !== 1 })
    const street = (i: number) => ({ id: i, from: i, to: i + 1, coords: [at(i), at(i + 1)], wayId: i + 1, name: 'Rue A', roadClass: 'residential', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 40, bike: 'none', bikeContraflow: false })
    const bbox = [-73.61, 45.49, -73.59, 45.51]
    // The first street has no shape left: the second one still tells where node 1 is. Nothing tells where node 3 is.
    const network = { nodes: [node(0), null, node(2), { lat: 'x' }], segments: [{ ...street(0), coords: undefined }, street(1)], signals: [], stops: [], turnBans: [], buildings: [], activityPoints: [], transitLines: [], bbox, contextLoaded: true }
    const unit = (id: string) => ({ id, name: id, tile: { x: 1, y: 2 }, edits: [], sites: [], network: structuredClone(network) })
    idb.get.mockResolvedValue({ sectors: [unit('a')], groups: [{ ...unit('g'), members: ['a'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(1)
    const { sectors, groups } = useStore.getState()
    for (const { network: read } of [...sectors, ...groups!]) {
      expect(read.nodes).toEqual([node(0), { lon: at(1)[0], lat: at(1)[1], gateway: false }, node(2), { lon: (bbox[0] + bbox[2]) / 2, lat: (bbox[1] + bbox[3]) / 2 }])
      expect(read.segments[0].coords).toEqual([at(0), at(1)])
    }
  })

  it('répare les références hors du réseau de la sauvegarde sans déplacer de tronçon, et le calcul passe', async () => {
    const { simulate } = await import('../engine/simulate')
    const nodes = [{ lon: -73.6, lat: 45.5, gateway: true }, { lon: -73.595, lat: 45.5, gateway: true }]
    const segment = { id: 0, from: 0, to: 1, coords: [[-73.6, 45.5], [-73.595, 45.5]], wayId: 1, name: 'Rue A', roadClass: 'residential', ramp: false, lanesForward: 1, lanesBackward: 1, speedKmh: 40, bike: 'none', bikeContraflow: false }
    const end = fc.oneof(fc.integer({ min: -2, max: 3 }), fc.constantFrom<unknown>(0.5, '0', 'length', null, undefined))
    const shape = fc.constantFrom<unknown>(segment.coords, undefined, [], [null, null], 'ab')
    const broken = fc.oneof(fc.record({ from: end, to: end, coords: shape }).map((change) => ({ ...segment, ...change })), fc.constantFrom<unknown>(null, 5, {}))
    const edits = [{ kind: 'node', ref: 1_000_000, lon: -73.598, lat: 45.5, onSeg: 0 }, { kind: 'reshape', segId: 1, via: [] }]
    await fc.assert(
      fc.property(fc.array(broken, { minLength: 1, maxLength: 3 }), fc.integer({ min: -1, max: 5 }), fc.boolean(), async (streets, ref, noNode) => {
        const network = {
          nodes: noNode ? [] : nodes,
          segments: [...structuredClone(streets), structuredClone(segment)],
          signals: [{ node: ref, cycleS: 90, mainGreenShare: 0.6 }],
          stops: [{ node: ref, segIds: [ref] }, null],
          turnBans: [null, { node: ref, fromSeg: ref, toSeg: 0 }],
          rightOnRed: 5,
          buildings: [], activityPoints: [], transitLines: [], bbox: [-73.61, 45.49, -73.59, 45.51], contextLoaded: true,
        }
        const unit = (id: string) => ({ id, name: id, tile: { x: 1, y: 2 }, edits: structuredClone(edits), sites: [], network: structuredClone(network) })
        idb.get.mockResolvedValue({ sectors: [unit('a'), unit('b')], groups: [{ ...unit('g'), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
        await startAndWait(2)
        const { sectors, groups, params } = useStore.getState()
        for (const unit of [...sectors, ...groups]) {
          const read = unit.network
          expect(read.segments).toHaveLength(noNode ? 0 : streets.length + 1)
          if (!noNode) expect(read.segments.at(-1)).toEqual({ ...segment, id: streets.length })
          const at = (v: number) => v >= 0 && v < read.nodes.length
          for (const sg of read.segments) expect(at(sg.from) && at(sg.to) && sg.coords.length >= 2).toBe(true)
          for (const e of [...read.signals, ...read.stops, ...read.turnBans]) expect(at(e.node)).toBe(true)
          expect(read.rightOnRed).toBeUndefined()
          expect(() => applyEdits(read, unit.edits)).not.toThrow()
          // Without a node there is no street left, and the calculation says so.
          if (!noNode) expect(() => simulate({ scenarioKey: 'k', network: read, edits: unit.edits, params, sites: [], factors: null, calibrate: false })).not.toThrow()
        }
      }),
      { numRuns: 60 },
    )
  })

  it('vide chaque nom de rue sauvegardé qui n’est pas un texte, secteurs et groupe, et garde les autres', async () => {
    const segment = { from: 0, to: 1, roadClass: 'residential', speedKmh: 40, bike: 'none', lanesForward: 1, lanesBackward: 1 }
    const names = [{}, { name: null }, { name: 5 }, { name: true }, { name: {} }, { name: [] }, { name: '' }, { name: 'Rue A' }]
    const segments = names.map((entry) => ({ ...segment, ...entry }))
    const unit = (id: string) => ({ id, name: id, tile: { x: 1, y: 2 }, edits: [], sites: [], network: structuredClone({ contextLoaded: true, activityPoints: [], segments }) })
    idb.get.mockResolvedValue({ sectors: [unit('a'), unit('b')], groups: [{ ...unit('g'), members: ['a', 'b'] }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(2)
    const { sectors, groups } = useStore.getState()
    expect(groups).toHaveLength(1)
    for (const { network } of [...sectors, ...groups!]) expect(network.segments.map((sg) => sg.name)).toEqual(['', '', '', '', '', '', '', 'Rue A'])
  })

  /** The highest series entry a file may hold. */
  const MAX_SERIES = Number.MAX_SAFE_INTEGER * 2 ** 32
  const entry = fc.oneof(
    fc.constantFrom(null, 0, -0, -1, -5, MAX_SERIES, -1e300),
    fc.integer({ min: -2000, max: 2000 }),
    fc.double({ min: -MAX_SERIES, max: MAX_SERIES, noNaN: true }),
  )
  const series = fc.array(entry, { minLength: 24, maxLength: 24 })
  const byKey = (keys: readonly string[]) => fc.dictionary(fc.constantFrom(...keys), series, { maxKeys: 3, noNullPrototype: true })
  /** A count site as `parseProject` accepts it, negative entries included. */
  const countSite = fc.record(
    {
      source: fc.constantFrom('montreal', 'mtmd', 'csv', 'communaute'),
      daily: fc.constantFrom(null, 1, 12_000, Number.MAX_SAFE_INTEGER),
      year: fc.constantFrom(null, 2024),
      hourly: byKey(MODES),
      approaches: byKey(COMPASS),
      turns: byKey(['NBLT', 'NBT', 'SBRT']),
    },
    { requiredKeys: ['source', 'daily', 'year', 'hourly'], noNullPrototype: true },
  )
  const countSites = fc.array(countSite, { maxLength: 4 }).map((list) => list.map((s, i) => ({ ...s, id: `s${i}`, name: 'x', lon: 0, lat: 0, target: 'node' })) as unknown as CountSite[])
  const TILES = [{ x: 1, y: 2 }, { x: 2, y: 2 }]
  const emptyNetwork = { nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [], bbox: [0, 0, 1, 1], importedAt: '2026-01-01', contextLoaded: true }
  /** Resumes a save of two sectors and their group, each with a copy of the sites given for it. */
  const resume = async (a: unknown, b: unknown, g: unknown) => {
    const unit = (id: string, sites: unknown) => ({ id, name: id, edits: [], network: structuredClone(emptyNetwork), ...(sites === undefined ? {} : { sites: structuredClone(sites) }) })
    const members = ['a', 'b']
    const group = { ...unit(groupId(members), g), tile: TILES[0], members, notices: [], network: { ...structuredClone(emptyNetwork), cells: TILES.map((t) => tileBbox(t)) } }
    idb.get.mockResolvedValue({ sectors: [{ ...unit('a', a), tile: TILES[0] }, { ...unit('b', b), tile: TILES[1] }], groups: [group], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false })
    await startAndWait(2)
    const { sectors, groups, activeId, params, calibrate } = useStore.getState()
    return { sectors, groups: groups!, activeId, params, calibrate }
  }
  /** `sites` with each negative series entry read as not counted, and nothing else changed. */
  const notCounted = (sites: CountSite[]) => {
    const read = (map: object) => Object.fromEntries(Object.entries(map as Record<string, (number | null)[]>).map(([key, list]) => [key, list.map((v) => (v !== null && v < 0 ? null : v))]))
    return sites.map((s) => ({ ...s, hourly: read(s.hourly), ...(s.approaches && { approaches: read(s.approaches) }), ...(s.turns && { turns: read(s.turns) }) }))
  }

  it('lit comme non comptée une heure négative enregistrée par v0.1.x, secteurs et groupe', async () => {
    const hours = (v: number) => [v, 7, ...new Array(22).fill(null)]
    const site = { id: 's', source: 'csv', name: 's', lon: 0, lat: 0, target: 'node', daily: null, year: null, hourly: { car: hours(-5) }, approaches: { N: hours(-1) }, turns: { NBLT: hours(-2) } }
    const { sectors, groups } = await resume([site], [site], [site])
    const expected = [null, 7, ...new Array(22).fill(null)]
    for (const { sites } of [...sectors, ...groups]) expect(sites).toStrictEqual([{ ...site, hourly: { car: expected }, approaches: { N: expected }, turns: { NBLT: expected } }])
  })

  it('propriété : la reprise ne change que les entrées de série négatives, secteurs et groupe', async () => {
    await fc.assert(
      fc.property(countSites, countSites, countSites, async (a, b, g) => {
        const { sectors, groups } = await resume(a, b, g)
        expect([sectors[0].sites, sectors[1].sites, groups[0].sites]).toStrictEqual([a, b, g].map(notCounted))
      }),
    )
  })

  it('propriété : quel que soit le contenu de `sites`, la reprise ne lève pas et ne perd ni secteur ni groupe', async () => {
    const junk = fc.anything()
    const maybeSeries = fc.oneof(junk, fc.array(junk, { maxLength: 4 }))
    const maybeByKey = fc.oneof(junk, fc.dictionary(fc.string(), maybeSeries, { maxKeys: 3 }))
    const sites = fc.oneof(junk, fc.array(fc.oneof(junk, fc.record({ hourly: maybeByKey, approaches: maybeByKey, turns: maybeByKey }, { requiredKeys: [] })), { maxLength: 4 }))
    const MALFORMED: unknown[] = [undefined, null, 'abc', 5, {}, [null], [5], [{}], [{ hourly: null }], [{ hourly: { car: null } }], [{ turns: { NBLT: 'abc' } }], [{ approaches: [null] }]]
    await fc.assert(
      fc.property(sites, sites, async (a, g) => {
        const { sectors, groups } = await resume(a, [], g)
        expect(sectors.map((s) => s.id)).toEqual(['a', 'b'])
        expect(groups).toHaveLength(1)
      }),
      { examples: MALFORMED.map((v) => [v, v]) },
    )
  })

  it('propriété : un projet repris, puis écrit, se relit avec les mêmes séries', async () => {
    // `-0` is written `0`, the one difference allowed: both sides go through JSON.
    const written = (units: { sites: CountSite[] }[]) => JSON.parse(JSON.stringify(units.map((u) => u.sites)))
    await fc.assert(
      fc.property(countSites, async (sites) => {
        const resumed = await resume(sites, sites, sites)
        const again = parseProject(serializeProject(resumed))
        expect(written([...again.sectors, ...again.groups!])).toStrictEqual(written([...resumed.sectors, ...resumed.groups]))
      }),
    )
  })

  it('propriété : après la reprise, les GEH sont nuls ou finis et les facteurs de calage bornés', async () => {
    const volume = fc.array(fc.double({ min: 0, max: 1e6, noNaN: true }), { minLength: 4, maxLength: 4 }).map((v) => Float32Array.from(v))
    const day = fc.array(volume, { minLength: 24, maxLength: 24 })
    const volumes = fc.record({ car: day, bike: day, transit: day, truck: day, through: day })
    const match = fc.uniqueArray(fc.tuple(fc.nat(3), fc.constantFrom(...COMPASS)), { maxLength: 4, selector: ([slot]) => slot })
    const finiteOrNull = (values: (number | null)[]) => expect(values.filter((v) => v !== null && !Number.isFinite(v))).toEqual([])
    await fc.assert(
      fc.property(countSites, fc.array(match, { minLength: 4, maxLength: 4 }), volumes, fc.nat(23), async (saved, slots, v, hour) => {
        const { sites } = (await resume(saved, [], [])).sectors[0]
        const matches = sites.map((s, i) => ({ siteId: s.id, slots: slots[i].map(([slot]) => slot), directions: slots[i].map(([, d]) => d), distanceM: 1 }))
        const fits = fitSites(sites, matches, v)
        const turns = matches.flatMap((m) => m.slots.map((slot) => ({ inSlot: slot, kind: 1, vph: Float32Array.from(v.car, (c) => c[slot]) }) as unknown as TurnResult))
        fits.forEach((fit, i) => {
          finiteOrNull([...(fit.geh ?? []), ...(fit.gehTruck ?? []), ...fit.approaches.flatMap((a) => a.geh ?? [])])
          finiteOrNull(fitTurns(sites[i], matches[i], turns).flatMap((t) => t.geh))
          finiteOrNull([siteQuality(sites[i], fit, hour, DEFAULT_DEMAND.countConfidence, new Date(0)).geh])
        })
        const { through, local } = calibrationFactors(sites, fits)
        expect([...through, ...local].filter((f) => !(f >= CALIBRATION_FACTOR_MIN && f <= CALIBRATION_FACTOR_MAX))).toEqual([])
      }),
      // Shrinking 120 series of volumes outlasts the test timeout.
      { endOnFailure: true },
    )
  })
})

describe('copie du projet enregistré illisible', () => {
  const KEY = 'trafficity:project:v2'
  const COPY = 'trafficity:project:unreadable'
  /** A negative count that the repairs erase in the first sector, before they fail on the second, which has no network. */
  const broken = (name = 'a') => ({
    sectors: [{ id: name, network: { contextLoaded: true, activityPoints: [[1, 2]] }, sites: [{ hourly: { car: [-1] } }] }, { id: 'b' }],
    activeId: name,
    params: {},
  })
  const readable = { sectors: [{ id: 'a', network: { contextLoaded: true, activityPoints: [] } }], activeId: 'a', params: DEFAULT_DEMAND, calibrate: false }

  /** IndexedDB as the browser keeps it: values are copied in and out. */
  let stored: Map<string, unknown>
  let writes: string[]
  const put = async (key: string, value: unknown) => {
    writes.push(key)
    stored.set(key, structuredClone(value))
  }

  beforeEach(() => {
    stored = new Map()
    writes = []
    idb.get.mockReset().mockImplementation(async (key: string) => structuredClone(stored.get(key)))
    idb.set.mockReset().mockImplementation(put)
  })

  /** A new launch of the application, with its own store and module state. */
  const launch = async () => {
    vi.resetModules()
    vi.mocked(window.setTimeout).mockClear()
    const actions = await import('./actions')
    const { useStore: store } = await import('./store')
    const files = await import('./files')
    actions.startApp()
    return { actions, store, files }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve))
  /** Changes the project, then runs the automatic save that the change scheduled. */
  const change = async (store: typeof useStore) => {
    vi.mocked(window.setTimeout).mockClear()
    store.setState({ calibrate: !store.getState().calibrate })
    for (const [run, ms] of vi.mocked(window.setTimeout).mock.calls) if (ms === 800) (run as () => void)()
    await settle()
  }

  it('garde la valeur telle qu’elle a été lue, avant toute écriture sous la première clé', async () => {
    stored.set(KEY, broken())
    const { store } = await launch()
    await settle()
    expect(stored.get(COPY)).toEqual(broken())
    expect(writes).toEqual([COPY])
    await change(store)
    expect(writes).toEqual([COPY, KEY])
    expect(stored.get(COPY)).toEqual(broken())
  })

  it('n’écrit rien sous la première clé tant que la copie est en cours', async () => {
    stored.set(KEY, broken())
    let release = () => {}
    idb.set.mockImplementation(async (key: string, value: unknown) => {
      if (key === COPY) await new Promise<void>((resolve) => (release = resolve))
      await put(key, value)
    })
    const { store } = await launch()
    await change(store)
    expect(writes).toEqual([])
    release()
    await settle()
    expect(writes).toEqual([COPY, KEY])
  })

  it('ne touche pas la première clé quand la copie est refusée, et copie avant l’enregistrement suivant', async () => {
    stored.set(KEY, broken())
    idb.set.mockRejectedValue(new Error('QuotaExceededError'))
    const { actions, store, files } = await launch()
    await settle()
    expect(store.getState()).toMatchObject({ unreadable: true })
    await change(store)
    expect(stored.get(KEY)).toEqual(broken())
    expect(store.getState().job).toMatchObject({ kind: 'failed', message: expect.stringContaining('L’enregistrement automatique') })
    await actions.saveUnreadable()
    expect(files.saveUnreadableFile).toHaveBeenLastCalledWith(broken())
    idb.set.mockImplementation(put)
    await change(store)
    expect(writes).toEqual([COPY, KEY])
    expect(stored.get(COPY)).toEqual(broken())
    await actions.saveUnreadable()
    expect(files.saveUnreadableFile).toHaveBeenLastCalledWith(broken())
  })

  it('dit pourquoi le fichier de la copie n’a pas pu être écrit', async () => {
    stored.set(KEY, broken())
    const { actions, store, files } = await launch()
    await settle()
    vi.mocked(files.saveUnreadableFile).mockRejectedValueOnce(new Error('disque plein'))
    await actions.saveUnreadable()
    expect(store.getState().job).toEqual({ kind: 'failed', message: 'disque plein' })
  })

  it('garde la copie après les enregistrements, un redémarrage et la réinitialisation, jusqu’à un autre projet illisible', async () => {
    stored.set(KEY, broken())
    const first = await launch()
    await settle()
    await change(first.store)
    await change(first.store)
    await first.actions.resetProject()
    expect(first.store.getState()).toMatchObject({ unreadable: true })
    await change(first.store)
    stored.set(KEY, readable)
    const second = await launch()
    await settle()
    await change(second.store)
    expect(second.store.getState()).toMatchObject({ unreadable: false })
    expect(stored.get(COPY)).toEqual(broken())
    stored.set(KEY, broken('z'))
    await launch()
    await settle()
    expect(stored.get(COPY)).toEqual(broken('z'))
  })

  it.each([
    ['lisible', () => stored.set(KEY, readable)],
    ['absent', () => {}],
    ['dont le navigateur refuse la lecture', () => idb.get.mockRejectedValueOnce(new Error('refused'))],
  ])('ne crée aucune copie d’un projet %s', async (_, prepare) => {
    prepare()
    const { store } = await launch()
    await settle()
    await change(store)
    expect(writes).toEqual([KEY])
    expect(store.getState().unreadable).toBeFalsy()
  })
})
