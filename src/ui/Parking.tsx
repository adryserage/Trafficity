import { useMemo } from 'react'
import { decimalComma } from '../engine/decimal'
import { DEFAULT_PARKING_LEVELS, PARKING_M2_PER_SPACE } from '../engine/osm'
import { activeSector, useStore } from '../state/store'
import { fmt, PARKING_KIND } from './format'
import { NumberInput } from './NumberInput'

const PARKING_ROWS = 50

/** Car parks read from OpenStreetMap, with the capacity each one uses. A capacity OSM does not give is estimated from the area and can be changed here. */
export function Parking() {
  const sector = useStore(activeSector)
  const updateSector = useStore((s) => s.updateSector)
  const lots = sector?.network.parkingLots ?? []
  // The largest first, as imported: sorted again at each key, the `2` of `200` would send the field being typed out of the list.
  const order = useMemo(() => lots.map((_, index) => index).sort((a, b) => lots[b].capacity - lots[a].capacity), [sector?.id, sector?.network.importedAt, lots.length]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!sector || lots.length === 0) return null
  // A car park is named by its place in the list: an OSM node and an OSM way can carry the same id.
  const setCapacity = (index: number, capacity: number) =>
    updateSector(sector.id, {
      network: {
        ...sector.network,
        parkingLots: lots.map((l, i) => (i === index ? { ...l, capacity, capacityEstimated: false, edited: true } : l)),
      },
    })
  // Finite capacities can still add up past the largest number.
  const total = Math.min(Number.MAX_VALUE, lots.reduce((sum, l) => sum + l.capacity, 0))
  const estimated = lots.filter((l) => l.capacityEstimated).length
  return (
    <details className="panel-section">
      <summary>Stationnement hors rue</summary>
      <p className="note">
        {fmt(lots.length)} stationnement{lots.length > 1 ? 's' : ''}, {fmt(total)} place{Math.round(total) > 1 ? 's' : ''}
        {estimated > 0 &&
          `, dont ${fmt(estimated)} à capacité estimée (aire du polygone ÷ ${decimalComma(PARKING_M2_PER_SPACE)} m² par place, ${decimalComma(DEFAULT_PARKING_LEVELS)} étages par défaut pour un stationnement étagé ; 0 pour un point sans capacité)`}
        .
      </p>
      <ul className="edit-list">
        {order.slice(0, PARKING_ROWS).map((index) => [lots[index], index] as const).map(([l, index]) => (
          <li key={index}>
            <label className="field">
              {PARKING_KIND[l.kind]}
              {l.access && ` (accès : ${l.access})`}
              {l.capacityEstimated && ' · estimée'}
              {l.edited && ' · modifiée'}
              <NumberInput min={0} step={1} value={l.capacity} onValue={(value) => setCapacity(index, Math.round(value))} />
            </label>
          </li>
        ))}
      </ul>
      {lots.length > PARKING_ROWS && <p className="note">Les {PARKING_ROWS} plus grands sont affichés.</p>}
    </details>
  )
}
