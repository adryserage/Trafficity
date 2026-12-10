import { describe, expect, it } from 'vitest'
import { LANE_M } from '../engine/geo'
import type { ScenarioSegment } from '../engine/graph'
import { curbOffsetM } from './roadLayer'

const seg = (lanesForward: number, lanesBackward: number) => ({ id: 0, roadClass: 'primary', lanesForward, lanesBackward }) as ScenarioSegment

describe('bord droit de la chaussée dessinée', () => {
  it('à sens unique, la moitié de la largeur depuis le tracé', () => {
    expect(curbOffsetM(seg(3, 0), 0)).toBeCloseTo(1.5 * LANE_M)
    expect(curbOffsetM(seg(1, 0), 0)).toBeCloseTo(0.5 * LANE_M)
  })

  it('à double sens, toutes les voies du sens à droite du tracé', () => {
    expect(curbOffsetM(seg(2, 2), 0)).toBeCloseTo(2 * LANE_M)
    expect(curbOffsetM(seg(1, 2), 1)).toBeCloseTo(2 * LANE_M)
  })
})
