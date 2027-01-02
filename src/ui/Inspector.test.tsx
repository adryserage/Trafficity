import * as fc from 'fast-check'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_DEMAND } from '../engine/demand'
import { applyEdits, nextRef } from '../engine/graph'
import { buildNetwork, type OverpassResponse } from '../engine/osm'
import { ROAD_CLASSES } from '../engine/roadClasses'
import type { Edit, LngLat, Network, ParkingSide, RoadClass, StopControl } from '../engine/types'
import { controlHandles, stopOnApproach } from './controlHandles'
import { fmt, PARKING_SIDE } from './format'
import { noteText, noteUrl } from './osmNote'
import { withParking } from './parkingEdit'
import stylesheet from '../index.css?raw'
import { approachSign, firstSignedApproach, stopControlKind, stopsEdit, type ApproachSign } from './stopControl'

/** Every `input`, `select`, `textarea` and link rendered, in source order: a server render fires no event, so the tests call the handlers. */
const fields = vi.hoisted(() => [] as { type: string; name?: string; href?: string; target?: string; onChange?: (e: unknown) => void; onClick?: (e: unknown) => unknown }[])
vi.mock('react/jsx-dev-runtime', async (original) => {
  const runtime = await original<{ jsxDEV: (...args: unknown[]) => unknown }>()
  return {
    ...runtime,
    jsxDEV: (type: unknown, props: { type?: string; name?: string }, ...rest: unknown[]) => {
      if (type === 'input' || type === 'select' || type === 'textarea' || type === 'a') fields.push({ ...props, type: type === 'input' ? props.type! : (type as string) })
      return runtime.jsxDEV(type, props, ...rest)
    },
  }
})

vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
// Importing the panel loads the store, which starts the simulation worker: a stub is enough, nothing is simulated here.
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { Inspector, ReportForm } = await import('./Inspector')
const { useStore } = await import('../state/store')

const VALUES = Object.keys(PARKING_SIDE) as ParkingSide[]
const LON0 = -73.6
const LAT0 = 45.5
const STEP = 0.0005
const bbox: [number, number, number, number] = [LON0 - STEP, LAT0 - STEP, LON0 + 5 * STEP, LAT0 + 5 * STEP]

/** Point of a 5 × 5 grid, so that generated ways share nodes and get split at them. */
const at = (n: number): LngLat => [LON0 + (n % 5) * STEP, LAT0 + Math.floor(n / 5) * STEP]

const wayArb = fc.record({
  nodes: fc.uniqueArray(fc.integer({ min: 0, max: 24 }), { minLength: 2, maxLength: 5 }),
  highway: fc.constantFrom('residential', 'primary', 'tertiary'),
  parking: fc.option(fc.constantFrom('parallel', 'diagonal', 'no_parking'), { nil: undefined }),
})

const networkArb: fc.Arbitrary<Network> = fc.array(wayArb, { minLength: 1, maxLength: 5 }).map((ways) => {
  const response: OverpassResponse = {
    elements: ways.map((w, i) => ({
      type: 'way',
      id: 100 + i,
      nodes: w.nodes.map((n) => n + 1),
      geometry: w.nodes.map((n) => ({ lon: at(n)[0], lat: at(n)[1] })),
      tags: { highway: w.highway, ...(w.parking ? { 'parking:lane:both': w.parking } : {}) },
    })),
  }
  return buildNetwork(response, bbox)
})

type Step = { cut: true; pick: number; t: number } | { cut: false; from: number; to: number }
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ cut: fc.constant(true as const), pick: fc.nat(), t: fc.double({ min: 0, max: 1, noNaN: true }) }) },
  { weight: 1, arbitrary: fc.record({ cut: fc.constant(false as const), from: fc.nat(), to: fc.nat() }) },
)

/** Cuts of any piece, halves and added roads included, mixed with new roads. */
function editsFor(network: Network, steps: Step[]): Edit[] {
  const edits: Edit[] = []
  for (const step of steps) {
    const net = applyEdits(network, edits)
    const ref = nextRef(edits)
    if (step.cut) {
      const piece = net.segments[step.pick % net.segments.length]
      const k = Math.floor(step.t * (piece.coords.length - 1.001))
      const [a, b] = [piece.coords[Math.max(0, k)], piece.coords[Math.max(0, k) + 1]]
      edits.push({ kind: 'node', ref, onSeg: piece.ref, lon: (a[0] + b[0]) / 2, lat: (a[1] + b[1]) / 2 })
    } else {
      edits.push({ kind: 'add', segId: ref, from: net.nodeRefs[step.from % net.nodes.length], to: net.nodeRefs[step.to % net.nodes.length], via: [], roadClass: 'residential', lanes: 1, speedKmh: 30 })
    }
  }
  return edits
}

