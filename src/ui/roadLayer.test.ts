import { featureFilter, createPropertyExpression, latest } from '@maplibre/maplibre-gl-style-spec'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { MapView } from '../state/store'
import { arrowFilter, bikeOpacity, BUILDING_COLORS, buildingColorExpression, CLOSE_ZOOM, colorExpression, PATH_COLOR } from './roadLayer'

const VIEWS = Object.keys({ car: 1, bike: 1, bus: 1, los: 1, delta: 1 } satisfies Record<MapView, 1>) as MapView[]

/** The colour MapLibre computes for a feature. */
function color(expression: unknown, zoom: number, properties: Record<string, unknown>, layer: 'paint_fill' | 'paint_line' = 'paint_fill'): string {
  const spec = (layer === 'paint_fill' ? latest.paint_fill['fill-color'] : latest.paint_line['line-color']) as never
  const compiled = createPropertyExpression(expression, 'paint', spec)
  if (compiled.result === 'error') throw new Error(compiled.value.map((e) => e.message).join(', '))
  const { r, g, b } = compiled.value.evaluate({ zoom }, { type: 3, properties } as never)
  return `#${[r, g, b].map((v: number) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`
}

describe('immeubles', () => {
  const kinds = [...Object.keys(BUILDING_COLORS), 'autre valeur']

  it('ont une seule teinte neutre à l’échelle du secteur', async () => {
    await fc.assert(
      fc.property(fc.double({ min: 10, max: CLOSE_ZOOM, maxExcluded: true, noNaN: true }), fc.constantFrom(...kinds), (zoom, kind) => color(buildingColorExpression(), zoom, { kind }) === BUILDING_COLORS.other),
    )
  })

  it.each(Object.entries(BUILDING_COLORS))('%s reprend sa couleur à partir du zoom proche', (kind, expected) => {
    expect(CLOSE_ZOOM).toBe(16.5)
    expect(color(buildingColorExpression(), CLOSE_ZOOM, { kind })).toBe(expected)
    expect(color(buildingColorExpression(), 20, { kind })).toBe(expected)
  })
})

describe('flèches de sens', () => {
  const shown = (hovered: number | null, selected: number | null, seg: number, lane = 0) =>
    featureFilter(arrowFilter(hovered, selected), 'filter').filter({ zoom: 15 }, { type: 2, properties: { seg, lane } } as never)

  it('n’apparaissent que sur la première voie de la rue survolée ou choisie', async () => {
    const id = fc.option(fc.nat(4))
    await fc.assert(fc.property(id, id, fc.nat(4), fc.nat(2), (hovered, selected, seg, lane) => shown(hovered, selected, seg, lane) === (lane === 0 && (seg === hovered || seg === selected))))
  })

  it.each([
    ['rien', null, null, []],
    ['survol du tronçon 0', 0, null, [0]],
    ['sélection du tronçon 0', null, 0, [0]],
    ['les deux', 1, 2, [1, 2]],
    ['le même', 1, 1, [1]],
  ] as const)('%s', (_, hovered, selected, expected) => {
    expect([0, 1, 2, 3].filter((seg) => shown(hovered, selected, seg))).toEqual(expected)
  })
})

describe('aménagements cyclables', () => {
  it.each(VIEWS)('sont pleins dans la vue Vélos et atténués ailleurs (%s)', (view) => {
    expect(bikeOpacity(view)).toBe(view === 'bike' ? 1 : 0.35)
    const path = color(colorExpression(view), 15, { open: true, path: true, c: 0 }, 'paint_line')
    if (view === 'bike') expect(path).not.toBe(PATH_COLOR)
    else expect(path).toBe(PATH_COLOR)
  })
})
