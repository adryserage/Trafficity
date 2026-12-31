import * as fc from 'fast-check'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decimalComma } from '../engine/decimal'
import { DEFAULT_DEMAND } from '../engine/demand'
import type { ParkingLot } from '../engine/types'
import { carryParking } from '../state/group'
import { parseProject, serializeProject } from '../state/projectFile'
import type { Project } from '../state/store'

// The two constants of the engine, replaced by getters so that each run can give them other values.
const constants = vi.hoisted(() => ({ m2: 25, levels: 2 }))
vi.mock('../engine/osm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../engine/osm')>()),
  get PARKING_M2_PER_SPACE() {
    return constants.m2
  },
  get DEFAULT_PARKING_LEVELS() {
    return constants.levels
  },
}))
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
// Importing the panel loads the store, which starts the simulation worker: a stub is enough, nothing is simulated here.
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { Parking } = await import('./Parking')
const { NumberInput } = await import('./NumberInput')
const { useStore } = await import('../state/store')
const { fmt } = await import('./format')

// A server render reads the store's initial state (zustand's getServerSnapshot), so the sector goes there.
const state = useStore.getInitialState()
const initialState = { ...state }
afterEach(() => {
  Object.assign(state, initialState)
  Object.assign(constants, { m2: 25, levels: 2 })
})

/** Puts a sector with these car parks in the store. */
const show = (lots: ParkingLot[]) => {
  Object.assign(state, { sectors: [{ id: 's0', name: 'S', network: { parkingLots: lots }, edits: [] }], activeId: 's0' })
}
/** Removes the spaces `fmt` puts between digits. */
const compact = (text: string) => text.replace(/(\d)\s(?=\d)/g, '$1')
/** The note of the panel for a sector with these car parks, numbers compacted. */
const note = (lots: ParkingLot[]) => {
  show(lots)
  const html = renderToStaticMarkup(<Parking />)
  return compact(html.match(/<p class="note">(.*?)<\/p>/s)?.[1] ?? '')
}

const lot = fc.record({ capacity: fc.nat({ max: 100_000 }), capacityEstimated: fc.boolean() })
// `size: 'max'` on the long lists: by default fast-check stays near 10 items whatever `maxLength` says.
const lots = (one = lot, maxLength = 80) =>
  fc.array(one, { minLength: 1, maxLength, size: 'max' }).map((list) => list.map((l, id): ParkingLot => ({ ...l, id, center: [-73.6, 45.5], kind: 'surface', access: '' })))
const HEAD = /^(\d+) stationnements?, (\d+) places?/
/** The two counts at the head of the note, each with the word that follows it. */
const words = (all: ParkingLot[]) => note(all).match(/^(\S+) (stationnements?), (.+?) (places?)(?=[,.])/)!.slice(1)
const plural = (word: string, n: number) => (n > 1 ? `${word}s` : word)

const lotsOf = (capacities: number[]) => capacities.map((capacity, id): ParkingLot => ({ id, center: [-73.6, 45.5], kind: 'surface', capacity, capacityEstimated: false, access: '' }))
/** The displayed total, as text and as a number. */
const totalText = (capacities: number[]) => words(lotsOf(capacities))[2]
const total = (capacities: number[]) => Number(totalText(capacities))
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

const small = fc.integer({ min: 0, max: 1e6 })
const upTo = (max: number) => fc.double({ min: 0, max, noNaN: true }).map(Math.round)
const capacity = fc.oneof(small, fc.double({ min: 1e307, max: Number.MAX_VALUE, noNaN: true }), upTo(Number.MAX_VALUE))
const capacities = fc.array(capacity, { minLength: 1, maxLength: 40, size: 'max' })
const upTo80 = (one: fc.Arbitrary<number>) => fc.array(one, { minLength: 1, maxLength: 80, size: 'max' })

