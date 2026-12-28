import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { communitySites } from '../state/communityData'
import { siteQuality } from '../ui/siteQuality'
import { COUNT_METHODS, communityEntry, communitySitesIn, parseCommunityEntry, parseCommunityFiles, type CommunityEntry } from './communityCounts'
import { DEFAULT_DEMAND } from './demand'
import { fitSites, keepRingSites, replaceSourceSites } from './counts'
import { applyEdits } from './graph'
import { buildNetwork, type OverpassResponse } from './osm'
import type { CountSite, SiteFit } from './types'

/** Every file of data/communaute/comptages/, examples included, by file name. */
const DATA = Object.fromEntries(
  Object.entries(import.meta.glob('../../data/communaute/comptages/*.json', { query: '?raw', import: 'default', eager: true }) as Record<string, string>).map(([path, text]) => [path.slice(path.lastIndexOf('/') + 1), text]),
)

const text = fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim() !== '')
const coord = (max: number) => fc.double({ min: -max, max, noNaN: true }).map((v) => (v === 0 ? 0 : v))
const day = fc.date({ min: new Date('1990-01-01'), max: new Date('2099-12-31'), noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10))
/** An accepted value: usual counts, and some up to the bound. */
const value = fc.oneof(
  { weight: 8, arbitrary: fc.nat(5000) },
  { weight: 1, arbitrary: fc.constant(Number.MAX_SAFE_INTEGER) },
  { weight: 1, arbitrary: fc.nat(Number.MAX_SAFE_INTEGER) },
)
const series = fc.array(fc.option(value, { nil: null }), { minLength: 24, maxLength: 24 })
const debits = fc
  .record({ auto: series, velo: series, bus: series, camion: series }, { requiredKeys: [] })
  .filter((d) => Object.values(d).some((s) => s.some((v) => v !== null)))

const entry: fc.Arbitrary<CommunityEntry> = fc.record({
  nom: text,
  lat: coord(90),
  lon: coord(180),
  type: fc.constantFrom('segment' as const, 'noeud' as const),
  source: text,
  licence: text,
  date: day,
  methode: fc.constantFrom(...COUNT_METHODS),
  auteur: text,
  debits,
})

/** A broken copy of a valid entry, with the field its error must name. */
const broken = fc.tuple(entry, fc.nat()).map(([valid, k]) => {
  const e: Record<string, unknown> = { ...valid }
  const required = ['nom', 'lat', 'lon', 'type', 'source', 'licence', 'date', 'methode', 'auteur', 'debits']
  const mutations: [string, () => void][] = [
    ...required.map((f): [string, () => void] => [f, () => delete e[f]]),
    ...['nom', 'source', 'licence', 'auteur'].map((f): [string, () => void] => [f, () => (e[f] = '  ')]),
    ['date', () => (e.date = '2025-02-30')],
    ['date', () => (e.date = '14/05/2025')],
    ['methode', () => (e.methode = 'radar')],
    ['type', () => (e.type = 'route')],
    ['lat', () => (e.lat = 91)],
    ['commentaire', () => (e.commentaire = 'x')],
    ['debits.auto', () => (e.debits = { ...valid.debits, auto: [1, 2] })],
    ['debits.moto', () => (e.debits = { ...valid.debits, moto: new Array(24).fill(1) })],
    ['debits', () => (e.debits = { auto: new Array(24).fill(null) })],
  ]
  const [field, mutate] = mutations[k % mutations.length]
  mutate()
  return { json: JSON.stringify(e), field }
})

