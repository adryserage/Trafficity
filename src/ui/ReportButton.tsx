import { baseInputs, scenarioInputs } from '../state/actions'
import { activeRun, activeSector, useStore } from '../state/store'
import { useNextAction } from './useNextAction'

export function ReportButton() {
  const next = useNextAction()
  const sector = useStore(activeSector)
  const run = useStore(activeRun)
  const params = useStore((s) => s.params)
  const calibrate = useStore((s) => s.calibrate)
  const set = useStore((s) => s.set)
  if (!sector) return null
  const current = { sectors: [sector], activeId: sector.id, params, calibrate }
  const stale = !run.base || run.running || run.baseInputs !== baseInputs(sector, current) || (sector.edits.length > 0 && run.scenarioInputs !== scenarioInputs(sector, current))
  return (
    <section className="panel-section" aria-labelledby="report-title">
      <h2 id="report-title">Rapport</h2>
      <button className={next === 'report' ? 'primary' : undefined} disabled={stale} onClick={() => set({ reportAt: new Date().toISOString() })}>
        Rapport
      </button>
      {stale && <p className="note">Le rapport est disponible quand les résultats sont calculés et à jour.</p>}
    </section>
  )
}
