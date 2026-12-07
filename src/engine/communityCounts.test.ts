import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { communitySites } from '../state/communityData'
import { siteQuality } from '../ui/siteQuality'
import { COUNT_METHODS, communityEntry, communitySitesIn, parseCommunityEntry, parseCommunityFiles, type CommunityEntry } from './communityCounts'
import { keepRingSites, replaceSourceSites } from './counts'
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
const series = fc.array(fc.option(fc.nat(5000), { nil: null }), { minLength: 24, maxLength: 24 })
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
  it('refus : an entry missing a field fails with the file and the field, never skipped', () => {
    fc.assert(
      fc.property(broken, ({ json, field }) => {
        expect(() => parseCommunityEntry('lieu.json', json)).toThrow(`lieu.json : champ « ${field} »`)
        expect(() => parseCommunityFiles({ '/data/communaute/comptages/lieu.json': json })).toThrow('lieu.json')
      }),
      { numRuns: 300 },
    )
    expect(() => parseCommunityEntry('lieu.json', '{ pas du json')).toThrow('lieu.json : JSON illisible.')
  })

  it('provenance : every site read has a non-empty source, licence, date and method', () => {
    const check = (site: CountSite) => {
      expect(site.source).toBe('communaute')
      const p = site.provenance!
      for (const value of [p.reference, p.licence, p.date, p.method, p.author]) expect(value.trim()).not.toBe('')
      expect(site.year).toBe(Number(p.date.slice(0, 4)))
    }
    fc.assert(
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

  it('aller-retour : an entry read then written back is unchanged, and so is the site', () => {
    fc.assert(
      fc.property(entry, (e) => {
        const site = parseCommunityEntry('lieu.json', JSON.stringify(e))
        expect(communityEntry(site)).toEqual(e)
        expect(parseCommunityEntry('lieu.json', JSON.stringify(communityEntry(site)))).toEqual(site)
      }),
      { numRuns: 300 },
    )
  })

  it('secteur : a site enters the sectors whose box holds it, and only those', () => {
    const box = fc.tuple(coord(180), coord(90), coord(180), coord(90)).map(([a, b, c, d]) => [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)] as [number, number, number, number])
    fc.assert(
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

  it('non-régression : merging one source never removes nor changes the sites of another', () => {
    const site = (source: CountSite['source'], i: number): CountSite => ({ id: `${source}:${i}`, source, name: `${i}`, lon: 0, lat: 0, target: 'segment', hourly: { car: [i] }, daily: null, year: null })
    const sources: CountSite['source'][] = ['montreal', 'mtmd', 'csv', 'communaute']
    const sites = fc.array(fc.tuple(fc.constantFrom(...sources), fc.nat(99)).map(([s, i]) => site(s, i)), { maxLength: 12 })
    fc.assert(
      fc.property(sites, fc.constantFrom(...sources), sites, (current, source, incoming) => {
        const merged = replaceSourceSites(current, source, incoming.map((x) => ({ ...x, source })))
        expect(merged.filter((x) => x.source !== source)).toEqual(current.filter((x) => x.source !== source))
        expect(merged.filter((x) => x.source === source)).toHaveLength(incoming.length)
      }),
    )
  })

  it('non-régression : merging through keepRingSites, as mergeSites does, keeps other sources and every count of the cell', () => {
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

    fc.assert(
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

  it('propriété : les id des comptages de la communauté restent uniques, de la lecture des fichiers aux rechargements dans le secteur', () => {
    const bbox: [number, number, number, number] = [-73.6, 45.5, -73.5, 45.6]
    const net = applyEdits(buildNetwork({ elements: [] }, bbox), [])
    // The app bundles the files of one folder, so their names are distinct. Some sites fall outside the sector.
    const stem = fc.oneof(fc.constantFrom('a', 'a.json', 'A'), fc.string({ minLength: 1 })).filter((x) => !x.includes('/') && !x.startsWith('_'))
    const file = fc.record({ stem, lon: fc.constantFrom(-73.55, -73.4) })
    const files = fc.uniqueArray(file, { selector: (x) => x.stem, maxLength: 8 })
    const text = (lon: number) => JSON.stringify({ nom: 'n', lat: 45.55, lon, type: 'segment', source: 's', licence: 'l', date: '2025-05-14', methode: 'manuel', auteur: 'a', debits: { auto: Array(24).fill(1) } })
    fc.assert(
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
    const { text } = siteQuality(site, fit, 8)
    expect(text).toMatch(/^Communauté 2025, 8 h : 538 véh\. comptés, 500 dans le modèle\./)
    expect(text).toContain('Source : https://example.org/rapport-de-comptage-saint-denis.pdf (CC-BY 4.0), comptage manuel du 2025-05-14, proposé par exemple.')
  })
})
