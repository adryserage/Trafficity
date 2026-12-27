import { Upload } from './icons'
import { useRef } from 'react'
import { loadCommunityCounts, loadCsvCounts, loadMontrealCounts, loadMtmdVolumes, loadSignalPlans } from '../state/actions'
import { activeRun, activeSector, useStore } from '../state/store'
import { CountList } from './CountList'

export function RealData() {
  const sector = useStore(activeSector)
  const run = useStore(activeRun)
  const busy = useStore((s) => s.job.kind === 'busy')
  const file = useRef<HTMLInputElement>(null)
  const plans = useRef<HTMLInputElement>(null)
  if (!sector) return null
  const bySource = (src: string) => sector.sites.filter((s) => s.source === src).length
  const fits = run.base?.fits ?? []
  const gehs = fits.flatMap((f) => (f.geh ?? []).filter((g): g is number => g !== null))
  const good = gehs.filter((g) => g < 5).length
  const truckGehs = fits.flatMap((f) => (f.gehTruck ?? []).filter((g): g is number => g !== null))
  const truckGood = truckGehs.filter((g) => g < 5).length

  return (
    <section className="panel-section" aria-labelledby="data-title">
      <h2 id="data-title">Comptages réels</h2>
      <div className="source-list">
        <button disabled={busy} onClick={() => void loadMontrealCounts()}>
          Ville de Montréal, intersections {bySource('montreal') > 0 && <span className="count">{bySource('montreal')}</span>}
        </button>
        <button disabled={busy} onClick={() => void loadMtmdVolumes()}>
          Ministère des Transports, DJMA {bySource('mtmd') > 0 && <span className="count">{bySource('mtmd')}</span>}
        </button>
        <button disabled={busy} onClick={() => loadCommunityCounts()}>
          Communauté, comptages vérifiés {bySource('communaute') > 0 && <span className="count">{bySource('communaute')}</span>}
        </button>
        <button disabled={busy} onClick={() => file.current?.click()}>
          <Upload size={16} strokeWidth={1.75} aria-hidden="true" /> Fichier CSV {bySource('csv') > 0 && <span className="count">{bySource('csv')}</span>}
        </button>
        <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => e.target.files?.[0] && void loadCsvCounts(e.target.files[0])} />
      </div>
      <details>
        <summary>Format du fichier CSV de comptages</summary>
        <p className="note">Format CSV accepté : lat, lon, heure, vehicules, et en option nom, type, mode (auto, velo, bus ou camion), date (AAAA ou AAAA-MM-JJ).</p>
      </details>
      <CountList />
      <div className="source-list">
        <button disabled={busy} onClick={() => plans.current?.click()}>
          <Upload size={16} strokeWidth={1.75} aria-hidden="true" /> Importer des plans de feux (CSV)
        </button>
        <input
          ref={plans}
          type="file"
          accept=".csv,text/csv"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void loadSignalPlans(f)
          }}
        />
      </div>
      <details>
        <summary>Format des plans de feux</summary>
        <p className="note">
          Plans de feux : colonnes longitude, latitude, cycle_s (40 à 150) et vert_principal_pct (20 à 80). Chaque ligne vise le feu le plus proche, à moins de 30 m. Un changement
          par feu : annulez-les un à un dans la liste du scénario.
        </p>
      </details>
      {gehs.length > 0 && (
        <p className="fit">
          <strong>{Math.round((good / gehs.length) * 100)} %</strong> des comptages horaires ont un GEH sous 5 ({good} sur {gehs.length}). La pratique courante vise 85 %.
        </p>
      )}
      {truckGehs.length > 0 && (
        <p className="fit">
          Camions (codes 15 et 16 comptés à part) : <strong>{Math.round((truckGood / truckGehs.length) * 100)} %</strong> des comptages horaires ont un GEH sous 5 ({truckGood} sur{' '}
          {truckGehs.length}).
        </p>
      )}
      <p className="note">Données ouvertes CC-BY 4.0.</p>
    </section>
  )
}
