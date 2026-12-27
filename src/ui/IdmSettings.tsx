import { useStore } from '../state/store'
import { DEFAULT_IDM, IDM_SOURCE, type IdmParams } from './idm'

interface Field {
  key: 'timeHeadwayS' | 'maxAccel' | 'comfortDecel' | 'minGapM' | 'delta'
  label: string
  min: number
  max: number
  step: number
}

const FIELDS: Field[] = [
  { key: 'timeHeadwayS', label: 'Intervalle de temps souhaité (s)', min: 0.5, max: 4, step: 0.1 },
  { key: 'maxAccel', label: 'Accélération maximale (m/s²)', min: 0.2, max: 4, step: 0.01 },
  { key: 'comfortDecel', label: 'Décélération confortable (m/s²)', min: 0.5, max: 6, step: 0.01 },
  { key: 'minGapM', label: 'Écart minimal à l’arrêt (m)', min: 0.5, max: 6, step: 0.5 },
  { key: 'delta', label: 'Exposant de l’accélération', min: 1, max: 8, step: 0.5 },
]

/** Settings of the car-following model of the animation. They change how vehicles move, never the computed results. */
export function IdmSettings() {
  const idm = useStore((s) => s.idm)
  const set = useStore((s) => s.set)
  const update = (patch: Partial<IdmParams>) => set({ idm: { ...idm, ...patch } })
  return (
    <details className="panel-section">
      <summary>Conduite des véhicules animés</summary>
      <label className="check">
        <input type="checkbox" checked={idm.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
        Accélérer et freiner selon le modèle IDM
      </label>
      <p className="note">
        Sans le modèle, chaque véhicule garde une vitesse constante sur sa rue. La vitesse désirée est celle du moteur sur chaque tronçon. Le réglage ne change ni les volumes ni les temps calculés.
      </p>
      {FIELDS.map(({ key, label, min, max, step }) => (
        <label key={key} className="field">
          {label}
          <input
            type="number"
            min={min}
            max={max}
            step={step}
            value={idm[key]}
            disabled={!idm.enabled}
            onChange={(e) => e.target.valueAsNumber >= min && e.target.valueAsNumber <= max && update({ [key]: e.target.valueAsNumber })}
          />
        </label>
      ))}
      <button className="quiet" disabled={!idm.enabled} onClick={() => set({ idm: { ...DEFAULT_IDM, enabled: true } })}>
        Valeurs de la source
      </button>
      <p className="note">Valeurs par défaut : {IDM_SOURCE}</p>
    </details>
  )
}
