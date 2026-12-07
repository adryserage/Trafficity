import { describe, expect, it } from 'vitest'
import { keepRingSites, matchEdgeSection, matchSites, parseMtmdEdgeSections } from './counts'
import { DEFAULT_DEMAND } from './demand'
import { applyEdits } from './graph'
import { buildGroupNetwork, buildNetwork, type OverpassResponse } from './osm'
import { ROAD_CLASSES } from './roadClasses'
import { edgeVolumes, referenceZones } from './simulate'
import type { CountSite } from './types'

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
