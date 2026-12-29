import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { LEFT_CRITICAL_GAP_S, LEFT_FOLLOW_UP_S, STOP_CRITICAL_GAP_S, STOP_FOLLOW_UP_S, STOP_MIN_CAPACITY, bprTime, carTimes, controlDelay, delayOnMovements, leftGapCapacity, moveExtras, movementDelay, routeTimes, signalDelay, stopCapacity } from './assign'
import { CALIBRATION_FACTOR_MAX, CALIBRATION_FACTOR_MIN, EDGE_SECTION_MAX_ANGLE_DEG, EDGE_SECTION_MAX_M, calibrationFactors, csvRows, fitSites, fitTurns, geh, keepRingSites, matchEdgeSection, matchSites, parseGenericCounts, parseMontrealCounts, parseMtmdEdgeSections, parseMtmdSections, replaceSourceSites } from './counts'
import { DEFAULT_DEMAND } from './demand'
import { LocalProjection, polylineLengthM, polylineMidpoint } from './geo'
import { MAX_LEFT_PHASE, applyEdits, buildGraph } from './graph'
import { buildGroupNetwork, buildNetwork, type OverpassResponse } from './osm'
import { ROAD_CLASSES } from './roadClasses'
import { edgeVolumes, referenceZones, simulate } from './simulate'
import { COMPASS, MODES, type Compass, type CountSite, type Edit, type EdgeSection, type LngLat, type Mode, type SiteFit, type TurnResult } from './types'

const LAT = 45.7
const LON = -73.65
const D = 0.002
const bbox: [number, number, number, number] = [LON - D, LAT - D, LON + D, LAT + D]

/** A primary road east-west and a residential street north-south, crossing at the centre and running past the sector edge. */
function crossing(): OverpassResponse {
  const way = (id: number, nodes: number[], points: [number, number][], highway: string, name: string) => ({
    type: 'way' as const,
    id,
    nodes,
    geometry: points.map(([lon, lat]) => ({ lon, lat })),
    tags: { highway, name },
  })
  const xs = [-2, -0.5, 0, 0.5, 2].map((k) => LON + k * D)
  const ys = [-2, -0.5, 0, 0.5, 2].map((k) => LAT + k * D)
  return {
    elements: [
      way(1, [11, 12, 1, 13, 14], xs.map((x) => [x, LAT]), 'primary', 'Route 335'),
      way(2, [21, 22, 1, 23, 24], ys.map((y) => [LON, y]), 'residential', 'Rue des Pins'),
    ],
  }
}

/** A GeoJSON answer of the MTMD service with one section, as `mtmdUrl` returns it. */
const mtmdAnswer = (coordinates: [number, number][], djma: string) => ({
  features: [
    {
      id: 'circulation_routier.1',
      properties: { ide_sectn_trafc: 4200, des_debut_sous_route: 'Route 344', des_fin_sous_route: 'A-640', val_djma_annee_1: djma, djma_annee_1: 2025 },
      geometry: { type: 'LineString' as const, coordinates },
    },
  ],
})

const network = buildNetwork(crossing(), bbox)
const along = mtmdAnswer(
  [
    [LON - 3 * D, LAT + 0.00005],
    [LON + 3 * D, LAT + 0.00005],
  ],
  '26000.0',
)

/** Modelled volumes of four slots, which are also the indexes of `COMPASS` that name their directions. */
const SLOTS = [0, 1, 2, 3]
const volume = fc.oneof(fc.constant(0), fc.float({ min: 0, max: 100_000, noNaN: true }))
// Same volume at every hour: the counts are what varies from hour to hour.
const day = fc.array(volume, { minLength: SLOTS.length, maxLength: SLOTS.length }).map((v) => Array.from({ length: 24 }, () => Float32Array.from(v)))
const volumes = fc.record({ car: day, bike: day, transit: day, truck: day, through: day })

/** A finite coordinate past `limit` on either side, as written in a file. */
const outside = (limit: number) =>
  fc
    .tuple(fc.oneof(fc.constantFrom(limit + 1e-6, limit + 1, 500, 1e308), fc.double({ min: limit, minExcluded: true, max: 1e308, noNaN: true })), fc.constantFrom(1, -1))
    .map(([value, sign]) => String(sign * value))

describe('générateurs de volumes modélisés', () => {
  it('chaque slot est un index de COMPASS', () => {
    for (const s of SLOTS) expect(COMPASS[s]).toBeDefined()
  })

  it('propriété : cinq séries de 24 heures identiques, une valeur finie entre 0 et 100 000 par slot', async () => {
    await fc.assert(
      fc.property(volumes, (modelled) => {
        expect(Object.keys(modelled).sort()).toEqual(['bike', 'car', 'through', 'transit', 'truck'])
        for (const series of Object.values(modelled)) {
          expect(series).toHaveLength(24)
          for (const hour of series) {
            expect(hour).toHaveLength(SLOTS.length)
            expect(hour).toEqual(series[0])
            for (const v of hour) expect(Number.isFinite(v) && v >= 0 && v <= 100_000).toBe(true)
          }
        }
      }),
    )
  })
})

describe('MTMD DJMA at the gateways', () => {
  it('keeps the whole geometry and the latest DJMA of each section', () => {
    expect(parseMtmdEdgeSections(along)).toEqual([{ id: 'mtmd:4200', name: "Route 344 jusqu'à A-640", daily: 26000, year: 2025, lines: [along.features[0].geometry.coordinates] }])
    expect(parseMtmdEdgeSections(mtmdAnswer([[LON, LAT]], ''))).toEqual([])
  })

  it('gives a gateway of the numbered road half the DJMA per direction, times the edge factor, and the class volume elsewhere', () => {
    const withSections = { ...network, edgeSections: parseMtmdEdgeSections(along) }
    const volumes = edgeVolumes(applyEdits(withSections, []), DEFAULT_DEMAND)
    const onRoute = network.segments.filter((sg) => sg.name === 'Route 335').flatMap((sg) => [sg.from, sg.to]).filter((n) => network.nodes[n].gateway)
    const onStreet = network.segments.filter((sg) => sg.name === 'Rue des Pins').flatMap((sg) => [sg.from, sg.to]).filter((n) => network.nodes[n].gateway)
    expect(onRoute).toHaveLength(2)
    expect(onStreet).toHaveLength(2)
    for (const node of onRoute) expect(volumes.get(node)).toMatchObject({ daily: 13000, section: { id: 'mtmd:4200' } })
    for (const node of onStreet) expect(volumes.get(node)).toEqual({ daily: ROAD_CLASSES.residential.edgeDailyPerLane, section: null })

    const zones = referenceZones(withSections, { ...DEFAULT_DEMAND, edgeTrafficFactor: 2 }).filter((z) => z.kind === 'gateway')
    for (const node of onRoute) expect(zones.find((z) => z.node === node)?.throughDaily).toBe(26000)
  })

  it('keeps the class volume without sections, and for a section crossing the road', () => {
    const across = { ...network, edgeSections: parseMtmdEdgeSections(mtmdAnswer([[LON - 2 * D, LAT - 3 * D], [LON - 2 * D, LAT + 3 * D]], '26000.0')) }
    for (const net of [network, across]) {
      const volumes = edgeVolumes(applyEdits(net, []), DEFAULT_DEMAND)
      for (const v of volumes.values()) expect(v.section).toBeNull()
    }
  })

  it('matches only a section near the gateway and running its way', () => {
    const [section] = parseMtmdEdgeSections(along)
    expect(matchEdgeSection([section], [LON + D, LAT], 0)).toBe(section)
    expect(matchEdgeSection([section], [LON + D, LAT], 180)).toBe(section)
    expect(matchEdgeSection([section], [LON + D, LAT], 90)).toBeNull()
    expect(matchEdgeSection([section], [LON + D, LAT + 0.001], 0)).toBeNull()
    expect(matchEdgeSection([section], [LON + D, LAT], Number.NaN)).toBeNull()
  })
})

describe('MTMD : un seul site par section', () => {
  /** Few identifiers, so that lists often repeat one. */
  const key = fc.integer({ min: 1, max: 4 })
  /** Few distinct lines, so that copies of one id draw the same line or different ones. */
  const line = fc
    .record({ east: fc.integer({ min: 1, max: 3 }), north: fc.integer({ min: 0, max: 3 }) })
    .map(({ east, north }): [number, number][] => [
      [LON, LAT + north * D],
      [LON + east * D, LAT + north * D],
    ])
  const geometry = fc.oneof(
    fc.constant(null),
    line.map((coordinates) => ({ type: 'LineString' as const, coordinates })),
    fc.array(line, { minLength: 1, maxLength: 3 }).map((coordinates) => ({ type: 'MultiLineString' as const, coordinates })),
  )
  const copy = fc.record({
    djma: fc.constantFrom('', '0', '10', '20', '30', '9007199254740991', '9007199254740992', '1e308'),
    year: fc.constantFrom('', '2024', '2025'),
    from: fc.constantFrom('', 'Route 344', 'A-640'),
    geometry,
  })
  type Copy = typeof copy extends fc.Arbitrary<infer T> ? T : never
  const feature = (properties: { ide_sectn_trafc?: number }, id: number | undefined, { djma, year, from, geometry }: Copy) => ({
    id,
    properties: { ...properties, des_debut_sous_route: from, val_djma_annee_1: djma, djma_annee_1: year },
    geometry,
  })
  const features = fc.array(
    fc.tuple(fc.option(key, { nil: undefined }), fc.option(key, { nil: undefined }), copy).map(([ide, id, c]) => feature(ide === undefined ? {} : { ide_sectn_trafc: ide }, id, c)),
    { maxLength: 12 },
  )

  it('propriété : les id des sites sont uniques', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        const ids = parseMtmdSections({ features: list }).map((s) => s.id)
        expect(new Set(ids).size).toBe(ids.length)
      }),
    )
  })

  it('propriété : la première copie utilisable de chaque id gagne, dans l’ordre de la réponse', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        // A feature parsed alone cannot be deduplicated: it gives its site, or nothing when it is not usable.
        const alone = list.flatMap((f) => parseMtmdSections({ features: [f] }))
        const first = alone.filter((site, i) => alone.findIndex((other) => other.id === site.id) === i)
        expect(parseMtmdSections({ features: list })).toEqual(first)
      }),
    )
  })

  it('propriété : des identifiants différents, ide_sectn_trafc ou à défaut id, restent des sites différents', async () => {
    const named = fc.uniqueArray(fc.record({ name: fc.integer({ min: 1, max: 50 }), fallback: fc.boolean(), other: fc.integer({ min: 1, max: 50 }) }), { selector: (n) => n.name })
    await fc.assert(
      fc.property(named, (list) => {
        const usable: Copy = {
          djma: '10',
          year: '2025',
          from: '',
          geometry: {
            type: 'LineString',
            coordinates: [
              [LON, LAT],
              [LON + D, LAT],
            ],
          },
        }
        const sites = parseMtmdSections({ features: list.map((n) => (n.fallback ? feature({}, n.name, usable) : feature({ ide_sectn_trafc: n.name }, n.other, usable))) })
        expect(sites.map((s) => s.id)).toEqual(list.map((n) => (n.fallback ? `mtmd:id:${n.name}` : `mtmd:${n.name}`)))
      }),
    )
  })

  it('propriété : les id des sections de bord sont uniques', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        const ids = parseMtmdEdgeSections({ features: list }).map((s) => s.id)
        expect(new Set(ids).size).toBe(ids.length)
      }),
    )
  })

  it('propriété : nom, DJMA, année et ordre des sections de bord viennent de la première copie utilisable', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        const alone = list.flatMap((f) => parseMtmdEdgeSections({ features: [f] }))
        const first = alone.filter((section, i) => alone.findIndex((other) => other.id === section.id) === i)
        const head = ({ id, name, daily, year }: (typeof alone)[number]) => ({ id, name, daily, year })
        expect(parseMtmdEdgeSections({ features: list }).map(head)).toEqual(first.map(head))
      }),
    )
  })

  it('propriété : une section de bord a les tracés de toutes les copies utilisables de son id, sans en inventer', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        const before = structuredClone(list)
        const sections = parseMtmdEdgeSections({ features: list })
        const drawn = (lines: unknown[]) => new Set(lines.map((l) => JSON.stringify(l)))
        for (const section of sections) {
          const copies = list.filter((f) => parseMtmdEdgeSections({ features: [f] })[0]?.id === section.id)
          const expected = copies.flatMap((f) => (f.geometry!.type === 'LineString' ? [f.geometry!.coordinates] : f.geometry!.coordinates))
          expect(drawn(section.lines)).toEqual(drawn(expected))
        }
        expect(list).toEqual(before)
      }),
    )
  })

  it('propriété : sections de bord et sites ont les mêmes id, DJMA et années, dans le même ordre', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        const values = ({ id, daily, year }: { id: string; daily: number | null; year: number | null }) => ({ id, daily, year })
        expect(parseMtmdEdgeSections({ features: list }).map(values)).toEqual(parseMtmdSections({ features: list }).map(values))
      }),
    )
  })

  it('propriété : à distances différentes, la section retenue au bord ne dépend pas de l’ordre', async () => {
    const offsets = fc.uniqueArray(fc.integer({ min: -9, max: 9 }), { minLength: 1, maxLength: 6, selector: Math.abs })
    const shuffled = offsets.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length })))
    await fc.assert(
      fc.property(shuffled, ([list, other]) => {
        // Parallel lines about 3.3 m apart, all within reach of the gateway.
        const section = (offset: number) => ({
          id: `mtmd:${offset}`,
          name: '',
          daily: 100 + offset,
          year: null,
          lines: [
            [
              [LON - D, LAT + offset * 0.00003],
              [LON + D, LAT + offset * 0.00003],
            ] as [number, number][],
          ],
        })
        expect(matchEdgeSection(other.map(section), [LON, LAT], 0)).toEqual(matchEdgeSection(list.map(section), [LON, LAT], 0))
      }),
    )
  })
})