const scenario = fc
  .record({ network: networkArb, steps: fc.array(stepArb, { minLength: 1, maxLength: 8 }) })
  .filter(({ network }) => network.segments.length > 0)
  .map(({ network, steps }) => ({ network, edits: editsFor(network, steps) }))

const change = { pick: fc.nat(), side: fc.constantFrom('left' as const, 'right' as const), value: fc.constantFrom(...VALUES) }

/** A piece whose card shows the parking fields: the condition of `Inspector.tsx`. */
function offered(network: Network, edits: Edit[], pick: number) {
  const list = applyEdits(network, edits).segments.filter((sg) => sg.parking && !sg.added)
  return list[pick % list.length]
}

describe('propriété stationnement', () => {
  it('un changement se relit sur le morceau choisi, après toute suite de coupes', async () => {
    await fc.assert(
      fc.property(scenario, change.pick, change.side, change.value, ({ network, edits }, pick, side, value) => {
        const piece = offered(network, edits, pick)
        const after = applyEdits(withParking(network, piece, side, value), edits).segments[piece.id]
        expect(after.ref).toBe(piece.ref)
        expect(after.parking).toEqual({ ...piece.parking, [side]: value, source: 'edited' })
      }),
      { numRuns: 300 },
    )
  })

  it('ne change que le côté choisi et la source, sur le seul tronçon importé du morceau', async () => {
    await fc.assert(
      fc.property(scenario, change.pick, change.side, change.value, ({ network, edits }, pick, side, value) => {
        const piece = offered(network, edits, pick)
        const next = withParking(network, piece, side, value)
        const origin = piece.importedId!
        expect(next).toEqual({ ...network, segments: next.segments })
        expect(next.segments).toHaveLength(network.segments.length)
        next.segments.forEach((sg, i) => {
          if (i !== origin) expect(sg).toBe(network.segments[i])
          else expect(sg).toEqual({ ...network.segments[i], parking: { ...network.segments[i].parking, [side]: value, source: 'edited' } })
        })
      }),
      { numRuns: 300 },
    )
  })

  it('chaque morceau vient d’un seul tronçon importé, de même way, et en a le stationnement', async () => {
    await fc.assert(
      fc.property(scenario, change.pick, change.side, change.value, ({ network, edits }, pick, side, value) => {
        network.segments.forEach((sg, i) => expect(sg.id).toBe(i))
        const piece = offered(network, edits, pick)
        for (const current of [network, withParking(network, piece, side, value)]) {
          for (const sg of applyEdits(current, edits).segments) {
            if (sg.added) {
              expect(sg.importedId).toBeUndefined()
              continue
            }
            const source = current.segments[sg.importedId!]
            expect(sg.wayId).toBe(source.wayId)
            expect(sg.parking).toEqual(source.parking)
          }
        }
      }),
      { numRuns: 300 },
    )
  })
})

describe('fiche d’une rue coupée', () => {
  it('affiche le stationnement changé sur la seconde moitié', () => {
    const network = buildNetwork(
      { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [0, 4].map((n) => ({ lon: at(n)[0], lat: at(n)[1] })), tags: { highway: 'residential', 'parking:lane:both': 'parallel' } }] },
      bbox,
    )
    const edits: Edit[] = [{ kind: 'node', ref: nextRef([]), onSeg: 0, lon: at(2)[0], lat: at(2)[1] }]
    const second = applyEdits(network, edits).segments[1]
    // A server render reads the store's initial state (zustand's getServerSnapshot).
    const state = useStore.getInitialState()
    Object.assign(state, { activeId: 's', selection: { kind: 'segment', id: second.id } })
    state.sectors = [{ id: 's', name: 'Secteur', tile: { x: 0, y: 0 }, network: withParking(network, second, 'right', 'diagonal'), edits, sites: [] }]

    const fieldset = renderToStaticMarkup(<Inspector />).match(/Stationnement sur rue<\/legend>(.*?)<\/fieldset>/s)![1]
    expect([...fieldset.matchAll(/<option value="([^"]*)" selected/g)].map((m) => m[1])).toEqual(['parallel', 'diagonal'])
  })
})

