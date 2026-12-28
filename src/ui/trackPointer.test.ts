import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { arrowFilter } from './roadLayer'
import { trackPointer } from './trackPointer'

/** A map of streets 10 px wide, numbered from the left, that can be shifted sideways. */
function setup(selected: number | null = null) {
  const handlers = new Map<string, ((e: unknown) => void)[]>()
  const fire = (type: string, e: unknown = {}) => handlers.get(type)?.forEach((h) => h(e))
  let shift = 0
  let moving = false
  let filter = arrowFilter(null, selected)
  const map = {
    on: (type: string, h: (e: unknown) => void) => void handlers.set(type, [...(handlers.get(type) ?? []), h]),
    unproject: (p: { x: number }) => ({ lng: p.x + shift, lat: 0 }),
    isMoving: () => moving,
  }
  trackPointer(map as never, (at) => {
    filter = arrowFilter(at && Math.floor(at.lngLat.lng / 10), selected)
  })
  return {
    filter: () => filter,
    mouse: (x: number) => fire('mousemove', { point: { x }, lngLat: map.unproject({ x }) }),
    leave: () => fire('mouseout'),
    touch: () => fire('touchstart'),
    start: () => {
      moving = true
      fire('movestart')
    },
    end: (by: number) => {
      shift += by
      moving = false
      fire('moveend')
    },
  }
}

describe('carte déplacée sous un pointeur immobile', () => {
  it.each([
    ['sans sélection', null],
    ['avec le tronçon 7 choisi', 7],
  ])('efface le survol pendant le déplacement, puis le relit (%s)', (_, selected) => {
    const m = setup(selected)
    m.mouse(5)
    expect(m.filter()).toEqual(arrowFilter(0, selected))
    m.start()
    expect(m.filter()).toEqual(arrowFilter(null, selected))
    m.mouse(6)
    expect(m.filter()).toEqual(arrowFilter(null, selected))
    m.end(30)
    expect(m.filter()).toEqual(arrowFilter(3, selected))
  })

  it('ne survole rien après un déplacement quand la souris est sortie ou que le doigt a remplacé la souris', () => {
    for (const gone of ['leave', 'touch'] as const) {
      const m = setup()
      m.mouse(5)
      m[gone]()
      m.start()
      m.end(30)
      expect(m.filter()).toEqual(arrowFilter(null, null))
    }
  })

  it.each([
    ['sans sélection', null],
    ['avec le tronçon 7 choisi', 7],
    ['avec le tronçon survolé choisi', 0],
  ])('efface le survol dès que le doigt se pose, sans déplacement de la carte (%s)', (_, selected) => {
    const m = setup(selected)
    m.mouse(5)
    expect(m.filter()).toEqual(arrowFilter(0, selected))
    m.touch()
    expect(m.filter()).toEqual(arrowFilter(null, selected))
  })

  it('montre toujours la rue sous le pointeur, quelle que soit la suite de gestes', async () => {
    const step = fc.oneof(fc.record({ mouse: fc.nat(500) }), fc.record({ pan: fc.integer({ min: -200, max: 200 }) }), fc.constantFrom('leave' as const, 'touch' as const))
    await fc.assert(
      fc.property(fc.array(step), fc.option(fc.nat(9)), (steps, selected) => {
        const m = setup(selected)
        let x: number | null = null
        let shift = 0
        for (const s of steps) {
          if (s === 'leave' || s === 'touch') {
            x = null
            m[s]()
          } else if ('mouse' in s) {
            x = s.mouse
            m.mouse(x)
          } else {
            m.start()
            shift += s.pan
            m.end(s.pan)
          }
          expect(m.filter()).toEqual(arrowFilter(x === null ? null : Math.floor((x + shift) / 10), selected))
        }
      }),
    )
  })
})
