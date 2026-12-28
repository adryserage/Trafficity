import * as fc from 'fast-check'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { MapView } from '../state/store'
import { CROSSING_COLORS, CROSSWALK_SWATCH, pointLegend, SIGNAL_COLORS, type PointLayer } from './pointLayers'
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })

const { LegendBody } = await import('./MapControls')
const { bikeOpacity, PATH_COLOR } = await import('./roadLayer')

/** Every map tab; the Record type fails to compile when a tab is added and not listed here. */
const VIEWS = Object.keys({ car: 1, bike: 1, bus: 1, los: 1, delta: 1 } satisfies Record<MapView, 1>) as MapView[]

const SIGNAL = 'Feu de circulation'
const CROSSINGS = ['Passage piéton (bandes sur la chaussée)', 'Passage piéton hors d’une rue']
const LABELS: Record<PointLayer, string[]> = { signals: [SIGNAL], crossings: CROSSINGS }

/** Point layers the map draws (MapView.tsx): signals in every view, crossings only when the box is ticked. */
const drawnLayers = (showCrossings: boolean): PointLayer[] => (showCrossings ? ['signals', 'crossings'] : ['signals'])

const render = (view: MapView, showCrossings: boolean) => renderToStaticMarkup(<LegendBody view={view} showCrossings={showCrossings} />)

describe('légende de la carte', () => {
  it.each(VIEWS)('montre les feux dans l’onglet %s', (view) => {
    const html = render(view, false)
    expect(html).toContain(SIGNAL)
    expect(html).toContain(`background:${SIGNAL_COLORS.fill};border-color:${SIGNAL_COLORS.stroke}`)
  })

  it.each(VIEWS)('montre les aménagements cyclables comme la carte dans l’onglet %s', (view) => {
    const html = render(view, false)
    for (const kind of ['bike-lane', 'bike-track']) expect(html).toContain(`class="${kind}" style="opacity:${bikeOpacity(view)}"`)
    expect(html.includes('Piste hors rue')).toBe(view !== 'bike')
    expect(html.includes(`background:${PATH_COLOR}`)).toBe(view !== 'bike')
  })

  it('montre les deux passages piétons, avec le zoom, quand la case est cochée', () => {
    const html = render('car', true)
    expect(html).toContain(`background:${CROSSWALK_SWATCH};border-color:${CROSSING_COLORS.stroke}`)
    expect(html).toContain(`background:${CROSSING_COLORS.bar};border-color:${CROSSING_COLORS.stroke}`)
    for (const label of CROSSINGS) expect(html).toContain(label)
    expect(html).toContain('zoom 17')
  })

  it('retire les passages piétons quand la case est décochée', () => {
    const html = render('car', false)
    for (const label of CROSSINGS) expect(html).not.toContain(label)
    expect(html).not.toContain('zoom 17')
  })

  it('a une entrée par couche de points dessinée, et aucune pour une couche absente', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...VIEWS), fc.boolean(), (view, showCrossings) => {
        const html = render(view, showCrossings)
        const drawn = drawnLayers(showCrossings)
        const entries = pointLegend(showCrossings)
        return (
          (Object.keys(LABELS) as PointLayer[]).every((layer) => LABELS[layer].every((label) => html.includes(label) === drawn.includes(layer))) &&
          entries.every((e) => drawn.includes(e.layer))
        )
      }),
    )
  })
})