describe('MTMD : borne du DJMA', () => {
  const MAX = Number.MAX_SAFE_INTEGER
  /** Along Route 335, past both gateways, with its midpoint on that of a segment so that the site matches it. */
  const line: [number, number][] = [
    [LON - 3 * D, LAT + 0.00005],
    [LON + 2 * D, LAT + 0.00005],
  ]
  /** One section whose year of rank k (1 to 10) is `values[k - 1]`, dated 2026 - k. */
  const section = (values: (string | number | null | undefined)[]) => ({
    features: [
      {
        properties: {
          ide_sectn_trafc: 1,
          ...Object.fromEntries(values.flatMap((v, i) => (v === undefined ? [] : [[`val_djma_annee_${i + 1}`, v], [`djma_annee_${i + 1}`, 2025 - i]]))),
        },
        geometry: { type: 'LineString' as const, coordinates: line },
      },
    ],
  })
  /** The DJMA and year each reader publishes for a section. */
  const read = (values: (string | number | null | undefined)[]) =>
    [parseMtmdSections(section(values)), parseMtmdEdgeSections(section(values))].map((list) => list.map(({ daily, year }) => ({ daily, year })))

  /** A published value with what a reader must make of it: the DJMA, or null when the year is unusable. */
  const djma = fc.oneof(
    fc.constantFrom<(string | number | null | undefined)[]>(undefined, null, '', '0', '-1', 'abc', 'Infinity', '9007199254740992', '1e308', 1e308, MAX + 1).map((raw) => ({ raw, daily: null })),
    fc.constantFrom<(string | number)[]>(String(MAX), MAX, '500', 26000).map((raw) => ({ raw, daily: Number(raw) })),
    fc.integer({ min: 1, max: 100000 }).map((n) => ({ raw: `${n}.0`, daily: n })),
  )

  it('garde la borne et rejette la valeur juste au-dessus et 1e308', () => {
    expect(read([String(MAX)])).toEqual([[{ daily: MAX, year: 2025 }], [{ daily: MAX, year: 2025 }]])
    for (const above of ['9007199254740992', '1e308']) expect(read([above])).toEqual([[], []])
  })

  it('passe à l’année utilisable suivante au-dessus de la borne', () => {
    const next = { daily: 500, year: 2024 }
    expect(read(['1e308', '500'])).toEqual([[next], [next]])
    expect(read(['1e308', '9007199254740992'])).toEqual([[], []])
  })

  it('propriété : tout DJMA publié est fini, positif et au plus à la borne', async () => {
    const raw = fc.oneof(fc.double().map(String), fc.constantFrom('1e308', '9007199254740992', String(MAX)))
    await fc.assert(
      fc.property(fc.array(raw, { minLength: 1, maxLength: 10 }), (values) => {
        for (const { daily } of read(values).flat()) expect(daily! > 0 && daily! <= MAX).toBe(true)
      }),
    )
  })

  it('propriété : DJMA et année viennent du plus petit rang dont la valeur est utilisable', async () => {
    await fc.assert(
      fc.property(fc.array(djma, { maxLength: 10 }), (years) => {
        const k = years.findIndex((y) => y.daily !== null)
        const expected = k === -1 ? [] : [{ daily: years[k].daily, year: 2025 - k }]
        expect(read(years.map((y) => y.raw))).toEqual([expected, expected])
      }),
    )
  })

  it('propriété : jusqu’à la borne, demande aux portes, voitures simulées et facteurs de recalage restent finis et bornés', async () => {
    const daily = fc.oneof(fc.constantFrom(1, 26000, MAX), fc.integer({ min: 1, max: MAX }), fc.double({ min: Number.MIN_VALUE, max: MAX, noNaN: true }))
    const finite = (values: Iterable<number>) => [...values].every((v) => Number.isFinite(v) && v >= 0)
    await fc.assert(
      fc.property(daily, (value) => {
        const answer = section([value])
        const withSections = { ...network, edgeSections: parseMtmdEdgeSections(answer) }
        const zones = referenceZones(withSections, DEFAULT_DEMAND)
        expect(zones.some((z) => z.kind === 'gateway')).toBe(true)
        expect(finite(zones.flatMap((z) => (z.kind === 'gateway' ? [z.throughDaily] : [])))).toBe(true)

        const { result } = simulate({ scenarioKey: 'base', network: withSections, edits: [], params: DEFAULT_DEMAND, sites: parseMtmdSections(answer), factors: null, calibrate: true })
        expect(result.fits.map((f) => f.matched)).toEqual([true])
        for (const hour of result.car) expect(finite(hour)).toBe(true)
        for (const factor of [...result.calibrationFactors.through, ...result.calibrationFactors.local]) {
          expect(factor).toBeGreaterThanOrEqual(CALIBRATION_FACTOR_MIN)
          expect(factor).toBeLessThanOrEqual(CALIBRATION_FACTOR_MAX)
        }
      }),
      { numRuns: 30, examples: [[MAX]] },
    )
  })

  /** `crossing` as drawn, without any control, then with each control its centre can have. */
  const centre = network.nodes.findIndex((_, n) => network.segments.filter((sg) => sg.from === n || sg.to === n).length === 4)
  const arriving = network.segments.filter((sg) => sg.from === centre || sg.to === centre)
  const minor = arriving.filter((sg) => sg.roadClass === 'residential').map((sg) => sg.id)
  const controls: Edit[][] = [
    [],
    [{ kind: 'signal', node: centre, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare: 0.1 }],
    [{ kind: 'signal', node: centre, cycleS: 90, mainGreenShare: 0.6, leftPhaseShare: 0 }],
    [{ kind: 'stops', node: centre, segIds: minor }],
    [{ kind: 'stops', node: centre, segIds: arriving.map((sg) => sg.id) }],
    [{ kind: 'stops', node: centre, segIds: minor, yield: true }],
  ]
  const graphs = controls.flatMap((edits) =>
    [DEFAULT_DEMAND.hcm, { ...DEFAULT_DEMAND.hcm, adjust: 1 }].map((hcm) => buildGraph(applyEdits(network, edits), 'car', 16, undefined, hcm)),
  )
  const finite = (values: Iterable<number>) => [...values].every((v) => Number.isFinite(v) && v >= 0)

  it('les variantes de crossing ont chacune leur contrôle', () => {
    expect(minor).toHaveLength(2)
    expect(graphs.map((g) => [g.cycle.some((c) => c > 0), Math.max(...g.stop)])).toEqual(
      [[false, 0], [true, 0], [true, 0], [false, 1], [false, 2], [false, 3]].flatMap((v) => [v, v]),
    )
  })

  it('propriété : jusqu’à la borne, temps, retards et délais simulés restent finis et positifs ou nuls', async () => {
    const daily = fc.oneof(fc.constantFrom(1, 26000, 1e15, MAX), fc.integer({ min: 1, max: MAX }), fc.double({ min: Number.MIN_VALUE, max: MAX, noNaN: true }))
    await fc.assert(
      fc.property(daily, fc.boolean(), fc.constantFrom(...controls), (value, calibrate, edits) => {
        const answer = section([value])
        const withSections = { ...network, edgeSections: parseMtmdEdgeSections(answer) }
        const sim = simulate({ scenarioKey: 'base', network: withSections, edits, params: DEFAULT_DEMAND, sites: parseMtmdSections(answer), factors: null, calibrate })
        const open = new Set(sim.car.slot)
        for (const hour of sim.result.carTime) hour.forEach((t, slot) => expect(open.has(slot) ? Number.isFinite(t) : Number.isNaN(t)).toBe(true))
        expect(sim.result.hours.map((h) => Number.isFinite(h.carDelayHours))).toEqual(Array(24).fill(true))
        for (const series of [sim.carLinkTimes, sim.routeTimes, sim.moveExtras, sim.result.carControlDelay]) {
          for (const hour of series) expect(finite(hour)).toBe(true)
        }
      }),
      { numRuns: 30, examples: [1e15, MAX].flatMap((v) => controls.flatMap((edits) => [true, false].map((c): [number, boolean, Edit[]] => [v, c, edits]))) },
    )
  })

  const huge = [9e307, Number.MAX_VALUE]
  const flow = fc.oneof(fc.constantFrom(0, ...huge), fc.double({ min: 0, max: 5000, noNaN: true }), fc.double({ min: 0, max: Number.MAX_VALUE, noNaN: true }))
  const loaded = fc.constantFrom(...graphs).chain((g) =>
    fc.record({
      g: fc.constant(g),
      pcu: fc.array(flow, { minLength: g.nLinks, maxLength: g.nLinks }),
      leftPcu: fc.array(flow, { minLength: g.nLinks, maxLength: g.nLinks }),
      l: fc.nat(g.nLinks - 1),
      more: flow,
    }),
  )
  /**
   * Every link of every graph at the same volume, with no car turning left: from 6e5 the gaps in the opposing flow
   * round to 0, and at the huge volumes the sums of the flows an approach yields to overflow.
   */
  const saturated = graphs.flatMap((g) =>
    [6e5, ...huge].map((v): [{ g: typeof g; pcu: number[]; leftPcu: number[]; l: number; more: number }] => [
      { g, pcu: Array<number>(g.nLinks).fill(v), leftPcu: Array<number>(g.nLinks).fill(0), l: 0, more: v },
    ]),
  )

  it('propriété : tout volume donne un temps fini, au moins le temps libre, qui ne baisse pas quand le volume de l’arc monte', async () => {
    await fc.assert(
      fc.property(loaded, ({ g, pcu, l, more }) => {
        const times = carTimes(g, pcu)
        times.forEach((t, k) => expect(Number.isFinite(t) && t >= g.freeTime[k]).toBe(true))
        const higher = pcu.map((v, k) => (k === l ? Math.min(Number.MAX_VALUE, v + more) : v))
        expect(carTimes(g, higher)[l]).toBeGreaterThanOrEqual(times[l])
      }),
      { examples: saturated },
    )
  })

  it('propriété : tout volume donne des retards, des coûts de route et des délais de mouvement finis et positifs ou nuls', async () => {
    await fc.assert(
      fc.property(loaded, ({ g, pcu, leftPcu }) => {
        expect(finite(pcu.map((_, l) => controlDelay(g, l, pcu)))).toBe(true)
        expect(finite(routeTimes(g, carTimes(g, pcu), pcu))).toBe(true)
        expect(finite(moveExtras(g, pcu, leftPcu))).toBe(true)
      }),
      { examples: saturated },
    )
  })

  const freeTime = fc.oneof(
    fc.constantFrom(0, 1e-7, 1e-5, 1),
    fc.float({ min: 0, max: Math.fround(1e-3), noNaN: true }),
    fc.float({ min: 0, noNaN: true, noDefaultInfinity: true }),
  )
  /** A loaded graph whose links have any free time a Float32Array holds, 0 and nearly 0 included. */
  const timed = loaded.chain(({ g, pcu }) =>
    fc.array(freeTime, { minLength: g.nLinks, maxLength: g.nLinks }).map((free) => ({ g: { ...g, freeTime: Float32Array.from(free) }, pcu })),
  )
  /** Each graph that puts a delay on its movements, at a free time of 0 and of nearly 0, under 40 volumes. */
  const shortLinks = graphs
    .filter((g) => g.cycle.some((_, l) => delayOnMovements(g, l)))
    .flatMap((g) =>
      [0, 1e-7, 1e-5].flatMap((free) =>
        Array.from({ length: 40 }, (_, i) => ({ g: { ...g, freeTime: new Float32Array(g.nLinks).fill(free) }, pcu: Array<number>(g.nLinks).fill((i + 1) * 17) })),
      ),
    )
  const shortRuns = { examples: shortLinks.map((e): [typeof e] => [e]), numRuns: shortLinks.length + 200 }
  /** `routeTimes` before its floor at 0. */
  const unfloored = (g: (typeof graphs)[number], times: Float32Array, pcu: number[], l: number) => (delayOnMovements(g, l) ? times[l] - controlDelay(g, l, pcu) : times[l])

  it('les exemples à temps libre nul ou minuscule font passer la soustraction sous 0, aux feux et aux arrêts', () => {
    const below = new Set<string>()
    for (const { g, pcu } of shortLinks) {
      const times = carTimes(g, pcu)
      for (let l = 0; l < g.nLinks; l++) if (unfloored(g, times, pcu, l) < 0) below.add(`${g.cycle[l] > 0 ? 'feu' : 'arrêt'} ${g.freeTime[l] === 0 ? 'nul' : 'minuscule'}`)
    }
    expect([...below].sort()).toEqual(['arrêt minuscule', 'arrêt nul', 'feu minuscule', 'feu nul'])
  })

  it('propriété : tout temps libre et tout volume donnent des coûts de route finis et positifs ou nuls', async () => {
    await fc.assert(
      fc.property(timed, ({ g, pcu }) => {
        expect(finite(routeTimes(g, carTimes(g, pcu), pcu))).toBe(true)
      }),
      shortRuns,
    )
  })

  it('propriété : un coût déjà positif ou nul reste celui de la soustraction, et le temps de l’arc là où les mouvements ne portent aucun délai', async () => {
    await fc.assert(
      fc.property(timed, ({ g, pcu }) => {
        const times = carTimes(g, pcu)
        routeTimes(g, times, pcu).forEach((cost, l) => {
          if (!delayOnMovements(g, l)) expect(cost).toBe(times[l])
          else if (unfloored(g, times, pcu, l) >= 0) expect(cost).toBe(unfloored(g, times, pcu, l))
        })
      }),
      shortRuns,
    )
  })

  it('propriété : un coût de route vaut au moins le temps libre, à l’arrondi 32 bits du temps de l’arc près', async () => {
    await fc.assert(
      fc.property(timed, ({ g, pcu }) => {
        const times = carTimes(g, pcu)
        routeTimes(g, times, pcu).forEach((cost, l) => expect(g.freeTime[l] - cost).toBeLessThanOrEqual(times[l] * 2 ** -24))
      }),
      shortRuns,
    )
  })

  it('propriété : un tampon réutilisé donne les mêmes coûts qu’un tableau neuf, sans modifier les temps ni les volumes', async () => {
    await fc.assert(
      fc.property(timed, flow, ({ g, pcu }, before) => {
        const times = carTimes(g, pcu)
        const [givenTimes, givenPcu] = [times.slice(), [...pcu]]
        const other = Array<number>(g.nLinks).fill(before)
        const out = routeTimes(g, carTimes(g, other), other)
        expect(routeTimes(g, times, pcu, out)).toBe(out)
        expect(out).toEqual(routeTimes(g, times, pcu))
        expect(times).toEqual(givenTimes)
        expect(pcu).toEqual(givenPcu)
      }),
      { ...shortRuns, examples: shortLinks.map((e): [typeof e, number] => [e, 5000]) },
    )
  })

  /** One approach of a signal of `crossing`, with or without a protected left phase, under any volumes. */
  const signalled = fc.constantFrom(...graphs.filter((g) => g.cycle.some((c) => c > 0))).chain((g) =>
    fc.record({
      g: fc.constant(g),
      l: fc.constantFrom(...[...g.cycle.keys()].filter((l) => g.cycle[l] > 0)),
      pcu: fc.array(flow, { minLength: g.nLinks, maxLength: g.nLinks }),
    }),
  )
  const opposingArcs = (g: (typeof graphs)[number], l: number) => [...g.opposing.slice(g.oppStart[l], g.oppStart[l + 1])]
  /** Each approach of each signal with no protected phase, every link at a volume that leaves no gap in the opposing flow. */
  const noGap = graphs
    .filter((g) => g.cycle.some((c, l) => c > 0 && g.leftProtected[l] === 0))
    .flatMap((g) => [...g.cycle.keys()].filter((l) => g.cycle[l] > 0).map((l) => ({ g, l, pcu: Array<number>(g.nLinks).fill(6e5) })))

  it('propriété : sans virage à gauche, le délai du virage à gauche ne dépend pas du débit opposé', async () => {
    expect(noGap.some(({ g, l }) => opposingArcs(g, l).length > 0)).toBe(true)
    await fc.assert(
      fc.property(signalled, ({ g, l, pcu }) => {
        expect(movementDelay(g, l, 1, pcu, 0)).toBe(signalDelay(g.cycle[l], Math.min(1, g.leftProtected[l] + g.green[l]), 0))
      }),
      { examples: noGap.map((e): [typeof e] => [e]) },
    )
  })

  it('propriété : un délai de virage à gauche déjà fini est celui de la formule sans garde', async () => {
    await fc.assert(
      fc.property(signalled, flow, ({ g, l, pcu }, leftPcu) => {
        const opposing = opposingArcs(g, l).reduce((sum, k) => sum + pcu[k], 0)
        const capacity = Math.max(1, g.leftLanes[l]) * (g.baseSaturation * g.leftProtected[l] + g.green[l] * Math.min(leftGapCapacity(opposing), g.baseSaturation))
        const before = signalDelay(g.cycle[l], Math.min(1, g.leftProtected[l] + g.green[l]), Math.min(1, leftPcu / capacity))
        if (Number.isFinite(before)) expect(movementDelay(g, l, 1, pcu, leftPcu)).toBe(before)
      }),
      { examples: noGap.map((e): [typeof e, number] => [e, 1]) },
    )
  })

  it('propriété : le délai du virage à gauche ne baisse pas quand le débit tournant monte', async () => {
    await fc.assert(
      fc.property(signalled, flow, flow, ({ g, l, pcu }, a, b) => {
        expect(movementDelay(g, l, 1, pcu, Math.max(a, b))).toBeGreaterThanOrEqual(movementDelay(g, l, 1, pcu, Math.min(a, b)))
      }),
      { examples: noGap.map((e): [typeof e, number, number] => [e, 0, Number.MIN_VALUE]) },
    )
  })

  // The tolerance covers the rounding of the capacity between two close opposing flows.
  it('propriété : le délai du virage à gauche ne baisse pas quand le débit opposé monte', async () => {
    await fc.assert(
      fc.property(signalled, flow, flow, flow, ({ g, l, pcu }, a, b, leftPcu) => {
        const at = (volume: number) => {
          const loads = [...pcu]
          for (const k of opposingArcs(g, l)) loads[k] = volume
          return movementDelay(g, l, 1, loads, leftPcu)
        }
        expect(at(Math.max(a, b))).toBeGreaterThanOrEqual(at(Math.min(a, b)) * (1 - 1e-9))
      }),
      { examples: noGap.map((e): [typeof e, number, number, number] => [e, 5000, 6e5, 1]) },
    )
  })

  it('propriété : avec des réglages de feu dans les bornes de l’interface, le vert d’un virage à gauche reste sous 1', async () => {
    const cycleS = fc.double({ min: 40, max: 150, noNaN: true })
    const mainGreenShare = fc.double({ min: 0.2, max: 0.8, noNaN: true })
    const leftPhaseShare = fc.double({ min: 0, max: MAX_LEFT_PHASE, noNaN: true })
    await fc.assert(
      fc.property(cycleS, mainGreenShare, leftPhaseShare, (cycle, main, left) => {
        const g = buildGraph(applyEdits(network, [{ kind: 'signal', node: centre, cycleS: cycle, mainGreenShare: main, leftPhaseShare: left }]), 'car')
        const lit = [...g.cycle.keys()].filter((l) => g.cycle[l] > 0)
        expect(lit.length).toBeGreaterThan(0)
        for (const l of lit) expect(Math.min(1, g.leftProtected[l] + g.green[l])).toBeLessThan(1)
      }),
      { examples: [[150, 0.8, MAX_LEFT_PHASE], [150, 0.8, 0], [40, 0.2, MAX_LEFT_PHASE]] },
    )
  })

  it('propriété : un temps qui tient dans un Float32Array est celui de la formule', async () => {
    await fc.assert(
      fc.property(loaded, ({ g, pcu }) => {
        carTimes(g, pcu).forEach((t, l) => {
          const exact = Math.fround(bprTime(g.freeTime[l], pcu[l], g.capacity[l]) + controlDelay(g, l, pcu))
          if (Number.isFinite(exact)) expect(t).toBe(exact)
        })
      }),
    )
  })
})

describe('capacité par créneaux et fonction BPR sous un débit énorme', () => {
  const edges = [0, 1, 1e80, 1e81, 9e307, Number.MAX_VALUE, Infinity]
  const flow = fc.oneof(fc.constantFrom(...edges), fc.double({ min: 0, max: 5000, noNaN: true }), fc.double({ min: 0, noNaN: true }))
  /** The ranges the interface allows for the gaps of a stop movement, seconds. */
  const criticalGap = fc.double({ min: 1, max: 15, noNaN: true })
  const followUp = fc.double({ min: 1, max: 10, noNaN: true })
  const defaults = [[STOP_CRITICAL_GAP_S, STOP_FOLLOW_UP_S], ...Object.values(DEFAULT_DEMAND.hcm.stopGaps).map((g) => [g.criticalGapS, g.followUpS])]
  const gaps = fc.oneof(fc.constantFrom(...defaults), fc.tuple(criticalGap, followUp))

  it('propriété : les deux capacités sont finies, jamais sous leur plancher', async () => {
    await fc.assert(
      fc.property(flow, gaps, (q, [critical, follow]) => {
        const stop = stopCapacity(q, critical, follow)
        expect(Number.isFinite(stop) && stop >= (q >= 1 ? STOP_MIN_CAPACITY : 0)).toBe(true)
        const left = leftGapCapacity(q)
        expect(Number.isFinite(left) && left >= 0).toBe(true)
      }),
      { examples: edges.map((q): [number, number[]] => [q, defaults[0]]) },
    )
  })

  // Harders' formula only falls with the flow when the critical gap is at least half the follow-up time.
  // The tolerance covers the rounding of 1 - exp(-x) between two close flows.
  it('propriété : à partir de 1, aucune des deux capacités ne monte avec le débit', async () => {
    const above = fc.oneof(fc.constantFrom(...edges.slice(1)), fc.double({ min: 1, max: 5000, noNaN: true }), fc.double({ min: 1, noNaN: true }))
    await fc.assert(
      fc.property(above, above, gaps.filter(([critical, follow]) => critical >= follow / 2), (a, b, [critical, follow]) => {
        const [low, high] = a < b ? [a, b] : [b, a]
        expect(stopCapacity(high, critical, follow)).toBeLessThanOrEqual(stopCapacity(low, critical, follow) * (1 + 1e-9))
        expect(leftGapCapacity(high)).toBeLessThanOrEqual(leftGapCapacity(low) * (1 + 1e-9))
      }),
    )
  })

  it('propriété : à partir de la moitié du temps de suite, la capacité avec trafic ne dépasse pas la capacité sans trafic', async () => {
    // At the exact limit and small flows the two capacities are the closest.
    const atLimit = fc.double({ min: 2, max: 10, noNaN: true }).map((follow) => [follow / 2, follow])
    const pair = fc.oneof(atLimit, gaps.filter(([critical, follow]) => critical >= follow / 2))
    const loadedFlow = fc.oneof(flow, fc.double({ min: 1, max: 10, noNaN: true }))
    await fc.assert(
      fc.property(loadedFlow, pair, (q, [critical, follow]) => {
        expect(stopCapacity(q, critical, follow)).toBeLessThanOrEqual((3600 / follow) * (1 + 1e-9))
      }),
    )
  })

  it('propriété : un résultat déjà fini est celui de la formule sans garde', async () => {
    const harders = (q: number, critical: number, follow: number) => (q * Math.exp(-(q / 3600) * critical)) / (1 - Math.exp(-(q / 3600) * follow))
    const time = fc.double({ min: 0, noNaN: true, noDefaultInfinity: true })
    const capacity = fc.double({ min: 1, max: 20_000, noNaN: true })
    await fc.assert(
      fc.property(flow, gaps, time, capacity, (q, [critical, follow], freeTime, c) => {
        const stop = q < 1 ? 3600 / follow : Math.max(STOP_MIN_CAPACITY, harders(q, critical, follow))
        if (Number.isFinite(stop)) expect(stopCapacity(q, critical, follow)).toBe(stop)
        const left = q < 1 ? 3600 / LEFT_FOLLOW_UP_S : harders(q, LEFT_CRITICAL_GAP_S, LEFT_FOLLOW_UP_S)
        if (Number.isFinite(left)) expect(leftGapCapacity(q)).toBe(left)
        const bpr = freeTime * (1 + 0.15 * (q / c) ** 4)
        if (Number.isFinite(bpr)) expect(bprTime(freeTime, q, c)).toBe(bpr)
      }),
    )
  })

  it('propriété : un temps libre nul donne 0 à tout volume fini', async () => {
    const volume = fc.oneof(fc.constantFrom(1e81, Number.MAX_VALUE), fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }))
    await fc.assert(
      fc.property(volume, fc.double({ min: 1, max: 20_000, noNaN: true }), (v, c) => {
        expect(bprTime(0, v, c)).toBe(0)
      }),
      { examples: [[1e81, 1700]] },
    )
  })
})

describe('MTMD : id d’une section', () => {
  type Part = [number, number][]
  type Geometry = { type: 'LineString'; coordinates: Part } | { type: 'MultiLineString'; coordinates: Part[] }
  type Name = number | string | null | undefined
  const entity = (ide: Name, id: Name, geometry: Geometry, djma = '10') => ({ id, properties: { ...(ide === undefined ? {} : { ide_sectn_trafc: ide }), val_djma_annee_1: djma }, geometry })
  const missing = fc.constantFrom(undefined, null, '')
  /** Few names, so that `ide_sectn_trafc` and `id` often give the same one. */
  const named = fc.oneof(fc.integer({ min: 1, max: 3 }), fc.constantFrom('1', '2', 'circulation_routier.1'))
  const name = fc.oneof(missing, named)
  const point = fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 2 })).map(([x, y]): [number, number] => [LON + x * D, LAT + y * D])
  const drawn = fc.array(point, { minLength: 1, maxLength: 3 })
  const geometry = fc.oneof(
    drawn.map((coordinates): Geometry => ({ type: 'LineString', coordinates })),
    fc.array(fc.oneof(drawn, fc.constant<Part>([])), { maxLength: 3 }).map((coordinates): Geometry => ({ type: 'MultiLineString', coordinates })),
  )
  const features = fc.array(fc.tuple(name, name, geometry, fc.constantFrom('', '10', '20')).map(([ide, id, g, djma]) => entity(ide, id, g, djma)), { maxLength: 10 })
  const ids = (list: ReturnType<typeof entity>[]) => parseMtmdSections({ features: list }).map((s) => s.id)

  it('propriété : des entités distinctes restent des sites et des sections distincts', async () => {
    const line = fc.integer({ min: 0, max: 9 }).map((north): Geometry => ({
      type: 'LineString',
      coordinates: [
        [LON, LAT + north * D],
        [LON + D, LAT + north * D],
      ],
    }))
    const number = fc.integer({ min: 1, max: 9 })
    const distinct = fc.oneof(
      fc.tuple(number, name, line).map(([ide, id, g]) => ({ key: `ide ${ide}`, f: entity(ide, id, g) })),
      fc.tuple(missing, number, line).map(([ide, id, g]) => ({ key: `id ${id}`, f: entity(ide, id, g) })),
      fc.tuple(missing, missing, line).map(([ide, id, g]) => ({ key: JSON.stringify(g), f: entity(ide, id, g) })),
    )
    await fc.assert(
      fc.property(fc.uniqueArray(distinct, { selector: (d) => d.key, maxLength: 8 }), (list) => {
        const answer = { features: list.map((d) => d.f) }
        for (const read of [parseMtmdSections(answer), parseMtmdEdgeSections(answer)]) expect(new Set(read.map((s) => s.id)).size).toBe(list.length)
      }),
    )
  })

  it('propriété : avec un ide_sectn_trafc, l’id est mtmd:<ide_sectn_trafc>', async () => {
    await fc.assert(
      fc.property(named, name, drawn, (ide, id, coordinates) => {
        const f = entity(ide, id, { type: 'LineString', coordinates })
        expect(ids([f])).toEqual([`mtmd:${ide}`])
        expect(parseMtmdEdgeSections({ features: [f] }).map((s) => s.id)).toEqual([`mtmd:${ide}`])
      }),
    )
  })

  it('propriété : l’id d’une entité ne dépend ni de son rang ni des autres entités', async () => {
    const shuffled = features.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length })))
    await fc.assert(
      fc.property(shuffled, ([list, other]) => {
        const alone = (order: typeof list) => [...new Set(order.flatMap((f) => ids([f])))]
        expect(ids(list)).toEqual(alone(list))
        expect(ids(other)).toEqual(alone(other))
        expect(new Set(ids(other))).toEqual(new Set(ids(list)))
      }),
    )
  })

  it('propriété : les deux lecteurs donnent les mêmes id, uniques et préfixés mtmd:, dans le même ordre', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        const sites = ids(list)
        expect(parseMtmdEdgeSections({ features: list }).map((s) => s.id)).toEqual(sites)
        expect(new Set(sites).size).toBe(sites.length)
        expect(sites.every((id) => id.startsWith('mtmd:'))).toBe(true)
      }),
    )
  })

  it('propriété : sans identifiant, les mêmes parties donnent un seul site et une seule section de bord', async () => {
    /** The same lines, written with empty parts around them, or as a LineString when there is one. */
    const twins = fc.array(drawn, { minLength: 1, maxLength: 3 }).chain((parts) => {
      const padded = fc.array(fc.nat({ max: parts.length }), { maxLength: 2 }).map((at): Geometry => ({
        type: 'MultiLineString',
        coordinates: at.reduce<Part[]>((list, i) => list.toSpliced(i, 0, []), structuredClone(parts)),
      }))
      const written = parts.length === 1 ? fc.oneof(padded, fc.constant<Geometry>({ type: 'LineString', coordinates: parts[0] })) : padded
      return fc.tuple(written, written)
    })
    await fc.assert(
      fc.property(twins, missing, missing, missing, missing, ([a, b], ideA, idA, ideB, idB) => {
        const answer = { features: [entity(ideA, idA, a), entity(ideB, idB, b)] }
        expect(parseMtmdSections(answer)).toHaveLength(1)
        expect(parseMtmdEdgeSections(answer)).toHaveLength(1)
      }),
    )
  })
})