describe('note du panneau « Stationnement hors rue »', () => {
  it('garde le texte actuel avec les valeurs actuelles', () => {
    expect(note([{ id: 1, center: [-73.6, 45.5], kind: 'surface', capacity: 40, capacityEstimated: true, access: '' }])).toBe(
      '1 stationnement, 40 places, dont 1 à capacité estimée (aire du polygone ÷ 25 m² par place, 2 étages par défaut pour un stationnement étagé ; 0 pour un point sans capacité).',
    )
  })

  it('affiche les deux constantes du moteur, sans arrondi', async () => {
    const value = fc.oneof(fc.integer({ min: 1, max: 999 }), fc.double({ min: 0.01, max: 999, noNaN: true }))
    const estimated = lots(lot.map((l) => ({ ...l, capacityEstimated: true })))
    await fc.assert(
      fc.property(value, value, estimated, (m2, levels, list) => {
        Object.assign(constants, { m2, levels })
        expect(note(list)).toContain(`÷ ${decimalComma(m2)} m² par place, ${decimalComma(levels)} étages par défaut`)
      }),
    )
  })

  it('montre la parenthèse si et seulement si une capacité est estimée, avec le bon nombre', async () => {
    // `constant(false)` makes sectors without any estimate as common as the others.
    const list = fc.oneof(lots(), lots(lot.map((l) => ({ ...l, capacityEstimated: false }))))
    await fc.assert(
      fc.property(list, (all) => {
        const text = note(all)
        const estimated = all.filter((l) => l.capacityEstimated).length
        const total = Number(text.match(HEAD)?.[1])
        expect(total).toBe(all.length)
        expect(text.includes('(')).toBe(estimated > 0)
        const shown = Number(text.match(/dont (\d+) à capacité estimée/)?.[1] ?? 0)
        expect(shown).toBe(estimated)
        expect(shown).toBeLessThanOrEqual(total)
      }),
    )
  })

  it('affiche la somme des capacités quand elle est finie', async () => {
    // 80 capacities of at most `MAX_VALUE / 80` keep long lists finite; the other lists reach `MAX_VALUE`.
    const finite = fc.oneof(upTo80(capacity), upTo80(fc.oneof(small, upTo(Number.MAX_VALUE / 80))))
    await fc.assert(
      fc.property(finite, (values) => {
        fc.pre(Number.isFinite(sum(values)))
        expect(totalText(values)).toBe(compact(fmt(sum(values))))
      }),
    )
  })

  it('accorde chaque nom avec son propre nombre', async () => {
    // Capacities of 0, 1 and 2 in short lists: one car park and totals of 0, 1 and 2 come up often.
    const small = lots(lot.chain((l) => fc.constantFrom(0, 1, 2, 40).map((capacity) => ({ ...l, capacity }))))
    const few = fc.oneof(small.map((all) => all.slice(0, 1)), small.map((all) => all.slice(0, 2)), small)
    await fc.assert(
      fc.property(few, (all) => {
        const total = all.reduce((sum, l) => sum + l.capacity, 0)
        const [count, lotWord, shown, placeWord] = words(all)
        expect([Number(count), Number(shown)]).toEqual([all.length, total])
        expect(lotWord).toBe(plural('stationnement', all.length))
        expect(placeWord).toBe(plural('place', total))
      }),
    )
  })

  it('accorde « place » avec le total affiché, arrondi, pas avec la somme brute', async () => {
    const capacity = fc.oneof(fc.constantFrom(0.4, 0.5, 0.7, 1.4, 1.5), fc.double({ min: 0, max: 3, noNaN: true }))
    const list = lots(fc.record({ capacity, capacityEstimated: fc.boolean() }), 3)
    await fc.assert(
      fc.property(list, (all) => {
        const [, , shown, placeWord] = words(all)
        expect(Number(shown)).toBe(Math.round(all.reduce((sum, l) => sum + l.capacity, 0)))
        expect(placeWord).toBe(plural('place', Number(shown)))
      }),
      { examples: [[[{ id: 0, center: [-73.6, 45.5], kind: 'surface', capacity: 1.4, capacityEstimated: false, access: '' }]], [[{ id: 0, center: [-73.6, 45.5], kind: 'surface', capacity: 1.5, capacityEstimated: false, access: '' }]]] },
    )
  })

  it('garde un total fini quand la somme dépasse le plus grand nombre', async () => {
    const huge = fc.double({ min: Number.MAX_VALUE / 2, max: Number.MAX_VALUE, noNaN: true })
    await fc.assert(
      fc.property(fc.oneof(upTo80(capacity), upTo80(huge)), (values) => {
        const [, , shown, placeWord] = words(lotsOf(values))
        expect(shown).not.toContain('∞')
        expect(shown).toMatch(/^\d/)
        expect(placeWord).toBe(sum(values) > 1.5 ? 'places' : 'place')
      }),
      { numRuns: 200 },
    )
  })

  it.each([
    ['deux stationnements à 1e308', [1e308, 1e308]],
    ['26 estimations au maximum', Array<number>(26).fill(Math.round(Number.MAX_VALUE / 25))],
  ])('reste fini avec %s', (_, values) => {
    expect(totalText(values)).not.toContain('∞')
  })

  it('ne diminue jamais quand on ajoute un stationnement', async () => {
    await fc.assert(
      fc.property(capacities, capacity, (values, added) => {
        expect(total([...values, added])).toBeGreaterThanOrEqual(total(values))
      }),
    )
  })

  it('ne dépend pas de l’ordre tant qu’il reste un entier sûr', async () => {
    const exact = fc.array(fc.integer({ min: 0, max: Math.floor(Number.MAX_SAFE_INTEGER / 40) }), { minLength: 1, maxLength: 40, size: 'max' })
    const shuffled = exact.chain((values) => fc.tuple(fc.constant(values), fc.shuffledSubarray(values, { minLength: values.length })))
    await fc.assert(
      fc.property(shuffled, ([values, other]) => {
        expect(totalText(other)).toBe(totalText(values))
      }),
    )
  })

  it('le champ n’enregistre qu’un entier fini, positif ou nul', async () => {
    await fc.assert(
      fc.property(fc.double(), (typed) => {
        show(lotsOf([10]))
        const saved: number[] = []
        state.updateSector = (_, patch) => saved.push(patch.network!.parkingLots![0].capacity)
        // A server render fires no event: call the panel inside a render and take the field's handler from its elements.
        let panel: ReactNode = null
        const Probe = () => (panel = Parking())
        renderToStaticMarkup(<Probe />)
        findInput(panel)!.onChange({ target: { valueAsNumber: typed } })
        expect(saved).toHaveLength(Number.isFinite(typed) ? 1 : 0)
        for (const value of saved) expect(Number.isInteger(value) && value >= 0).toBe(true)
      }),
      // A random draw can miss these: without them, a lost guard passes some runs.
      { examples: [[NaN], [Infinity], [-Infinity], [-1]] },
    )
  })
})