describe('fiche d’un immeuble : surface comptée par la demande', () => {
  const ring = [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]].map(([x, y]) => ({ lon: LON0 + x * STEP, lat: LAT0 + y * STEP }))

  it('propriété : la fiche dit la surface comptée au-delà du maximum, et là seulement', async () => {
    const network = buildNetwork({ elements: [{ type: 'way', id: 7, nodes: [1, 2, 3, 4, 1], geometry: ring, tags: { building: 'yes' } }] }, bbox)
    const { floorM2 } = network.buildings[0]
    const max = fc.oneof(fc.constantFrom(0, floorM2, 1e9), fc.double({ min: 0, max: 2 * floorM2, noNaN: true }))
    await fc.assert(
      fc.property(max, (maxBuildingFloorM2) => {
        const state = useStore.getInitialState()
        Object.assign(state, { activeId: 's', selection: { kind: 'building', id: 7 }, params: { ...DEFAULT_DEMAND, maxBuildingFloorM2 } })
        state.sectors = [{ id: 's', name: 'Secteur', tile: { x: 0, y: 0 }, network, edits: [], sites: [] }]
        const card = renderToStaticMarkup(<Inspector />)
        expect(card).toContain(`Surface de plancher estimée : ${fmt(floorM2)} m²`)
        expect(card.includes(`La demande n’en compte que ${fmt(maxBuildingFloorM2)} m²`)).toBe(floorM2 > maxBuildingFloorM2)
      }),
      { numRuns: 100 },
    )
  })
})

describe('fiche d’une intersection : grille de rues de Montréal', () => {
  it('propriété : la rotation des codes est dite dans l’agglomération, et là seulement', async () => {
    await fc.assert(
      fc.property(fc.boolean(), (outside) => {
        const [lon, lat] = [LON0 + (outside ? 1 : 0), LAT0]
        const response: OverpassResponse = { elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [{ lon, lat }, { lon: lon + STEP, lat }], tags: { highway: 'residential' } }] }
        const network = buildNetwork(response, [lon - STEP, lat - STEP, lon + 2 * STEP, lat + STEP])
        const turn = { node: 0, inSlot: 0, outSlot: 1, kind: 0 as const, code: 'EBT', vph: new Float32Array(24).fill(10), delayS: new Float32Array(24) }
        const state = useStore.getInitialState()
        Object.assign(state, { activeId: 's', selection: { kind: 'node', id: 0 }, runs: { s: { base: { turns: [turn], intersections: [] }, scenario: null } } })
        state.sectors = [{ id: 's', name: 'Secteur', tile: { x: 0, y: 0 }, network, edits: [], sites: [] }]
        const card = renderToStaticMarkup(<Inspector />)
        expect(card).toContain('(EBT)')
        expect(card.includes('tournée de 57°')).toBe(!outside)
      }),
      { numRuns: 4 },
    )
  })
})

