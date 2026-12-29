import * as fc from 'fast-check'
import { isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STOP_CRITICAL_GAP_S, STOP_FOLLOW_UP_S } from '../engine/assign'
import { DEFAULT_DEMAND } from '../engine/demand'
import type { HcmParams as Values, StopMovement } from '../engine/hcm'
import { PARAM_LIMITS } from '../engine/paramLimits'
import type { DemandParams } from '../engine/types'
import { parseProject, serializeProject } from '../state/projectFile'
import type { Project } from '../state/store'

vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
// Importing the panel loads the store, which starts the simulation worker: a stub is enough, nothing is simulated here.
vi.stubGlobal('Worker', class { postMessage() {} addEventListener() {} })

const { HcmParams } = await import('./HcmParams')
const { NumberInput } = await import('./NumberInput')
const { useStore } = await import('../state/store')

// A server render reads the store's initial state (zustand's getServerSnapshot), so the assumptions go there.
const state = useStore.getInitialState()
const initialState = { ...state }
afterEach(() => {
  Object.assign(state, initialState)
})

const MOVES: [StopMovement, string][] = [
  ['left', 'Virage à gauche'],
  ['through', 'Traversée'],
  ['right', 'Virage à droite'],
]
type Gaps = Values['stopGaps']
type Gap = Gaps[StopMovement]

const withHcm = (patch: Partial<Values>): DemandParams => ({ ...DEFAULT_DEMAND, hcm: { ...DEFAULT_DEMAND.hcm, ...patch } })
const render = (params: DemandParams) => {
  Object.assign(state, { params })
  return renderToStaticMarkup(<HcmParams />)
}
/** The text of each warning, with the label of the pair whose row it follows directly. */
const warnings = (params: DemandParams) => {
  const html = render(params)
  const found = [...html.matchAll(/<span class="note caution" role="status">(.*?)<\/span>/g)]
  return found.map((m) => {
    const before = html.slice(0, m.index)
    expect(before.endsWith('</label></div>')).toBe(true)
    const row = before.slice(before.lastIndexOf('<div class="field-row">'))
    return { move: MOVES.find(([, label]) => row.includes(label))![0], text: m[1] }
  })
}
const warned = (params: DemandParams) => warnings(params).map((w) => w.move)

const { min: cMin, max: cMax } = PARAM_LIMITS['hcm.stopGaps.left.criticalGapS']
const { min: fMin, max: fMax } = PARAM_LIMITS['hcm.stopGaps.left.followUpS']
const double = (min: number, max: number) => fc.double({ min, max, noNaN: true })
const anyPair: fc.Arbitrary<Gap> = fc.record({ criticalGapS: double(cMin, cMax), followUpS: double(fMin, fMax) })
/** A follow-up time whose half is an allowed critical gap. */
const halvable = double(2 * cMin, fMax)
const atLimit = halvable.map((followUpS): Gap => ({ criticalGapS: followUpS / 2, followUpS }))
/** Within one thousandth of a second on either side of the limit. */
const nearLimit = fc.tuple(halvable, double(-0.001, 0.001)).map(([followUpS, d]): Gap => ({ criticalGapS: Math.max(cMin, followUpS / 2 + d), followUpS }))
const below: fc.Arbitrary<Gap> = double(2.5, fMax).chain((followUpS) => double(cMin, followUpS / 2).filter((c) => c < followUpS / 2).map((criticalGapS) => ({ criticalGapS, followUpS })))
const pair = fc.oneof(anyPair, atLimit, nearLimit, below)
const stopGaps: fc.Arbitrary<Gaps> = fc.record({ left: pair, through: pair, right: pair })
const adjust = fc.constantFrom<0 | 1>(0, 1)

const UNDER: Gap = { criticalGapS: 1, followUpS: 10 }

