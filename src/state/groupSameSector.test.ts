import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyEdits, CREATED_REF } from '../engine/graph'
import { buildNetwork, type OverpassResponse } from '../engine/osm'
import type { Edit, LngLat, Network } from '../engine/types'
import { remapEdits } from './group'
import type { Sector } from './store'
import { tileBbox, type Tile } from './tiles'

const TILE: Tile = { x: -5738, y: 5086 }
const BOX = tileBbox(TILE)
const at = (u: number, v: number): LngLat => [BOX[0] + u * (BOX[2] - BOX[0]), BOX[1] + v * (BOX[3] - BOX[1])]

const way = (id: number, nodes: number[], points: LngLat[], name: string): OverpassResponse['elements'][number] => ({
  type: 'way',
  id,
  nodes,
  geometry: points.map(([lon, lat]) => ({ lon, lat })),
  tags: { highway: 'tertiary', name },
})
const STREET = way(1, [1, 2, 3, 4], [at(0.2, 0.5), at(0.4, 0.5), at(0.6, 0.5), at(0.8, 0.5)], 'Rue longue')
const CROSSINGS = [
  way(2, [5, 2, 6], [at(0.4, 0.3), at(0.4, 0.5), at(0.4, 0.7)], 'Traverse ouest'),
  way(3, [7, 3, 8], [at(0.6, 0.3), at(0.6, 0.5), at(0.6, 0.7)], 'Traverse est'),
]

// The sector was saved with the street cut in three; the group holds it in one segment.
const SAVED = buildNetwork({ elements: [STREET, ...CROSSINGS] }, BOX)
const GROUP = buildNetwork({ elements: [STREET] }, BOX)
const PIECES = SAVED.segments.flatMap((s, i) => (s.wayId === 1 ? [i] : []))
const [A, B] = PIECES

const sector = (edits: Edit[], network: Network = SAVED): Sector => ({ id: 's', name: 'Milieu', tile: TILE, network, edits, sites: [] })
const speed = (segId: number, speedKmh: number): Edit => ({ kind: 'speed', segId, speedKmh })
const cut = (onSeg: number, u: number, ref = CREATED_REF): Edit => ({ kind: 'node', ref, lon: at(u, 0.5)[0], lat: at(u, 0.5)[1], onSeg })

/** Edits that set an attribute, each as the attribute it sets and the edit for one of two values. */
const SETTINGS: [string, (segId: number, second: boolean) => Edit][] = [
  ['speed', (segId, second) => speed(segId, second ? 40 : 20)],
  ['lanes', (segId, second) => ({ kind: 'lanes', segId, lanes: second ? 2 : 1 })],
  ['status', (segId, second) => ({ kind: second ? 'close' : 'delete', segId })],
  ['direction', (segId, second) => ({ kind: 'direction', segId, direction: second ? 'forward' : 'both' })],
  ['bike', (segId, second) => ({ kind: 'bike', segId, bike: second ? 'lane' : 'none' })],
  ['name', (segId, second) => ({ kind: 'rename', segId, name: second ? 'Un' : 'Deux' })],
  ['turnLanes', (segId, second) => ({ kind: 'turnLanes', segId, forward: true, left: second ? 1 : 0, through: 1, right: 0 })],
]
const setting = fc.record({ attribute: fc.nat(SETTINGS.length - 1), piece: fc.nat(2), second: fc.boolean() })

describe('report de plusieurs morceaux d’un même secteur sur un tronçon du groupe', () => {
  it('le réseau de départ a trois morceaux, le groupe un seul', () => {
    expect(PIECES).toHaveLength(3)
    expect(GROUP.segments).toHaveLength(1)
  })

  it('propriété : la valeur finale d’un morceau est celle du tronçon, ou un avis le dit', async () => {
    await fc.assert(
      fc.property(fc.array(setting, { maxLength: 12 }), (steps) => {
        const edits = steps.map((s) => SETTINGS[s.attribute][1](PIECES[s.piece], s.second))
        const moved = remapEdits([sector(edits)], GROUP)
        // Each edit is carried or listed.
        expect(moved.edits.length + moved.unmapped.length).toBe(edits.length)
        SETTINGS.forEach((_, attribute) => {
          const mine = steps.flatMap((s, i) => (s.attribute === attribute ? [{ ...s, edit: { ...edits[i], segId: 0 } }] : []))
          const carried = moved.edits.filter((e) => mine.some((m) => m.edit.kind === e.kind))
          const final = new Map(mine.map((m) => [m.piece, m.edit]))
          const lost = [...final.values()].some((e) => JSON.stringify(e) !== JSON.stringify(carried.at(-1)))
          if (lost) expect(moved.unmapped.length).toBeGreaterThan(0)
          // One piece, or one value: nothing to disagree on.
          if (new Set(mine.map((m) => m.piece)).size <= 1 || new Set(mine.map((m) => m.second)).size <= 1) expect(carried).toEqual(mine.map((m) => m.edit))
        })
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : les modifications successives d’un seul morceau, coupé ou non, passent sans avis', async () => {
    await fc.assert(
      fc.property(fc.nat(2), fc.array(fc.integer({ min: 1, max: 9 }), { maxLength: 4 }), fc.array(fc.record({ far: fc.boolean(), value: fc.integer({ min: 1, max: 9 }) }), { maxLength: 6 }), (piece, before, after) => {
        const segId = PIECES[piece]
        const middle = 0.3 + 0.2 * piece
        const edits = [...before.map((v) => speed(segId, 10 * v)), cut(segId, middle), ...after.map((s) => speed(s.far ? CREATED_REF + 1 : segId, 10 * s.value))]
        const moved = remapEdits([sector(edits)], GROUP)
        expect(moved.unmapped).toEqual([])
        expect(moved.edits).toHaveLength(edits.length)
      }),
    )
  })

  it('nomme le secteur et garde la première valeur', () => {
    const moved = remapEdits([sector([speed(A, 20), speed(B, 40)])], GROUP)
    expect(moved.edits).toEqual([speed(0, 20)])
    expect(moved.unmapped).toEqual(['Secteur Milieu : « Rue longue : 40 km/h » non reportée dans le groupe : ce secteur donne une autre valeur à une autre partie de ce tronçon.'])
  })

  it('signale encore le désaccord quand les deux morceaux ont d’abord eu la même valeur', () => {
    expect(remapEdits([sector([speed(A, 20), speed(B, 20), speed(B, 40)])], GROUP).unmapped).toHaveLength(1)
  })

  it('la moitié éloignée d’un morceau coupé garde la valeur à défendre contre un autre morceau', () => {
    const moved = remapEdits([sector([speed(A, 20), cut(A, 0.3), speed(B, 40)])], GROUP)
    expect(moved.unmapped).toHaveLength(1)
  })

  it('une coupe dans un autre morceau ne crée pas de désaccord là où le premier n’est pas', () => {
    const edits = [speed(A, 20), cut(B, 0.5), speed(CREATED_REF + 1, 40)]
    const moved = remapEdits([sector(edits)], GROUP)
    expect(moved.unmapped).toEqual([])
    const { segments } = applyEdits(GROUP, moved.edits)
    const last = moved.edits.at(-1) as Extract<Edit, { kind: 'speed' }>
    expect(segments.find((s) => s.ref === last.segId)?.speedKmh).toBe(40)
  })
})