describe('fiche d’une intersection : approches', () => {
  const NODES = 4
  const template = buildNetwork({ elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [0, 1].map((n) => ({ lon: at(n)[0], lat: at(n)[1] })), tags: { highway: 'residential' } }] }, bbox)

  // Few nodes and many segments: streets share nodes, loop on one, and often meet 3 or more.
  const node = fc.nat({ max: NODES - 1 })
  const segment = fc.record({
    from: node,
    to: node,
    roadClass: fc.constantFrom<RoadClass>('residential', 'primary', 'motorway', 'cycleway'),
    lanesForward: fc.nat({ max: 2 }),
    lanesBackward: fc.nat({ max: 2 }),
  })
  /** Closes, deletes and cuts: after a cut, a segment's reference for edits differs from its id. */
  const step = fc.record({ kind: fc.constantFrom('close' as const, 'delete' as const, 'node' as const), pick: fc.nat() })
  const intersections = fc.array(segment, { minLength: 1, maxLength: 9 }).chain((segments) => {
    const segIds = fc.uniqueArray(fc.nat({ max: segments.length - 1 }), { maxLength: 4 })
    const stop = fc.record({ node, segIds, yield: fc.boolean(), yieldSegIds: segIds })
    return fc.record({ stops: fc.array(stop, { maxLength: 6 }), signalled: fc.array(node, { maxLength: 1 }), steps: fc.array(step, { maxLength: 4 }) }).map(({ stops, signalled, steps }) => {
      const nodes = Array.from({ length: NODES }, (_, i) => ({ lon: at(i * 6)[0], lat: at(i * 6)[1], gateway: false }))
      const network: Network = {
        ...template,
        nodes,
        segments: segments.map((sg, id) => ({
          ...template.segments[0],
          ...sg,
          id,
          coords: [[nodes[sg.from].lon, nodes[sg.from].lat], at(id + 1), [nodes[sg.to].lon, nodes[sg.to].lat]] as LngLat[],
        })),
        stops: stops as StopControl[],
        signals: signalled.map((n) => ({ node: n, cycleS: 90, mainGreenShare: 0.5 })),
      }
      const edits: Edit[] = []
      for (const { kind, pick } of steps) {
        const pieces = applyEdits(network, edits).segments
        const piece = pieces[pick % pieces.length]
        if (kind === 'node') edits.push({ kind, ref: nextRef(edits), onSeg: piece.ref, lon: piece.coords[1][0], lat: piece.coords[1][1] })
        else edits.push({ kind, segId: piece.ref })
      }
      // The two halves of a cut share a name: one name per piece tells them apart in the card.
      for (const piece of applyEdits(network, edits).segments) edits.push({ kind: 'rename', segId: piece.ref, name: `rue${piece.id}` })
      return { network, edits }
    })
  })

  const named = (html: string) => [...html.matchAll(/rue(\d+) \(/g)].map((m) => Number(m[1]))

  /** The card of one node, with the edits its fields send. */
  function card(network: Network, edits: Edit[], id: number) {
    const sent: Edit[] = []
    const state = useStore.getInitialState()
    Object.assign(state, { activeId: 's', selection: { kind: 'node', id }, runs: {}, addEdit: (e: Edit) => sent.push(e) })
    state.sectors = [{ id: 's', name: 'Secteur', tile: { x: 0, y: 0 }, network, edits, sites: [] }]
    fields.length = 0
    const html = renderToStaticMarkup(<Inspector />)
    const send = (field: (typeof fields)[number], value?: string) => {
      sent.length = 0
      field.onChange!({ target: { value, checked: true } })
      return [...sent]
    }
    return { html, fields: [...fields], send }
  }

  it('un feu nomme son axe principal et retire la gauche protégée du vert utile', () => {
    const street = (id: number, nodes: number[], name: string, highway: string) => ({ type: 'way', id, nodes: nodes.map((n) => n + 1), geometry: nodes.map((n) => ({ lon: at(n)[0], lat: at(n)[1] })), tags: { highway, name } })
    const network = buildNetwork({ elements: [street(1, [10, 12, 14], 'Longue', 'primary'), street(2, [2, 12, 22], 'Courte', 'residential')] } as OverpassResponse, bbox)
    const id = network.nodes.findIndex((n) => n.lon === at(12)[0] && n.lat === at(12)[1])
    const { html } = card(network, [{ kind: 'signal', node: id, cycleS: 100, mainGreenShare: 0.5, leftPhaseShare: 0.2 }], id)
    // 100 s, less 8 s of yellow and all-red and 20 s of protected left: 72 s for the two axes.
    expect(html).toContain('36 s pour l’axe principal (Longue), 36 s pour l’axe secondaire, après 8 s de jaune et de rouge intégral et 20 s de gauche protégée.')
  })

  it('propriété : les rues, les approches, les sorties et les édits suivent le filtre de référence, dans l’ordre du réseau', async () => {
    const seen = new Set<string>()
    await fc.assert(
      fc.property(intersections, ({ network, edits }) => {
        const net = applyEdits(network, edits)
        const handles = controlHandles(net, 'addStop')
        net.nodes.forEach((_, id) => {
          // The filter the card had of its own: the reference.
          const segs = net.segments.filter((sg) => sg.status === 'open' && ROAD_CLASSES[sg.roadClass].cars && (sg.from === id || sg.to === id))
          const arriving = segs.filter((sg) => (sg.to === id ? sg.lanesForward : sg.lanesBackward) > 0)
          const leaving = segs.filter((sg) => (sg.from === id ? sg.lanesForward : sg.lanesBackward) > 0)
          const ids = arriving.map((sg) => sg.id)
          const signal = net.signals.some((sp) => sp.node === id)
          const st = net.stops.find((s) => s.node === id)
          const control = signal ? 'signal' : stopControlKind(st, ids)
          seen.add(control)
          if (segs.some((sg) => sg.from === sg.to)) seen.add('loop')
          const { html, fields, send } = card(network, edits, id)

          const streets = [...new Set(segs.map((sg) => sg.name))]
          expect(html).toContain(`<h2 id="inspector-title">${streets.length ? streets.join(' / ') : 'Intersection'}</h2>`)
          expect(html.includes('Contrôle de l’intersection')).toBe(segs.length >= 3)

          const list = html.match(/<legend>(?:Approches avec [^<]*|Panneau de chaque approche)<\/legend>(.*?)<\/fieldset>/s)
          const listed = control === 'stops' || control === 'yield' || control === 'mixed'
          expect(!!list).toBe(listed)
          if (list) expect(named(list[1])).toEqual(ids)

          const turns = [...html.matchAll(/<legend>En arrivant par (.*?)<\/fieldset>/gs)].map((m) => named(m[1]))
          const expected = arriving.length > 0 && leaving.length > 1 ? arriving.map((from) => [from.id, ...leaving.filter((to) => to.id !== from.id).map((to) => to.id)]) : []
          expect(turns).toEqual(expected)

          // The stop tool's handles are the approaches of the card that have no stop yet.
          if (segs.length >= 3 && !signal) expect(handles.filter((h) => h.node === id).map((h) => h.segId)).toEqual(ids.filter((i) => approachSign(st, i) !== 'stop'))

          const signedWith = (segId: number, sign: ApproachSign) => {
            const approaches = [...new Set([...ids, ...(st?.segIds ?? [])])].map((i) => ({ id: i, ref: net.segments[i].ref }))
            return stopsEdit(net.nodeRefs[id], approaches, (i) => (i === segId ? sign : approachSign(st, i)))
          }
          if (control === 'stops' || control === 'yield') {
            const boxes = fields.filter((f) => f.type === 'checkbox').slice(0, ids.length)
            arriving.forEach((sg, k) => {
              const checked = st!.segIds.includes(sg.id)
              const sign = checked ? 'none' : control === 'yield' ? 'yield' : 'stop'
              expect(send(boxes[k])).toEqual([signedWith(sg.id, sign)])
              // Checking « Arrêt » on the card and clicking the handle on the map write the same edit.
              if (sign === 'stop') expect(send(boxes[k])).toEqual([stopOnApproach(net, id, sg.id)])
            })
          }
          if (control === 'mixed') {
            const menus = fields.filter((f) => f.type === 'select')
            expect(menus).toHaveLength(ids.length)
            arriving.forEach((sg, k) => {
              for (const sign of ['stop', 'yield', 'none'] as const) expect(send(menus[k], sign)).toEqual([signedWith(sg.id, sign)])
              expect(send(menus[k], 'stop')).toEqual([stopOnApproach(net, id, sg.id)])
            })
          }
          if (segs.length >= 3 && !signal) {
            // Radios in the order of the card: none, stops, yield, all-way, then mixed and signal.
            const radios = fields.filter((f) => f.name === 'control')
            if (control !== 'allStop') expect(send(radios[3])).toEqual([{ kind: 'stops', node: net.nodeRefs[id], segIds: arriving.map((sg) => sg.ref) }])
            const first = firstSignedApproach(arriving)
            if (control !== 'stops') expect(send(radios[1])).toEqual([{ kind: 'stops', node: net.nodeRefs[id], segIds: first ? [first.ref] : [], yield: false }])
          }
        })
      }),
      { numRuns: 500 },
    )
    // The generator reaches every case the property is about.
    expect([...seen].sort()).toEqual(['allStop', 'loop', 'mixed', 'none', 'signal', 'stops', 'yield'])
  })
})

