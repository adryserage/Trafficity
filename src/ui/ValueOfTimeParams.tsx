import { PARAM_LIMITS } from '../engine/paramLimits'
import { useStore } from '../state/store'
import { type ValueOfTimeParams as Values } from '../engine/types'
import { vehicleValuePerHour, VOT_SOURCE } from '../engine/valueOfTime'
import { clamp } from './assumptions'

const FIELDS: { key: keyof Values; label: string; step: number; help?: string }[] = [
  { key: 'driverPerHour', label: 'Valeur d’une heure de conducteur ($/h)', step: 0.5 },
  { key: 'passengerPerHour', label: 'Valeur d’une heure de passager ($/h)', step: 0.5 },
  {
    key: 'carCostPerKm',
    label: 'Coût par kilomètre d’une voiture ($/km)',
    step: 0.05,
    help: 'À 0, les voitures suivent le chemin le plus rapide. Au-dessus, elles évitent aussi les détours : plus le temps vaut cher, moins un kilomètre pèse.',
  },
]

/** Value of a car's time and the cost of its distance: they weigh the route cars take and price the delay of a scenario. */
export function ValueOfTimeParams() {
  const params = useStore((s) => s.params)
  const set = useStore((s) => s.set)
  const value = params.valueOfTime
  return (
    <fieldset className="field">
      <legend>Valeur du temps des voitures</legend>
      {FIELDS.map(({ key, label, step, help }) => (
        <label key={key} className="field">
          {label}
          <input
            type="number"
            min={PARAM_LIMITS.valueOfTime.min}
            value={value[key]}
            step={step}
            onChange={(e) => Number.isFinite(e.target.valueAsNumber) && set({ params: { ...params, valueOfTime: { ...value, [key]: clamp(e.target.valueAsNumber, PARAM_LIMITS.valueOfTime) } } })}
          />
          {help && <span className="note">{help}</span>}
        </label>
      ))}
      <span className="note">Une heure de voiture vaut {vehicleValuePerHour(value).toFixed(2).replace('.', ',')} $ avec ses occupants moyens.</span>
      <span className="note">
        Valeurs par défaut : {VOT_SOURCE.guide}, {VOT_SOURCE.edition}. {VOT_SOURCE.table}. Dollars de {VOT_SOURCE.dollarsOf}.
      </span>
    </fieldset>
  )
}
