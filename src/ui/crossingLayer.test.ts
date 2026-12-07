import { describe, expect, it } from 'vitest'
import type { Crossing } from '../engine/types'
import { crossingFeatures, crossingKindLabel, crossingSummary, crossingTip } from './crossingLayer'

const c = (p: Partial<Crossing>): Crossing => ({ at: [-73.5, 45.5], signalised: false, node: -1, segId: -1, ...p })

describe('passages piétons', () => {
  it('traduit le type', () => {
    expect(crossingKindLabel('traffic_signals')).toBe('Avec feux')
    expect(crossingKindLabel(undefined)).toBe('non précisé')
    expect(crossingKindLabel('island')).toBe('island')
  })
  it('bulle : type, signalisé et rue la plus proche', () => {
    const tip = crossingTip(c({ kind: 'marked', signalised: true, segId: 0 }), [{ name: 'Rue <A>' }])
    expect(tip).toContain('Marqué')
    expect(tip).toContain('Signalisé : oui')
    expect(tip).toContain('Rue &lt;A&gt;')
    expect(crossingTip(c({}), [])).not.toContain('Rue la plus proche')
  })
  it('réseau sans passages : aucune entité, message de réimport', () => {
    expect(crossingFeatures(undefined, [])).toEqual([])
    expect(crossingSummary(undefined)).toContain('Réimporter')
  })
  it('dénombre les passages signalisés', () => {
    expect(crossingSummary([c({ signalised: true }), c({})])).toContain('2 passages piétons, dont 1 signalisés')
    expect(crossingFeatures([c({})], [])).toHaveLength(1)
  })
})