describe('MTMD : tracé vide', () => {
  type Part = [number, number][]
  type Geometry = { type: 'LineString'; coordinates: Part } | { type: 'MultiLineString'; coordinates: Part[] }
  const section = (id: number, geometry: Geometry, djma = '10') => ({ properties: { ide_sectn_trafc: id, val_djma_annee_1: djma, djma_annee_1: 2025 }, geometry })
  const p: [number, number] = [LON, LAT]
  const normal = section(2, { type: 'LineString', coordinates: [p, [LON + D, LAT]] })

  it.each<[string, Geometry]>([
    ['MultiLineString []', { type: 'MultiLineString', coordinates: [] }],
    ['MultiLineString [[]]', { type: 'MultiLineString', coordinates: [[]] }],
    ['LineString []', { type: 'LineString', coordinates: [] }],
  ])('%s : la section sans point est écartée, les autres sont lues', (_, geometry) => {
    const answer = { features: [section(1, geometry), normal] }
    expect(parseMtmdSections(answer).map((s) => s.id)).toEqual(['mtmd:2'])
    expect(parseMtmdEdgeSections(answer).map((s) => s.id)).toEqual(['mtmd:2'])
  })

  it('MultiLineString [[], [p]] : la section est lue sur p, les autres aussi', () => {
    const answer = { features: [section(1, { type: 'MultiLineString', coordinates: [[], [p]] }), normal] }
    expect(parseMtmdSections(answer).map((s) => s.id)).toEqual(['mtmd:1', 'mtmd:2'])
    expect(parseMtmdSections(answer)[0]).toMatchObject({ lon: LON, lat: LAT })
    expect(parseMtmdEdgeSections(answer)[0].lines).toEqual([[p]])
  })

  /** A small grid of points, so that lines often have the same length. */
  const point = fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 2 })).map(([x, y]): [number, number] => [LON + x * D, LAT + y * D])
  const part = fc.array(point, { maxLength: 3 })
  const geometry = fc.oneof(
    part.map((coordinates): Geometry => ({ type: 'LineString', coordinates })),
    fc.array(part, { maxLength: 4 }).map((coordinates): Geometry => ({ type: 'MultiLineString', coordinates })),
  )
  /** Few identifiers, so that an empty copy often precedes a usable one of the same id. */
  const feature = fc.tuple(fc.integer({ min: 1, max: 4 }), geometry, fc.constantFrom('', '10', '20')).map(([id, g, djma]) => section(id, g, djma))
  const features = fc.array(feature, { maxLength: 10 })
  const partsOf = (g: Geometry) => (g.type === 'LineString' ? [g.coordinates] : g.coordinates)
  const hasPoint = (f: { geometry: Geometry }) => partsOf(f.geometry).some((line) => line.length > 0)

  it('propriété : la lecture ne lance rien et chaque site a un lon et un lat finis', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        for (const { lon, lat } of parseMtmdSections({ features: list })) expect([lon, lat].every(Number.isFinite)).toBe(true)
      }),
    )
  })

  it('propriété : retirer les sections sans point ne change ni les sites ni les sections de bord', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        const drawn = { features: list.filter(hasPoint) }
        expect(parseMtmdSections({ features: list })).toEqual(parseMtmdSections(drawn))
        expect(parseMtmdEdgeSections({ features: list })).toEqual(parseMtmdEdgeSections(drawn))
      }),
    )
  })

  it('propriété : sites et sections de bord ont les mêmes id, et aucune section de bord n’a de partie vide', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        const sections = parseMtmdEdgeSections({ features: list })
        expect(sections.map((s) => s.id)).toEqual(parseMtmdSections({ features: list }).map((s) => s.id))
        for (const { lines } of sections) {
          expect(lines.length).toBeGreaterThan(0)
          expect(lines.every((line) => line.length > 0)).toBe(true)
        }
      }),
    )
  })

  it('propriété : le site est au milieu de la partie la plus longue qui a des points, la première à longueur égale', async () => {
    await fc.assert(
      fc.property(geometry, (g) => {
        const drawn = partsOf(g).filter((line) => line.length > 0)
        const max = Math.max(...drawn.map(polylineLengthM))
        const longest = drawn.find((line) => polylineLengthM(line) === max)
        expect(parseMtmdSections({ features: [section(1, g)] }).map((s) => [s.lon, s.lat])).toEqual(longest ? [polylineMidpoint(longest)] : [])
      }),
    )
  })

  it('propriété : la lecture ne modifie pas la réponse reçue', async () => {
    await fc.assert(
      fc.property(features, (list) => {
        const before = structuredClone(list)
        parseMtmdSections({ features: list })
        parseMtmdEdgeSections({ features: list })
        expect(list).toEqual(before)
      }),
    )
  })
})

describe('MTMD : section retenue au bord', () => {
  const at: LngLat = [LON, LAT]
  /** Vertices on a coarse grid of about 11 m by 8 m, so that lines are often shared, joined, out of reach or of no length. */
  const vertex = fc.record({ x: fc.integer({ min: -8, max: 8 }), y: fc.integer({ min: -8, max: 8 }) }).map(({ x, y }): LngLat => [LON + x * 0.0001, LAT + y * 0.0001])
  const lines = fc.array(fc.array(vertex, { minLength: 2, maxLength: 3 }), { minLength: 1, maxLength: 2 })
  /** Unique ids; few names, volumes, years and drawings, so that every tie-break is reached. */
  const sections: fc.Arbitrary<EdgeSection[]> = fc.array(lines, { minLength: 1, maxLength: 3 }).chain((drawings) =>
    fc.uniqueArray(
      fc.record({
        id: fc.integer({ min: 1, max: 99 }).map((n) => `mtmd:${n}`),
        name: fc.constantFrom('a', 'b'),
        daily: fc.constantFrom(10, 20),
        year: fc.constantFrom(null, 2024, 2025),
        lines: fc.constantFrom(...drawings),
      }),
      { maxLength: 6, selector: (section) => section.id },
    ),
  )
  const heading = fc.double({ min: -360, max: 360, noNaN: true })

  /** Distance in metres and angle in degrees of every segment of a section, computed apart from `matchEdgeSection`. */
  function segments(section: EdgeSection, headingDeg: number) {
    const proj = new LocalProjection(at[0], at[1])
    const ux = Math.cos((headingDeg * Math.PI) / 180)
    const uy = Math.sin((headingDeg * Math.PI) / 180)
    return section.lines.flatMap((line) =>
      line.slice(1).flatMap((end, i) => {
        const [ax, ay, bx, by] = [proj.x(line[i][0]), proj.y(line[i][1]), proj.x(end[0]), proj.y(end[1])]
        const length = Math.hypot(bx - ax, by - ay)
        if (length === 0) return []
        const [dx, dy] = [(bx - ax) / length, (by - ay) / length]
        const along = -(ax * dx + ay * dy)
        const d = along <= 0 ? Math.hypot(ax, ay) : along >= length ? Math.hypot(bx, by) : Math.abs(ax * dy - ay * dx)
        return [{ d, angle: (Math.acos(Math.min(1, Math.abs(dx * ux + dy * uy))) * 180) / Math.PI }]
      }),
    )
  }
  /** Distance to the nearest segment of the section running the way of the road, within reach or not. */
  const reach = (section: EdgeSection, headingDeg: number) =>
    Math.min(Infinity, ...segments(section, headingDeg).filter((s) => s.angle <= EDGE_SECTION_MAX_ANGLE_DEG).map((s) => s.d))
  /** Rounding may tip a case this close to a limit either way: the exact limits have their own tests. */
  const clear = (list: EdgeSection[], headingDeg: number) =>
    list.every((section) => segments(section, headingDeg).every((s) => Math.abs(s.d - EDGE_SECTION_MAX_M) > 1e-6 && Math.abs(s.angle - EDGE_SECTION_MAX_ANGLE_DEG) > 1e-6))

  it('propriété : la section retenue ne dépend pas de l’ordre, égalités comprises', async () => {
    const shuffled = sections.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length })))
    await fc.assert(
      fc.property(shuffled, heading, ([list, other], h) => {
        expect(matchEdgeSection(other, at, h)).toBe(matchEdgeSection(list, at, h))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : à distance égale, année la plus récente (absente en dernier), puis DJMA le plus élevé, puis premier id en ordre de texte', async () => {
    const same = fc.uniqueArray(
      fc.record({ id: fc.integer({ min: 1, max: 99 }).map((n) => `mtmd:${n}`), name: fc.constant(''), daily: fc.constantFrom(10, 20), year: fc.constantFrom(null, 2024, 2025) }),
      { minLength: 1, maxLength: 6, selector: (section) => section.id },
    )
    const line: LngLat[] = [
      [LON - D, LAT],
      [LON + D, LAT],
    ]
    await fc.assert(
      fc.property(same, (list) => {
        const [first] = [...list].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || b.daily - a.daily || (a.id < b.id ? -1 : 1))
        expect(matchEdgeSection(list.map((section) => ({ ...section, lines: [line] })), at, 0)?.id).toBe(first.id)
      }),
    )
  })

  it('propriété : deux sections qui se suivent sont à égale distance de leur sommet commun', async () => {
    const bend = fc.record({
      north: fc.double({ min: 5, max: 30, noNaN: true }),
      slope: fc.double({ min: 5, max: 25, noNaN: true }),
      side: fc.double({ min: -0.9, max: 0.9, noNaN: true }),
      length: fc.double({ min: 40, max: 500, noNaN: true }),
      later: fc.boolean(),
    })
    await fc.assert(
      fc.property(bend, ({ north, slope, side, length, later }) => {
        // A road bending away from the gateway: the shared vertex is the nearest point of both sections.
        const rad = (slope * Math.PI) / 180
        const east = side * north * Math.tan(rad)
        const point = (along: number): LngLat => [LON + (east + along * Math.cos(rad)) / 78_000, LAT + (north + Math.abs(along) * Math.sin(rad)) / 111_000]
        const section = (id: string, daily: number, line: LngLat[]) => ({ id, name: '', daily, year: 2025, lines: [line] })
        const first = section('mtmd:1', later ? 10 : 20, [point(-length), point(0)])
        const next = section('mtmd:2', later ? 20 : 10, [point(0), point(length)])
        expect(matchEdgeSection([first, next], at, 0)).toBe(later ? next : first)
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : null si et seulement si aucune section n’est à portée et dans l’axe', async () => {
    await fc.assert(
      fc.property(sections, heading, (list, h) => {
        fc.pre(clear(list, h))
        expect(matchEdgeSection(list, at, h) === null).toBe(!list.some((section) => reach(section, h) <= EDGE_SECTION_MAX_M))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : aucune section admissible n’est strictement plus proche que la section retenue', async () => {
    await fc.assert(
      fc.property(sections, heading, (list, h) => {
        fc.pre(clear(list, h))
        const best = matchEdgeSection(list, at, h)
        if (!best) return
        expect(reach(best, h)).toBeLessThanOrEqual(EDGE_SECTION_MAX_M)
        for (const section of list) expect(reach(section, h)).toBeGreaterThanOrEqual(reach(best, h) - 1e-6)
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : les caps h et h + 180 donnent la même section, jusqu’à la limite d’angle', async () => {
    const degrees = (list: EdgeSection[]) => {
      const proj = new LocalProjection(at[0], at[1])
      return list.flatMap((section) =>
        section.lines.flatMap((line) => line.slice(1).map((end, i) => (Math.atan2(proj.y(end[1]) - proj.y(line[i][1]), proj.x(end[0]) - proj.x(line[i][0])) * 180) / Math.PI)),
      )
    }
    /** Any heading, or one exactly at the angle limit of a segment of the list. */
    const input = sections
      .filter((list) => list.length > 0)
      .chain((list) => {
        const limit = fc.tuple(fc.constantFrom(...degrees(list)), fc.constantFrom(-EDGE_SECTION_MAX_ANGLE_DEG, EDGE_SECTION_MAX_ANGLE_DEG)).map(([a, b]) => a + b)
        return fc.tuple(fc.constant(list), fc.oneof(heading, limit))
      })
    await fc.assert(
      fc.property(input, ([list, h]) => {
        expect(matchEdgeSection(list, at, h + 180)).toBe(matchEdgeSection(list, at, h))
      }),
      { numRuns: 1000 },
    )
  })
})

describe('groupe : comptages sur une union de cases en L', () => {
  // Three cells: south-west, south-east and north-west. The north-east corner of the rectangle around them is empty.
  const U = 0.01
  const GX = -73.62
  const GY = 45.52
  const cellAt = (i: number, j: number): [number, number, number, number] => [GX + i * U, GY + j * U, GX + (i + 1) * U, GY + (j + 1) * U]
  const cells = [cellAt(0, 0), cellAt(1, 0), cellAt(0, 1)]
  const at = (u: number, v: number): [number, number] => [GX + u * U, GY + v * U]
  const lines = [0.1, 0.5, 0.9, 1.1, 1.5, 1.9]
  const elements: OverpassResponse['elements'] = []
  const node = (i: number, j: number) => 1 + i * 20 + j
  const way = (id: number, nodes: number[], points: [number, number][]) => elements.push({ type: 'way', id, nodes, geometry: points.map(([lon, lat]) => ({ lon, lat })), tags: { highway: 'residential' } })
  lines.forEach((u, i) => way(100 + i, [900 + i, ...lines.map((_, j) => node(i, j)), 950 + i], [at(u, -0.2), ...lines.map((v) => at(u, v)), at(u, 2.2)]))
  lines.forEach((v, j) => way(200 + j, [800 + j, ...lines.map((_, i) => node(i, j)), 850 + j], [at(-0.2, v), ...lines.map((u) => at(u, v)), at(2.2, v)]))
  const group = applyEdits(buildGroupNetwork(cells.map(() => ({ elements })), cells), [])
  const site = (id: string, [lon, lat]: [number, number]): CountSite => ({ id, source: 'mtmd', name: id, lon, lat, target: 'segment', hourly: {}, daily: 1000, year: 2024 })

  const inCorner = site('coin', at(1.5, 1.5)) // in the empty corner, away from every street leaving the group
  const beyondEdge = site('bord', at(1.5, 1.1)) // in the empty corner, on a street leaving the south-east cell
  const onLimit = site('limite', at(1, 0.5)) // on the limit between the two cells of the bottom row

  it('groupe : un comptage du coin vide n’est pas « dans la zone » ; il n’est gardé que sur une rue qui sort du groupe', () => {
    expect(keepRingSites(group, [inCorner, beyondEdge, onLimit]).map((s) => s.id)).toEqual(['bord', 'limite'])
    // Read as a rectangle, the corner would count as inside and keep its count.
    expect(keepRingSites({ ...group, cells: undefined }, [inCorner]).map((s) => s.id)).toEqual(['coin'])
  })

  it('groupe : la rue de bord d’un comptage du coin vide finit sur une gateway, la rue qui franchit la limite commune n’en a pas', () => {
    const [edge, limit] = matchSites(group, [beyondEdge, onLimit])
    const edgeSeg = group.segments[edge.slots[0] >> 1]
    expect(edge.slots).toEqual([edgeSeg.id * 2, edgeSeg.id * 2 + 1])
    expect(group.nodes[edgeSeg.from].gateway || group.nodes[edgeSeg.to].gateway).toBe(true)
    expect(edgeSeg.coords.every(([lon]) => Math.abs(lon - at(1.5, 0)[0]) < 1e-12)).toBe(true)
    const limitSeg = group.segments[limit.slots[0] >> 1]
    expect(limit.distanceM).toBeLessThan(1)
    expect(group.nodes[limitSeg.from].gateway || group.nodes[limitSeg.to].gateway).toBe(false)
    expect(group.nodes.filter((n) => n.gateway && Math.abs(n.lon - (GX + U)) < 1e-12 && n.lat < GY + U)).toEqual([])
  })
})

describe('CSV de comptages : lignes ignorées', () => {
  /** A cell as written and what it reads as; `null` when it holds no number. */
  type Cell = { text: string; value: number | null }
  const read = (text: string, value = Number(text)): Cell => ({ text, value })
  const blank = fc.constantFrom('', ' ', '   ', '\t').map((text): Cell => ({ text, value: null }))
  const cell = (...written: Cell[]) => fc.oneof({ weight: 4, arbitrary: fc.constantFrom(...written) }, { weight: 1, arbitrary: blank }, { weight: 1, arbitrary: fc.constant<Cell>({ text: 'n/d', value: null }) })
  // Positions carry their 5-decimal form, so that near neighbours share a site.
  const position = (...written: [string, string][]) => cell(...written.map(([text]) => read(text))).map((c) => ({ ...c, key: written.find(([text]) => text === c.text)?.[1] }))
  const row = fc.record({
    lat: position(['45.5', '45.50000'], ['45.500001', '45.50000'], ['45.50001', '45.50001'], ['0', '0.00000']),
    lon: position(['-73.6', '-73.60000'], ['-73.600001', '-73.60000'], [' -73.60001 ', '-73.60001'], ['0', '0.00000']),
    hour: cell(read('0'), read('8'), read('8.5', 8), read(' 9 '), read('23')),
    count: cell(read('0'), read('-0'), read('3'), read(' 12 '), read('2.5'), read('-5'), read(' -12 '), read('-0.5'), read('9007199254740991'), read('9007199254740992'), read('1e300'), read('1e308')),
    name: fc.constantFrom('', 'A', 'B'),
    type: fc.constantFrom<[string, CountSite['target']]>(['', 'segment'], ['segment', 'segment'], ['noeud', 'node']),
    mode: fc.constantFrom<[string, Mode]>(['', 'car'], ['auto', 'car'], ['velo', 'bike'], ['bus', 'transit'], ['camion', 'truck']),
  })
  type Row = typeof row extends fc.Arbitrary<infer T> ? T : never
  const rows = fc.array(row, { maxLength: 30 })
  const parse = (list: Row[]) => parseGenericCounts(['lat,lon,heure,vehicules,nom,type,mode', ...list.map((r) => [r.lat.text, r.lon.text, r.hour.text, r.count.text, r.name, r.type[0], r.mode[0]].join(','))].join('\n'))
  const retained = (r: Row) => [r.lat, r.lon, r.hour, r.count].every((c) => c.value !== null) && r.count.value! >= 0 && r.count.value! <= Number.MAX_SAFE_INTEGER
  const idOf = (r: Row) => `csv:${r.lat.key},${r.lon.key}`

  it('une ligne avec une cellule illisible ou vide, ou un nombre négatif ou trop grand, ne change rien', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        expect(parse(list)).toEqual(parse(list.filter(retained)))
      }),
    )
  })

  const datesOf = (cells: string[], column = 'date') => {
    const [found, ...others] = parseGenericCounts([`lat,lon,heure,vehicules,${column}`, ...cells.map((d, h) => `45.5,-73.6,${h},5,${d}`)].join('\n'))
    expect(others).toEqual([])
    // An unreadable date keeps the vehicles of its row.
    expect(found.hourly.car!.slice(0, cells.length)).toEqual(cells.map(() => 5))
    return { year: found.year, date: found.date }
  }
  it.each([
    ['une année', ['2024'], 2024, undefined],
    ['un jour', [' 2025-05-14 '], 2025, '2025-05-14'],
    ['une date illisible', ['14/05/2025'], null, undefined],
    ['un jour impossible', ['2025-02-30'], null, undefined],
    ['une année nulle', ['0000'], null, undefined],
    ['une cellule vide', [''], null, undefined],
    ['une date illisible et une année', ['n/d', '2024'], 2024, undefined],
    ['deux jours', ['2025-06-01', '2025-05-14'], 2025, '2025-05-14'],
    ['deux années', ['2025', '2019'], 2019, undefined],
    ['un jour et une année plus récente', ['2025', '2024-12-31'], 2024, '2024-12-31'],
    ['un jour et sa seule année', ['2025-01-01', '2025'], 2025, undefined],
  ])('date d’un lieu : %s, dans les deux ordres', (_name, cells, year, date) => {
    expect(datesOf(cells)).toEqual({ year, date })
    expect(datesOf([...cells].reverse())).toEqual({ year, date })
  })

  it('lit la date sous ses autres noms, et ne donne ni année ni date sans cette colonne', () => {
    for (const column of ['annee', 'Année', 'YEAR', 'Date']) expect(datesOf(['2024'], column)).toEqual({ year: 2024, date: undefined })
    const [plain] = parseGenericCounts('lat,lon,heure,vehicules\n45.5,-73.6,7,5')
    expect(plain.year).toBeNull()
    expect(plain).not.toHaveProperty('date')
  })

  it('toute valeur horaire est null, ou finie, positive ou nulle, avec un GEH fini', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        for (const value of parse(list).flatMap((s) => Object.values(s.hourly).flat())) {
          if (value === null) continue
          expect(Number.isFinite(value) && value >= 0).toBe(true)
          for (const model of [0, 100]) expect(Number.isFinite(geh(model, value))).toBe(true)
        }
      }),
    )
  })

  it.each([
    ['une ligne à 1e308', ['1e308']],
    ['deux lignes à 1e308', ['1e308', '1e308']],
    ['une ligne à Number.MAX_SAFE_INTEGER + 1', [String(Number.MAX_SAFE_INTEGER + 1)]],
  ])('%s : ignorée, sans site ni série', (_, counts) => {
    const csv = (written: string[]) => parseGenericCounts(['lat,lon,heure,vehicules,mode', ...written].join('\n'))
    const ignored = counts.map((v) => `45,-73,7,${v},auto`)
    expect(csv(ignored)).toEqual([])
    const kept = '45,-73,8,3,velo'
    expect(csv([...ignored, kept])).toEqual(csv([kept]))
  })

  it('Number.MAX_SAFE_INTEGER est gardé, et deux lignes à la borne s’additionnent', () => {
    const line = `45,-73,7,${Number.MAX_SAFE_INTEGER}`
    const at7 = (lines: string[]) => parseGenericCounts(['lat,lon,heure,vehicules', ...lines].join('\n'))[0].hourly.car![7]
    expect(at7([line])).toBe(Number.MAX_SAFE_INTEGER)
    expect(at7([line, line])).toBe(2 * Number.MAX_SAFE_INTEGER)
  })

  /** Counts as written, up to the bound and past it. */
  const anyCount = fc.oneof(
    fc.nat(5000).map(String),
    fc.constantFrom('0', '5e-324', '1e308', String(Number.MAX_SAFE_INTEGER), String(Number.MAX_SAFE_INTEGER + 1)),
    fc.double({ min: 0, max: Number.MAX_SAFE_INTEGER, noNaN: true }).map(String),
  )
  // Few positions and hours, so that rows add up and several sites share an hour.
  const largeCsv = fc
    .array(fc.tuple(fc.constantFrom('45.1', '45.2', '45.3'), fc.constantFrom(7, 8), anyCount, fc.constantFrom('auto', 'camion'), fc.constantFrom('segment', 'noeud')), { maxLength: 30 })
    .map((list) => parseGenericCounts(['lat,lon,heure,vehicules,mode,type', ...list.map(([lat, h, v, mode, type]) => [lat, -73.6, h, v, mode, type].join(','))].join('\n')))
  // A slot subset per site, so that sites of an hour have different modelled counts.
  const picks = fc.array(fc.subarray(SLOTS), { minLength: 3, maxLength: 3 })
  const fitted = (sites: CountSite[], slots: number[][], modelled: Parameters<typeof fitSites>[2]) =>
    fitSites(
      sites,
      sites.map((site, i) => ({ siteId: site.id, slots: slots[i], directions: slots[i].map((s) => COMPASS[s]), distanceM: 0 })),
      modelled,
    )

  it('propriété : chaque GEH de fitSites sur ces sites est null ou fini, positif ou nul', async () => {
    await fc.assert(
      fc.property(largeCsv, picks, volumes, (sites, slots, modelled) => {
        for (const fit of fitted(sites, slots, modelled)) {
          for (const g of [...(fit.geh ?? []), ...(fit.gehTruck ?? []), ...fit.approaches.flatMap((a) => a.geh ?? [])]) expect(g === null || (Number.isFinite(g) && g >= 0)).toBe(true)
        }
      }),
      { numRuns: 300 },
    )
  })

  it('propriété : les facteurs de recalage de ces sites sont finis et dans les bornes', async () => {
    await fc.assert(
      fc.property(largeCsv, picks, volumes, (sites, slots, modelled) => {
        const { through, local } = calibrationFactors(sites, fitted(sites, slots, modelled))
        for (const factor of [...through, ...local]) expect(factor >= CALIBRATION_FACTOR_MIN && factor <= CALIBRATION_FACTOR_MAX).toBe(true)
      }),
      { numRuns: 500 },
    )
  })

  it('un 0 écrit est compté, une cellule vide ne l’est pas', () => {
    const [site, ...others] = parseGenericCounts('lat,lon,heure,vehicules\n45.5,-73.6,7,0\n45.5,-73.6,8,\n45.5,-73.6,,12\n45.5,-73.6,  ,  \n,,9,12')
    expect(others).toEqual([])
    expect(site.hourly.car).toEqual(Array.from({ length: 24 }, (_, h) => (h === 7 ? 0 : null)))
  })

  it('chaque (site, mode, heure) vaut la somme de ses lignes retenues, sinon null', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        for (const site of parse(list)) {
          for (const mode of MODES) {
            for (let h = 0; h < 24; h++) {
              const mine = list.filter((r) => retained(r) && idOf(r) === site.id && r.mode[1] === mode && r.hour.value === h)
              expect(site.hourly[mode]?.[h] ?? null).toBe(mine.length ? mine.reduce((sum, r) => sum + r.count.value!, 0) : null)
            }
          }
        }
      }),
    )
  })

  it('un site par position arrondie à 5 décimales, aucun sans ligne retenue', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        expect(parse(list).map((s) => s.id)).toEqual([...new Set(list.filter(retained).map(idOf))])
      }),
    )
  })

  it('le nom et la cible d’un site viennent de sa première ligne retenue', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        for (const site of parse(list)) {
          const first = list.find((r) => retained(r) && idOf(r) === site.id)!
          expect([site.name, site.target]).toEqual([first.name || `Point ${site.id.slice('csv:'.length)}`, first.type[1]])
        }
      }),
    )
  })
})

