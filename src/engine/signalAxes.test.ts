import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyEdits, signalApproaches, SIGNAL_LOST_S, usableGreen } from './graph'
import { buildNetwork, type OverpassResponse } from './osm'

const LAT = 45.5
const LON = -73.6
const D = 0.001
const bbox: [number, number, number, number] = [LON - 3 * D, LAT - 3 * D, LON + 3 * D, LAT + 3 * D]
const K = Math.cos((LAT * Math.PI) / 180)

interface Arm { deg: number; highway: string; lanes?: number }

/** Streets that leave one signal in the directions of `arms`, in degrees clockwise from north; returns each one's approach. */
function approaches(arms: Arm[], mainGreenShare = 0.6) {
  const end = ({ deg }: Arm) => ({ lon: LON + (2 * D * Math.sin((deg * Math.PI) / 180)) / K, lat: LAT + 2 * D * Math.cos((deg * Math.PI) / 180) })
  const net = buildNetwork(
    {
      elements: arms.map((a, i) => ({
        type: 'way', id: i + 1, nodes: [100 + i, 99], geometry: [end(a), { lon: LON, lat: LAT }], tags: { highway: a.highway, name: `R${i}`, lanes: String(a.lanes ?? 2) },
      })),
    } as OverpassResponse,
    bbox,
  )
  const node = net.nodes.findIndex((n) => Math.abs(n.lon - LON) < 1e-9 && Math.abs(n.lat - LAT) < 1e-9)
  const plan = { node, cycleS: 90, mainGreenShare }
  const scenario = applyEdits(net, [{ kind: 'signal', ...plan }])
  const found = signalApproaches(scenario).get(node)!
  return { plan, list: arms.map((_, i) => found.get(net.segments.find((s) => s.name === `R${i}`)!.id)!) }
}

describe('axes d’un feu', () => {
  it('deux rues de même classe ne sont jamais au vert ensemble', () => {
    const { list } = approaches([0, 90, 180, 270].map((deg) => ({ deg, highway: 'tertiary' })))
    expect(list.map((a) => a.start === 0)).toEqual([true, false, true, false])
    expect(list[0].green + list[1].green).toBeCloseTo((90 - SIGNAL_LOST_S) / 90)
  })

  it('à classe égale, l’axe principal est celui qui a le plus de voies', () => {
    const { list } = approaches([0, 90, 180, 270].map((deg) => ({ deg, highway: 'tertiary', lanes: deg % 180 ? 4 : 2 })))
    expect(list.map((a) => a.start === 0)).toEqual([false, true, false, true])
  })

  it('une rue qui change de classe au feu garde le même vert des deux côtés', () => {
    const { list } = approaches([{ deg: 0, highway: 'residential' }, { deg: 90, highway: 'primary' }, { deg: 180, highway: 'residential' }, { deg: 270, highway: 'tertiary' }])
    expect(list.map((a) => a.start === 0)).toEqual([false, true, false, true])
  })

  it('un feu de traverse donne tout le vert principal à sa rue', () => {
    const { list } = approaches([{ deg: 90, highway: 'primary' }, { deg: 270, highway: 'secondary' }])
    expect(list.map((a) => a.start)).toEqual([0, 0])
  })

  it('les deux chaussées d’une rue qui se rejoignent au feu gardent le même vert', () => {
    const { list } = approaches([12, -12, 180].map((deg) => ({ deg, highway: 'primary' })))
    expect(list.map((a) => a.start)).toEqual([0, 0, 0])
    expect(approaches([20, -20, 180].map((deg) => ({ deg, highway: 'primary' }))).list.map((a) => a.start)).toEqual([0, 0, 0])
  })

  it('partage le vert utile entre deux rues qui se croisent, quelles que soient leurs classes et leurs directions', async () => {
    const street = fc.record({ highway: fc.constantFrom('primary', 'secondary', 'tertiary', 'residential'), lanes: fc.constantFrom(2, 4) })
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 179 }), fc.integer({ min: 32, max: 148 }), street, street, fc.constantFrom(0.2, 0.5, 0.8), (turn, angle, a, b, share) => {
        const { plan, list } = approaches([{ deg: turn, ...a }, { deg: turn + angle, ...b }, { deg: turn + 180, ...a }, { deg: turn + angle + 180, ...b }], share)
        expect(list[0]).toEqual(list[2])
        expect(list[1]).toEqual(list[3])
        expect(list[0].green + list[1].green).toBeCloseTo(usableGreen(plan))
      }),
      { numRuns: 300 },
    )
  })
})