describe('fiche : signaler une erreur de réseau', () => {
  const network = buildNetwork(
    {
      elements: [
        { type: 'way', id: 1, nodes: [1, 2], geometry: [0, 1].map((n) => ({ lon: at(n)[0], lat: at(n)[1] })), tags: { highway: 'residential' } },
        { type: 'way', id: 7, nodes: [3, 4, 5, 6, 3], geometry: [10, 11, 16, 15, 10].map((n) => ({ lon: at(n)[0], lat: at(n)[1] })), tags: { building: 'yes' } },
      ],
    },
    bbox,
  )
  const TITLE = 'Signaler une erreur de réseau'
  const realNavigator = globalThis.navigator
  const button = /<button[^>]*disabled=""[^>]*>Copier le texte et ouvrir la note<\/button>/

  function card(kind: 'segment' | 'node' | 'building', id: number, edits: Edit[] = []) {
    const state = useStore.getInitialState()
    Object.assign(state, { activeId: 's', selection: { kind, id }, runs: {} })
    state.sectors = [{ id: 's', name: 'Secteur', tile: { x: 0, y: 0 }, network, edits, sites: [] }]
    return renderToStaticMarkup(<Inspector />)
  }

  it.each(['segment', 'node'] as const)('est offerte sur la fiche importée (%s), désactivée tant que rien n’est écrit', (kind) => {
    const html = card(kind, 0)
    expect(html).toContain(`<summary>${TITLE}</summary>`)
    expect(html).toContain('Décrivez le problème')
    expect(html).toMatch(button)
    expect(html).not.toContain('openstreetmap.org/note')
    expect(html).toContain('arrive dans Trafficity au prochain import du secteur')
    expect(html).toContain('La note est publique')
  })

  it('est absente pour un immeuble et une rue ajoutée', () => {
    expect(card('building', 7)).not.toContain(TITLE)
    const add: Edit = { kind: 'add', segId: nextRef([]), from: 0, to: 1, via: [], roadClass: 'residential', lanes: 1, speedKmh: 30 }
    expect(card('segment', network.segments.length, [add])).not.toContain(TITLE)
  })

  const target = { at: at(1), names: ['rue A'], links: ['https://www.openstreetmap.org/way/1'] }

  /** The form with a description, the link it renders and what a click on it reports. */
  function form(description: string, copied: boolean | null = null) {
    const results: (boolean | null)[] = []
    const typed: string[] = []
    fields.length = 0
    const html = renderToStaticMarkup(<ReportForm target={target} description={description} copied={copied} onDescription={(d) => typed.push(d)} onCopied={(c) => results.push(c)} />)
    return { html, results, typed, link: fields.find((f) => f.type === 'a'), box: fields.find((f) => f.type === 'textarea')! }
  }

  it('reste désactivée pour une description faite d’espaces', () => {
    const { html, link } = form(' \n ')
    expect(html).toMatch(button)
    expect(link).toBeUndefined()
  })

  it('ouvre la page de note après avoir copié le texte, sans retenir le lien', async () => {
    const written: string[] = []
    vi.stubGlobal('navigator', { clipboard: { writeText: async (t: string) => void written.push(t) } })
    const { html, link, box, typed, results } = form('sens inversé')
    expect(html).not.toMatch(button)
    expect(link).toMatchObject({ href: noteUrl(target.at), target: '_blank' })
    box.onChange!({ target: { value: 'autre' } })
    expect(typed).toEqual(['autre'])
    const preventDefault = vi.fn()
    await link!.onClick!({ preventDefault })
    await vi.waitFor(() => expect(results).toEqual([true]))
    expect(written).toEqual([noteText('sens inversé', target)])
    expect(preventDefault).not.toHaveBeenCalled()
    vi.stubGlobal('navigator', realNavigator)
  })

  it.each([
    ['refusée', { clipboard: { writeText: () => Promise.reject(new Error('refus')) } }],
    ['impossible sans presse-papiers', {}],
  ])('signale une copie %s', async (_, navigator) => {
    vi.stubGlobal('navigator', navigator)
    const { link, results } = form('sens inversé')
    await link!.onClick!({})
    await vi.waitFor(() => expect(results).toEqual([false]))
    vi.stubGlobal('navigator', realNavigator)
  })

  it('dit le résultat de la copie, et donne le texte à copier à la main si elle échoue', () => {
    expect(form('x', true).html).toContain('Texte copié. Collez-le dans la note, puis envoyez-la sur OpenStreetMap.')
    expect(form('x', true).html).not.toContain('readOnly')
    const failed = form('x', false).html
    expect(failed).toContain('La copie a échoué')
    expect(failed).toMatch(/<textarea[^>]*readOnly=""[^>]*>x\n\nRue : rue A\nhttps:\/\/www\.openstreetmap\.org\/way\/1<\/textarea>/)
  })
})

