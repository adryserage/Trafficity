import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyEdits, CREATED_REF } from '../engine/graph'
import { buildNetwork } from '../engine/osm'
import type { Edit, LngLat } from '../engine/types'
import { remapEdits } from './group'
import type { Sector } from './store'
import { tileBbox, type Tile } from './tiles'

const TILE: Tile = { x: -5738, y: 5086 }
const BOX = tileBbox(TILE)
const at = (u: number, v: number): LngLat => [BOX[0] + u * (BOX[2] - BOX[0]), BOX[1] + v * (BOX[3] - BOX[1])]

// One street of one segment, the same in every sector and in the group.
const LINE = [at(0.2, 0.5), at(0.8, 0.5)]
const NET = buildNetwork({ elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: LINE.map(([lon, lat]) => ({ lon, lat })), tags: { highway: 'tertiary', name: 'Rue longue' } }] }, BOX)

const NAMES = ['A', 'B', 'C', 'D']
const sectors = (edits: Edit[][]): Sector[] => edits.map((e, i) => ({ id: NAMES[i], name: NAMES[i], tile: TILE, network: NET, edits: e, sites: [] }))
const remap = (edits: Edit[][]) => remapEdits(sectors(edits), NET)

const speed = (segId: number, speedKmh: number): Edit => ({ kind: 'speed', segId, speedKmh })
const cut = (u: number): Edit => ({ kind: 'node', ref: CREATED_REF, lon: at(u, 0.5)[0], lat: at(u, 0.5)[1], onSeg: 0 })

/** One entry per attribute an edit can set, with the edit for one of two values. */
const SETTINGS: ((segId: number, second: boolean) => Edit)[] = [
  (segId, second) => speed(segId, second ? 40 : 20),
  (segId, second) => ({ kind: 'lanes', segId, lanes: second ? 2 : 1 }),
  (segId, second) => ({ kind: second ? 'close' : 'delete', segId }),
  (segId, second) => ({ kind: 'direction', segId, direction: second ? 'forward' : 'both' }),
  (segId, second) => ({ kind: 'bike', segId, bike: second ? 'lane' : 'none' }),
  (segId, second) => ({ kind: 'rename', segId, name: second ? 'Un' : 'Deux' }),
  (segId, second) => ({ kind: 'turnLanes', segId, forward: true, left: second ? 1 : 0, through: 1, right: 0 }),
  (segId, second) => ({ kind: 'turnLanes', segId, forward: false, left: second ? 1 : 0, through: 1, right: 0 }),
  (segId, second) => ({ kind: 'reshape', segId, via: [at(0.5, second ? 0.6 : 0.4)] }),
]
const setting = fc.record({ attribute: fc.nat(SETTINGS.length - 1), second: fc.boolean() })

describe('report d’une valeur répétée par un autre secteur', () => {
  it('le réseau a un seul tronçon', () => {
    expect(NET.segments).toHaveLength(1)
  })

  it('propriété : le premier secteur garde la valeur, une répétition passe sans avis et un désaccord le nomme', async () => {
    await fc.assert(
      fc.property(fc.array(fc.array(setting, { maxLength: 6 }), { minLength: 2, maxLength: NAMES.length }), (steps) => {
        const edits = steps.map((own) => own.map((s) => SETTINGS[s.attribute](0, s.second)))
        const held = new Map<number, { sector: number; second: boolean }>()
        const carried: Edit[] = []
        const refused: { sector: number; holder: number }[] = []
        steps.forEach((own, k) => {
          own.forEach((s, i) => {
            const first = held.get(s.attribute)
            if (first && first.sector !== k && first.second !== s.second) return void refused.push({ sector: k, holder: first.sector })
            if (!first || first.sector === k) held.set(s.attribute, { sector: k, second: s.second })
            carried.push(edits[k][i])
          })
        })
        const moved = remap(edits)
        expect(moved.edits).toEqual(carried)
        expect(moved.unmapped).toHaveLength(refused.length)
        refused.forEach((r, i) => {
          expect(moved.unmapped[i]).toMatch(new RegExp(`^Secteur ${NAMES[r.sector]} : .*le secteur ${NAMES[r.holder]} donne une autre valeur à ce tronçon\\.$`))
        })
      }),
      { numRuns: 500 },
    )
  })

  it('propriété : après une répétition, le second secteur ne coupe pas le tronçon et ne change pas la moitié éloignée', async () => {
    await fc.assert(
      fc.property(setting, fc.boolean(), ({ attribute, second }, far) => {
        const set = (segId: number, other = false) => SETTINGS[attribute](segId, second !== other)
        const moved = remap([[set(0)], [set(0), cut(0.5), set(far ? CREATED_REF + 1 : 0, true)]])
        expect(moved.edits).toEqual([set(0), set(0)])
        expect(moved.unmapped).toHaveLength(2)
        expect(moved.unmapped[0]).toContain('ce tronçon porte une modification du secteur A')
      }),
    )
  })

  it('propriété : chaque modification est reportée ou listée, coupes comprises', async () => {
    const step = fc.record({ cut: fc.boolean(), far: fc.boolean(), setting })
    await fc.assert(
      fc.property(fc.array(fc.record({ steps: fc.array(step, { maxLength: 6 }), u: fc.constantFrom(0.35, 0.5, 0.65) }), { minLength: 1, maxLength: NAMES.length }), (plans) => {
        const edits = plans.map(({ steps, u }) => {
          let done = false
          return steps.flatMap((s): Edit[] => {
            if (s.cut && !done) {
              done = true
              return [cut(u)]
            }
            return [SETTINGS[s.setting.attribute](done && s.far ? CREATED_REF + 1 : 0, s.setting.second)]
          })
        })
        const moved = remap(edits)
        expect(moved.edits.length + moved.unmapped.length).toBe(edits.flat().length)
      }),
      { numRuns: 500 },
    )
  })

  it('B répète puis change la valeur de A : la première reste', () => {
    const moved = remap([[speed(0, 20)], [speed(0, 20), speed(0, 40)]])
    expect(moved.edits).toEqual([speed(0, 20), speed(0, 20)])
    expect(moved.unmapped).toEqual(['Secteur B : « Rue longue : 40 km/h » non reportée dans le groupe : le secteur A donne une autre valeur à ce tronçon.'])
  })

  it('B répète, coupe puis change la moitié éloignée : la coupe et la valeur sont listées', () => {
    const moved = remap([[speed(0, 20)], [speed(0, 20), cut(0.5), speed(CREATED_REF + 1, 40)]])
    expect(moved.unmapped).toHaveLength(2)
    expect(applyEdits(NET, moved.edits).segments.map((s) => s.speedKmh)).toEqual([20])
  })

  it('B répète puis coupe : la coupe est refusée', () => {
    const moved = remap([[speed(0, 20)], [speed(0, 20), cut(0.5)]])
    expect(moved.edits).toEqual([speed(0, 20), speed(0, 20)])
    expect(moved.unmapped).toHaveLength(1)
  })

  it('avec trois secteurs, l’avis nomme le premier', () => {
    const moved = remap([[speed(0, 20)], [speed(0, 20)], [speed(0, 40)]])
    expect(moved.unmapped).toEqual(['Secteur C : « Rue longue : 40 km/h » non reportée dans le groupe : le secteur A donne une autre valeur à ce tronçon.'])
  })
})
