import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { LANE_M } from '../engine/geo'
import type { Crossing, LngLat } from '../engine/types'
import { crossingFeatures, crossingKindLabel, crossingSummary, crossingTip, CROSSWALK_DEPTH_M, CROSSWALK_VERTEX_BUDGET, crosswalkBars, MAX_STRIPED_LANES, STRIPE_M } from './crossingLayer'

const c = (p: Partial<Crossing>): Crossing => ({ at: [-73.5, 45.5], signalised: false, segId: -1, ...p })

describe('passages piétons', () => {
  it('traduit le type', () => {
    expect(crossingKindLabel('traffic_signals')).toBe('Avec feux')
    expect(crossingKindLabel(undefined)).toBe('non précisé')
    expect(crossingKindLabel('island')).toBe('island')
  })
  it.each(['constructor', 'toString', '__proto__'])('affiche tel quel le type %s, nom hérité d’Object.prototype', (kind) => {
    expect(crossingKindLabel(kind)).toBe(kind)
    expect(crossingTip(c({ kind }), [])).toContain(`Type : ${kind}<`)
  })
  it('propriété : tout texte comme type donne un libellé texte et une bulle', async () => {
    const inherited = fc.constantFrom(...Object.getOwnPropertyNames(Object.prototype))
    await fc.assert(
      fc.property(fc.oneof(inherited, fc.string()), (kind) => {
        expect(typeof crossingKindLabel(kind)).toBe('string')
        expect(() => crossingTip(c({ kind }), [])).not.toThrow()
      }),
    )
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

const AT: LngLat = [-73.78, 45.69]
const KX = 111_320 * Math.cos((AT[1] * Math.PI) / 180)
/** Metres east and north of AT. */
const m = (p: LngLat): [number, number] => [(p[0] - AT[0]) * KX, (p[1] - AT[1]) * 111_320]
/** A straight street through AT at `deg` degrees from east, 100 m each way. */
const street = (deg: number, lanesForward: number, lanesBackward: number) => {
  const [ux, uy] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]
  const end = (s: number): LngLat => [AT[0] + (s * 100 * ux) / KX, AT[1] + (s * 100 * uy) / 111_320]
  return { coords: [end(-1), end(1)], lanesForward, lanesBackward, name: 'Rue', u: [ux, uy] as const }
}

describe('bandes d’un passage piéton', () => {
  it('rue oblique à double sens : bandes parallèles à la rue, de 3 m, sur toute la chaussée', () => {
    const sg = street(30, 1, 1)
    const bars = crosswalkBars(AT, sg)!
    // 6.8 m of street, bars of 0.5 m every 1.1 m.
    expect(bars).toHaveLength(6)
    for (const [a, b] of bars) {
      const [dx, dy] = [m(b)[0] - m(a)[0], m(b)[1] - m(a)[1]]
      expect(Math.hypot(dx, dy)).toBeCloseTo(CROSSWALK_DEPTH_M, 3)
      // Parallel to the street: no component across it.
      expect(Math.abs(dx * -sg.u[1] + dy * sg.u[0])).toBeLessThan(1e-6)
    }
    const across = bars.map(([a, b]) => ((m(a)[0] + m(b)[0]) / 2) * -sg.u[1] + ((m(a)[1] + m(b)[1]) / 2) * sg.u[0])
    expect(Math.min(...across) - STRIPE_M / 2).toBeGreaterThanOrEqual(-LANE_M - 1e-6)
    expect(Math.max(...across) + STRIPE_M / 2).toBeLessThanOrEqual(LANE_M + 1e-6)
  })

  it('propriété : quel que soit l’angle et le nombre de voies, les bandes restent parallèles à la rue et sur la chaussée', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 359 }), fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 4 }), (deg, fw, bw) => {
        const sg = street(deg, fw, bw)
        const width = Math.max(1, fw + bw) * LANE_M
        for (const [a, b] of crosswalkBars(AT, sg)!) {
          const [dx, dy] = [m(b)[0] - m(a)[0], m(b)[1] - m(a)[1]]
          expect(Math.abs(dx * -sg.u[1] + dy * sg.u[0])).toBeLessThan(1e-6)
          const across = Math.abs(((m(a)[0] + m(b)[0]) / 2) * -sg.u[1] + ((m(a)[1] + m(b)[1]) / 2) * sg.u[0])
          expect(across).toBeLessThanOrEqual(width + 1e-6)
        }
      }),
    )
  })

  it('dessine les bandes quand une rue porte le passage, un point sinon', () => {
    const sg = street(90, 2, 0)
    const [onStreet, alone] = crossingFeatures([c({ at: AT, segId: 0, kind: 'zebra' }), c({ at: AT })], [sg])
    expect(onStreet.geometry.type).toBe('MultiLineString')
    expect(onStreet.properties).toMatchObject({ crossing: 0, marked: true, widthM: STRIPE_M })
    expect(alone.geometry).toEqual({ type: 'Point', coordinates: AT })
    expect(crossingFeatures([c({ at: AT, segId: 0, kind: 'unmarked' })], [sg])[0].properties).toMatchObject({ marked: false })
  })

  it('nœud du passage décalé de la ligne : bandes centrées sur la rue, point au-delà de la chaussée', () => {
    const sg = street(0, 1, 1)
    // 2 m north of the line, still on the roadway: the bars sit across the line as for a node on it.
    const near: LngLat = [AT[0], AT[1] + 2 / 111_320]
    const centre = (bars: LngLat[][]) => bars.flat().reduce((s, p) => [s[0] + m(p)[0] / (bars.length * 2), s[1] + m(p)[1] / (bars.length * 2)], [0, 0])
    expect(centre(crosswalkBars(near, sg)!)[1]).toBeCloseTo(centre(crosswalkBars(AT, sg)!)[1], 6)
    // 15 m north, on a sidewalk or a cycle track: it crosses something else.
    const off: LngLat = [AT[0], AT[1] + 15 / 111_320]
    expect(crosswalkBars(off, sg)).toBeNull()
    expect(crossingFeatures([c({ at: off, segId: 0 })], [sg])[0].geometry.type).toBe('Point')
  })

  it('rue supprimée ou nombre de voies démesuré (fichier de projet) : un point, sans allouer de bandes', () => {
    expect(crosswalkBars(AT, street(0, MAX_STRIPED_LANES, 0))).not.toBeNull()
    expect(crosswalkBars(AT, street(0, 1e9, 1e9))).toBeNull()
    expect(crossingFeatures([c({ at: AT, segId: 0 })], [{ ...street(0, 1, 1), status: 'deleted' }])[0].geometry.type).toBe('Point')
    expect(crossingFeatures([c({ at: AT, segId: 0 })], [{ ...street(0, 1, 1), status: 'closed' }])[0].geometry.type).toBe('MultiLineString')
  })

  it('beaucoup de passages sur une très longue rue (fichier de projet) : le budget de sommets borne le travail', () => {
    const n = 50_000
    const coords = Array.from({ length: n }, (_, i): LngLat => [AT[0] + (i * 2) / KX, AT[1]])
    const sg = { name: 'Rue', coords, lanesForward: 1, lanesBackward: 1 }
    const features = crossingFeatures(Array.from({ length: n }, () => c({ at: AT, segId: 0 })), [sg])
    const striped = features.filter((f) => f.geometry.type === 'MultiLineString').length
    expect(striped).toBe(Math.floor(CROSSWALK_VERTEX_BUDGET / n))
    expect(features).toHaveLength(n)
  })

  it('une rue sans forme utilisable donne un point', () => {
    expect(crosswalkBars(AT, { coords: [AT, AT], lanesForward: 1, lanesBackward: 1 })).toBeNull()
    expect(crossingFeatures([c({ at: AT, segId: 0 })], [{ name: 'Rue', coords: [AT], lanesForward: 1, lanesBackward: 0 }])[0].geometry.type).toBe('Point')
  })
})
