import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { loadContext, openProject, resetProject, saveProject, saveUnreadable, simulateAllSectors } from '../state/actions'
import { checkForUpdate } from '../state/updater'
import { activeRun, activeSector, useStore, type SidebarTab } from '../state/store'
import { isDemo } from '../state/demo'
import { About } from './About'
import { OdImport } from './OdImport'
import { IdmSettings } from './IdmSettings'
import { Stats } from './Stats'
import { StreetList } from './StreetList'
import { Sectors } from './Sectors'
import { ReportButton } from './ReportButton'
import { Changes } from './Scenario'
import { Parking } from './Parking'
import { RealData } from './RealData'
import { Timetables } from './Timetables'
import { Assumptions } from './AssumptionsPanel'
import { TABS, nextTab } from './sidebarTabs'

/** The left panel: project and progress at the top, then one tab per step of the work. */
export function Sidebar() {
  const tab = useStore((s) => s.tab)
  const set = useStore((s) => s.set)
  const hasSector = useStore((s) => activeSector(s) !== null)
  const onKeyDown = (e: KeyboardEvent) => {
    const next = nextTab(tab, e.key)
    if (!next) return
    e.preventDefault()
    set({ tab: next })
    document.getElementById(`tab-${next}`)?.focus()
  }
  const noSector = !hasSector && <p className="panel-section empty">Importez d’abord un secteur dans l’onglet Secteur.</p>
  return (
    <div className="sidebar">
      <div className="sidebar-top">
        <header className="brand">
          <h1>
            <img src="/favicon.svg" alt="" width="22" height="22" />
            Trafficity{isDemo() && <span className="demo-badge"> · démo</span>}
          </h1>
          <p>Étude de circulation, Québec</p>
        </header>
        <ProjectFiles />
        <JobStatus />
      </div>
      <div className="segmented-buttons sidebar-tabs" role="tablist" aria-label="Étapes de l’étude" onKeyDown={onKeyDown}>
        {TABS.map(({ id, label }) => (
          <button key={id} id={`tab-${id}`} role="tab" aria-selected={tab === id} aria-controls={`panel-${id}`} tabIndex={tab === id ? 0 : -1} onClick={() => set({ tab: id })}>
            {label}
          </button>
        ))}
      </div>
      <Panel id="secteur">
        <Sectors />
        <StreetList />
      </Panel>
      <Panel id="scenario">
        {noSector}
        <Changes />
      </Panel>
      <Panel id="resultats">
        {noSector}
        {/* Before the figures, whose comparison would push it off the screen. */}
        <ReportButton />
        <Stats />
      </Panel>
      <Panel id="donnees">
        {noSector}
        <RealData />
        <Timetables />
        <OdImport />
        <Parking />
        <Assumptions />
        <IdmSettings />
      </Panel>
    </div>
  )
}

/** The content of one tab. It stays mounted while hidden, so that open blocks and typed values survive a change of tab. */
function Panel({ id, children }: { id: SidebarTab; children: ReactNode }) {
  const hidden = useStore((s) => s.tab !== id)
  return (
    <div className="sidebar-panel" id={`panel-${id}`} role="tabpanel" aria-labelledby={`tab-${id}`} tabIndex={0} hidden={hidden}>
      {children}
    </div>
  )
}

export function ProjectFiles() {
  const sectorCount = useStore((s) => s.sectors.length)
  const hasSectors = sectorCount > 0
  const busy = useStore((s) => s.job.kind === 'busy')
  const [aboutOpen, setAboutOpen] = useState(false)
  const desktop = '__TAURI_INTERNALS__' in window
  return (
    <>
      <section className="panel-section project-files">
        {/* Disabled while a job runs, like the reset below: it would write in the project opened. */}
        <button disabled={busy} onClick={() => void openProject()}>
          Ouvrir un projet
        </button>
        {!isDemo() && (
          <button disabled={!hasSectors} onClick={() => void saveProject()}>
            Enregistrer sous…
          </button>
        )}
        {desktop && <button className="quiet" onClick={() => void checkForUpdate(true)}>Rechercher une mise à jour</button>}
        <button className="quiet" aria-expanded={aboutOpen} onClick={() => setAboutOpen((open) => !open)}>
          À propos
        </button>
        {/* Disabled while an import runs: it would add its sector back once its download ends. */}
        <button className="quiet" disabled={busy} onClick={() => void resetProject()}>
          Tout réinitialiser
        </button>
        {/* Here rather than under the list of sectors, which runs off the screen once there are a few. */}
        {sectorCount > 1 && (
          <button disabled={busy} onClick={() => void simulateAllSectors()} title="Calcule chaque secteur dont les résultats manquent ou ne suivent plus ses données">
            Recalculer tous les secteurs
          </button>
        )}
      </section>
      {aboutOpen && <About onClose={() => setAboutOpen(false)} />}
    </>
  )
}

function Progress({ label, share }: { label: string; share: number | null }) {
  const pct = share === null ? null : Math.round(share * 100)
  return (
    <div className="status" role="status">
      <div className="progress-text">
        <span>{label}</span>
        {pct !== null && <strong>{pct} %</strong>}
      </div>
      <div className="progress" aria-hidden="true">
        <span style={{ width: pct === null ? '30%' : `${pct}%` }} className={pct === null ? 'indeterminate' : ''} />
      </div>
    </div>
  )
}

export function JobStatus() {
  const job = useStore((s) => s.job)
  const run = useStore(activeRun)
  const activeId = useStore((s) => s.activeId)
  const failedContext = useStore((s) => activeSector(s)?.contextFailed === true)
  const unreadable = useStore((s) => s.unreadable)
  const animationFailed = useStore((s) => s.animationFailed)
  const set = useStore((s) => s.set)
  return (
    <>
      {unreadable && (
        <div className="status error" role="alert">
          <span>Le projet enregistré dans ce navigateur n’a pas pu être lu.</span>
          <button className="link" onClick={() => void saveUnreadable()}>Enregistrer une copie</button>
          <button className="link" onClick={() => set({ unreadable: false })}>Fermer</button>
        </div>
      )}
      {job.kind === 'busy' && <Progress label={job.label} share={job.share} />}
      {job.kind === 'failed' && (
        <div className="status error" role="alert">
          <span>{job.message}</span>
          <button className="link" onClick={() => set({ job: { kind: 'idle' } })}>
            Fermer
          </button>
        </div>
      )}
      {run.context !== null && <Progress label={run.contextWait ?? 'Étape 2 sur 2 : immeubles, commerces et lignes d’autobus'} share={run.contextWait ? null : run.context} />}
      {run.neighbors && <Progress label={`Cases voisines : ${run.neighbors.done} sur ${run.neighbors.total}`} share={run.neighbors.total ? run.neighbors.done / run.neighbors.total : 1} />}
      {run.running && <Progress label="Simulation de la journée, heure par heure" share={run.progress} />}
      {run.warning && <div className="status" role="status">{run.warning}</div>}
      {activeId && failedContext && (
        <div className="status error" role="alert">
          <span>{run.error?.startsWith('Immeubles') ? run.error : 'Immeubles et lignes d’autobus non chargés'}</span>
          <button className="link" onClick={() => void loadContext(activeId)}>Réessayer</button>
        </div>
      )}
      {run.error && !(failedContext && run.error.startsWith('Immeubles')) && <div className="status error" role="alert">{run.error}</div>}
      {animationFailed && <div className="status error" role="alert">L’animation des véhicules n’est pas disponible pour ce résultat. Les autres résultats restent affichés. Rechargez la page pour retrouver l’animation.</div>}
    </>
  )
}
