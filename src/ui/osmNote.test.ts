import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { polylineMidpoint } from '../engine/geo'
import { applyEdits, nextRef } from '../engine/graph'
import { buildNetwork, type OverpassResponse } from '../engine/osm'
import type { Edit, LngLat } from '../engine/types'
import capabilityFile from '../../src-tauri/capabilities/default.json?raw'
import { NOTE_MAX, noteTarget, noteText, noteUrl } from './osmNote'

const AT: LngLat = [-73.6, 45.5]
const STEP = 0.001
const point = (x: number, y = 0): LngLat => [AT[0] + x * STEP, AT[1] + y * STEP]
const way = (id: number, nodes: number[], coords: LngLat[], name?: string) => ({
  type: 'way' as const,
  id,
  nodes,
  geometry: coords.map(([lon, lat]) => ({ lon, lat })),
  tags: { highway: 'residential', ...(name ? { name } : {}) },
})

/** A crossroads at node 2: « rue A » is one way cut in two by it, « rue B » ends on it. */
const response: OverpassResponse = {
  elements: [
    way(10, [1, 2, 3], [point(0), point(1), point(2)], 'rue A'),
    way(20, [2, 4], [point(1), point(1, 1)], 'rue B'),
  ],
}
const network = buildNetwork(response, [AT[0] - STEP, AT[1] - STEP, AT[0] + 3 * STEP, AT[1] + 3 * STEP])
const street = network.segments.find((sg) => sg.wayId === 10)!
const crossing = network.nodes.findIndex((_, i) => network.segments.filter((sg) => sg.from === i || sg.to === i).length === 3)
const link = (id: number) => `https://www.openstreetmap.org/way/${id}`

const target = (edits: Edit[], kind: 'segment' | 'node', id: number) => noteTarget(network, applyEdits(network, edits), { kind, id })

describe('noteUrl', () => {
  it('place le repère de la note et centre la carte, à 6 décimales', () => {
    expect(noteUrl([-73.6, 45.50000049])).toBe('https://www.openstreetmap.org/note/new?lat=45.500000&lon=-73.600000#map=19/45.500000/-73.600000')
  })
})

describe('noteTarget : le réseau importé, pas le scénario', () => {
  const imported = { at: polylineMidpoint(street.coords), names: ['rue A'], links: [link(10)] }

  it('donne le milieu, le nom et le lien d’une rue importée', () => {
    expect(target([], 'segment', street.id)).toEqual(imported)
  })

  it('ne change pas quand la rue est renommée, redessinée, déplacée, fermée ou supprimée', () => {
    const edits: Edit[] = [
      { kind: 'rename', segId: street.id, name: 'rue privée' },
      { kind: 'reshape', segId: street.id, via: [point(0.5, 0.7)] },
      { kind: 'moveNode', node: street.from, lon: point(0, -1)[0], lat: point(0, -1)[1] },
      { kind: 'close', segId: street.id },
      { kind: 'delete', segId: street.id },
    ]
    for (const edit of edits) expect(target([edit], 'segment', street.id)).toEqual(imported)
  })

  it('rend le tronçon importé pour les deux moitiés d’une rue coupée', () => {
    const edits: Edit[] = [{ kind: 'node', ref: nextRef([]), onSeg: street.id, lon: imported.at[0], lat: imported.at[1] }]
    const second = applyEdits(network, edits).segments.length - 1
    expect(second).toBeGreaterThanOrEqual(network.segments.length)
    expect(target(edits, 'segment', second)).toEqual(imported)
    expect(target(edits, 'segment', street.id)).toEqual(imported)
  })

  it('donne la position importée d’une intersection, avec un lien par rue', () => {
    const { lon, lat } = network.nodes[crossing]
    const expected = { at: [lon, lat], names: ['rue A', 'rue B'], links: [link(10), link(20)] }
    expect(target([], 'node', crossing)).toEqual(expected)
    const moved: Edit[] = [
      { kind: 'moveNode', node: crossing, lon: lon + STEP, lat },
      { kind: 'rename', segId: street.id, name: 'rue privée' },
    ]
    expect(target(moved, 'node', crossing)).toEqual(expected)
    expect(target([{ kind: 'deleteNode', node: crossing }], 'node', crossing)).toEqual(expected)
  })

  it('rend null sans élément OpenStreetMap', () => {
    const ref = nextRef([])
    const cut: Edit = { kind: 'node', ref, onSeg: street.id, lon: imported.at[0], lat: imported.at[1] }
    const add: Edit = { kind: 'add', segId: ref + 2, from: street.from, to: crossing === street.to ? network.nodes.length - 1 : street.to, via: [], roadClass: 'residential', lanes: 1, speedKmh: 30 }
    const scenario = applyEdits(network, [cut, add])
    const added = scenario.segments.find((sg) => sg.added)!
    expect(noteTarget(network, scenario, { kind: 'segment', id: added.id })).toBeNull()
    expect(noteTarget(network, scenario, { kind: 'node', id: scenario.nodeRefs.indexOf(ref) })).toBeNull()
    expect(noteTarget(network, scenario, { kind: 'segment', id: 999 })).toBeNull()
    expect(noteTarget(network, scenario, { kind: 'node', id: 999 })).toBeNull()
    expect(noteTarget(network, scenario, { kind: 'building', id: 0 })).toBeNull()
    expect(noteTarget(network, scenario, null)).toBeNull()

    const unlinked = { ...network, segments: network.segments.map((sg) => ({ ...sg, wayId: -1 })) }
    expect(noteTarget(unlinked, applyEdits(unlinked, []), { kind: 'segment', id: street.id })).toBeNull()
    expect(noteTarget(unlinked, applyEdits(unlinked, []), { kind: 'node', id: crossing })).toBeNull()
    const alone = { ...network, segments: [] }
    expect(noteTarget(alone, applyEdits(alone, []), { kind: 'node', id: crossing })).toBeNull()
  })

  it('met un seul lien pour plusieurs rues d’un même way', () => {
    const same = { ...network, segments: network.segments.map((sg) => ({ ...sg, wayId: 10, name: 'rue A' })) }
    expect(noteTarget(same, applyEdits(same, []), { kind: 'node', id: crossing })).toMatchObject({ names: ['rue A'], links: [link(10)] })
  })

  it('a des coordonnées finies sur un tracé de deux points ou de longueur nulle', () => {
    for (const coords of [[point(0), point(1)], [point(0), point(0)]] as LngLat[][]) {
      const flat = { ...network, segments: network.segments.map((sg) => ({ ...sg, coords })) }
      const at = noteTarget(flat, applyEdits(flat, []), { kind: 'segment', id: street.id })!.at
      expect(at.every(Number.isFinite)).toBe(true)
      expect(noteUrl(at)).not.toContain('NaN')
    }
  })
})