describe('correction d’une capacité dans le panneau', () => {
  // Few ids and centers, so that entries repeat the id, or both. `access` is shown in the row: it tells which entry a row displays.
  const entry = fc.record(
    {
      id: fc.integer({ min: 1, max: 3 }),
      center: fc.constantFrom<ParkingLot['center']>([-73.6, 45.5], [-73.5, 45.5]),
      kind: fc.constantFrom<ParkingLot['kind']>('surface', 'multi-storey', 'underground', 'other'),
      capacity: fc.nat({ max: 30 }),
      capacityEstimated: fc.boolean(),
      edited: fc.boolean(),
    },
    { requiredKeys: ['id', 'center', 'kind', 'capacity', 'capacityEstimated'] },
  )
  const marked = (min: number, max: number) =>
    fc.array(entry, { minLength: min, maxLength: max, size: 'max' }).map((list) => list.map((l, i): ParkingLot => ({ ...l, access: `a${i}` })))
  // Short lists, and lists longer than the 50 rows of the panel.
  const repeated = fc.oneof(marked(2, 10), marked(51, 120))

  /** The rows of the panel for this network: React key, entry displayed and field handler. `saved` receives each write. */
  const rows = (network: object, saved: object[] = []) => {
    Object.assign(state, { sectors: [{ id: 's0', name: 'S', network, edits: [] }], activeId: 's0' })
    state.updateSector = (_, patch) => saved.push(patch)
    let panel: ReactNode = null
    const Probe = () => (panel = Parking())
    renderToStaticMarkup(<Probe />)
    return findRows(panel).map((row) => ({ key: row.key, access: text(row).match(/\(accès : (a\d+)\)/)![1], onChange: findInput(row)!.onChange }))
  }

  it('ne change que le stationnement de la ligne saisie, et garde le reste du réseau', async () => {
    await fc.assert(
      fc.property(repeated, fc.nat(), fc.nat({ max: 100 }), (all, at, typed) => {
        const network = { importedAt: '2026-01-01', segments: [], parkingLots: all }
        const before = structuredClone(network)
        const saved: object[] = []
        const shown = rows(network, saved)
        const row = shown[at % shown.length]
        row.onChange({ target: { valueAsNumber: typed } })
        const parkingLots = before.parkingLots.map((l) => (l.access === row.access ? { ...l, capacity: typed, capacityEstimated: false, edited: true } : l))
        expect(saved).toStrictEqual([{ network: { ...before, parkingLots } }])
        expect(network).toStrictEqual(before)
      }),
      { numRuns: 300 },
    )
  })

  it('affiche les 50 plus grands, chacun sur une seule ligne', async () => {
    await fc.assert(
      fc.property(repeated, (all) => {
        const shown = rows({ parkingLots: all }).map((r) => r.access)
        const largest = [...all].sort((a, b) => b.capacity - a.capacity).slice(0, 50)
        expect(shown).toStrictEqual(largest.map((l) => l.access))
      }),
    )
  })

  it('donne à chaque ligne une clé différente, qui suit son stationnement quand le tri change', async () => {
    await fc.assert(
      fc.property(repeated, fc.nat(), fc.nat({ max: 100 }), (all, at, typed) => {
        const saved: { network?: object }[] = []
        const before = rows({ parkingLots: all }, saved)
        before[at % before.length].onChange({ target: { valueAsNumber: typed } })
        const after = rows(saved[0].network!)
        for (const shown of [before, after]) expect(new Set(shown.map((r) => r.key)).size).toBe(shown.length)
        const keys = new Map(before.map((r) => [r.access, r.key]))
        for (const r of after) if (keys.has(r.access)) expect(r.key).toBe(keys.get(r.access))
      }),
      { numRuns: 300 },
    )
  })
})