describe('comptages de Montréal : lignes et cellules', () => {
  const MOVEMENTS = ['NBLT', 'NBT', 'NBRT', 'SBLT', 'SBT', 'SBRT', 'EBLT', 'EBT', 'EBRT', 'WBLT', 'WBT', 'WBRT']
  const MINUTES = [0, 15, 30, 45]
  const HOURS = Array.from({ length: 24 }, (_, h) => h)
  const COLUMNS = ['Id_Reference', 'Id_Intersection', 'Nom_Intersection', 'Date', 'Heure', 'Minute', 'Code_Banque', 'Longitude', 'Latitude', ...MOVEMENTS]
  const header = COLUMNS.join(',')
  type Campaign = { intersection: number; date: string }
  /** A movement cell as written and what it counts for. */
  type Cell = { text: string; value: number }
  type Row = { ref: number; campaign: Campaign; hour: string; minute: string; code: string; counts: Cell[] }
  const cells = (r: Row) => [r.ref, r.campaign.intersection, `C${r.ref}`, r.campaign.date, r.hour, r.minute, r.code, -73.6, 45.5, ...r.counts.map((c) => c.text)]
  const line = (r: Row) => cells(r).join(',')
  const parse = (list: Row[]) => parseMontrealCounts([header, ...list.map(line)].join('\n'), null)
  /** One NBLT car on each of the four quarters, in the campaign `ref` of intersection 1. */
  const quarters = (hour: string, ref = 1, date = '2026-05-12'): Row[] =>
    MINUTES.map((minute) => ({ ref, campaign: { intersection: 1, date }, hour, minute: String(minute), code: '0', counts: MOVEMENTS.map((_, k) => cell(k === 0 ? '1' : '0')) }))
  it.each([
    ['2026-05-12', '2026-05-12'],
    ['2026-05-12T00:00:00', '2026-05-12'],
    ['2026-02-30', undefined],
    ['', undefined],
  ])('garde le jour d’une campagne datée « %s »', (written, day) => {
    const [found] = parse(quarters('7', 1, written))
    expect(found.date).toBe(day)
    expect('date' in found).toBe(day !== undefined)
    expect(found.year).toBe(day ? 2026 : null)
  })

  const only = (hour: number, total: number) => HOURS.map((h) => (h === hour ? total : null))
  const cell = (text: string, value = Number(text)): Cell => ({ text, value })
  /** Negative, non-finite or above `Number.MAX_SAFE_INTEGER`: they count for 0. */
  const rejected = fc
    .oneof(fc.integer({ min: -1000, max: -1 }).map(String), fc.constantFrom('-0.5', '-Infinity', 'Infinity', '+Infinity', '1e999', '-1e999', '9007199254740992', '1e300', '1e308'))
    .map((text) => cell(text, 0))
  const movement = fc.oneof(
    { weight: 4, arbitrary: fc.nat(50).map((n) => cell(String(n))) },
    { weight: 2, arbitrary: rejected },
    { weight: 1, arbitrary: fc.constantFrom('', ' ', 'n/d', 'NaN', '-0').map((text) => cell(text, 0)) },
  )
  /** The same, plus accepted values up to the bound. Their sums round: not for the properties that compare sums with `toBe`. */
  const anyMovement = fc.oneof(
    { weight: 3, arbitrary: movement },
    { weight: 1, arbitrary: fc.oneof(fc.integer({ min: Number.MAX_SAFE_INTEGER - 3, max: Number.MAX_SAFE_INTEGER }), fc.nat(Number.MAX_SAFE_INTEGER)).map((n) => cell(String(n))) },
  )

  const validHour = fc.constantFrom('0', '7', ' 8 ', '23')
  const invalidHour = fc.constantFrom('', ' ', '\t', 'n/d', '7.5', '-1', '24', 'Infinity')
  /** Several ways of writing one quarter; all read as the same number. */
  const writing = (quarter: number) => fc.constantFrom(`${quarter}`, `0${quarter}`, ` ${quarter} `, `${quarter}.0`)
  const invalidMinute = fc.constantFrom('', ' ', '\t', 'n/d', '1', '15.5', '-15', '60', 'Infinity', '45:00')
  // Each campaign keeps its intersection and date on all of its rows.
  const campaigns = fc.array(fc.record({ intersection: fc.integer({ min: 1, max: 3 }), date: fc.constantFrom('2025-11-30', '2026-05-12', '2026-05-13', '2027-01-04') }), { minLength: 1, maxLength: 5 })
  /** Blocks of rows sharing a campaign, an hour and a vehicle class: usually the four quarters, sometimes only some. */
  const rowsOf = (hour: fc.Arbitrary<string>, minuteOf: (quarter: number) => fc.Arbitrary<string> = writing, counted = movement) =>
    campaigns.chain((defs) => {
      const block = fc.record({
        ref: fc.nat(defs.length - 1),
        hour,
        minutes: fc.oneof(fc.constant(MINUTES), fc.subarray(MINUTES)).chain((quarterList) => fc.tuple(...quarterList.map(minuteOf))),
        code: fc.constantFrom('0', '15', '16', '17', '11', '12', '10', '99'),
        counts: fc.array(counted, { minLength: 12, maxLength: 12 }),
      })
      return fc.array(block, { maxLength: 8 }).map((blocks) => blocks.flatMap((b) => b.minutes.map((minute): Row => ({ ref: b.ref, campaign: defs[b.ref], hour: b.hour, minute, code: b.code, counts: b.counts }))))
    })
  const someHour = fc.oneof({ weight: 3, arbitrary: validHour }, { weight: 1, arbitrary: invalidHour })
  const rows = rowsOf(someHour)
  const largeRows = rowsOf(someHour, writing, anyMovement)
  const validRowHour = (r: Row) => ['0', '7', '8', '23'].includes(r.hour.trim())
  const valid = (r: Row) => validRowHour(r) && r.minute.trim() !== '' && MINUTES.includes(Number(r.minute)) && (counted(r) || r.code === '10')
  const CODES: Record<Mode, string[]> = { car: ['0', '17'], truck: ['15', '16'], bike: ['11'], transit: ['12'] }
  const counted = (r: Row) => Object.values(CODES).flat().includes(r.code)
  /** The rule on the valid rows of one campaign at one hour: the mode has its four quarters, and no counted quarter and class comes twice. */
  const publishable = (atHour: Row[], mode: Mode) => {
    const keys = atHour.filter(counted).map((r) => `${Number(r.minute)} ${r.code}`)
    return new Set(atHour.filter((r) => CODES[mode].includes(r.code)).map((r) => Number(r.minute))).size === 4 && new Set(keys).size === keys.length
  }
  /** The series that count the cars besides `hourly.car`: the approaches and the turns. */
  const carTables = (site: CountSite) => [...Object.values(site.approaches!), ...Object.values(site.turns!)] as (number | null)[][]

  it('une Heure vide, blanche, illisible, non entière ou hors de 0 à 23 est ignorée ; un 0 écrit est compté', () => {
    for (const hour of ['', '   ', '\t', 'n/d', '7.5', '-1', '24']) expect(parse(quarters(hour))).toEqual([])
    const [site] = parse([...quarters('0'), ...quarters(''), ...quarters('7.5')])
    expect(site.hourly.car).toEqual(only(0, 4))
  })

  it('une campagne sans aucune heure valide ne remplace pas une campagne plus ancienne', () => {
    const [site, ...others] = parse([...quarters('7'), ...quarters('', 2, '2027-05-12').slice(0, 1)])
    expect(others).toEqual([])
    expect(site.year).toBe(2026)
    expect(site.hourly.car).toEqual(only(7, 4))
  })

  it('propriété : des lignes à Heure invalide ne changent rien', async () => {
    await fc.assert(
      fc.property(rows, rowsOf(invalidHour), (list, noise) => {
        const kept = list.filter(valid)
        // The noise comes first and last: it must neither create a campaign nor add to one.
        expect(parse([...noise, ...kept, ...noise])).toEqual(parse(kept))
      }),
    )
  })

  const nblt = (minutes: string[]) => minutes.map((minute): Row => ({ ...quarters('7')[0], minute }))

  it('une Minute vide, blanche, illisible ou autre que 0, 15, 30 et 45 est ignorée ; un 0 écrit est compté', () => {
    for (const minute of ['', '   ', 'n/d', '10', '60']) {
      expect(parse(nblt(['0', '15', '30', minute]))[0].hourly.car).toEqual(HOURS.map(() => null))
      const [site] = parse(nblt(['0', '15', '30', '45', minute]))
      expect(site.hourly.car).toEqual(only(7, 4))
      expect(site.approaches!.N).toEqual(only(7, 4))
    }
  })

  it('deux écritures du même quart comptent pour un seul', () => {
    for (const minutes of [['0', '00', '15', '30'], ['0', '15', ' 15 ', '30']]) expect(parse(nblt(minutes))[0].hourly.car![7]).toBeNull()
  })

  it('une campagne sans aucune Minute valide ne crée aucun site et ne remplace pas une campagne plus ancienne', () => {
    const unreadable = quarters('7', 2, '2027-05-12').map((r) => ({ ...r, minute: 'n/d' }))
    expect(parse(unreadable)).toEqual([])
    const [site, ...others] = parse([...quarters('7'), ...unreadable])
    expect(others).toEqual([])
    expect(site.year).toBe(2026)
    expect(site.hourly.car).toEqual(only(7, 4))
  })

  it('propriété : des lignes à Minute invalide ne changent rien', async () => {
    await fc.assert(
      fc.property(rows, rowsOf(validHour, () => invalidMinute), (list, noise) => {
        const kept = list.filter(valid)
        expect(parse([...noise, ...kept, ...noise])).toEqual(parse(kept))
      }),
    )
  })

  const inIntersection = (list: Row[], intersection: number) => list.map((r) => ({ ...r, campaign: { ...r.campaign, intersection } }))

  it('un Id_Reference à deux dates fait deux campagnes : aucune ne complète l’heure de l’autre', () => {
    const list = [...quarters('7', 1, '2025-05-12').slice(0, 2), ...quarters('7', 1, '2027-05-12').slice(2)]
    // A blank Id_Reference is a reference like another: the date still keeps the two campaigns apart.
    for (const ref of ['1', '', '  ']) {
      for (const ordered of [list, [...list].reverse()]) {
        const lines = ordered.map((r) => [ref, ...cells(r).slice(1)].join(','))
        const [site, ...others] = parseMontrealCounts([header, ...lines].join('\n'), null)
        expect(others).toEqual([])
        expect(site.year).toBe(2027)
        expect(site.hourly.car).toEqual(HOURS.map(() => null))
      }
    }
  })

  it('un Id_Reference à deux intersections fait deux campagnes : aucune ne complète l’heure de l’autre', () => {
    const list = [...quarters('7').slice(0, 2), ...inIntersection(quarters('7').slice(2), 2)]
    for (const ordered of [list, [...list].reverse()]) {
      const sites = parse(ordered)
      expect(sites.map((s) => s.id).sort()).toEqual(['montreal:1', 'montreal:2'])
      for (const site of sites) expect(site.hourly.car).toEqual(HOURS.map(() => null))
    }
  })

  it.each([
    [1, 2, 'C2'],
    // The ids are compared as text.
    [10, 9, 'C9'],
  ])('de deux campagnes de même intersection et date, %i et %i, le plus grand Id_Reference est retenu dans les deux ordres', (a, b, kept) => {
    const first = quarters('7', a)
    const second = quarters('7', b)
    for (const list of [[...first, ...second], [...second, ...first]]) expect(parse(list).map((s) => s.name)).toEqual([kept])
  })

  it('une date plus récente l’emporte sur un Id_Reference plus grand, dans les deux ordres', () => {
    const recent = quarters('7', 1, '2027-05-12')
    const older = quarters('7', 2, '2026-05-12')
    for (const list of [[...recent, ...older], [...older, ...recent]]) expect(parse(list).map((s) => s.name)).toEqual(['C1'])
  })

  /** Rows where one Id_Reference comes with several dates and intersections, and several of them share both. */
  const mixedRows = fc.array(
    fc.record({
      ref: fc.constantFrom(1, 2, 9, 10),
      campaign: fc.record({ intersection: fc.constantFrom(1, 2), date: fc.constantFrom('2025-11-30', '2026-05-12') }),
      hour: fc.constantFrom('7', '8'),
      minutes: fc.oneof({ weight: 3, arbitrary: fc.constant(MINUTES) }, { weight: 1, arbitrary: fc.subarray(MINUTES) }),
      code: fc.constantFrom('0', '17', '15', '11', '12', '10'),
      counts: fc.array(movement, { minLength: 12, maxLength: 12 }),
    }),
    { maxLength: 8 },
  ).map((blocks) => blocks.flatMap(({ minutes, ...block }) => minutes.map((minute): Row => ({ ...block, minute: String(minute) }))))
  const byId = (sites: CountSite[]) => [...sites].sort((a, b) => a.id.localeCompare(b.id))

  it('propriété : permuter toutes les lignes du fichier ne change aucun site', async () => {
    const shuffled = mixedRows.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length, maxLength: list.length })))
    await fc.assert(
      fc.property(shuffled, ([list, other]) => {
        expect(byId(parse(other))).toEqual(byId(parse(list)))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : un site par Id_Intersection, fait des seules lignes d’un Id_Reference à sa date la plus récente, le plus grand à égalité', async () => {
    await fc.assert(
      fc.property(mixedRows, (list) => {
        const sites = parse(list)
        expect(sites.map((s) => s.id).sort()).toEqual([...new Set(list.map((r) => `montreal:${r.campaign.intersection}`))].sort())
        for (const site of sites) {
          const here = list.filter((r) => `montreal:${r.campaign.intersection}` === site.id)
          const date = here.map((r) => r.campaign.date).sort().at(-1)!
          const dated = here.filter((r) => r.campaign.date === date)
          const ref = dated.map((r) => String(r.ref)).sort().at(-1)
          const mine = dated.filter((r) => String(r.ref) === ref)
          const total = (h: number, mode: Mode, movements: string[]) => {
            const atHour = mine.filter((r) => Number(r.hour) === h)
            if (!publishable(atHour, mode)) return null
            return atHour.filter((r) => CODES[mode].includes(r.code)).reduce((sum, r) => sum + MOVEMENTS.reduce((a, m, k) => a + (movements.includes(m) ? r.counts[k].value : 0), 0), 0)
          }
          const series = (mode: Mode, movements: string[]) => HOURS.map((h) => total(h, mode, movements))
          expect(site.name).toBe(`C${ref}`)
          expect(site.year).toBe(Number(date.slice(0, 4)))
          expect(site.hourly).toEqual(Object.fromEntries(MODES.map((m) => [m, series(m, MOVEMENTS)])))
          expect(site.approaches).toEqual(Object.fromEntries(COMPASS.map((d) => [d, series('car', MOVEMENTS.filter((m) => m.startsWith(d)))])))
          expect(site.turns).toEqual(Object.fromEntries(MOVEMENTS.map((m) => [m, series('car', [m])])))
        }
      }),
      { numRuns: 500 },
    )
  })

  it.each<[string, string, number]>([
    ['12/05/2027', '2026-05-12', 2026],
    ['31/12/2020', '2026-05-12', 2026],
    ['n/d', '2026-05-12', 2026],
    ['2026-5-1', '2026-05-12', 2026],
    [' 2027-05-12', ' 2027-05-12', 2027],
  ])('face à une campagne du 2026-05-12, une seconde datée « %s » donne la bonne dans les deux ordres', (date, kept, year) => {
    const first = quarters('7', 1, '2026-05-12')
    const second = quarters('7', 2, date)
    for (const list of [[...first, ...second], [...second, ...first]]) {
      const [site, ...others] = parse(list)
      expect(others).toEqual([])
      expect([site.name, site.year]).toEqual([kept === date ? 'C2' : 'C1', year])
    }
  })

  it.each<[string, number | null]>([
    ['12/05/2027', null],
    ['n/d', null],
    ['2027-02-30', null],
    ['2027-05-12x', null],
    ['2027-05-12 n/d', null],
    ['2027-05-12', 2027],
    ['2027-05-12T00:00:00', 2027],
    ['  2027-05-12 7:15  ', 2027],
  ])('une campagne seule datée « %s » garde ses comptages, avec l’année %s', (date, year) => {
    const [site, ...others] = parse(quarters('7', 1, date))
    expect(others).toEqual([])
    expect(site.year).toBe(year)
    expect(site.hourly.car).toEqual(only(7, 4))
  })

  it('une heure après le jour ne le rend pas plus récent : le plus grand Id_Reference l’emporte', () => {
    const timed = quarters('7', 1, '2027-05-12T23:00:00')
    const plain = quarters('7', 2, '2027-05-12')
    for (const list of [[...timed, ...plain], [...plain, ...timed]]) expect(parse(list).map((s) => s.name)).toEqual(['C2'])
  })

  /** A Date cell as written and the day it names, '' when it names none. */
  const dated = fc.oneof(
    fc
      .tuple(fc.constantFrom('2020-12-31', '2026-05-01', '2026-05-12', '2027-05-12'), fc.constantFrom<[string, string]>(['', ''], [' ', '  '], ['', 'T00:00:00'], ['', ' 23:15']))
      .map(([day, [before, after]]) => ({ text: `${before}${day}${after}`, day })),
    fc.constantFrom('', ' ', 'n/d', '12/05/2027', '31/12/2020', '2026-5-1', '2027-02-30', '2027-05-12x', '2027-05-12 n/d', '20270512').map((text) => ({ text, day: '' })),
  )
  /** `mixedRows` with any of those cells for a date, and the day of each one. */
  const datedRows = fc.tuple(mixedRows, fc.array(dated, { minLength: 1, maxLength: 6 })).map(([list, dates]) => {
    // Rows of one block share their campaign object, so they get the same cell.
    const written = new Map<Campaign, (typeof dates)[number]>()
    return list.map((r) => {
      const date = written.get(r.campaign) ?? dates[written.size % dates.length]
      written.set(r.campaign, date)
      return { ...r, campaign: { ...r.campaign, date: date.text }, day: date.day }
    })
  })

  /** `datedRows` with spaces around each Id_Reference, taken in turn by the rows. */
  const paddedRefRows = fc
    .tuple(datedRows, fc.array(fc.tuple(fc.constantFrom('', ' ', '\t', '\u00a0'), fc.constantFrom('', ' ', '  ')), { minLength: 1, maxLength: 40 }))
    .map(([list, pads]) => list.map((r, i) => ({ ...r, refText: `${pads[i % pads.length][0]}${r.ref}${pads[i % pads.length][1]}` })))

  it('propriété : la campagne retenue a le jour le plus récent, puis le plus grand Id_Reference, puis la plus grande cellule Date, sans les espaces autour', async () => {
    const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
    const parsePadded = (list: (Row & { refText: string })[]) => parseMontrealCounts([header, ...list.map((r) => [r.refText, ...cells(r).slice(1)].join(','))].join('\n'), null)
    await fc.assert(
      fc.property(paddedRefRows, (list) => {
        const sites = parsePadded(list)
        expect(sites.map((s) => s.id).sort()).toEqual([...new Set(list.map((r) => `montreal:${r.campaign.intersection}`))].sort())
        for (const site of sites) {
          const here = list.filter((r) => `montreal:${r.campaign.intersection}` === site.id)
          const best = [...here].sort((a, b) => text(a.day, b.day) || text(String(a.ref), String(b.ref)) || text(a.campaign.date.trim(), b.campaign.date.trim())).at(-1)!
          const mine = here.filter((r) => r.ref === best.ref && r.campaign.date.trim() === best.campaign.date.trim())
          // Alone in the file, the winning campaign gives the same site.
          expect(parsePadded(mine)).toEqual([site])
          expect(site.year).toBe(best.day ? Number(best.day.slice(0, 4)) : null)
        }
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : avec des dates de toute écriture, permuter les lignes ne change aucun site', async () => {
    const shuffled = datedRows.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length, maxLength: list.length })))
    await fc.assert(
      fc.property(shuffled, ([list, other]) => {
        expect(byId(parse(other))).toEqual(byId(parse(list)))
      }),
      { numRuns: 500 },
    )
  })

  /** Any one-line text, or something close to a date. */
  const anyDate = fc.oneof(
    fc.string({ unit: 'binary' }).filter((text) => !/[\r\n]/.test(text)),
    fc
      .tuple(fc.constantFrom('', ' ', '\t'), fc.nat(9999), fc.nat(13), fc.nat(32), fc.constantFrom('', ' ', 'T', 'T12:00', ' 12:00', 'Z', '-01'))
      .map(([before, y, m, d, after]) => `${before}${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}${after}`),
  )
  const quoted = (text: string) => `"${text.replaceAll('"', '""')}"`
  /** One campaign per date, numbered from 0, so that the name of a site says which one was kept. */
  const campaignsOf = (dates: string[], intersection: (i: number) => number) => dates.flatMap((date, i) => quarters('7', i, quoted(date)).map((r) => ({ ...r, campaign: { ...r.campaign, intersection: intersection(i) } })))

  it('propriété : year est null ou l’année d’un jour réel écrit en tête de la cellule retenue', async () => {
    await fc.assert(
      fc.property(fc.array(anyDate, { minLength: 1, maxLength: 4 }), (dates) => {
        const [site] = parse(campaignsOf(dates, () => 1))
        if (site.year === null) return
        const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(dates[Number(site.name.slice(1))].trim())!.map(Number)
        const day = new Date(0)
        day.setUTCFullYear(y, m - 1, d)
        expect([day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()]).toEqual([y, m, d])
        expect(site.year).toBe(y)
        expect(y).toBeGreaterThan(0)
      }),
      { numRuns: 1000 },
    )
  })

  it('propriété : aucune date ne retire un site, et changer celle d’une campagne seule à son intersection ne change que year et date', async () => {
    await fc.assert(
      fc.property(fc.array(fc.tuple(anyDate, anyDate), { minLength: 1, maxLength: 4 }), (pairs) => {
        const read = (side: 0 | 1) => byId(parse(campaignsOf(pairs.map((p) => p[side]), (i) => i)))
        const before = read(0)
        expect(before.map((s) => s.id)).toEqual(pairs.map((_, i) => `montreal:${i}`))
        expect(read(1).map((s, i) => ({ ...s, year: before[i].year, date: before[i].date }))).toEqual(before)
      }),
      { numRuns: 500 },
    )
  })

  /** The columns in any order, as indexes into `COLUMNS`. */
  const columnOrder = fc.shuffledSubarray([...COLUMNS.keys()], { minLength: COLUMNS.length, maxLength: COLUMNS.length })
  const reorder = <T,>(order: number[], list: T[]) => order.map((i) => list[i])
  const lineIn = (order: number[], r: Row) => reorder(order, cells(r)).join(',')
  const parseLines = (order: number[], lines: string[]) => parseMontrealCounts([reorder(order, COLUMNS).join(','), ...lines].join('\n'), null)
  const dateLast = [...COLUMNS.keys()].sort((a, b) => Number(COLUMNS[a] === 'Date') - Number(COLUMNS[b] === 'Date'))
  /** `r` stopped before its Date cell, which `order` does not put first. */
  const cutBeforeDate = (order: number[], r: Row) => reorder(order, cells(r)).slice(0, order.indexOf(COLUMNS.indexOf('Date'))).join(',')

  it('Date en dernière colonne : une ligne coupée avant elle ne lève rien et ne complète pas une heure, où qu’elle soit', () => {
    const full = quarters('7').map((r) => lineIn(dateLast, r))
    const without = parseLines(dateLast, full.slice(0, 3))
    expect(without[0].hourly.car).toEqual(HOURS.map(() => null))
    const cut = cutBeforeDate(dateLast, quarters('7')[3])
    expect(parseLines(dateLast, [cut, ...full.slice(0, 3)])).toEqual(without)
    expect(parseLines(dateLast, [...full.slice(0, 3), cut])).toEqual(without)
  })

  it('Date en dernière colonne : une campagne faite de lignes coupées ne donne aucun site et ne remplace aucune campagne', () => {
    const cut = quarters('7', 2, '2027-05-12').map((r) => cutBeforeDate(dateLast, r))
    expect(parseLines(dateLast, cut)).toEqual([])
    const full = quarters('7').map((r) => lineIn(dateLast, r))
    expect(parseLines(dateLast, [...cut, ...full])).toEqual(parseLines(dateLast, full))
  })

  it('une cellule Date présente mais vide donne un site sans année', () => {
    const [site] = parseLines(dateLast, quarters('7', 1, '').map((r) => lineIn(dateLast, r)))
    expect(site.year).toBeNull()
    expect(site.hourly.car).toEqual(only(7, 4))
  })

  it('propriété : des lignes coupées avant Date, insérées n’importe où, ne changent rien', async () => {
    const order = fc.oneof(fc.constant(dateLast), columnOrder.filter((o) => o[0] !== COLUMNS.indexOf('Date')))
    // `at` places the line in the file, `length` cuts it anywhere up to the end of the cell before Date.
    const cuts = fc.array(fc.record({ at: fc.nat(), length: fc.nat() }), { maxLength: 32 })
    await fc.assert(
      fc.property(order, rows, rows, cuts, (o, list, noise, where) => {
        const lines = list.map((r) => lineIn(o, r))
        const mixed = [...lines]
        noise.slice(0, where.length).forEach((r, i) => {
          const before = cutBeforeDate(o, r)
          mixed.splice(where[i].at % (mixed.length + 1), 0, before.slice(0, 1 + (where[i].length % before.length)))
        })
        expect(parseLines(o, mixed)).toEqual(parseLines(o, lines))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : en-tête complet dans tout ordre, des lignes coupées n’importe où ne lèvent rien', async () => {
    const cut = fc.record({ row: fc.nat(), length: fc.nat() })
    await fc.assert(
      fc.property(columnOrder, rows, fc.array(cut, { maxLength: 32 }), (o, list, where) => {
        const lines = list.map((r) => lineIn(o, r))
        for (const { row, length } of where) if (lines.length) lines[row % lines.length] = lines[row % lines.length].slice(0, length % (lines[row % lines.length].length + 1))
        expect(() => parseLines(o, lines)).not.toThrow()
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : sur des lignes complètes, l’ordre des colonnes ne change pas les sites', async () => {
    await fc.assert(
      fc.property(columnOrder, largeRows, (o, list) => {
        expect(parseLines(o, list.map((r) => lineIn(o, r)))).toEqual(parse(list))
      }),
      { numRuns: 500 },
    )
  })

  it.each<[string, string, number, number]>([
    ['-5', '0', 0, 0],
    ['-5', '12', 0, 48],
    ['-Infinity', '0', 0, 0],
    ['Infinity', '0', 0, 0],
    ['1e999', '0', 0, 0],
  ])('NBLT %s et SBLT %s : la cellule négative ou non finie compte pour 0', (nblt, sblt, north, south) => {
    // NBT stays counted next to the rejected cell of the same row.
    const written: Record<string, string> = { NBLT: nblt, NBT: '1', SBLT: sblt }
    const [site] = parse(quarters('8').map((r) => ({ ...r, counts: MOVEMENTS.map((m) => cell(written[m] ?? '0')) })))
    expect(site.hourly.car).toEqual(only(8, north + 4 + south))
    expect(site.approaches).toEqual({ N: only(8, north + 4), S: only(8, south), E: only(8, 0), W: only(8, 0) })
  })

  /** The four quarters of 7 h, every cell at 0 but those given for a quarter. */
  const sevenOf = (code: string, written: Record<string, string>[]) =>
    quarters('7').map((r, q) => ({ ...r, code, counts: MOVEMENTS.map((m) => cell(written[q]?.[m] ?? '0')) }))

  it.each<[string, string, Record<string, string>[]]>([
    ['NBLT aux quarts 0 et 15', '0', [{ NBLT: '1e308' }, { NBLT: '1e308' }]],
    ['NBLT et SBLT au quart 0', '0', [{ NBLT: '1e308', SBLT: '1e308' }]],
    ['NBLT et NBT au quart 0', '0', [{ NBLT: '1e308', NBT: '1e308' }]],
    ['NBLT aux quarts 0 et 15, camions', '15', [{ NBLT: '1e308' }, { NBLT: '1e308' }]],
  ])('%s à 1e308 : les cellules comptent pour 0, l’heure reste publiée', (_, code, written) => {
    const [site] = parse(sevenOf(code, written))
    const mode: Mode = code === '0' ? 'car' : 'truck'
    // Approaches and turns count the cars: a file of trucks alone publishes none.
    const cars = mode === 'car' ? only(7, 0) : HOURS.map(() => null)
    expect(site.hourly).toEqual(Object.fromEntries(MODES.map((m) => [m, m === mode ? only(7, 0) : HOURS.map(() => null)])))
    expect(site.approaches).toEqual(Object.fromEntries(COMPASS.map((d) => [d, cars])))
    expect(site.turns).toEqual(Object.fromEntries(MOVEMENTS.map((m) => [m, cars])))
  })

  it.each([
    [String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
    [String(Number.MAX_SAFE_INTEGER + 1), 0],
  ])('NBLT %s : gardée jusqu’à Number.MAX_SAFE_INTEGER, comptée pour 0 au-delà', (written, counted) => {
    const [site] = parse(sevenOf('0', [{ NBLT: written }]))
    expect(site.turns!.NBLT).toEqual(only(7, counted))
    expect(site.approaches!.N).toEqual(only(7, counted))
    expect(site.hourly.car).toEqual(only(7, counted))
  })

  it('propriété : remplacer par 0 les cellules rejetées ne change rien', async () => {
    const zeroed = (r: Row): Row => ({ ...r, counts: r.counts.map((c) => (Number(c.text) < 0 || Number(c.text) > Number.MAX_SAFE_INTEGER ? cell('0') : c)) })
    await fc.assert(
      fc.property(largeRows, (list) => {
        expect(parse(list)).toEqual(parse(list.map(zeroed)))
      }),
    )
  })

  it('propriété : un mode est publié à une heure si et seulement si ses lignes couvrent les quarts 0, 15, 30 et 45, sans doublon d’une classe comptée', async () => {
    const minute = fc.oneof({ weight: 6, arbitrary: fc.constantFrom(...MINUTES).chain(writing) }, { weight: 1, arbitrary: invalidMinute })
    const written = fc.record({ minute, code: fc.constantFrom('0', '17', '11', '10', '99') })
    await fc.assert(
      fc.property(fc.array(written, { maxLength: 8 }), (drawn) => {
        const list = drawn.map((d): Row => ({ ...quarters('7')[0], ...d }))
        const sites = parse(list)
        expect(sites).toHaveLength(list.some(valid) ? 1 : 0)
        for (const site of sites) {
          const published = (mode: Mode) => HOURS.map((h) => h === 7 && publishable(list.filter(valid), mode))
          for (const m of MODES) expect(site.hourly[m]!.map((v) => v !== null)).toEqual(published(m))
          for (const values of carTables(site)) expect(values.map((v) => v !== null)).toEqual(published('car'))
        }
      }),
      { numRuns: 500 },
    )
  })

  it.each<[string, Partial<Row>]>([
    ['à l’identique', {}],
    ['avec d’autres valeurs', { counts: MOVEMENTS.map(() => cell('9')) }],
    ['au quart écrit 00', { minute: '00' }],
    ['à l’heure écrite avec des blancs', { hour: ' 7 ' }],
  ])('une ligne répétée %s retire son heure seulement', (_, change) => {
    const others = ['7', '8'].flatMap((hour) => ['15', '11', '12'].flatMap((code) => quarters(hour).map((r) => ({ ...r, code, counts: MOVEMENTS.map(() => cell('0')) }))))
    const [site] = parse([...quarters('7'), ...quarters('8'), ...others, { ...quarters('7')[0], ...change }])
    expect(site.hourly).toEqual({ car: only(8, 4), truck: only(8, 0), bike: only(8, 0), transit: only(8, 0) })
    expect(site.approaches).toEqual({ N: only(8, 4), S: only(8, 0), E: only(8, 0), W: only(8, 0) })
    expect(site.turns).toEqual(Object.fromEntries(MOVEMENTS.map((m) => [m, only(8, m === 'NBLT' ? 4 : 0)])))
  })

  it('des classes différentes au même quart s’additionnent ; une ligne répétée de code 10 ou inconnu ne retire rien', () => {
    const of = (code: string) => quarters('7').map((r) => ({ ...r, code }))
    const [site] = parse(['0', '17', '15', '16', '10', '10', '99', '99'].flatMap(of))
    expect(site.hourly.car).toEqual(only(7, 8))
    expect(site.hourly.truck).toEqual(only(7, 8))
  })

  it('propriété : répéter une ligne comptée d’une heure publiée la retire et ne change rien d’autre', async () => {
    await fc.assert(
      fc.property(rows, fc.nat(), fc.nat(), fc.array(movement, { minLength: 12, maxLength: 12 }), fc.constantFrom(...MINUTES.keys()), (list, pick, place, counts, form) => {
        const before = parse(list)
        const targets = list.flatMap((r, i) => {
          if (!valid(r) || !counted(r)) return []
          const site = before.find((s) => s.name === `C${r.ref}`)
          return site && MODES.some((m) => site.hourly[m]![Number(r.hour)] !== null) ? [{ r, i, site }] : []
        })
        fc.pre(targets.length > 0)
        const { r, i, site } = targets[pick % targets.length]
        const quarter = Number(r.minute)
        const again: Row = { ...r, hour: ` ${Number(r.hour)} `, minute: [`${quarter}`, `0${quarter}`, ` ${quarter} `, `${quarter}.0`][form], counts }
        // After the original, so that no site changes its place in the list.
        const at = i + 1 + (place % (list.length - i))
        const after = parse([...list.slice(0, at), again, ...list.slice(at)])
        const withheld = (table: object) => Object.fromEntries(Object.entries(table).map(([k, values]) => [k, (values as (number | null)[]).map((v, h) => (h === Number(r.hour) ? null : v))]))
        expect(after).toEqual(before.map((s) => (s.id === site.id ? { ...s, hourly: withheld(s.hourly), approaches: withheld(s.approaches!), turns: withheld(s.turns!) } : s)))
      }),
    )
  })

  it('propriété : toute valeur de hourly, approaches et turns est null ou un nombre fini positif ou nul', async () => {
    await fc.assert(
      fc.property(largeRows, (list) => {
        for (const site of parse(list)) {
          const values = [site.hourly, site.approaches!, site.turns!].flatMap((table) => Object.values(table).flat())
          for (const value of values) expect(value === null || (Number.isFinite(value) && value! >= 0)).toBe(true)
        }
      }),
    )
  })

  it('propriété : une heure publiable vaut la somme des 12 mouvements de ses lignes, sinon null', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        for (const site of parse(list)) {
          const mine = list.filter((r) => valid(r) && `C${r.ref}` === site.name)
          for (const h of HOURS) {
            const atHour = mine.filter((r) => Number(r.hour) === h)
            for (const mode of MODES) {
              const sum = atHour.filter((r) => CODES[mode].includes(r.code)).reduce((total, r) => total + r.counts.reduce((a, b) => a + b.value, 0), 0)
              expect(site.hourly[mode]![h]).toBe(publishable(atHour, mode) ? sum : null)
            }
          }
        }
      }),
    )
  })

  it('propriété : la somme des quatre approches vaut le total des autos à chaque heure publiée', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        for (const site of parse(list)) {
          expect(Object.keys(site.approaches!)).toEqual(['N', 'S', 'E', 'W'])
          for (const d of COMPASS) expect(site.approaches![d]).toHaveLength(24)
          for (const h of HOURS) {
            const parts = COMPASS.map((d) => site.approaches![d]![h])
            // A null would add as 0 in the sum below: check it separately.
            expect(parts.map((v) => v === null)).toEqual(COMPASS.map(() => site.hourly.car![h] === null))
            if (site.hourly.car![h] !== null) expect(parts.reduce<number>((sum, v) => sum + v!, 0)).toBe(site.hourly.car![h])
          }
        }
      }),
    )
  })

  it('propriété : un site par intersection, de la campagne la plus récente qui a une heure valide', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        const sites = parse(list)
        const usable = list.filter(valid)
        expect(sites.map((s) => s.id).sort()).toEqual([...new Set(usable.map((r) => `montreal:${r.campaign.intersection}`))].sort())
        for (const site of sites) {
          const mine = usable.filter((r) => `montreal:${r.campaign.intersection}` === site.id)
          const latest = mine.map((r) => r.campaign.date).sort().at(-1)
          expect(mine.find((r) => `C${r.ref}` === site.name)?.campaign.date).toBe(latest)
        }
      }),
    )
  })

  const isCar = (r: Row) => r.code === '0' || r.code === '17'

  it('quatre autos au mouvement NBLT à 7 h : turns les compte, les 11 autres mouvements valent 0', () => {
    const [site] = parse(quarters('7'))
    expect(site.turns).toEqual(Object.fromEntries(MOVEMENTS.map((m) => [m, only(7, m === 'NBLT' ? 4 : 0)])))
  })

  it('propriété : turns vaut la somme des cellules du mouvement dans les lignes d’autos de la campagne retenue, sinon null', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        for (const site of parse(list)) {
          const mine = list.filter((r) => valid(r) && `C${r.ref}` === site.name)
          MOVEMENTS.forEach((movement, k) => {
            const expected = HOURS.map((h) => {
              const atHour = mine.filter((r) => Number(r.hour) === h)
              if (!publishable(atHour, 'car')) return null
              return atHour.filter(isCar).reduce((total, r) => total + r.counts[k].value, 0)
            })
            expect(site.turns![movement]).toEqual(expected)
          })
        }
      }),
    )
  })

  it('propriété : les mouvements d’une direction font son approche, les 12 font le total des autos', async () => {
    await fc.assert(
      fc.property(rows, (list) => {
        for (const site of parse(list)) {
          for (const h of HOURS) {
            if (site.hourly.car![h] === null) continue
            const sum = (codes: string[]) => codes.reduce((total, m) => total + site.turns![m][h]!, 0)
            // `NBLT` is a movement of the northbound approach: its first letter names the direction.
            for (const d of COMPASS) expect(sum(MOVEMENTS.filter((m) => m.startsWith(d)))).toBe(site.approaches![d]![h])
            expect(sum(MOVEMENTS)).toBe(site.hourly.car![h])
          }
        }
      }),
    )
  })

  it('propriété : turns a les 12 mouvements de 24 valeurs, null comme les approches aux mêmes heures que les autos', async () => {
    await fc.assert(
      fc.property(largeRows, (list) => {
        for (const site of parse(list)) {
          expect(Object.keys(site.turns!)).toEqual(MOVEMENTS)
          const missing = site.hourly.car!.map((v) => v === null)
          expect(missing).toHaveLength(24)
          for (const m of MOVEMENTS) expect(site.turns![m].map((v) => v === null)).toEqual(missing)
          expect(Object.keys(site.approaches!)).toEqual([...COMPASS])
          for (const d of COMPASS) expect(site.approaches![d]!.map((v) => v === null)).toEqual(missing)
        }
      }),
    )
  })

  /** Rows of `extra` moved to the campaigns that `list` keeps: they cannot create one that would replace it. */
  const joined = (list: Row[], extra: Row[]) => {
    const kept = new Set(parse(list).map((s) => s.name))
    const campaignOf = new Map(list.filter((r) => valid(r) && kept.has(`C${r.ref}`)).map((r) => [r.ref, r.campaign]))
    return extra.flatMap((r) => (campaignOf.has(r.ref) ? [{ ...r, campaign: campaignOf.get(r.ref)! }] : []))
  }

  it('propriété : des lignes de code 10 ajoutées à une campagne présente ne changent aucune série', async () => {
    await fc.assert(
      fc.property(rows, rows, (list, extra) => {
        const pedestrians = joined(list, extra.map((r) => ({ ...r, code: '10' })))
        expect(parse([...list, ...pedestrians])).toEqual(parse(list))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : des lignes d’un autre mode ne changent pas les séries d’un mode, sauf à retirer l’heure par un doublon', async () => {
    await fc.assert(
      fc.property(rows, rows, fc.constantFrom(...MODES), (list, extra, mode) => {
        const others = joined(list, extra.filter((r) => !CODES[mode].includes(r.code)))
        const all = [...list, ...others]
        const after = parse(all)
        parse(list).forEach((site, i) => {
          const expected = (values: (number | null)[]) =>
            values.map((value, h) => {
              const keys = all.filter((r) => valid(r) && counted(r) && `C${r.ref}` === site.name && Number(r.hour) === h).map((r) => `${Number(r.minute)} ${r.code}`)
              return new Set(keys).size === keys.length ? value : null
            })
          expect(after[i].hourly[mode]).toEqual(expected(site.hourly[mode]!))
          if (mode === 'car') expect(carTables(after[i])).toEqual(carTables(site).map(expected))
        })
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : camions, vélos, autobus et piétons ne changent pas turns aux heures déjà publiées, sauf à les retirer par un doublon', async () => {
    await fc.assert(
      fc.property(rows, rows, (list, extra) => {
        // Added rows join campaigns already there: a new campaign could replace the one that is kept.
        const campaignOf = new Map(list.filter(valid).map((r) => [r.ref, r.campaign]))
        const others = extra.flatMap((r) => (campaignOf.has(r.ref) ? [{ ...r, campaign: campaignOf.get(r.ref)!, code: isCar(r) ? '15' : r.code }] : []))
        const all = [...list, ...others]
        const after = parse(all)
        parse(list).forEach((site, i) => {
          for (const m of MOVEMENTS)
            site.turns![m].forEach((value, h) => {
              const atHour = all.filter((r) => valid(r) && `C${r.ref}` === site.name && Number(r.hour) === h)
              if (value !== null) expect(after[i].turns![m][h]).toBe(publishable(atHour, 'car') ? value : null)
            })
        })
      }),
    )
  })

  it('propriété : fitTurns donne un GEH null quand le comptage l’est, sinon fini et positif ou nul', async () => {
    const observed = fc.array(fc.option(fc.nat(100_000)), { minLength: 24, maxLength: 24 })
    const turn = fc.record({
      node: fc.constant(0),
      inSlot: fc.nat(3),
      outSlot: fc.nat(3),
      kind: fc.constantFrom(0 as const, 1 as const, 2 as const),
      code: fc.constantFrom(...MOVEMENTS),
      vph: fc.array(fc.float({ min: 0, max: 100_000, noNaN: true }), { minLength: 24, maxLength: 24 }).map((v) => Float32Array.from(v)),
      delayS: fc.constant(new Float32Array(24)),
    })
    const counted = fc.dictionary(fc.constantFrom(...MOVEMENTS), observed, { minKeys: 1 })
    await fc.assert(
      fc.property(counted, fc.array(turn, { maxLength: 12 }), (turns, modelled) => {
        const site: CountSite = { id: 'montreal:1', source: 'montreal', name: 'C1', lon: -73.6, lat: 45.5, target: 'node', hourly: {}, daily: null, year: 2026, turns }
        const fits = fitTurns(site, { siteId: site.id, slots: [0, 1], directions: ['N', 'E'], distanceM: 0 }, modelled)
        expect(fits.map((f) => f.code)).toEqual(Object.keys(turns))
        for (const fit of fits) {
          expect(fit.geh).toHaveLength(24)
          fit.geh.forEach((g, h) => {
            if (fit.observed[h] === null) expect(g).toBeNull()
            else expect(Number.isFinite(g) && g! >= 0).toBe(true)
          })
        }
      }),
    )
  })

  it('propriété : sur un site publié, chaque GEH de fitTurns et de fitSites est null ou fini, positif ou nul', async () => {
    const turn = fc.record({
      node: fc.constant(0),
      inSlot: fc.constantFrom(...SLOTS),
      outSlot: fc.constantFrom(...SLOTS),
      kind: fc.constantFrom(0 as const, 1 as const, 2 as const),
      code: fc.constantFrom(...MOVEMENTS),
      vph: volume.map((v) => new Float32Array(24).fill(v)),
      delayS: fc.constant(new Float32Array(24)),
    })
    const finite = (series: (number | null)[], observed: (number | null)[]) =>
      series.forEach((g, h) => {
        if (observed[h] === null) expect(g).toBeNull()
        else expect(Number.isFinite(g) && g! >= 0).toBe(true)
      })
    await fc.assert(
      fc.property(largeRows, volumes, fc.array(turn, { maxLength: 8 }), (list, modelled, turns) => {
        for (const site of parse(list)) {
          const match = { siteId: site.id, slots: SLOTS, directions: [...COMPASS], distanceM: 0 }
          const [fit] = fitSites([site], [match], modelled)
          finite(fit.geh!, site.hourly.car!)
          finite(fit.gehTruck!, site.hourly.truck!)
          expect(fit.approaches).toHaveLength(4)
          for (const a of fit.approaches) finite(a.geh!, a.observed!)
          for (const t of fitTurns(site, match, turns)) finite(t.geh, t.observed)
        }
      }),
    )
  })

  const NAMES = header.split(',')
  /** The columns in any order, as indexes into `NAMES`. */
  const anyOrder = fc.shuffledSubarray([...NAMES.keys()], { minLength: NAMES.length, maxLength: NAMES.length })
  const written = (order: number[], r: Row) => {
    const values = line(r).split(',')
    return order.map((i) => values[i])
  }
  const parseText = (order: number[], lines: string[], zone: [number, number, number, number] | null = null) =>
    parseMontrealCounts([order.map((i) => NAMES[i]).join(','), ...lines].join('\n'), zone)
  /** Number of cells of a line up to and including its last movement. */
  const throughMovements = (order: number[]) => Math.max(...MOVEMENTS.map((m) => order.indexOf(NAMES.indexOf(m)))) + 1
  const cityOrder = [...NAMES.keys()].sort((a, b) => Number(a === 7 || a === 8) - Number(b === 7 || b === 8))
  const positionFirst = [...NAMES.keys()]

  it.each<[string, number[], number]>([
    ['avant le premier mouvement', positionFirst, 9],
    ['au milieu des mouvements', positionFirst, 15],
    ['avant la dernière colonne de mouvement', positionFirst, 20],
    ['ordre de la Ville, au milieu des mouvements', cityOrder, 13],
  ])('une ligne coupée %s ne compte pour rien', (_, order, length) => {
    const full = quarters('7').map((r) => written(order, r).join(','))
    const cut = written(order, quarters('7')[3]).slice(0, length).join(',')
    const without = parseText(order, full.slice(0, 3))
    expect(without[0].hourly.car).toEqual(HOURS.map(() => null))
    expect(parseText(order, [...full.slice(0, 3), cut])).toEqual(without)
    expect(parseText(order, [cut, ...full.slice(0, 3)])).toEqual(without)
  })

  it('une campagne faite de lignes coupées ne donne aucun site et ne remplace aucune campagne plus ancienne', () => {
    const cut = quarters('7', 2, '2027-05-12').map((r) => written(positionFirst, r).slice(0, 15).join(','))
    expect(parseText(positionFirst, cut)).toEqual([])
    const full = quarters('7').map(line)
    expect(parseText(positionFirst, [...cut, ...full])).toEqual(parse(quarters('7')))
  })

  it('propriété : des lignes coupées avant la dernière colonne de mouvement, insérées n’importe où, ne changent rien', async () => {
    // `at` places the line in the file, `length` cuts it anywhere, even inside a cell.
    const cuts = fc.array(fc.record({ at: fc.nat(), length: fc.nat() }), { maxLength: 32 })
    const zone = fc.constantFrom<[number, number, number, number] | null>(null, [-74, 45, -73, 46])
    await fc.assert(
      fc.property(fc.oneof(fc.constant(positionFirst), fc.constant(cityOrder), anyOrder), zone, rows, rows, cuts, (order, area, list, noise, where) => {
        const lines = list.map((r) => written(order, r).join(','))
        const mixed = [...lines]
        noise.slice(0, where.length).forEach((r, i) => {
          const short = written(order, r).slice(0, throughMovements(order) - 1).join(',')
          mixed.splice(where[i].at % (mixed.length + 1), 0, short.slice(0, 1 + (where[i].length % short.length)))
        })
        expect(parseText(order, mixed, area)).toEqual(parseText(order, lines, area))
      }),
      { numRuns: 500 },
    )
  })

  const KEYS = ['Id_Reference', 'Id_Intersection', 'Longitude', 'Latitude']
  const placedLast = (order: number[], column: string) => [...order.filter((i) => i !== NAMES.indexOf(column)), NAMES.indexOf(column)]
  const area: [number, number, number, number] = [-74, 45, -73, 46]

  it.each(KEYS)('une ligne qui n’atteint pas %s ne crée aucun site et ne complète aucun quart d’heure', (column) => {
    const order = placedLast(positionFirst, column)
    const full = quarters('7').map((r) => written(order, r).join(','))
    const cut = (r: Row) => written(order, r).slice(0, -1).join(',')
    for (const zone of [null, area]) {
      expect(parseText(order, quarters('7', 2, '2027-05-12').map(cut), zone)).toEqual([])
      const without = parseText(order, full.slice(0, 3), zone)
      expect(without[0].hourly.car).toEqual(HOURS.map(() => null))
      expect(parseText(order, [...full.slice(0, 3), cut(quarters('7')[3])], zone)).toEqual(without)
    }
  })

  it('des lignes qui s’arrêtent avant Nom_Intersection seulement restent comptées, avec un nom vide', () => {
    const order = placedLast(positionFirst, 'Nom_Intersection')
    const lines = quarters('7').map((r) => written(order, r).slice(0, -1).join(','))
    for (const zone of [null, area]) {
      const [site, ...others] = parseText(order, lines, zone)
      expect(others).toEqual([])
      expect(site.name).toBe('')
      expect(site.hourly.car).toEqual(only(7, 4))
    }
  })

  /** The four quarters of `quarters('7')`, with one cell replaced. */
  const withCell = (column: string, text: string, list = quarters('7')) =>
    list.map((r) => {
      const values = written(positionFirst, r)
      values[NAMES.indexOf(column)] = text
      return values.join(',')
    })

  /** Empty or made of whitespace only. */
  const BLANK = ['', ' ', '   ', '\t', '\u00a0']

  it.each(BLANK)('deux intersections à Id_Reference vide restent séparées : « %s »', (ref) => {
    const second = quarters('7').map((r) => ({ ...r, campaign: { ...r.campaign, intersection: 2 } }))
    const sites = parseText(positionFirst, [...withCell('Id_Reference', ref), ...withCell('Id_Reference', ref, second)])
    expect(sites.map((site) => site.id)).toEqual(['montreal:1', 'montreal:2'])
    for (const site of sites) expect(site.hourly.car).toEqual(only(7, 4))
  })

  it.each(BLANK)('une cellule Id_Intersection vide ou blanche « %s » ne donne aucun site', (text) => {
    for (const zone of [null, area]) expect(parseText(positionFirst, withCell('Id_Intersection', text), zone)).toEqual([])
  })

  it('une ligne à Id_Intersection vide ne complète aucun quart d’heure et ne donne pas son nom au site', () => {
    const [blank] = withCell('Id_Intersection', '', quarters('7', 2))
    const [site, ...others] = parseText(positionFirst, [blank, ...quarters('7').map(line).slice(1)])
    expect(others).toEqual([])
    expect(site.name).toBe('C1')
    expect(site.hourly.car).toEqual(HOURS.map(() => null))
  })

  it('propriété : aucun site à identifiant blanc, et les totaux d’une intersection ne dépendent pas des lignes des autres', async () => {
    const blank = fc.oneof(fc.constantFrom(...BLANK), fc.string({ unit: fc.constantFrom(' ', '\t', '\u00a0') }))
    const id = fc.oneof(blank, fc.constantFrom('1', '2', 'i1', ' 1', '1 ', '\t2', '\u00a0i1 '))
    const edit = fc.record({ ref: id, intersection: id })
    await fc.assert(
      fc.property(anyOrder, fc.constantFrom(null, area), mixedRows, fc.array(edit, { minLength: 1, maxLength: 8 }), (order, zone, list, edits) => {
        const table = list.map((r, i) => {
          const { ref, intersection } = edits[i % edits.length]
          const values = written(order, r)
          values[order.indexOf(NAMES.indexOf('Id_Reference'))] = ref
          values[order.indexOf(NAMES.indexOf('Id_Intersection'))] = intersection
          return { intersection, text: values.join(',') }
        })
        const sites = parseText(order, table.map((r) => r.text), zone)
        const filled = [...new Set(table.map((r) => r.intersection.trim()).filter((text) => text !== ''))]
        expect(sites.map((s) => s.id).sort()).toEqual(filled.map((text) => `montreal:${text}`).sort())
        for (const site of sites) {
          const alone = table.filter((r) => `montreal:${r.intersection.trim()}` === site.id).map((r) => r.text)
          expect(parseText(order, alone, zone)).toEqual([site])
        }
      }),
      { numRuns: 500 },
    )
  })

  const POSITION = ['Longitude', 'Latitude']
  const UNREADABLE = ['', ' ', '\t', 'abc', 'NaN', 'Infinity', '-Infinity', '1e999']
  // No quote or separator: they would move the following cells.
  const unreadablePosition = fc.oneof(
    fc.constantFrom(...UNREADABLE),
    fc.string().filter((text) => !/[",;\r\n]/.test(text) && (text.trim() === '' || !Number.isFinite(Number(text)))),
  )
  const WORLD: [number, number, number, number] = [-180, -90, 180, 90]
  /** `r` as a line in `order`, with these two position cells. */
  const placed = (order: number[], r: Row, position: string[]) => {
    const values = written(order, r)
    POSITION.forEach((column, i) => (values[order.indexOf(NAMES.indexOf(column))] = position[i]))
    return values.join(',')
  }

  it.each(POSITION.flatMap((column) => UNREADABLE.map((text) => [column, text])))('une cellule %s « %s » ne donne aucun site, sans bbox', (column, text) => {
    expect(parseText(positionFirst, withCell(column, text))).toEqual([])
  })

  it('une première ligne à Longitude vide ne compte pour rien et ne donne pas sa position au site', () => {
    const [blank] = withCell('Longitude', '')
    const full = quarters('7').map(line)
    const [partial] = parseText(positionFirst, [blank, ...full.slice(1)])
    expect([partial.lon, partial.lat]).toEqual([-73.6, 45.5])
    expect(partial.hourly.car).toEqual(HOURS.map(() => null))
    const [site] = parseText(positionFirst, [blank, ...full])
    expect([site.lon, site.lat]).toEqual([-73.6, 45.5])
    expect(site.hourly.car).toEqual(only(7, 4))
  })

  it('propriété : des lignes à position illisible ou hors bornes, insérées n’importe où, ne changent aucun site', async () => {
    const bad = (limit: number) => fc.oneof(unreadablePosition, outside(limit))
    const position = fc
      .tuple(bad(180), bad(90), fc.constantFrom('Longitude', 'Latitude', 'les deux'))
      .map(([lon, lat, which]) => [which === 'Latitude' ? '-73.6' : lon, which === 'Longitude' ? '45.5' : lat])
    // `newer` makes the line a later campaign of the same intersection, which must not replace the one in place.
    const noise = fc.array(fc.record({ at: fc.nat(), from: fc.nat(), position, newer: fc.boolean() }), { minLength: 1, maxLength: 32 })
    const zone = fc.constantFrom(null, area, WORLD)
    await fc.assert(
      fc.property(anyOrder, zone, rows, rows, noise, (order, box, list, others, drawn) => {
        const lines = list.map((r) => written(order, r).join(','))
        const mixed = [...lines]
        // Rows of the file itself complete or repeat its quarters, the others add some.
        const pool = [...list, ...others, ...quarters('7')]
        for (const { at, from, position, newer } of drawn) {
          const r = pool[from % pool.length]
          const added = newer ? { ...r, ref: r.ref + 100, campaign: { ...r.campaign, date: '2028-01-01' } } : r
          mixed.splice(at % (mixed.length + 1), 0, placed(order, added, position))
        }
        expect(parseText(order, mixed, box)).toEqual(parseText(order, lines, box))
      }),
      { numRuns: 500 },
    )
  })

  const coordinate = (limit: number) => fc.oneof(fc.double({ min: -limit, max: limit, noNaN: true }), fc.constantFrom(-limit, 0, limit)).map(String)
  /** Rows of a file, each at its own position. */
  const scattered = (lon: fc.Arbitrary<string>, lat: fc.Arbitrary<string>) =>
    fc.tuple(rows, fc.array(fc.tuple(lon, lat), { minLength: 1, maxLength: 8 })).map(([list, positions]) => list.map((r, i) => placed(positionFirst, r, positions[i % positions.length])))

  const anyCell = (limit: number) => fc.oneof({ weight: 3, arbitrary: coordinate(limit) }, { weight: 1, arbitrary: unreadablePosition }, { weight: 1, arbitrary: outside(limit) })

  it('propriété : tout site rendu sans bbox a une longitude et une latitude dans les bornes', async () => {
    await fc.assert(
      fc.property(scattered(anyCell(180), anyCell(90)), (lines) => {
        for (const site of parseText(positionFirst, lines)) expect(Math.abs(site.lon) <= 180 && Math.abs(site.lat) <= 90).toBe(true)
      }),
      { numRuns: 500 },
    )
  })

  it.each([
    ['-180', '-90'],
    ['180', '90'],
  ])('la position %s, %s est gardée, sans bbox', (lon, lat) => {
    const [site] = parseText(positionFirst, quarters('7').map((r) => placed(positionFirst, r, [lon, lat])))
    expect([site.lon, site.lat]).toEqual([Number(lon), Number(lat)])
    expect(site.hourly.car).toEqual(only(7, 4))
  })

  it('propriété : quelles que soient les coordonnées, sans bbox donne les mêmes sites que le monde entier', async () => {
    await fc.assert(
      fc.property(scattered(anyCell(180), anyCell(90)), (lines) => {
        expect(parseText(positionFirst, lines)).toEqual(parseText(positionFirst, lines, WORLD))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : avec un bbox, tout site rendu est dedans', async () => {
    const near = (min: number, max: number) => fc.integer({ min, max }).map((n) => n / 10)
    const side = (min: number, max: number) => fc.tuple(near(min, max), near(min, max)).map(([a, b]) => [Math.min(a, b), Math.max(a, b)])
    const zone = fc.tuple(side(-750, -720), side(440, 470)).map(([[w, e], [s, n]]): [number, number, number, number] => [w, s, e, n])
    const cell = (min: number, max: number) => fc.oneof({ weight: 4, arbitrary: near(min, max).map(String) }, { weight: 1, arbitrary: unreadablePosition })
    await fc.assert(
      fc.property(zone, scattered(cell(-750, -720), cell(440, 470)), ([w, s, e, n], lines) => {
        for (const site of parseText(positionFirst, lines, [w, s, e, n])) {
          expect(site.lon >= w && site.lon <= e && site.lat >= s && site.lat <= n).toBe(true)
        }
      }),
      { numRuns: 500 },
    )
  })

  const nameLast = placedLast(positionFirst, 'Nom_Intersection')
  /** `r` as a line in `nameLast`: its name and position cells replaced, cut before the name when it has none. */
  const named = (r: Row, name: string | undefined, position: string[]) => {
    const values = placed(nameLast, r, position).split(',').slice(0, -1)
    return (name === undefined ? values : [...values, name]).join(',')
  }
  const HERE = ['-73.6', '45.5']

  it.each<[string, (string | undefined)[], string[][], string, number[]]>([
    ['noms A puis B', ['A', 'B'], [HERE, HERE], 'A', [-73.6, 45.5]],
    ['deux positions', ['A', 'A'], [HERE, ['-73.7', '45.6']], 'A', [-73.7, 45.6]],
    ['une même longitude, deux latitudes', ['A', 'A'], [['-73.6', '45.6'], HERE], 'A', [-73.6, 45.5]],
    ['longitudes comparées comme des nombres', ['A', 'A'], [['-73.55', '45.5'], HERE], 'A', [-73.6, 45.5]],
    ['noms comparés comme du texte', ['9', '10'], [HERE, HERE], '10', [-73.6, 45.5]],
    ['nom vide et B', ['', 'B'], [HERE, HERE], 'B', [-73.6, 45.5]],
    ['nom d’espaces et B', ['   ', 'B'], [HERE, HERE], 'B', [-73.6, 45.5]],
    ['ligne coupée avant le nom et B', [undefined, 'B'], [HERE, HERE], 'B', [-73.6, 45.5]],
    ['aucun nom non blanc', ['  ', undefined], [HERE, HERE], '', [-73.6, 45.5]],
  ])('une campagne à %s donne le même site dans les deux ordres', (_, names, positions, name, position) => {
    // Quarters 0 and 15 take the first value, quarters 30 and 45 the second.
    const lines = quarters('7').map((r, q) => named(r, names[q >> 1], positions[q >> 1]))
    for (const list of [lines, [...lines].reverse()]) {
      const [site] = parseText(nameLast, list)
      expect([site.name, site.lon, site.lat]).toEqual([name, ...position])
      expect(site.hourly.car).toEqual(only(7, 4))
    }
  })

  const anyName = fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom('A', 'B', 'a', '9', '10', ' B', 'É') },
    { weight: 1, arbitrary: fc.constantFrom('', ' ', '   ', '\t') },
    { weight: 1, arbitrary: fc.constant(undefined) },
  )
  // Few values, so that rows often share a longitude or a latitude.
  const anyPosition = fc.tuple(fc.constantFrom('-73.55', '-73.6', '-73.7'), fc.constantFrom('45.5', '45.55', '45.6'))
  const dressing = fc.record({ name: anyName, position: anyPosition })
  // An empty hour or an unknown code makes a row the parser drops: it must give neither its name nor its position.
  const dressedRows = fc
    .tuple(mixedRows, fc.array(fc.record({ name: anyName, position: anyPosition, dropped: fc.constantFrom(null, null, null, null, 'hour', 'code') }), { minLength: 1, maxLength: 40 }))
    .map(([list, drawn]) =>
      list.map((r, i) => {
        const { name, position, dropped } = drawn[i % drawn.length]
        const row = { ...r, hour: dropped === 'hour' ? '' : r.hour, code: dropped === 'code' ? '99' : r.code }
        // The campaign is part of the name: one taken from another campaign would show.
        const own = name?.trim() ? `${name} ${r.ref}/${r.campaign.intersection}/${r.campaign.date}` : name
        return { row, name: own, position, dropped: dropped !== null, line: named(row, own, position) }
      }),
    )
  const someZone = fc.constantFrom<[number, number, number, number] | null>(null, area, [-73.65, 45, -73, 45.57], [-73.72, 45.52, -73.58, 45.7])

  it('propriété : permuter les lignes ne change aucun site, noms et positions variant dans une campagne', async () => {
    const shuffled = dressedRows.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length, maxLength: list.length })))
    await fc.assert(
      fc.property(shuffled, someZone, ([list, other], zone) => {
        const read = (rows: typeof list) => byId(parseText(nameLast, rows.map((r) => r.line), zone))
        expect(read(other)).toEqual(read(list))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : le nom et la position viennent des lignes retenues de la campagne, selon la plus petite valeur', async () => {
    await fc.assert(
      fc.property(dressedRows, someZone, (list, zone) => {
        const kept = list.filter(({ dropped }) => !dropped)
        const expected = [...new Set(kept.map((r) => `montreal:${r.row.campaign.intersection}`))].flatMap((id) => {
          const here = kept.filter((r) => `montreal:${r.row.campaign.intersection}` === id)
          const campaignOf = (r: (typeof here)[number]) => `${r.row.campaign.date} ${r.row.ref}`
          const latest = here.map(campaignOf).sort().at(-1)
          const mine = here.filter((r) => campaignOf(r) === latest)
          const names = mine.flatMap((r) => (r.name?.trim() ? [r.name] : [])).sort()
          const [[lon, lat]] = mine.map((r) => r.position.map(Number)).sort(([a, b], [c, d]) => a - c || b - d)
          const inside = !zone || (lon >= zone[0] && lat >= zone[1] && lon <= zone[2] && lat <= zone[3])
          return inside ? [{ id, name: names[0] ?? '', lon, lat }] : []
        })
        const sites = parseText(nameLast, list.map((r) => r.line), zone)
        expect(byId(sites).map(({ id, name, lon, lat }) => ({ id, name, lon, lat }))).toEqual(expected.sort((a, b) => a.id.localeCompare(b.id)))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : sans bbox, les noms et les positions lisibles ne changent aucun comptage', async () => {
    const counts = (list: string[]) => byId(parseText(nameLast, list)).map(({ id, year, hourly, approaches, turns }) => ({ id, year, hourly, approaches, turns }))
    await fc.assert(
      fc.property(mixedRows, fc.array(dressing, { minLength: 1, maxLength: 40 }), (list, drawn) => {
        const dressed = list.map((r, i) => named(r, drawn[i % drawn.length].name, drawn[i % drawn.length].position))
        expect(counts(dressed)).toEqual(counts(list.map((r) => named(r, 'C', HERE))))
      }),
      { numRuns: 500 },
    )
  })

  const EAST: [number, number, number, number] = [-73.65, 45, -73, 46]
  const WEST = ['-73.7', '45.5']

  it('une campagne à deux positions de part et d’autre du bord est gardée ou retirée en entier', () => {
    const split = (first: string[], second: string[]) => quarters('7').map((r, q) => named(r, 'A', q < 2 ? first : second))
    // The position of the site is the westernmost one, outside here: the rows inside do not keep it.
    const lines = split(HERE, WEST)
    expect(parseText(nameLast, lines)[0].hourly.car).toEqual(only(7, 4))
    expect(parseText(nameLast, lines, EAST)).toEqual([])
    // Inside, the site keeps the counts of its rows outside.
    const [site] = parseText(nameLast, split(HERE, ['-72', '45.5']), EAST)
    expect(site.hourly.car).toEqual(only(7, 4))
  })

  it('un bbox ne ramène pas une campagne plus ancienne quand la plus récente est dehors', () => {
    const campaigns = (older: string[], newer: string[]) => [...quarters('7').map((r) => named(r, 'A', older)), ...quarters('7', 2, '2027-05-12').map((r) => named(r, 'A', newer))]
    expect(parseText(nameLast, campaigns(HERE, WEST))[0].year).toBe(2027)
    expect(parseText(nameLast, campaigns(HERE, WEST), EAST)).toEqual([])
    expect(parseText(nameLast, campaigns(WEST, HERE), EAST)).toEqual(parseText(nameLast, campaigns(WEST, HERE)))
  })

  it.each<[string, [number, number, number, number]]>([
    ['ouest', [-73.6, 45, -73, 46]],
    ['est', [-74, 45, -73.6, 46]],
    ['sud', [-74, 45.5, -73, 46]],
    ['nord', [-74, 45, -73, 45.5]],
  ])('un site dont la position est sur le bord %s est dedans', (_, zone) => {
    const lines = quarters('7').map((r) => named(r, 'A', HERE))
    expect(parseText(nameLast, lines, zone)).toEqual(parseText(nameLast, lines))
    expect(parseText(nameLast, lines, zone)).toHaveLength(1)
  })

  it('propriété : un bbox donne les sites sans bbox dont la position est dedans, inchangés', async () => {
    // Positions lie on both sides of the borders, from one row and one campaign to the next; some zones have a border on one.
    const border = fc.constantFrom<[number, number, number, number]>(area, EAST, [-73.6, 45.5, -73.55, 45.55], [-73.72, 45.52, -73.58, 45.7])
    await fc.assert(
      fc.property(dressedRows, border, (list, zone) => {
        const lines = list.map((r) => r.line)
        const [w, s, e, n] = zone
        expect(parseText(nameLast, lines, zone)).toEqual(parseText(nameLast, lines).filter(({ lon, lat }) => lon >= w && lon <= e && lat >= s && lat <= n))
      }),
      { numRuns: 500 },
    )
  })

  it.each([' 1', '1 ', '\t1', '\u00a01', '" 1 "'])('« 1 » et « %s » sont la même intersection', (text) => {
    const lines = quarters('7').map(line)
    const [site, ...others] = parseText(positionFirst, [...lines.slice(0, 2), ...withCell('Id_Intersection', text).slice(2)])
    expect(others).toEqual([])
    expect(site.id).toBe('montreal:1')
    expect(site.hourly.car).toEqual(only(7, 4))
  })

  const spaces = fc.string({ unit: fc.constantFrom(' ', '\t', '\u00a0'), maxLength: 3 })
  /** Spaces to write before and after a cell, taken in turn by the rows. */
  const paddings = fc.array(fc.tuple(spaces, spaces), { minLength: 1, maxLength: 40 })
  const padCell = (column: string, order: number[], text: string, [before, after]: [string, string]) => {
    const values = text.split(',')
    const at = order.indexOf(NAMES.indexOf(column))
    values[at] = before + values[at] + after
    return values.join(',')
  }
  const padIntersection = (order: number[], text: string, pad: [string, string]) => padCell('Id_Intersection', order, text, pad)
  /** Spaces around Id_Reference and around Date, drawn apart from each other. */
  const keyPads = fc.array(fc.record({ ref: fc.tuple(spaces, spaces), date: fc.tuple(spaces, spaces) }), { minLength: 1, maxLength: 40 })
  const padKeys = (order: number[], text: string, { ref, date }: { ref: [string, string]; date: [string, string] }) => padCell('Date', order, padCell('Id_Reference', order, text, ref), date)

  it('propriété : des espaces autour d’Id_Intersection, ligne par ligne, ne changent aucun site', async () => {
    await fc.assert(
      fc.property(anyOrder, fc.constantFrom(null, area), mixedRows, paddings, (order, zone, list, pads) => {
        const lines = list.map((r) => written(order, r).join(','))
        const padded = lines.map((text, i) => padIntersection(order, text, pads[i % pads.length]))
        expect(parseText(order, padded, zone)).toEqual(parseText(order, lines, zone))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : permuter les lignes ne change aucun site, espaces autour d’Id_Intersection variant d’une ligne à l’autre', async () => {
    const padded = fc.tuple(dressedRows, paddings).map(([list, pads]) => list.map((r, i) => padIntersection(nameLast, r.line, pads[i % pads.length])))
    const shuffled = padded.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length, maxLength: list.length })))
    await fc.assert(
      fc.property(shuffled, someZone, ([list, other], zone) => {
        expect(byId(parseText(nameLast, other, zone))).toEqual(byId(parseText(nameLast, list, zone)))
      }),
      { numRuns: 500 },
    )
  })

  it.each<[string, string]>([
    ['Id_Reference', ' 1'],
    ['Id_Reference', '1 '],
    ['Id_Reference', '\t1'],
    ['Id_Reference', '\u00a01'],
    ['Id_Reference', '" 1 "'],
    ['Date', ' 2026-05-12'],
    ['Date', '2026-05-12 '],
  ])('des lignes qui ne diffèrent que par les espaces autour de %s « %s » forment une seule campagne', (column, text) => {
    const lines = [...quarters('7').map(line).slice(0, 2), ...withCell(column, text).slice(2)]
    for (const list of [lines, [...lines].reverse()]) {
      const [site, ...others] = parseText(positionFirst, list)
      expect(others).toEqual([])
      expect(site.year).toBe(2026)
      expect(site.hourly.car).toEqual(only(7, 4))
    }
  })

  it('entre deux campagnes du même jour, la référence « 9 » précédée d’une espace l’emporte sur « 8 »', () => {
    const nine = withCell('Id_Reference', ' 9', quarters('7', 9))
    const eight = quarters('7', 8).map(line)
    for (const list of [[...nine, ...eight], [...eight, ...nine]]) expect(parseText(positionFirst, list).map((site) => site.name)).toEqual(['C9'])
  })

  it('propriété : des espaces autour d’Id_Reference et de Date, ligne par ligne, ne changent aucun site', async () => {
    await fc.assert(
      fc.property(anyOrder, fc.constantFrom(null, area), mixedRows, keyPads, (order, zone, list, pads) => {
        const lines = list.map((r) => written(order, r).join(','))
        const padded = lines.map((text, i) => padKeys(order, text, pads[i % pads.length]))
        expect(parseText(order, padded, zone)).toEqual(parseText(order, lines, zone))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : permuter les lignes ne change aucun site, espaces autour d’Id_Reference et de Date variant d’une ligne à l’autre', async () => {
    const padded = fc.tuple(dressedRows, keyPads).map(([list, pads]) => list.map((r, i) => padKeys(nameLast, r.line, pads[i % pads.length])))
    const shuffled = padded.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length, maxLength: list.length })))
    await fc.assert(
      fc.property(shuffled, someZone, ([list, other], zone) => {
        expect(byId(parseText(nameLast, other, zone))).toEqual(byId(parseText(nameLast, list, zone)))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : les campagnes distinctes le restent, avec ou sans espaces autour d’Id_Reference et de Date', async () => {
    // References and dates that differ by more than the spaces around them, blank and inner-space ones included.
    const key = fc.record({
      ref: fc.constantFrom('', '1', '01', '1 1', '11', 'a', 'A'),
      date: fc.constantFrom('', '2026-05-12', '2026-05-12T00:00:00', '2026-05-12 00:00', '2026-05-12  00:00'),
    })
    await fc.assert(
      fc.property(mixedRows, fc.array(key, { minLength: 1, maxLength: 8 }), keyPads, (list, keys, pads) => {
        const lines = list.map((r, i) => {
          const { ref, date } = keys[i % keys.length]
          const values = written(positionFirst, r)
          values[NAMES.indexOf('Id_Reference')] = ref
          values[NAMES.indexOf('Date')] = date
          return values.join(',')
        })
        const padded = lines.map((text, i) => padKeys(positionFirst, text, pads[i % pads.length]))
        const sites = parseText(positionFirst, padded)
        expect(sites).toEqual(parseText(positionFirst, lines))
        // Each site equals the one made by the rows of a single exact pair: no other pair completes it.
        for (const site of sites) {
          const alone = keys.some(({ ref, date }) => {
            const mine = lines.filter((text) => text.split(',')[NAMES.indexOf('Id_Reference')] === ref && text.split(',')[NAMES.indexOf('Date')] === date)
            return parseText(positionFirst, mine).some((other) => JSON.stringify(other) === JSON.stringify(site))
          })
          expect(alone).toBe(true)
        }
      }),
      { numRuns: 500 },
    )
  })

  it.each([
    ['le même mouvement', '1'],
    ['un autre mouvement', '9'],
  ])('une ligne répétée avec des espaces autour d’Id_Intersection et %s retient son heure', (_, count) => {
    const [first] = quarters('7')
    const [again] = withCell('Id_Intersection', ' 1 ', [{ ...first, counts: [cell(count), ...first.counts.slice(1)] }])
    const full = quarters('7').map(line)
    for (const list of [[...full, again], [again, ...full]]) {
      const [site, ...others] = parseText(positionFirst, list)
      expect(others).toEqual([])
      for (const series of carSeries(site)) expect(series).toEqual(HOURS.map(() => null))
    }
  })

  it.each<[string, string]>([
    ['Id_Reference', ' 1 '],
    ['Date', ' 2026-05-12 '],
  ])('une ligne répétée avec des espaces autour de %s retient son heure', (column, text) => {
    const [again] = withCell(column, text, quarters('7').slice(0, 1))
    const full = quarters('7').map(line)
    for (const list of [[...full, again], [again, ...full]]) {
      const [site, ...others] = parseText(positionFirst, list)
      expect(others).toEqual([])
      for (const series of carSeries(site)) expect(series).toEqual(HOURS.map(() => null))
    }
  })

  /** Any column order, half of the time with `column` after all the others, so after the movements. */
  const orderAnd = fc.tuple(anyOrder, fc.constantFrom(...KEYS), fc.boolean()).map(([order, column, last]) => ({ column, order: last ? placedLast(order, column) : order }))

  it('propriété : des lignes coupées avant Id_Reference, Id_Intersection, Longitude ou Latitude, insérées n’importe où, ne changent aucun site', async () => {
    // `at` places the line in the file, `length` cuts it anywhere before the column, even inside a cell.
    const cuts = fc.array(fc.record({ at: fc.nat(), length: fc.nat() }), { maxLength: 32 })
    await fc.assert(
      fc.property(orderAnd, fc.constantFrom(null, area), rows, rows, cuts, ({ order, column }, zone, list, noise, where) => {
        const lines = list.map((r) => written(order, r).join(','))
        const mixed = [...lines]
        noise.slice(0, where.length).forEach((r, i) => {
          const short = written(order, r).slice(0, order.indexOf(NAMES.indexOf(column))).join(',')
          // Nothing comes before a first column: the line would be blank.
          if (short === '') return
          // Half of the cuts keep every cell before the column.
          const length = where[i].length % 2 ? short.length : 1 + (where[i].length % short.length)
          mixed.splice(where[i].at % (mixed.length + 1), 0, short.slice(0, length))
        })
        expect(parseText(order, mixed, zone)).toEqual(parseText(order, lines, zone))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : au plus un site par Id_Intersection, quels que soient les identifiants et les coupures', async () => {
    const id = fc.constantFrom('', ' ', '1', '2', 'i1', 'undefined', ' 1', '1 ', '\t2 ', '\u00a0i1')
    const edit = fc.record({ ref: id, intersection: id, length: fc.option(fc.nat(NAMES.length), { nil: undefined, freq: 4 }) })
    await fc.assert(
      fc.property(anyOrder, fc.constantFrom(null, area), rows, fc.array(edit, { minLength: 1, maxLength: 8 }), (order, zone, list, edits) => {
        const lines = list.map((r, i) => {
          const { ref, intersection, length } = edits[i % edits.length]
          const values = written(order, r)
          values[order.indexOf(NAMES.indexOf('Id_Reference'))] = ref
          values[order.indexOf(NAMES.indexOf('Id_Intersection'))] = intersection
          return values.slice(0, length).join(',')
        })
        const ids = parseText(order, lines, zone).map((site) => site.id)
        expect(new Set(ids).size).toBe(ids.length)
        // An id without surrounding spaces, and unique: one site per intersection.
        expect(ids).toEqual(ids.map((text) => `montreal:${text.slice('montreal:'.length).trim()}`))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : une cellule de mouvement vide ou illisible donne le même résultat qu’un 0 écrit', async () => {
    // No quote or separator: they would move the following cells.
    const unreadable = fc.oneof(
      fc.constantFrom('', ' ', '\t', 'n/d', 'NaN'),
      fc.string().filter((text) => !/[",;\r\n]/.test(text) && Number.isNaN(Number(text))),
    )
    const holes = fc.array(fc.record({ row: fc.nat(), movement: fc.nat(11), text: unreadable }), { maxLength: 24 })
    await fc.assert(
      fc.property(anyOrder, rows, holes, (order, list, where) => {
        const holed = list.map((r) => written(order, r))
        const zeroed = list.map((r) => written(order, r))
        for (const { row, movement, text } of list.length ? where : []) {
          const at = order.indexOf(NAMES.indexOf(MOVEMENTS[movement]))
          holed[row % list.length][at] = text
          zeroed[row % list.length][at] = '0'
        }
        const text = (table: string[][]) => table.map((values) => values.join(','))
        expect(parseText(order, text(holed))).toEqual(parseText(order, text(zeroed)))
      }),
      { numRuns: 500 },
    )
  })

  // Only the name and a column the parser does not read follow the movements: the cut then takes nothing a count needs.
  it('propriété : couper une ligne après sa dernière colonne de mouvement ne change ni hourly, ni approaches, ni turns', async () => {
    const name = NAMES.indexOf('Nom_Intersection')
    const before = fc.shuffledSubarray(
      [...NAMES.keys()].filter((i) => i !== name),
      { minLength: NAMES.length - 1, maxLength: NAMES.length - 1 },
    )
    const counts = (sites: CountSite[]) => sites.map(({ id, hourly, approaches, turns }) => ({ id, hourly, approaches, turns }))
    await fc.assert(
      fc.property(before, rows, fc.array(fc.nat(), { minLength: 1, maxLength: 32 }), (order, list, lengths) => {
        const header = [...order.map((i) => NAMES[i]), 'Nom_Intersection', 'Autre'].join(',')
        const full = list.map((r) => [...written(order, r), written([name], r)[0], 'x'].join(','))
        const cut = full.map((text, i) => {
          const kept = written(order, list[i]).join(',').length
          return text.slice(0, kept + (lengths[i % lengths.length] % (text.length - kept + 1)))
        })
        const read = (lines: string[]) => counts(parseMontrealCounts([header, ...lines].join('\n'), null))
        expect(read(cut)).toEqual(read(full))
      }),
      { numRuns: 500 },
    )
  })

  const INHERITED = Object.getOwnPropertyNames(Object.prototype)
  const MODE_OF: Record<string, Mode> = { '0': 'car', '17': 'car', '15': 'truck', '16': 'truck', '11': 'bike', '12': 'transit' }
  const coded = (code: string) => quarters('7').map((r) => ({ ...r, code }))

  it('un Code_Banque au nom hérité d’Object.prototype se lit comme un code inconnu', () => {
    for (const code of INHERITED) {
      expect(parse(coded(code)), code).toEqual(parse(coded('99')))
      expect(parse([...quarters('7'), ...coded(code)]), code).toEqual(parse([...quarters('7'), ...coded('99')]))
    }
  })

  it('chaque code reconnu compte pour son mode', () => {
    for (const [code, mode] of Object.entries(MODE_OF)) {
      const [site] = parse(coded(code))
      for (const m of MODES) expect(site.hourly[m], `${code} ${m}`).toEqual(m === mode ? only(7, 4) : HOURS.map(() => null))
    }
  })

  const NONE = HOURS.map(() => null)
  /** Every published series of the car mode at 7 h: the total, the N approach and the NBLT turn. */
  const carSeries = (site: CountSite) => [site.hourly.car!, site.approaches!.N!, site.turns!.NBLT!]

  // Padded codes were already left out of the totals.
  it.each(['99', '', '   ', ' 0 ', ' 10 '])('une ligne de code « %s » ne complète aucun quart d’heure et ne crée aucun site', (code) => {
    for (const zone of [null, area]) {
      const three = quarters('7').slice(0, 3).map(line)
      const fourth = line({ ...quarters('7')[3], code })
      const [site] = parseText(positionFirst, [...three, fourth], zone)
      for (const s of carSeries(site)) expect(s).toEqual(NONE)
      expect(parseText(positionFirst, coded(code).map(line), zone)).toEqual([])
      const later = line({ ...quarters('7', 2, '2027-05-12')[0], code })
      const full = quarters('7').map(line)
      const [kept, ...others] = parseText(positionFirst, [...full, later], zone)
      expect(others).toEqual([])
      expect(kept.year).toBe(2026)
      expect(kept.hourly.car).toEqual(only(7, 4))
    }
  })

  /** One row per quarter of 7 h, each of the class given for it. */
  const mixed = (codes: string[]) => quarters('7').map((r, q) => ({ ...r, code: codes[q] }))
  const allModes = (site: CountSite) => Object.fromEntries(MODES.map((m) => [m, site.hourly[m]![7]]))

  it('une ligne de code 10 ne complète aucun mode', () => {
    const [site] = parse(mixed(['0', '0', '0', '10']))
    for (const s of carSeries(site)) expect(s).toEqual(NONE)
    expect(allModes(site)).toEqual({ car: null, truck: null, bike: null, transit: null })
  })

  it('quatre quarts d’heure de code 10 seul créent le site sans publier aucun mode', () => {
    const [site, ...others] = parse(coded('10'))
    expect(others).toEqual([])
    expect(site.hourly).toEqual(Object.fromEntries(MODES.map((m) => [m, NONE])))
    for (const s of carSeries(site)) expect(s).toEqual(NONE)
  })

  it('trois quarts d’heure d’autos et un de vélos ne publient ni autos ni vélos', () => {
    const [site] = parse(mixed(['0', '0', '0', '11']))
    expect(allModes(site)).toEqual({ car: null, truck: null, bike: null, transit: null })
    for (const s of carSeries(site)) expect(s).toEqual(NONE)
  })

  it.each<[string, string[], Partial<Record<Mode, number>>]>([
    ['quatre quarts de vélos seuls', ['11', '11', '11', '11'], { bike: 4 }],
    ['les codes 0 et 17 se complètent', ['0', '17', '0', '17'], { car: 4 }],
    ['les codes 15 et 16 se complètent', ['15', '16', '15', '16'], { truck: 4 }],
    // A published mode need not have each of its classes: requiring them would withhold nearly every car hour, 17 being rare.
    ['le code 15 sans le 16 publie les camions', ['15', '15', '15', '15'], { truck: 4 }],
  ])('un mode qui a ses quatre quarts est publié seul : %s', (_, codes, published) => {
    const [site] = parse(mixed(codes))
    expect(allModes(site)).toEqual({ car: null, truck: null, bike: null, transit: null, ...published })
  })

  /** `Code_Banque` as the last column, so that a cut line loses only it. */
  const codeLast = placedLast(positionFirst, 'Code_Banque')
  /** One car on each movement, at 7 h. */
  const everyMovement = (ref = 1, date = '2026-05-12') => quarters('7', ref, date).map((r) => ({ ...r, counts: MOVEMENTS.map(() => cell('1')) }))

  it('des lignes coupées avant Code_Banque ne comptent pour rien', () => {
    const full = everyMovement().map((r) => written(codeLast, r).join(','))
    const cut = (r: Row) => written(codeLast, r).slice(0, -1).join(',')
    for (const zone of [null, area]) {
      const [site] = parseText(codeLast, [...full.slice(0, 3), cut(everyMovement()[3])], zone)
      expect(site.hourly.car).toEqual(NONE)
      expect(parseText(codeLast, everyMovement().map(cut), zone)).toEqual([])
      const [kept, ...others] = parseText(codeLast, [...full, cut(everyMovement(2, '2027-05-12')[0])], zone)
      expect(others).toEqual([])
      expect(kept.year).toBe(2026)
      expect(kept.hourly.car).toEqual(only(7, 48))
    }
  })

  const unknownCode = fc.oneof(
    fc.constantFrom('99', '', ' ', ' 0 ', '0 ', ' 10 ', '00', ...INHERITED),
    // No quote or separator: they would move the following cells.
    fc.string().filter((s) => s !== '10' && !Object.hasOwn(MODE_OF, s) && !/[",;\r\n]/.test(s)),
  )
  /** A row of an unknown class on any quarter: its own campaign or a newer one, with its own date and counts. */
  const stranger = fc.record({
    at: fc.nat(),
    like: fc.nat(),
    ref: fc.integer({ min: 0, max: 8 }),
    campaign: fc.record({ intersection: fc.integer({ min: 1, max: 4 }), date: fc.constantFrom('', '2024-01-01', '2028-12-31') }),
    hour: validHour,
    minute: fc.constantFrom(...MINUTES).chain(writing),
    code: unknownCode,
    counts: fc.array(movement, { minLength: 12, maxLength: 12 }),
    name: fc.constantFrom('', 'autre'),
    lon: fc.constantFrom('-73.9', '-73.1'),
    // Half of them repeat the campaign and quarter of a row of the file.
    repeat: fc.boolean(),
  })

  it('propriété : des lignes de code inconnu, insérées n’importe où, sur tout quart et toute campagne, ne changent aucun site', async () => {
    await fc.assert(
      fc.property(anyOrder, fc.constantFrom(null, area), rows, fc.array(stranger, { minLength: 1, maxLength: 20 }), (order, zone, list, noise) => {
        const lines = list.map((r) => written(order, r).join(','))
        const mixed = [...lines]
        for (const { at, like, repeat, name, lon, ...drawn } of noise) {
          const twin = repeat && list.length ? list[like % list.length] : undefined
          const values = written(order, twin ? { ...twin, code: drawn.code } : drawn)
          values[order.indexOf(NAMES.indexOf('Nom_Intersection'))] = name
          values[order.indexOf(NAMES.indexOf('Longitude'))] = lon
          mixed.splice(at % (mixed.length + 1), 0, values.join(','))
        }
        expect(parseText(order, mixed, zone)).toEqual(parseText(order, lines, zone))
      }),
      { numRuns: 500, examples: INHERITED.map((code) => [positionFirst, null, quarters('7'), [{ at: 0, like: 0, repeat: true, name: '', lon: '-73.9', ...quarters('7')[0], code }]]) },
    )
  })

  it('propriété : des lignes coupées avant Code_Banque, insérées n’importe où, ne changent aucun site', async () => {
    // `at` places the line in the file, `length` cuts it anywhere before the column, even inside a cell.
    const cuts = fc.array(fc.record({ at: fc.nat(), length: fc.nat() }), { maxLength: 32 })
    const order = fc.tuple(anyOrder, fc.boolean()).map(([o, last]) => (last ? placedLast(o, 'Code_Banque') : o))
    await fc.assert(
      fc.property(order, fc.constantFrom(null, area), rows, rows, cuts, (order, zone, list, noise, where) => {
        const lines = list.map((r) => written(order, r).join(','))
        const mixed = [...lines]
        noise.slice(0, where.length).forEach((r, i) => {
          const short = written(order, r).slice(0, order.indexOf(NAMES.indexOf('Code_Banque'))).join(',')
          // Nothing comes before a first column: the line would be blank.
          if (short === '') return
          // Half of the cuts keep every cell before the column.
          const length = where[i].length % 2 ? short.length : 1 + (where[i].length % short.length)
          mixed.splice(where[i].at % (mixed.length + 1), 0, short.slice(0, length))
        })
        expect(parseText(order, mixed, zone)).toEqual(parseText(order, lines, zone))
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : un mode est publié seulement si ses quatre quarts ont une ligne entière de ce mode', async () => {
    // One campaign and one hour, so that most files come close to a full hour.
    const entry = fc.record({
      minute: fc.constantFrom(...MINUTES),
      code: fc.constantFrom('0', '11', '10', '99', ''),
      // Number of cells kept; all of them when undefined.
      length: fc.option(fc.nat(COLUMNS.length - 1), { nil: undefined, freq: 3 }),
    })
    // `required` in `counts.ts`, plus the class and the time, which the row cannot count without.
    const needed = ['Id_Reference', 'Id_Intersection', 'Date', 'Heure', 'Minute', 'Code_Banque', 'Longitude', 'Latitude', ...MOVEMENTS]
    await fc.assert(
      fc.property(anyOrder, fc.array(entry, { maxLength: 12 }), (order, entries) => {
        const lines = entries.map(({ minute, code, length }) => written(order, { ...quarters('7')[0], minute: String(minute), code }).slice(0, length))
        const covered = (mode: Mode) =>
          new Set(
            entries.flatMap(({ minute, code }, i) => {
              const reached = needed.every((name) => order.indexOf(NAMES.indexOf(name)) < lines[i].length)
              return reached && Object.hasOwn(MODE_OF, code) && MODE_OF[code] === mode ? [minute] : []
            }),
          )
        const text = lines.map((values) => values.join(',')).filter((l) => l.trim() !== '')
        for (const site of parseText(order, text)) {
          const tables = [...MODES.map((m) => [m, site.hourly[m]!] as const), ...carTables(site).map((s) => ['car', s] as const)]
          for (const [mode, s] of tables) {
            s.forEach((total, h) => {
              if (total !== null) expect([h, covered(mode).size]).toEqual([7, 4])
            })
          }
        }
      }),
      { numRuns: 1000 },
    )
  })
})

describe('propriété : remplacer les comptages d’une source', () => {
  const source = fc.constantFrom<CountSite['source']>('montreal', 'mtmd', 'csv', 'communaute')
  // A few ids, drawn apart from the source: a file edited by hand may hold an id under any source.
  const id = fc.nat(7).map((i) => `communaute:${i}`)
  const site = (of: fc.Arbitrary<CountSite['source']>): fc.Arbitrary<CountSite> =>
    fc.record({ id, source: of, name: fc.string(), daily: fc.nat(5000) }).map((x) => ({ ...x, lon: 0, lat: 0, target: 'segment', hourly: {}, year: null }))
  const sites = (of: fc.Arbitrary<CountSite['source']>) => fc.uniqueArray(site(of), { selector: (x) => x.id, maxLength: 8 })
  // What mergeSites passes: the incoming sites all belong to the source being loaded.
  const load = source.chain((loaded) => fc.record({ current: sites(source), loaded: fc.constant(loaded), incoming: sites(fc.constant(loaded)) }))
  const check = (assert: (current: CountSite[], loaded: CountSite['source'], incoming: CountSite[], merged: CountSite[]) => void) =>
    fc.assert(
      fc.property(load, ({ current, loaded, incoming }) => {
        assert(current, loaded, incoming, replaceSourceSites(current, loaded, incoming))
      }),
      { numRuns: 500 },
    )

  it('aucun id répété, même commun aux deux listes sous deux sources', async () => {
    await check((_current, _loaded, _incoming, merged) => expect(new Set(merged.map((x) => x.id)).size).toBe(merged.length))
  })

  it('la liste chargée se retrouve entière à la fin, inchangée et dans le même ordre', async () => {
    await check((_current, _loaded, incoming, merged) => {
      const tail = merged.slice(merged.length - incoming.length)
      expect(tail).toHaveLength(incoming.length)
      tail.forEach((x, i) => expect(x).toBe(incoming[i]))
    })
  })

  it('avant la liste chargée, exactement les sites des autres sources dont l’id n’est pas chargé, dans leur ordre', async () => {
    await check((current, loaded, incoming, merged) => {
      const kept = current.filter((x) => x.source !== loaded && !incoming.some((y) => y.id === x.id))
      const head = merged.slice(0, merged.length - incoming.length)
      expect(head).toHaveLength(kept.length)
      head.forEach((x, i) => expect(x).toBe(kept[i]))
    })
  })

  it('recharger la même liste ne change plus rien', async () => {
    await check((_current, loaded, incoming, merged) => expect(replaceSourceSites(merged, loaded, incoming)).toEqual(merged))
  })
})

describe('propriété : comptages d’un CSV', () => {
  // Few positions, some equal once rounded to 5 decimals, both signs of zero, the limits and values past them.
  const coord = (limit: number) =>
    fc.oneof(
      fc.constantFrom('0', '-0', '0.000001', '-0.000001', '45.5', '45.500001', '', String(limit), String(-limit)),
      fc.double({ min: -limit, max: limit, noNaN: true }).map(String),
      outside(limit),
    )
  const rest = fc.tuple(fc.nat(23), fc.nat(5000), fc.constantFrom('', 'A', 'montreal:1'), fc.constantFrom('', 'auto', 'velo', 'bus', 'camion'), fc.constantFrom('', 'noeud'))
  const row = fc.tuple(coord(90), coord(180), rest).map(([lat, lon, cells]) => [lat, lon, ...cells].join(','))
  const parse = (lines: string[]) => parseGenericCounts(['lat,lon,heure,vehicules,nom,mode,type', ...lines].join('\n'))

  it('ids uniques, préfixés csv:, source csv', async () => {
    await fc.assert(
      fc.property(fc.array(row, { maxLength: 20 }), (lines) => {
        const sites = parse(lines)
        expect(new Set(sites.map((x) => x.id)).size).toBe(sites.length)
        for (const x of sites) {
          expect(x.id.startsWith('csv:')).toBe(true)
          expect(x.source).toBe('csv')
        }
      }),
      { numRuns: 500 },
    )
  })

  it('tout site a une position dans les bornes, qui arrondie à 5 décimales donne son id', async () => {
    await fc.assert(
      fc.property(fc.array(row, { maxLength: 20 }), (lines) => {
        for (const x of parse(lines)) {
          expect(Math.abs(x.lon) <= 180 && Math.abs(x.lat) <= 90).toBe(true)
          expect(x.id).toBe(`csv:${x.lat.toFixed(5)},${x.lon.toFixed(5)}`)
        }
      }),
      { numRuns: 500 },
    )
  })

  it('des lignes hors bornes, insérées n’importe où, ne changent aucun site', async () => {
    // `90.000001` rounds to the id of a site at the limit: the bounds apply to the value as read.
    const past = (limit: number) => fc.oneof(fc.constantFrom(`${limit}.000001`, `-${limit}.000001`), outside(limit))
    const inside = (limit: number) => fc.constantFrom('45.5', String(limit), String(-limit))
    const bad = fc
      .tuple(fc.oneof(fc.tuple(past(90), inside(180)), fc.tuple(inside(90), past(180)), fc.tuple(past(90), past(180))), rest)
      .map(([position, cells]) => [...position, ...cells].join(','))
    const kept = fc.tuple(inside(90), inside(180), rest).map(([lat, lon, cells]) => [lat, lon, ...cells].join(','))
    await fc.assert(
      fc.property(fc.array(kept, { maxLength: 20 }), fc.array(fc.tuple(fc.nat(), bad), { minLength: 1, maxLength: 20 }), (lines, noise) => {
        const mixed = [...lines]
        for (const [at, line] of noise) mixed.splice(at % (mixed.length + 1), 0, line)
        expect(parse(mixed)).toEqual(parse(lines))
      }),
      { numRuns: 500 },
    )
  })

  it.each([
    ['-90', '-180'],
    ['90', '180'],
  ])('la position %s, %s est gardée', (lat, lon) => {
    const [site] = parse([`${lat},${lon},7,3,,,`])
    expect([site.lat, site.lon]).toEqual([Number(lat), Number(lon)])
    expect(site.hourly.car![7]).toBe(3)
  })
})

describe('mouvements tournants : le code suit la direction de l’approche (grille de Montréal)', () => {
  const MOVEMENTS = ['N', 'S', 'E', 'W'].flatMap((d) => ['LT', 'T', 'RT'].map((turn) => `${d}B${turn}`))
  const SUFFIX = ['T', 'LT', 'RT']
  const centre: LngLat = [-73.58, 45.53]
  const half = 0.004
  /** Geographic heading of each direction of Montréal's grid, degrees clockwise from true north. */
  const GRID_HEADING: Record<Compass, number> = { N: 303, E: 33, S: 123, W: 213 }

  /** One street per heading, each ending at the centre: a car on it travels towards that heading when it arrives. */
  function star(headings: number[]) {
    const elements = headings.map((heading, i) => {
      const rad = (heading * Math.PI) / 180
      const lat = centre[1] - 0.001 * Math.cos(rad)
      const lon = centre[0] - (0.001 * Math.sin(rad)) / Math.cos((centre[1] * Math.PI) / 180)
      return { type: 'way' as const, id: i + 1, nodes: [100 + i, 1], geometry: [{ lon, lat }, { lon: centre[0], lat: centre[1] }], tags: { highway: 'residential', name: `Rue ${i}` } }
    })
    return applyEdits(buildNetwork({ elements }, [centre[0] - half, centre[1] - half, centre[0] + half, centre[1] + half]), [])
  }

  const zeros = () => new Array<number>(24).fill(0)
  const site: CountSite = {
    id: 'montreal:1', source: 'montreal', name: 'C1', lon: centre[0], lat: centre[1], target: 'node', hourly: {}, daily: null, year: 2026,
    turns: Object.fromEntries(MOVEMENTS.map((m) => [m, zeros()])),
  }
  const turn = (inSlot: number, kind: 0 | 1 | 2, code: string, vph: number): TurnResult => ({
    node: 0, inSlot, outSlot: 0, kind, code, vph: new Float32Array(24).fill(vph), delayS: new Float32Array(24),
  })
  /** The slot of the street of `star` that arrives at the centre. */
  const arriving = (net: ReturnType<typeof star>, i: number) => {
    const sg = net.segments.find((x) => x.name === `Rue ${i}`)!
    const [lon, lat] = sg.coords[sg.coords.length - 1]
    return sg.id * 2 + (lon === centre[0] && lat === centre[1] ? 0 : 1)
  }

  it('une auto tout droit sur chacune des quatre approches est comptée dans NBT, EBT, SBT et WBT', () => {
    const grid: Compass[] = ['N', 'E', 'S', 'W']
    const net = star(grid.map((d) => GRID_HEADING[d]))
    const [match] = matchSites(net, [site])
    // The code of the assignment is geographic: a quarter turn behind the grid.
    const geographic = ['WBT', 'NBT', 'EBT', 'SBT']
    const cars = grid.map((_, i) => turn(arriving(net, i), 0, geographic[i], i + 1))
    const modeled = Object.fromEntries(fitTurns(site, match, cars).map((f) => [f.code, f.modeled[8]]))
    expect(modeled).toEqual(Object.fromEntries(MOVEMENTS.map((m) => [m, { NBT: 1, EBT: 2, SBT: 3, WBT: 4 }[m] ?? 0])))
  })

  const kind = fc.constantFrom(0 as const, 1 as const, 2 as const)
  const code = fc.constantFrom(...MOVEMENTS)
  const vph = fc.integer({ min: 1, max: 1000 })

  it('propriété : chaque mouvement va au code de la direction que matchSites donne à son approche, quel que soit t.code', async () => {
    const headings = fc.array(fc.integer({ min: 0, max: 359 }), { minLength: 3, maxLength: 6 }).filter((list) =>
      list.every((a, i) => list.every((b, j) => i === j || Math.abs(((a - b + 540) % 360) - 180) >= 10)),
    )
    await fc.assert(
      fc.property(headings, fc.array(fc.tuple(fc.nat(5), kind, code, vph), { maxLength: 12 }), (list, drawn) => {
        const net = star(list)
        const [match] = matchSites(net, [site])
        const cars = drawn.map(([i, k, c, v]) => turn(arriving(net, i % list.length), k, c, v))
        const expected = Object.fromEntries(MOVEMENTS.map((m) => [m, 0]))
        for (const t of cars) expected[`${match.directions![match.slots.indexOf(t.inSlot)]}B${SUFFIX[t.kind]}`] += t.vph[8]
        expect(Object.fromEntries(fitTurns(site, match, cars).map((f) => [f.code, f.modeled[8]]))).toEqual(expected)
      }),
    )
  })

  // Approaches may share a direction, and some modelled movements enter from a slot the site does not have.
  const matched = fc.uniqueArray(fc.tuple(fc.nat(7), fc.constantFrom(...COMPASS)), { selector: ([slot]) => slot, minLength: 1, maxLength: 6 }).map((list) => ({
    siteId: site.id, slots: list.map(([slot]) => slot), directions: list.map(([, d]) => d), distanceM: 0,
  }))
  const cars = fc.array(fc.tuple(fc.nat(11), kind, code, fc.array(vph, { minLength: 24, maxLength: 24 })), { maxLength: 20 }).map((list) =>
    list.map(([slot, k, c, v]) => ({ ...turn(slot, k, c, 0), vph: Float32Array.from(v) })),
  )

  it('propriété : la somme des 12 codes vaut la somme des mouvements qui entrent par les approches du site, à chaque heure', async () => {
    await fc.assert(
      fc.property(matched, cars, (match, list) => {
        const fits = fitTurns(site, match, list)
        for (let h = 0; h < 24; h++) {
          const entering = list.filter((t) => match.slots.includes(t.inSlot))
          expect(fits.reduce((sum, f) => sum + f.modeled[h], 0)).toBe(entering.reduce((sum, t) => sum + t.vph[h], 0))
        }
      }),
    )
  })

  it('propriété : les trois codes d’une direction valent la somme des approches rangées dans cette direction', async () => {
    await fc.assert(
      fc.property(matched, cars, (match, list) => {
        const fits = fitTurns(site, match, list)
        for (const d of COMPASS) {
          const slots = match.slots.filter((_, k) => match.directions[k] === d)
          for (let h = 0; h < 24; h++) {
            const codes = fits.filter((f) => f.code.startsWith(d))
            expect(codes).toHaveLength(3)
            expect(codes.reduce((sum, f) => sum + f.modeled[h], 0)).toBe(list.filter((t) => slots.includes(t.inSlot)).reduce((sum, t) => sum + t.vph[h], 0))
          }
        }
      }),
    )
  })

  it('propriété : un site apparié à un nœud a une direction par approche, celle de la grille à moins de 45°', async () => {
    // 44° at most: the exact diagonals belong to neither side.
    const approach = fc.record({ direction: fc.constantFrom(...COMPASS), off: fc.double({ min: -44, max: 44, noNaN: true }) })
    await fc.assert(
      fc.property(fc.array(approach, { minLength: 3, maxLength: 6 }), (list) => {
        const net = star(list.map((a) => (GRID_HEADING[a.direction] + a.off + 360) % 360))
        const [match] = matchSites(net, [site])
        expect(match.slots).toHaveLength(list.length)
        expect(match.directions).toHaveLength(match.slots.length)
        list.forEach((a, i) => expect(match.directions![match.slots.indexOf(arriving(net, i))]).toBe(a.direction))
      }),
    )
  })
})

describe('CSV : fichier vide ou blanc', () => {
  const montreal = 'Colonne « Id_Reference » absente : ce fichier ne suit pas le format des comptages de Montréal.'
  const generic = 'Colonnes attendues : lat, lon, heure, vehicules. En option : nom, type (noeud ou segment), mode (auto, velo, bus ou camion), date (AAAA ou AAAA-MM-JJ).'
  /** Exactly an `Error`: a `TypeError` is a crash of the reader, not a message about the file. */
  const expectFormatErrors = (text: string) => {
    const readers: [() => unknown, string][] = [
      [() => parseMontrealCounts(text, null), montreal],
      [() => parseMontrealCounts(text, bbox), montreal],
      [() => parseGenericCounts(text), generic],
    ]
    for (const [read, message] of readers) {
      let thrown: unknown
      try {
        read()
      } catch (error) {
        thrown = error
      }
      expect((thrown as Error | undefined)?.constructor).toBe(Error)
      expect((thrown as Error).message).toBe(message)
    }
  }
  const blank = fc.string({ unit: fc.constantFrom(' ', '\t', '\n', '\r', '\r\n', '\u00a0', '\u2028', '\uFEFF') })

  it.each(['', '   ', '\n\n', ' \t\r\n  \n', '\r', '\uFEFF', '\uFEFF\r\n'])('donne le message sur le format attendu : %j', expectFormatErrors)

  it('propriété : des blancs et des sauts de ligne donnent le message sur le format, jamais un TypeError', async () => {
    await fc.assert(fc.property(blank, expectFormatErrors))
  })

  // Any code point, with the characters the reader treats apart drawn more often.
  const char = fc.oneof(fc.constantFrom('a', '1', ';', ',', '"', ' ', '\t', '\uFEFF'), fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }))

  it('propriété : csvRows ne lève rien, quel que soit le texte', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: fc.oneof(char, fc.constantFrom('\n', '\r', '\r\n')) }), (text) => {
        const { header, separator } = csvRows(text)
        expect(header.length).toBeGreaterThan(0)
        expect([',', ';']).toContain(separator)
      }),
    )
  })

  it('propriété : des lignes blanches ajoutées n’importe où ne changent pas ce que rend csvRows', async () => {
    // The byte order mark is part of the first line, so that blank lines also land before it.
    const line = fc.string({ unit: char.filter((c) => c !== '\n' && c !== '\r') })
    const added = fc.record({ at: fc.nat(), text: fc.string({ unit: fc.constantFrom(' ', '\t', '\u00a0', '\uFEFF') }) })
    await fc.assert(
      fc.property(fc.boolean(), fc.array(line), fc.array(added, { minLength: 1 }), fc.constantFrom('\n', '\r\n'), (bom, lines, blanks, eol) => {
        const original = lines.map((l, i) => (bom && i === 0 ? `\uFEFF${l}` : l))
        const padded = [...original]
        for (const { at, text } of blanks) padded.splice(at % (padded.length + 1), 0, text)
        expect(csvRows(padded.join(eol))).toEqual(csvRows(original.join(eol)))
      }),
      { numRuns: 1000 },
    )
  })
})

describe('calage : facteur de repli des heures sans facteur, sans DJMA', () => {
  type Hour = { obs: number; model: number; through: number } | null
  const zeros = () => new Float32Array(24)
  const siteOf = (id: string, hours: Hour[]): CountSite => ({ id, source: 'montreal', name: id, lon: LON, lat: LAT, target: 'segment', hourly: { car: hours.map((h) => h?.obs ?? null) }, daily: null, year: null })
  const factorsOf = (list: Hour[][], withThrough = true) => {
    const fits = list.map((hours, i): SiteFit => ({
      siteId: String(i),
      matched: true,
      distanceM: 0,
      model: { car: hours.map((h) => h?.model ?? 0), bike: [...zeros()], transit: [...zeros()], truck: [...zeros()] },
      geh: null,
      gehTruck: null,
      modelThrough: hours.map((h) => (withThrough ? (h?.through ?? 0) : 0)),
      approaches: [],
    }))
    return calibrationFactors(list.map((hours, i) => siteOf(String(i), hours)), fits)
  }
  const firstHours = (count: number, obs: number, model: number): Hour[] => Array.from({ length: 24 }, (_, h) => (h < count ? { obs, model, through: 0 } : null))

  // Each hour is counted at every site, with both sides positive, or at none; ratios often reach a bound.
  const side = fc.oneof(fc.constantFrom(1, 100), fc.integer({ min: 1, max: 100_000 }))
  const cell = fc.record({ obs: side, model: side, share: fc.constantFrom(0, 0.3, 1) }).map((c) => ({ obs: c.obs, model: c.model, through: c.model * c.share }))
  const sitesOfHours = fc
    .tuple(fc.integer({ min: 1, max: 3 }), fc.array(fc.boolean(), { minLength: 24, maxLength: 24 }))
    .chain(([n, counted]) => fc.tuple(...Array.from({ length: n }, () => fc.tuple(...counted.map((c) => (c ? cell : fc.constant(null)))))))
  // 6 hours at the lower bound, whose floating-point mean falls under it; 3, whose mean exceeds every one of them.
  const examples: [Hour[][]][] = [[[firstHours(6, 1, 100)]], [[firstHours(3, 1, 100)]]]

  it('6 heures à 1 compté contre 100 modélisées : tous les facteurs valent au moins la borne', () => {
    const { through, local } = factorsOf([firstHours(6, 1, 100)])
    expect([...through, ...local]).toEqual(new Array(48).fill(CALIBRATION_FACTOR_MIN))
  })

  it('propriété : through et local ont 24 valeurs finies dans les bornes', async () => {
    await fc.assert(
      fc.property(sitesOfHours, (list) => {
        const { through, local } = factorsOf(list)
        for (const factors of [through, local]) {
          expect(factors).toHaveLength(24)
          for (const f of factors) expect(f >= CALIBRATION_FACTOR_MIN && f <= CALIBRATION_FACTOR_MAX).toBe(true)
        }
      }),
      { examples },
    )
  })

  it('propriété : les heures sans comptage ont un même facteur, entre le plus petit et le plus grand des heures connues', async () => {
    await fc.assert(
      fc.property(sitesOfHours, (list) => {
        const { through, local } = factorsOf(list)
        // Without through traffic, nothing tells the two apart: each counted hour shows its own factor.
        const shared = factorsOf(list, false).through
        const known = shared.filter((_, h) => list[0][h] !== null)
        const uncounted = list[0].flatMap((hour, h) => (hour === null ? [h] : []))
        for (const h of uncounted) {
          expect(through[h]).toBe(through[uncounted[0]])
          expect(local[h]).toBe(through[h])
          expect(through[h]).toBeGreaterThanOrEqual(known.length ? Math.min(...known) : 1)
          expect(through[h]).toBeLessThanOrEqual(known.length ? Math.max(...known) : 1)
        }
      }),
      { examples },
    )
  })

  it('propriété : simulate avec calibrate et sans facteurs fournis rend des facteurs dans les bornes', async () => {
    const [lon, lat] = polylineMidpoint(network.segments[0].coords)
    const hourly = fc.array(fc.option(fc.oneof(fc.constantFrom(0, 1), fc.integer({ min: 0, max: 100_000 }))), { minLength: 24, maxLength: 24 })
    await fc.assert(
      fc.property(hourly, (car) => {
        const sites: CountSite[] = [{ id: 's', source: 'csv', name: 's', lon, lat, target: 'segment', hourly: { car }, daily: null, year: null }]
        const { result } = simulate({ scenarioKey: 'base', network, edits: [], params: DEFAULT_DEMAND, sites, factors: null, calibrate: true })
        expect(result.fits.map((f) => f.matched)).toEqual([true])
        for (const f of [...result.calibrationFactors.through, ...result.calibrationFactors.local]) expect(f >= CALIBRATION_FACTOR_MIN && f <= CALIBRATION_FACTOR_MAX).toBe(true)
      }),
      // One car counted from 7 h to 12 h: those six factors sit at the lower bound.
      { numRuns: 20, examples: [[Array.from({ length: 24 }, (_, h) => (h >= 7 && h < 13 ? 1 : null))]] },
    )
  })
})

describe('CSV de comptages : virgule décimale', () => {
  it('entre points-virgules, une virgule décimale se lit comme un point', () => {
    const withDots = 'lat;lon;heure;vehicules;nom\n45.5231;-73.5812;7;412.5;Rachel, coin Saint-Hubert'
    const [site] = parseGenericCounts(withDots.replace('45.5231;-73.5812;7;412.5', '45,5231;-73,5812;7;412,5'))
    expect(site).toMatchObject({ lat: 45.5231, lon: -73.5812, name: 'Rachel, coin Saint-Hubert' })
    expect(site.hourly.car?.[7]).toBe(412.5)
    expect([site]).toEqual(parseGenericCounts(withDots))
  })

  it('entre virgules, « 1,234 » reste illisible : ce peut être un millier', () => {
    expect(parseGenericCounts('lat,lon,heure,vehicules\n45.5,-73.6,7,"1,234"')).toEqual([])
  })
})

describe('MTMD : réponse qui n’est pas celle attendue', () => {
  it.each([null, undefined, {}, [], 'x', { features: null }, { features: {} }])('refusée avec un message en français : %j', (body) => {
    for (const read of [parseMtmdSections, parseMtmdEdgeSections]) expect(() => read(body as never)).toThrow('La réponse du service du Ministère n’a pas le format attendu.')
  })

  it.each([null, {}, { properties: null }, { properties: { val_djma_annee_1: 5 } }, { properties: { val_djma_annee_1: 5 }, geometry: { type: 'LineString' } }])('une section inutilisable est laissée de côté : %j', (feature) => {
    const usable = { id: 1, properties: { val_djma_annee_1: 100 }, geometry: { type: 'LineString', coordinates: [[-73.6, 45.5], [-73.59, 45.5]] } }
    for (const read of [parseMtmdSections, parseMtmdEdgeSections]) expect(read({ features: [feature, usable] } as never).map((s) => s.id)).toEqual(['mtmd:id:1'])
  })
})