describe('noteText', () => {
  const at = AT

  it('donne la description sans espaces autour, les noms et les liens', () => {
    expect(noteText('  Sens unique inversé.\n ', { at, names: ['rue A', 'rue B'], links: [link(10), link(20)] })).toBe(
      `Sens unique inversé.\n\nRues : rue A, rue B\n${link(10)}\n${link(20)}`,
    )
    expect(noteText('x', { at, names: [], links: [link(10)] })).toBe(`x\n\n${link(10)}`)
  })

  it('coupe la description sans laisser une moitié de caractère', () => {
    const text = noteText('🚧'.repeat(NOTE_MAX), { at, names: ['r'], links: [link(1)] })
    // No half of a surrogate pair is left at the cut.
    expect(text).not.toMatch(/[\uD800-\uDFFF]/u)
    expect(text.length).toBeGreaterThanOrEqual(NOTE_MAX - 1)
    expect(text.length).toBeLessThanOrEqual(NOTE_MAX)
  })

  it('propriété : au plus 2 000 caractères, tous les liens, la description tant qu’elle tient', async () => {
    const size = fc.oneof(fc.nat({ max: 30 }), fc.nat({ max: 3000 }))
    const words = size.chain((n) => fc.string({ unit: 'grapheme', minLength: n, maxLength: n }))
    const names = fc.array(fc.string({ maxLength: 400 }), { maxLength: 12 })
    const links = fc.uniqueArray(fc.integer({ min: 1, max: 1e12 }), { minLength: 1, maxLength: 30 }).map((ids) => ids.map(link))
    await fc.assert(
      fc.property(words, names, links, (description, names, links) => {
        const text = noteText(description, { at, names, links })
        expect(text.length).toBeLessThanOrEqual(NOTE_MAX)
        for (const l of links) expect(text.split('\n')).toContain(l)
        const whole = [description.trim(), [...(names.length ? [`${names.length > 1 ? 'Rues' : 'Rue'} : ${names.join(', ')}`] : []), ...links].join('\n')].filter(Boolean).join('\n\n')
        if (whole.length <= NOTE_MAX) expect(text).toBe(whole)
      }),
      { numRuns: 500 },
    )
  })
})

describe('application de bureau', () => {
  it('la portée opener couvre noteUrl', () => {
    const capability = JSON.parse(capabilityFile) as { permissions: (string | { identifier: string; allow: { url: string }[] })[] }
    const scope = capability.permissions.flatMap((p) => (typeof p !== 'string' && p.identifier === 'opener:allow-open-url' ? p.allow.map((a) => a.url) : []))
    expect(scope).toContain(`${noteUrl(AT).split('?')[0]}?*`)
  })
})
