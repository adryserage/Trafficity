import { describe, expect, it } from 'vitest'
import { applyEdits, buildGraph, signalGroupLeaders, signalInternalSegments, SIGNAL_GROUP_M, type Graph, type ScenarioNetwork } from './graph'
import { buildNetwork, type OverpassResponse } from './osm'
import type { Edit, Network } from './types'

const LAT = 45.69
const LON = -73.78
const D = 0.001
const pt = (dx: number, dy: number) => ({ lon: LON + dx * D, lat: LAT + dy * D })
const bbox: [number, number, number, number] = [LON - 3 * D, LAT - 3 * D, LON + 3 * D, LAT + 3 * D]

/**
 * Two dual carriageways crossing: a boulevard drawn as a southbound and a northbound one-way street `gap` apart,
 * and a cross street drawn as a westbound and an eastbound one-way street. Each of the four crossings is a node.
 */
function dualCrossing(gap: number): Network {
  const h = gap / 2
  const oneway = (highway: string, name: string) => ({ highway, name, oneway: 'yes' })
  return buildNetwork(
    {
      elements: [
        { type: 'way', id: 1, nodes: [20, 21, 22, 23], geometry: [pt(-h, 4), pt(-h, h), pt(-h, -h), pt(-h, -4)], tags: oneway('primary', 'Boulevard') },
        { type: 'way', id: 2, nodes: [30, 31, 32, 33], geometry: [pt(h, -4), pt(h, -h), pt(h, h), pt(h, 4)], tags: oneway('primary', 'Boulevard') },
        { type: 'way', id: 3, nodes: [40, 32, 21, 41], geometry: [pt(4, h), pt(h, h), pt(-h, h), pt(-4, h)], tags: oneway('tertiary', 'Rang') },
        { type: 'way', id: 4, nodes: [50, 22, 31, 51], geometry: [pt(-4, -h), pt(-h, -h), pt(h, -h), pt(4, -h)], tags: oneway('tertiary', 'Rang') },
      ],
    } as OverpassResponse,
    bbox,
  )
}

/** The four crossing nodes, each with a signal, as OSM maps such a junction. */
function signalled(net: Network, gap: number) {
  const h = gap / 2
  const at = (dx: number, dy: number) => net.nodes.findIndex((n) => Math.abs(n.lon - pt(dx, dy).lon) < 1e-9 && Math.abs(n.lat - pt(dx, dy).lat) < 1e-9)
  const corners = [at(-h, h), at(h, h), at(-h, -h), at(h, -h)]
  expect(corners).not.toContain(-1)
  const edits: Edit[] = corners.map((node) => ({ kind: 'signal', node, cycleS: 90, mainGreenShare: 0.6 }))
  return { corners, scenario: applyEdits(net, edits) }
}

/** Links arriving at one of the corners, split by whether they come from another corner. */
function arriving(g: Graph, corners: number[]) {
  const links = [...Array(g.nLinks).keys()].filter((l) => corners.includes(g.to[l]))
  return { inside: links.filter((l) => corners.includes(g.from[l])), entering: links.filter((l) => !corners.includes(g.from[l])) }
}

describe('carrefour de deux chaussées séparées', () => {
  it('un seul feu par traversée : les tronçons entre deux feux du carrefour n’en ont pas au bout', () => {
    // 0.2 × D is 22 m north-south and 16 m east-west: the size of the junction of Louis-Joseph-Papineau and Rang Saint-François.
    const { corners, scenario } = signalled(dualCrossing(0.2), 0.2)
    const g = buildGraph(scenario, 'car')
    const { inside, entering } = arriving(g, corners)
    expect(inside).toHaveLength(4)
    expect(entering).toHaveLength(4)
    for (const l of entering) expect(g.cycle[l]).toBe(90)
    for (const l of inside) {
      expect(g.cycle[l]).toBe(0)
      expect(g.green[l]).toBe(1)
    }
    expect(signalInternalSegments(scenario).size).toBe(4)
  })

  it('les quatre feux du carrefour suivent le même nœud, pour une seule minuterie', () => {
    const { corners, scenario } = signalled(dualCrossing(0.2), 0.2)
    const leaders = signalGroupLeaders(scenario)
    expect(new Set(corners.map((n) => leaders.get(n)))).toEqual(new Set([Math.min(...corners)]))
  })

  it('deux carrefours plus éloignés que SIGNAL_GROUP_M gardent chacun leur feu', () => {
    // 2 × D is 222 m north-south and 156 m east-west.
    const { corners, scenario } = signalled(dualCrossing(2), 2)
    const g = buildGraph(scenario, 'car')
    const { inside } = arriving(g, corners)
    expect(Math.min(...inside.map((l) => g.lengthM[l]))).toBeGreaterThan(SIGNAL_GROUP_M)
    for (const l of inside) expect(g.cycle[l]).toBe(90)
    expect(signalInternalSegments(scenario).size).toBe(0)
    expect(signalGroupLeaders(scenario).size).toBe(0)
  })

  it('une longue chaîne de feux rapprochés, nœuds en ordre décroissant, ne dépasse pas la pile', () => {
    const n = 200_000
    const segments = Array.from({ length: n - 1 }, (_, i) => ({ id: i, from: n - 1 - i, to: n - 2 - i, lengthM: 10, status: 'open', roadClass: 'primary' }))
    const net = { segments, signals: Array.from({ length: n }, (_, node) => ({ node })) } as unknown as ScenarioNetwork
    const leaders = signalGroupLeaders(net)
    expect(leaders.size).toBe(n)
    expect(new Set(leaders.values())).toEqual(new Set([0]))
  })
})