/** The `<li>` elements in a tree of React elements. */
function findRows(node: ReactNode): ReactElement<{ children?: ReactNode }>[] {
  if (Array.isArray(node)) return node.flatMap(findRows)
  if (!isValidElement<{ children?: ReactNode }>(node)) return []
  return node.type === 'li' ? [node] : findRows(node.props.children)
}

/** The text written in a tree of React elements. */
function text(node: ReactNode): string {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(text).join('')
  return isValidElement<{ children?: ReactNode }>(node) ? text(node.props.children) : ''
}

type FieldProps = { onChange: (e: { target: { valueAsNumber: number } }) => void }

/** The field of the first `NumberInput` in a tree of React elements. Its `onChange` types a value, then leaves the field. */
function findInput(node: ReactNode): FieldProps | undefined {
  if (Array.isArray(node)) return node.map(findInput).find(Boolean)
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined
  if (node.type !== NumberInput) return findInput(node.props.children)
  let field: ReactElement<FieldProps & { onBlur: FieldProps['onChange'] }>
  const Probe = () => (field = NumberInput(node.props as unknown as Parameters<typeof NumberInput>[0]))
  renderToStaticMarkup(<Probe />)
  return {
    onChange: (e) => {
      field.props.onChange(e)
      field.props.onBlur(e)
    },
  }
}

describe('stationnements d’un fichier ouvert', () => {
  const network = { nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [], bbox: [0, 0, 1, 1], importedAt: '2026-01-01', contextLoaded: true }
  const open = (parkingLots: object[]) => {
    const sector = { id: '1:2', name: 'S', tile: { x: 1, y: 2 }, edits: [], sites: [], network: { ...network, parkingLots } }
    const project = { sectors: [sector], activeId: '1:2', params: DEFAULT_DEMAND, calibrate: true } as unknown as Project
    return parseProject(serializeProject(project)).sectors[0]
  }

  it('propriété : un projet ouvert passe dans le report vers un groupe et dans le panneau sans erreur', async () => {
    // `id` and `center` are readable, or the file is refused: the other fields take any JSON value, or are absent.
    const any = fc.oneof(fc.jsonValue(), fc.constant({ toString: 1 }), fc.constant(0), fc.constant('x'))
    const lot = fc.record({ id: fc.nat(3), center: fc.constant([-73.6, 45.5]), kind: any, access: any, capacity: any, capacityEstimated: any, edited: fc.oneof(fc.constant(true), any) }, { requiredKeys: ['id', 'center'] })
    const hostile = { id: 1, center: [-73.6, 45.5], kind: { toString: 1 }, access: { toString: 1 }, edited: true }
    await fc.assert(
      fc.property(fc.array(lot, { minLength: 1, maxLength: 5 }), (list) => {
        const sector = open(list)
        for (const parkingLots of [[], sector.network.parkingLots]) carryParking([sector], { ...sector.network, parkingLots })
        Object.assign(state, { sectors: [sector], activeId: sector.id })
        const html = renderToStaticMarkup(<Parking />)
        expect(html).not.toContain('[object Object]')
        // One row for each car park, each one named after its kind.
        const rows = html.match(/<label class="field">(Surface|Étagé|Souterrain|Type inconnu)/g)
        expect(rows).toHaveLength(list.length)
      }),
      { examples: [[[hostile as never]]], numRuns: 300 },
    )
  })
})
