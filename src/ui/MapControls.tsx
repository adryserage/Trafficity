import { useState } from 'react'
import { activeRun, useStore, type MapView } from '../state/store'
import { readLegendOpen, writeLegendOpen } from './legendPref'
import { CROSSINGS_MIN_ZOOM, pointLegend } from './pointLayers'
import { bikeOpacity, BUILDING_COLORS, BUILDING_LABELS, legend, PATH_COLOR } from './roadLayer'

const VIEWS: { id: MapView; label: string; title: string }[] = [
  { id: 'car', label: 'Voitures', title: 'Charge des voitures par rapport à la capacité' },
  { id: 'bike', label: 'Vélos', title: 'Vélos par heure' },
  { id: 'bus', label: 'Autobus', title: 'Autobus par heure' },
  { id: 'los', label: 'Niveau de service', title: 'Niveau de service (A à F) des approches avec feux ou arrêts, selon le délai moyen par véhicule' },
  { id: 'delta', label: 'Écart', title: 'Voitures par heure : scénario moins réseau actuel' },
]

/** View switch and legend, over the bottom-left corner of the map, above the timeline. */
export function MapControls() {
  const view = useStore((s) => s.view)
  const set = useStore((s) => s.set)
  const showCrossings = useStore((s) => s.showCrossings)
  const run = useStore(activeRun)
  const hasScenario = Boolean(run.scenario)
  const [legendOpen, setLegendOpen] = useState(readLegendOpen)

  return (
    <div className="map-controls">
      <div className="segmented-buttons" role="radiogroup" aria-label="Ce que montrent les couleurs des rues">
        {VIEWS.map((v) => (
          <label key={v.id}>
            <input
              type="radio"
              name="view"
              checked={view === v.id}
              disabled={v.id === 'delta' && !hasScenario}
              title={v.id === 'delta' && !hasScenario ? 'Faites un changement au réseau pour comparer.' : v.title}
              onChange={() => set({ view: v.id })}
            />
            {v.label}
          </label>
        ))}
      </div>
      <label className="layer-toggle" title={`Passages piétons importés d’OpenStreetMap, visibles à partir du zoom ${CROSSINGS_MIN_ZOOM}`}>
        <input type="checkbox" checked={showCrossings} onChange={(e) => set({ showCrossings: e.target.checked })} /> Passages piétons
      </label>
      <details
        className="legend"
        open={legendOpen}
        onToggle={(e) => {
          const open = e.currentTarget.open
          setLegendOpen(open)
          writeLegendOpen(open)
        }}
      >
        <summary>Légende</summary>
        <LegendBody view={view} showCrossings={showCrossings} />
      </details>
    </div>
  )
}

/** Legend content for one view; the point entries follow the layers the map draws. */
export function LegendBody({ view, showCrossings }: { view: MapView; showCrossings: boolean }) {
  const current = VIEWS.find((v) => v.id === view)!
  return (
    <>
      <p>{current.title}</p>
      <ul>
        {legend(view).map((step) => (
          <li key={step.label}>
            <i style={{ background: step.color }} aria-hidden="true" />
            {step.label}
          </li>
        ))}
        <li>
          <i className="closed" aria-hidden="true" />
          Rue fermée dans le scénario
        </li>
      </ul>
      <p>Points</p>
      <ul>
        {pointLegend(showCrossings).map((entry) => (
          <li key={entry.label}>
            <i className="dot" style={{ background: entry.fill, borderColor: entry.stroke }} aria-hidden="true" />
            {entry.label}
          </li>
        ))}
      </ul>
      {showCrossings && <p className="muted">Passages piétons visibles à partir du zoom {CROSSINGS_MIN_ZOOM}.</p>}
      <p>Aménagements cyclables</p>
      <ul>
        <li>
          <i className="bike-lane" style={{ opacity: bikeOpacity(view) }} aria-hidden="true" />
          Bande cyclable
        </li>
        <li>
          <i className="bike-track" style={{ opacity: bikeOpacity(view) }} aria-hidden="true" />
          Piste séparée
        </li>
        {/* In the bike view, these paths take the colour of their volume, like the streets. */}
        {view !== 'bike' && (
          <li>
            <i style={{ background: PATH_COLOR }} aria-hidden="true" />
            Piste hors rue
          </li>
        )}
      </ul>
      <p>Immeubles (couleurs visibles en zoomant)</p>
      <ul>
        {(Object.keys(BUILDING_COLORS) as (keyof typeof BUILDING_COLORS)[]).map((k) => (
          <li key={k}>
            <i className="square" style={{ background: BUILDING_COLORS[k] }} aria-hidden="true" />
            {BUILDING_LABELS[k]}
          </li>
        ))}
      </ul>
    </>
  )
}