describe('avertissement sur un créneau critique sous la moitié du temps de suite', () => {
  it('propriété : affiché sous un couple si et seulement si son créneau critique est sous la moitié de son temps de suite', async () => {
    await fc.assert(
      fc.property(stopGaps, adjust, (gaps, on) => {
        const expected = MOVES.filter(([move]) => gaps[move].criticalGapS < gaps[move].followUpS / 2).map(([move]) => move)
        expect(warned(withHcm({ stopGaps: gaps, adjust: on }))).toEqual(expected)
      }),
      { numRuns: 500 },
    )
  })

  it.each(MOVES)('%s : un couple fautif n’avertit que sous sa rangée, et dit la limite et son effet', (move) => {
    const [only, ...others] = warnings(withHcm({ stopGaps: { ...DEFAULT_DEMAND.hcm.stopGaps, [move]: UNDER } }))
    expect(others).toEqual([])
    expect(only.move).toBe(move)
    expect(only.text).toContain('au moins la moitié du temps de suite')
    expect(only.text).toContain('la capacité à l’arrêt monte avec le trafic à croiser')
  })

  it.each(MOVES)('%s : aucun avertissement à la limite exacte', (move) => {
    expect(warned(withHcm({ stopGaps: { ...DEFAULT_DEMAND.hcm.stopGaps, [move]: { criticalGapS: 3.3, followUpS: 6.6 } } }))).toEqual([])
  })

  it('aucune valeur par défaut n’est sous la limite, et le panneau n’en signale aucune', () => {
    const defaults = [{ criticalGapS: STOP_CRITICAL_GAP_S, followUpS: STOP_FOLLOW_UP_S }, ...Object.values(DEFAULT_DEMAND.hcm.stopGaps)]
    for (const g of defaults) expect(g.criticalGapS).toBeGreaterThanOrEqual(g.followUpS / 2)
    for (const on of [0, 1] as const) expect(warned(withHcm({ adjust: on }))).toEqual([])
  })
})

type FieldProps = { value?: number; onValue: (value: number) => void }

/** Props of the `<NumberInput>` elements of every `field-row`, in order: critical gap then follow-up time of each movement. */
function gapInputs(node: ReactNode, inRow = false): FieldProps[] {
  if (Array.isArray(node)) return node.flatMap((n) => gapInputs(n, inRow))
  if (!isValidElement<{ children?: ReactNode; className?: string }>(node)) return []
  if (node.type === NumberInput) return inRow ? [node.props as unknown as FieldProps] : []
  return gapInputs(node.props.children, inRow || node.props.className === 'field-row')
}

describe('le couple sous la limite reste accepté', () => {
  it('propriété : chaque champ enregistre sa valeur, même sous la limite', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...MOVES), below, ([move], target) => {
        for (const [at, key] of (['criticalGapS', 'followUpS'] as const).entries()) {
          // The other value of the pair is already there: typing this one puts the pair below the limit.
          Object.assign(state, { params: withHcm({ stopGaps: { ...DEFAULT_DEMAND.hcm.stopGaps, [move]: { ...target, [key]: fMin } } }) })
          const saved: Gap[] = []
          state.set = (patch) => saved.push((patch as { params: DemandParams }).params.hcm.stopGaps[move])
          // A server render fires no event: call the panel inside a render and take the field's handler from its elements.
          let panel: ReactNode = null
          const Probe = () => (panel = HcmParams())
          renderToStaticMarkup(<Probe />)
          gapInputs(panel)[MOVES.findIndex(([m]) => m === move) * 2 + at].onValue(target[key])
          expect(saved).toEqual([target])
        }
      }),
    )
  })

  it('un fichier qui porte le couple 1 s et 10 s s’ouvre avec ses valeurs, et le panneau l’avertit', () => {
    const gaps: Gaps = { left: UNDER, through: UNDER, right: UNDER }
    // A file without any sector is refused.
    const network = { nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], parkingLots: [], transitLines: [], bbox: [0, 0, 1, 1], importedAt: '2026-01-01', contextLoaded: true }
    const sector = { id: '1:2', name: 'S', tile: { x: 1, y: 2 }, edits: [], sites: [], network }
    const project = { sectors: [sector], activeId: '1:2', params: withHcm({ stopGaps: gaps }), calibrate: true } as unknown as Project
    const params = parseProject(serializeProject(project)).params
    expect(params.hcm.stopGaps).toEqual(gaps)
    expect(warned(params)).toEqual(['left', 'through', 'right'])
  })
})