describe('fiche d’une rue : les gestes fréquents en haut, le reste replié', () => {
  const way = (highway: string) =>
    buildNetwork({ elements: [{ type: 'way', id: 1, nodes: [1, 2], geometry: [0, 4].map((n) => ({ lon: at(n)[0], lat: at(n)[1] })), tags: { highway, name: 'rue A', 'parking:lane:both': 'parallel' } }] }, bbox)
  const add: Edit = { kind: 'add', segId: nextRef([]), from: 0, to: 1, via: [], roadClass: 'residential', lanes: 1, speedKmh: 30 }

  function card(network: Network, edits: Edit[] = [], id = 0) {
    const state = useStore.getInitialState()
    Object.assign(state, { activeId: 's', selection: { kind: 'segment', id }, runs: {} })
    state.sectors = [{ id: 's', name: 'Secteur', tile: { x: 0, y: 0 }, network, edits, sites: [] }]
    const html = renderToStaticMarkup(<Inspector />)
    const sections = [...html.matchAll(/<details class="card-section"([^>]*)><summary>(.*?)<\/summary>(.*?)<\/details>/gs)].map((m) => ({ attributes: m[1], title: m[2], body: m[3] }))
    // What shows without unfolding anything.
    return { html, sections, top: html.replace(/<details.*?<\/details>/gs, '') }
  }

  it('montre les chiffres, la fermeture, le sens et la limite de vitesse sans rien déplier', () => {
    const { top } = card(way('residential'))
    for (const text of ['<h2 id="inspector-title">rue A</h2>', 'Fermer la rue', 'Sens de circulation', 'Limite de vitesse', 'Supprimer la rue']) expect(top).toContain(text)
    for (const text of ['Voies par sens', 'Voies de virage', 'Aménagement cyclable', 'Stationnement sur rue', 'Nom de la rue', 'Modifier le tracé']) expect(top).not.toContain(text)
    expect(card(way('residential'), [{ kind: 'close', segId: 0 }]).top).toContain('Rouvrir la rue')
  })

  it('range chaque autre champ dans une section repliée', () => {
    const { sections } = card(way('residential'))
    expect(sections.map((s) => s.title)).toEqual(['Voies et virages', 'Vélo et stationnement', 'Nom et tracé'])
    for (const { attributes } of sections) expect(attributes).not.toContain('open')
    const [lanes, bike, name] = sections.map((s) => s.body)
    for (const text of ['Voies par sens', 'Retirer une voie', 'Ajouter une voie', 'Voies de virage, sens du tracé', 'Voies de virage, sens inverse']) expect(lanes).toContain(text)
    for (const text of ['Aménagement cyclable', 'Stationnement sur rue']) expect(bike).toContain(text)
    for (const text of ['Nom de la rue', 'Modifier le tracé']) expect(name).toContain(text)
  })

  it('met « Supprimer la rue » seule dans la zone de danger, après les sections', () => {
    const { html } = card(way('residential'))
    const danger = html.indexOf('<div class="actions danger-zone"><button class="">Supprimer la rue</button></div>')
    expect(danger).toBeGreaterThan(html.lastIndexOf('<details class="card-section"'))
    expect(html.match(/Supprimer la rue/g)).toHaveLength(1)
  })

  it('n’affiche aucune section vide pour une piste cyclable ou une rue ajoutée', () => {
    expect(card(way('cycleway')).sections.map((s) => s.title)).toEqual(['Nom et tracé'])
    const network = way('residential')
    const added = card(network, [add], network.segments.length)
    expect(added.sections.map((s) => s.title)).toEqual(['Voies et virages', 'Vélo et stationnement', 'Nom et tracé'])
    expect(added.sections[1].body).toContain('Aménagement cyclable')
    expect(added.html).not.toContain('Stationnement sur rue')
  })

  it('est absente du rapport imprimé', () => {
    const print = stylesheet.slice(stylesheet.indexOf('@media print'))
    expect(print).toMatch(/\.app > \.inspector,[^{}]*\{\s*display: none;/)
  })
})
