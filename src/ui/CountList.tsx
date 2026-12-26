import { memo } from 'react'
import { countConfidence } from '../engine/countConfidence'
import { activeSector, useStore } from '../state/store'

/** Every count of the sector with its source, date, method and confidence. Memoized: a large CSV is not drawn again at each step of a calculation. */
export const CountList = memo(function CountList() {
  const sites = useStore((s) => activeSector(s)?.sites)
  const rule = useStore((s) => s.params.countConfidence)
  if (!sites?.length) return null
  const now = new Date()
  return (
    <details>
      <summary>Date, source et confiance des comptages</summary>
      <ul className="edit-list count-list" tabIndex={0} aria-label="Date, source et confiance des comptages">
        {sites.map((site) => {
          const c = countConfidence(site, rule, now)
          return (
            <li key={site.id}>
              <strong>{site.name}</strong>
              <span>
                {c.source}, {c.date}. Méthode : {c.method}. Confiance : {c.text}.
              </span>
            </li>
          )
        })}
      </ul>
      <p className="note">La règle se modifie dans « Hypothèses du modèle », section « Confiance des comptages ».</p>
    </details>
  )
})