describe('comptages de la communauté', () => {
  it('refus : an entry missing a field fails with the file and the field, never skipped', async () => {
    await fc.assert(
      fc.property(broken, ({ json, field }) => {
        expect(() => parseCommunityEntry('lieu.json', json)).toThrow(`lieu.json : champ « ${field} »`)
        expect(() => parseCommunityFiles({ '/data/communaute/comptages/lieu.json': json })).toThrow('lieu.json')
      }),
      { numRuns: 300 },
    )
    expect(() => parseCommunityEntry('lieu.json', '{ pas du json')).toThrow('lieu.json : JSON illisible.')
  })

  it('provenance : every site read has a non-empty source, licence, date and method', async () => {
    const check = (site: CountSite) => {
      expect(site.source).toBe('communaute')
      const p = site.provenance!
      for (const value of [p.reference, p.licence, p.date, p.method, p.author]) expect(value.trim()).not.toBe('')
      expect(site.year).toBe(Number(p.date.slice(0, 4)))
    }
    await fc.assert(
      fc.property(fc.array(entry, { maxLength: 5 }), (entries) => {
        const files = Object.fromEntries(entries.map((e, i) => [`comptages/site-${i}.json`, JSON.stringify(e)]))
        const sites = parseCommunityFiles(files)
        expect(sites).toHaveLength(entries.length)
        sites.forEach(check)
      }),
    )
    expect(Object.keys(DATA)).toContain('_exemple.json')
    for (const [file, json] of Object.entries(DATA)) check(parseCommunityEntry(file, json))
  })

  it.each([
    [Number.MAX_SAFE_INTEGER, true],
    [Number.MAX_SAFE_INTEGER + 1, false],
    [1e308, false],
    [-1, false],
  ])('borne : %d dans debits, acceptée : %s', (count, accepted) => {
    const written = JSON.stringify({ ...JSON.parse(DATA['_exemple.json']), debits: { auto: Array(24).fill(count) } })
    const read = () => parseCommunityEntry('lieu.json', written)
    if (accepted) expect(read().hourly.car).toEqual(Array(24).fill(count))
    else expect(read).toThrow(`lieu.json : champ « debits.auto » doit contenir des nombres de 0 à ${Number.MAX_SAFE_INTEGER}, ou null.`)
  })

  it('propriété : une entrée est refusée au-delà de la borne, sinon chacun de ses GEH est null ou fini, positif ou nul', async () => {
    const drawn = fc.oneof(
      { weight: 20, arbitrary: fc.option(value, { nil: null }) },
      { weight: 1, arbitrary: fc.constantFrom(Number.MAX_SAFE_INTEGER + 1, 1e300, 1e308) },
    )
    const day = fc.array(drawn, { minLength: 24, maxLength: 24 })
    const volume = fc.oneof(fc.constant(0), fc.float({ min: 0, max: 100_000, noNaN: true })).map((v) => Array.from({ length: 24 }, () => Float32Array.of(v)))
    const volumes = fc.record({ car: volume, bike: volume, transit: volume, truck: volume, through: volume })
    await fc.assert(
      fc.property(entry, day, day, volumes, (e, auto, camion, modelled) => {
        const read = () => parseCommunityEntry('lieu.json', JSON.stringify({ ...e, debits: { auto, camion } }))
        const over = (list: (number | null)[]) => list.some((v) => v !== null && v > Number.MAX_SAFE_INTEGER)
        const refused = over(auto) ? 'debits.auto' : over(camion) ? 'debits.camion' : [...auto, ...camion].every((v) => v === null) ? 'debits' : null
        if (refused) {
          expect(read).toThrow(`lieu.json : champ « ${refused} »`)
          return
        }
        const site = read()
        const [fit] = fitSites([site], [{ siteId: site.id, slots: [0], distanceM: 0 }], modelled)
        for (const g of [...fit.geh!, ...fit.gehTruck!]) expect(g === null || (Number.isFinite(g) && g >= 0)).toBe(true)
      }),
      { numRuns: 500 },
    )
  })

  it('aller-retour : an entry read then written back is unchanged, and so is the site', async () => {
    await fc.assert(
      fc.property(entry, (e) => {
        const site = parseCommunityEntry('lieu.json', JSON.stringify(e))
        expect(communityEntry(site)).toEqual(e)
        expect(parseCommunityEntry('lieu.json', JSON.stringify(communityEntry(site)))).toEqual(site)
      }),
      { numRuns: 300 },
    )
  })

  it('secteur : a site enters the sectors whose box holds it, and only those', async () => {
    const box = fc.tuple(coord(180), coord(90), coord(180), coord(90)).map(([a, b, c, d]) => [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)] as [number, number, number, number])
    await fc.assert(
      fc.property(fc.array(entry, { maxLength: 8 }), box, (entries, bbox) => {
        const sites = entries.map((e, i) => parseCommunityEntry(`s${i}.json`, JSON.stringify(e)))
        const inside = communitySitesIn(sites, bbox)
        const [w, s, e, n] = bbox
        expect(inside).toEqual(sites.filter((x) => x.lon >= w && x.lon <= e && x.lat >= s && x.lat <= n))
      }),
    )
  })

  it('leaves the examples out of the bundled data', () => {
    expect(parseCommunityFiles({ 'comptages/_exemple.json': '{}' })).toEqual([])
    expect(communitySites().some((s) => s.id.startsWith('communaute:_'))).toBe(false)
  })

  it('non-régression : merging one source never removes nor changes the sites of another', async () => {
    const site = (source: CountSite['source'], i: number): CountSite => ({ id: `${source}:${i}`, source, name: `${i}`, lon: 0, lat: 0, target: 'segment', hourly: { car: [i] }, daily: null, year: null })
    const sources: CountSite['source'][] = ['montreal', 'mtmd', 'csv', 'communaute']
    const sites = fc.array(fc.tuple(fc.constantFrom(...sources), fc.nat(99)).map(([s, i]) => site(s, i)), { maxLength: 12 })
    await fc.assert(
      fc.property(sites, fc.constantFrom(...sources), fc.array(fc.nat(99), { maxLength: 12 }), (current, source, incoming) => {
        const merged = replaceSourceSites(current, source, incoming.map((i) => site(source, i)))
        expect(merged.filter((x) => x.source !== source)).toEqual(current.filter((x) => x.source !== source))
        expect(merged.filter((x) => x.source === source)).toHaveLength(incoming.length)
      }),
    )
  })

  it('non-régression : merging through keepRingSites, as mergeSites does, keeps other sources and every count of the cell', async () => {
    // Three streets each way, running one block past a 2-block cell: ring counts on them are kept, others dropped.
    const STEP = 0.0015
    const [LON0, LAT0] = [-73.6, 45.5]
    const id = (r: number, c: number) => (r + 2) * 100 + (c + 2)
    const point = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
    const elements: OverpassResponse['elements'] = []
    const way = (wid: number, cells: [number, number][]) =>
      elements.push({ type: 'way', id: wid, nodes: cells.map(([r, c]) => id(r, c)), geometry: cells.map(([r, c]) => point(r, c)), tags: { highway: 'residential', name: `${wid}` } })
    const span = [-1, 0, 1, 2, 3]
    for (const r of [0, 1, 2]) way(1000 + r, span.map((c) => [r, c]))
    for (const c of [0, 1, 2]) way(2000 + c, span.map((r) => [r, c]))
    const bbox: [number, number, number, number] = [LON0 - STEP / 2, LAT0 - STEP / 2, LON0 + 2.5 * STEP, LAT0 + 2.5 * STEP]
    const net = applyEdits(buildNetwork({ elements }, bbox), [])
    const inCell = (x: CountSite) => x.lon >= bbox[0] && x.lon <= bbox[2] && x.lat >= bbox[1] && x.lat <= bbox[3]

    const sources: CountSite['source'][] = ['montreal', 'mtmd', 'csv', 'communaute']
    const at = (source: CountSite['source'], i: number, lon: number, lat: number): CountSite => ({ id: `${source}:${i}`, source, name: `${i}`, lon, lat, target: 'segment', hourly: { car: [i] }, daily: null, year: null })
    const lon = fc.double({ min: bbox[0] - 2 * STEP, max: bbox[2] + 2 * STEP, noNaN: true })
    const lat = fc.double({ min: bbox[1] - 2 * STEP, max: bbox[3] + 2 * STEP, noNaN: true })
    // Ring positions right on a street line make the "kept" branch common, not only the "dropped" one.
    const onStreet = fc.tuple(fc.constantFrom(-1, 3), fc.constantFrom(0, 1, 2), fc.boolean()).map(([out, k, vertical]) => (vertical ? [LON0 + k * STEP, LAT0 + out * STEP * 0.6] : [LON0 + out * STEP * 0.6, LAT0 + k * STEP]))
    const position = fc.oneof(fc.tuple(lon, lat), onStreet)
    const sites = (source: fc.Arbitrary<CountSite['source']>) => fc.array(fc.tuple(source, fc.nat(99), position).map(([s, i, [x, y]]) => at(s, i, x, y)), { maxLength: 10 })

    await fc.assert(
      fc.property(sites(fc.constantFrom(...sources)), sites(fc.constant('communaute')), (current, incoming) => {
        const kept = keepRingSites(net, incoming)
        const merged = replaceSourceSites(current, 'communaute', kept)
        expect(merged.filter((x) => x.source !== 'communaute')).toEqual(current.filter((x) => x.source !== 'communaute'))
        expect(merged.filter((x) => x.source === 'communaute')).toEqual(kept)
        expect(kept.filter((x) => !incoming.includes(x))).toEqual([])
        expect(incoming.filter((x) => kept.includes(x))).toEqual(kept)
        expect(kept.filter(inCell)).toEqual(incoming.filter(inCell))
        expect(keepRingSites(net, kept)).toEqual(kept)
      }),
      { numRuns: 300 },
    )
    // The ring branch is exercised: a count on a street past the east edge is kept, one between streets is dropped.
    const ring = keepRingSites(net, [at('communaute', 1, LON0 + 2.8 * STEP, LAT0 + STEP), at('communaute', 2, LON0 + 2.8 * STEP, LAT0 + 1.5 * STEP)])
    expect(ring.map((x) => x.id)).toEqual(['communaute:1'])
  })

  it('propriété : les id des comptages de la communauté restent uniques, de la lecture des fichiers aux rechargements dans le secteur', async () => {
    const bbox: [number, number, number, number] = [-73.6, 45.5, -73.5, 45.6]
    const net = applyEdits(buildNetwork({ elements: [] }, bbox), [])
    // The app bundles the files of one folder, so their names are distinct. Some sites fall outside the sector.
    const stem = fc.oneof(fc.constantFrom('a', 'a.json', 'A'), fc.string({ minLength: 1 })).filter((x) => !x.includes('/') && !x.startsWith('_'))
    const file = fc.record({ stem, lon: fc.constantFrom(-73.55, -73.4) })
    const files = fc.uniqueArray(file, { selector: (x) => x.stem, maxLength: 8 })
    const text = (lon: number) => JSON.stringify({ nom: 'n', lat: 45.55, lon, type: 'segment', source: 's', licence: 'l', date: '2025-05-14', methode: 'manuel', auteur: 'a', debits: { auto: Array(24).fill(1) } })
    await fc.assert(
      fc.property(fc.array(files, { maxLength: 4 }), (loads) => {
        let sites: CountSite[] = []
        for (const load of loads) {
          const parsed = parseCommunityFiles(Object.fromEntries(load.map((f) => [`comptages/${f.stem}.json`, text(f.lon)])))
          sites = replaceSourceSites(sites, 'communaute', keepRingSites(net, communitySitesIn(parsed, bbox)))
          expect(new Set(sites.map((x) => x.id)).size).toBe(sites.length)
          expect(sites).toHaveLength(load.filter((f) => f.lon === -73.55).length)
        }
      }),
    )
  })

  it('bout en bout : the example file shows up, with its source and date, in the sector that holds it', () => {
    const file = '_exemple.json'
    const site = parseCommunityEntry(file, DATA[file])
    const montreal: CountSite = { id: 'montreal:1', source: 'montreal', name: 'A', lon: site.lon, lat: site.lat, target: 'node', hourly: { car: new Array(24).fill(10) }, daily: null, year: 2026 }
    const sector = [site.lon - 0.005, site.lat - 0.005, site.lon + 0.005, site.lat + 0.005] as [number, number, number, number]
    const elsewhere = [site.lon + 1, site.lat + 1, site.lon + 1.01, site.lat + 1.01] as [number, number, number, number]
    expect(communitySitesIn([site], elsewhere)).toEqual([])
    const sites = replaceSourceSites([montreal], 'communaute', communitySitesIn([site], sector))
    expect(sites).toEqual([montreal, site])

    const fit: SiteFit = { siteId: site.id, matched: true, distanceM: 4, model: { car: new Array(24).fill(500), bike: [], transit: [], truck: [] }, geh: new Array(24).fill(1.5), gehTruck: null, modelThrough: null, approaches: [] }
    const { text } = siteQuality(site, fit, 8, DEFAULT_DEMAND.countConfidence, new Date('2026-05-14T00:00:00Z'))
    expect(text).toMatch(/^Communauté 2025, 8 h : 538 véh\. comptés, 500 dans le modèle\./)
    expect(text).toContain('Source : https://example.org/rapport-de-comptage-saint-denis.pdf (CC-BY 4.0), comptage manuel du 2025-05-14, proposé par exemple.')
  })
})

