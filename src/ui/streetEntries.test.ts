import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { bbox, gridResponse } from '../engine/engine.fixtures'
import { applyEdits } from '../engine/graph'
import { buildNetwork } from '../engine/osm'
import type { Edit } from '../engine/types'
import { filterList, LIST_ROWS, pageOf, searchKey, streetList, type ListEntry } from './streetEntries'

const network = buildNetwork(gridResponse(), bbox)
const list = (edits: Edit[] = []) => streetList(applyEdits(network, edits))
const entry = (name: string, id = 0): ListEntry => ({ id, ref: id, name, detail: '' })

describe('filtre de la liste des rues', () => {
  it.each([
    ['sacre coeur', 'Rue du Sacré-Cœur'],
    ['MONTREAL', 'Avenue de Montréal'],
    ["l'eglise", 'Rue de l’Église'],
    ['saint-denis', 'Rue Saint-Denis'],
  ])('« %s » trouve « %s »', (query, name) => {
    expect(filterList([entry(name), entry('Boulevard Pie-IX')], query)).toEqual([entry(name)])
  })

  const letters = fc.string({ unit: fc.constantFrom(...'aàâçdeéèêëiîïnoôuùûü -’'), maxLength: 12 })

  it('propriété : tout morceau d’un nom le retrouve, sans accent et en capitales', async () => {
    await fc.assert(
      fc.property(letters, letters, letters, (before, part, after) => {
        const name = before + part + after
        const plain = part.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase()
        expect(filterList([entry(name)], plain)).toHaveLength(1)
        expect(filterList([entry(name)], part)).toHaveLength(1)
      }),
    )
  })

  it('propriété : ne garde que des noms qui contiennent le filtre, dans l’ordre, et tout quand il est vide', async () => {
    await fc.assert(
      fc.property(fc.array(letters), letters, (names, query) => {
        const all = names.map(entry)
        const kept = filterList(all, query)
        expect(kept).toEqual(all.filter((e) => kept.includes(e)))
        for (const e of all) expect(kept.includes(e)).toBe(searchKey(e.name).includes(searchKey(query)))
        expect(filterList(all, '')).toEqual(all)
      }),
    )
  })
})

describe('pages de la liste', () => {
  it('propriété : homonymes compris, chaque entrée est sur une page et une seule, dans l’ordre, 50 au plus par page', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 260 }), (total) => {
        const all = Array.from({ length: total }, (_, id) => entry('Rue sans nom', id))
        const { last } = pageOf(all, 0)
        const pages = Array.from({ length: last + 1 }, (_, i) => pageOf(all, i).rows)
        expect(pages.flat()).toEqual(all)
        expect(pages.every((rows) => rows.length <= LIST_ROWS)).toBe(true)
        // A page past the end, after an edit shortened the list, is the last one.
        expect(pageOf(all, last + 3)).toEqual(pageOf(all, last))
      }),
      { examples: [[50], [51], [0]] },
    )
  })
})

describe('liste des rues et des intersections', () => {
  it('décrit un tronçon par son type et les rues croisées, et une intersection par son contrôle', () => {
    const { streets, crossings } = list()
    expect(streets).toContainEqual(expect.objectContaining({ name: 'Rangée 2', detail: 'Rue résidentielle, entre Colonne 1 et Colonne 2' }))
    expect(crossings.filter((c) => c.detail.startsWith('Feu de circulation')).map((c) => c.name)).toEqual(['Rangée 3 / Colonne 3'])
  })

  it('dit qu’une rue est fermée et garde ses intersections', () => {
    const before = list()
    const after = list([{ kind: 'close', segId: before.streets[0].ref }])
    expect(after.streets.filter((s) => s.detail.endsWith(', fermée')).map((s) => s.ref)).toEqual([before.streets[0].ref])
    expect(after.crossings).toEqual(before.crossings)
  })

  it('nomme une rue sans nom et une intersection de rues sans nom', () => {
    const { streets, crossings } = streetList(applyEdits({ ...network, segments: network.segments.map((sg) => ({ ...sg, name: '' })) }, []))
    expect(new Set(streets.map((s) => s.name))).toEqual(new Set(['Rue sans nom']))
    expect(new Set(crossings.map((c) => c.name))).toEqual(new Set(['Intersection']))
    expect(filterList(streets, 'sans nom')).toEqual(streets)
  })

  it('propriété : après des suppressions, chaque entrée désigne toujours son élément, et rien de supprimé ne reste', async () => {
    const segment = fc.integer({ min: 0, max: network.segments.length - 1 })
    const node = fc.integer({ min: 0, max: network.nodes.length - 1 })
    const edit = fc.oneof(
      segment.map((segId): Edit => ({ kind: 'delete', segId })),
      segment.map((segId): Edit => ({ kind: 'close', segId })),
      node.map((n): Edit => ({ kind: 'deleteNode', node: n })),
    )
    await fc.assert(
      fc.property(fc.array(edit, { maxLength: 8 }), (edits) => {
        const net = applyEdits(network, edits)
        const { streets, crossings } = streetList(net)
        expect(streets.map((s) => s.id).sort((a, b) => a - b)).toEqual(net.segments.filter((sg) => sg.status !== 'deleted').map((sg) => sg.id))
        for (const s of streets) {
          expect(net.segments[s.id].ref).toBe(s.ref)
          expect(s.name).toBe(net.segments[s.id].name)
        }
        for (const c of crossings) {
          expect(net.nodeRefs[c.id]).toBe(c.ref)
          const touching = net.segments.filter((sg) => sg.status !== 'deleted' && (sg.from === c.id || sg.to === c.id))
          expect(touching.length).toBeGreaterThan(0)
          expect(new Set(c.name.split(' / '))).toEqual(new Set(touching.map((sg) => sg.name)))
        }
      }),
    )
  })
})
