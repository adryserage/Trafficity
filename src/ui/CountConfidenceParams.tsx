import { CONFIDENCE_FORMULA, CONFIDENCE_LABELS } from '../engine/countConfidence'
import { decimalComma } from '../engine/decimal'
import { DEFAULT_DEMAND } from '../engine/demand'
import { useStore } from '../state/store'
import { confidenceLimits, confidenceValue, withConfidenceValue } from './assumptions'

/** The rule that gives each count its confidence, every number of it editable. */
export function CountConfidenceParams() {
  const params = useStore((s) => s.params)
  const set = useStore((s) => s.set)
  const rule = params.countConfidence
  const update = (path: string, value: number) => set({ params: { ...params, countConfidence: withConfidenceValue(rule, path, value) } })
  return (
    <fieldset className="field">
      <legend>Confiance des comptages</legend>
      <span className="note">
        Confiance = {CONFIDENCE_FORMULA}. Elle est élevée ou moyenne à partir des seuils ci-dessous, faible sinon. Une année sans jour compte depuis son milieu ; un comptage sans
        date prend le facteur prévu pour ce cas.
      </span>
      {Object.entries(CONFIDENCE_LABELS).map(([path, label]) => {
        const value = confidenceValue(rule, path)
        const byDefault = confidenceValue(DEFAULT_DEMAND.countConfidence, path)
        const { min, max } = confidenceLimits(path)
        return (
          <label key={path} className="field">
            {label}
            <input
              type="number"
              min={min}
              max={max}
              step={path === 'halfLifeYears' ? 0.5 : 0.05}
              value={value}
              onChange={(e) => Number.isFinite(e.target.valueAsNumber) && update(path, e.target.valueAsNumber)}
            />
            <span className="note">
              Par défaut : {decimalComma(byDefault)}{' '}
              {value !== byDefault && (
                <button type="button" className="quiet" onClick={() => update(path, byDefault)}>
                  Rétablir
                </button>
              )}
            </span>
          </label>
        )
      })}
      <span className="note">
        Ces valeurs sont un choix de départ de Trafficity, sans source publiée. Elles changent la confiance affichée à côté des comptages, jamais le calcul du trafic ni le recalage de
        la demande.
      </span>
    </fieldset>
  )
}