describe('comptages de la communauté : modes de debits', () => {
  const INHERITED = Object.getOwnPropertyNames(Object.prototype)
  const MODES_BY_KEY: Record<string, string> = { auto: 'car', velo: 'bike', bus: 'transit', camion: 'truck' }
  /** `fromEntries` creates `__proto__` as a key of its own, which an object literal does not. */
  const written = (pairs: [string, unknown][]) => JSON.stringify({ ...JSON.parse(DATA['_exemple.json']), debits: Object.fromEntries(pairs) })

  it('refuse chaque nom hérité d’Object.prototype', () => {
    expect(written([['__proto__', []]])).toContain('"__proto__":')
    for (const name of INHERITED) {
      expect(() => parseCommunityEntry('lieu.json', written([[name, Array(24).fill(1)]])), name).toThrow(`lieu.json : champ « debits.${name} » inconnu`)
    }
  })

  it('propriété : un site accepté n’a que des modes connus et au moins un comptage, et s’écrit avec les mêmes debits', async () => {
    const key = fc.oneof({ weight: 6, arbitrary: fc.constantFrom(...Object.keys(MODES_BY_KEY)) }, { weight: 1, arbitrary: fc.constantFrom(...INHERITED) }, { weight: 1, arbitrary: fc.string() })
    const pairs = fc.uniqueArray(fc.tuple(key, series), { selector: ([k]) => k, maxLength: 4 })
    await fc.assert(
      fc.property(pairs, (drawn) => {
        const read = () => parseCommunityEntry('lieu.json', written(drawn))
        const known = drawn.every(([k]) => Object.hasOwn(MODES_BY_KEY, k))
        if (!known || drawn.every(([, s]) => s.every((v) => v === null))) {
          expect(read).toThrow('lieu.json : champ « debits')
          return
        }
        const site = read()
        expect(Object.keys(site.hourly).sort()).toEqual(drawn.map(([k]) => MODES_BY_KEY[k]).sort())
        expect(Object.values(site.hourly).some((s) => s!.some((v) => v !== null))).toBe(true)
        expect(communityEntry(site).debits).toEqual(Object.fromEntries(drawn))
      }),
      { examples: INHERITED.map((name): [[string, (number | null)[]][]] => [[[name, Array(24).fill(1)]]]), numRuns: 300 },
    )
  })
})
