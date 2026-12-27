import { Trash2, Undo2, Upload } from './icons'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { STOP_MAX_DELAY_S, STOP_MIN_CAPACITY } from '../engine/assign'
import { decimalComma } from '../engine/decimal'
import { DEFAULT_PARKING_LEVELS, PARKING_M2_PER_SPACE } from '../engine/osm'
import { simulatedShares, surveyFor, surveyTarget } from '../engine/modalSplit'
import { COMMUTE_TARGETS, decayDefaultNote, WORK_TRIP_RULE } from '../engine/commute'
import { ROAD_CLASSES } from '../engine/roadClasses'
import { localDateOf } from '../engine/localDate'
import { describeEdit } from '../engine/report'
import { edgeVolumes } from '../engine/simulate'
import { PARAM_LIMITS } from '../engine/paramLimits'
import { applyEdits } from '../engine/graph'
import { CALMING_KINDS, POLES, type BuildingKind, type DemandParams, type Network, type RoadClass } from '../engine/types'
import {
  calibrateModalSplit,
  importTile,
  loadContext,
  loadCommunityCounts,
  loadCsvCounts,
  loadGtfsFile,
  loadMontrealCounts,
  loadMtmdVolumes,
  loadSignalPlans,
  openProject,
  removeGroup,
  removeGtfs,
  removeSector,
  resetProject,
  saveProject,
  simulateAllSectors,
  baseInputs,
  scenarioInputs,
} from '../state/actions'
import { crossingSummary } from './crossingLayer'
import { checkForUpdate } from '../state/updater'
import { groupsEnabled } from '../state/group'
import { activeRun, activeSector, useStore } from '../state/store'
import { inQuebec, tileKey } from '../state/tiles'
import { About } from './About'
import {
  addLanduse,
  ASSUMPTION_KEYS,
  BUILDING_KIND_LABELS,
  clamp,
  removeLanduse,
  defaultText,
  differsFromDefault,
  renameLanduse,
  resetField,
  resetParams,
  setHour,
  setLanduseKind,
} from './assumptions'
import { isDemo } from '../state/demo'
import { OdImport } from './OdImport'
import { focusFirst, focusLost, mapCanvas } from './focus'
import { fmt, PARKING_KIND } from './format'
import { IdmSettings } from './IdmSettings'
import { Stats } from './Stats'
import { StreetList } from './StreetList'
import { ValueOfTimeParams } from './ValueOfTimeParams'
import { CountConfidenceParams } from './CountConfidenceParams'
import { CountList } from './CountList'
import { HcmParams } from './HcmParams'

export function Sidebar() {
  return (
    <div className="sidebar">
      <header className="brand">
        <h1>Trafficity{isDemo() && <span className="demo-badge"> · démo</span>}</h1>
        <p>Étude de circulation, Québec</p>
      </header>
      <ProjectFiles />
      <JobStatus />
      <Sectors />
      <StreetList />
      <Stats />
      <ReportButton />
      <Changes />
      <RealData />
      <Parking />
      <Timetables />
      <OdImport />
      <Assumptions />
      <IdmSettings />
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
        {desktop && <button onClick={() => void checkForUpdate(true)}>Rechercher une mise à jour</button>}
        <button aria-expanded={aboutOpen} onClick={() => setAboutOpen((open) => !open)}>
          À propos
        </button>
        {/* Disabled while an import runs: it would add its sector back once its download ends. */}
        <button disabled={busy} onClick={() => void resetProject()}>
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
  const set = useStore((s) => s.set)
  return (
    <>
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
    </>
  )
}

export function Sectors() {
  const sectors = useStore((s) => s.sectors)
  const activeId = useStore((s) => s.activeId)
  const picked = useStore((s) => s.pickedTile)
  const job = useStore((s) => s.job)
  const set = useStore((s) => s.set)
  const busy = job.kind === 'busy'
  const block = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  /** Key of the cell whose block is on screen. */
  const offered = useRef<string | null>(null)

  // The block of a cell just picked takes the focus. Gone, it hands it to the sector it imported, else to the map.
  useEffect(() => {
    if (picked) block.current!.focus()
    else if (offered.current && focusLost()) focusFirst(offered.current === activeId ? list.current!.querySelector('[aria-current="true"]') : null, mapCanvas())
    offered.current = picked && tileKey(picked)
  }, [picked]) // eslint-disable-line react-hooks/exhaustive-deps

  // The import disables its own button, which drops the focus: a failed import gives it back to the block.
  useEffect(() => {
    if (!busy && focusLost()) block.current?.focus()
  }, [busy])

  return (
    <section className="panel-section" aria-labelledby="sectors-title">
      <h2 id="sectors-title">Secteurs</h2>
      {picked && (
        <div ref={block} tabIndex={-1} role="group" aria-label="Case choisie" className="picked">
          <p>{inQuebec(picked) ? 'Case de 1 km² choisie sur la carte.' : 'Cette case est hors du Québec. La version 1 couvre la province.'}</p>
          <div className="actions">
            <button className="primary" disabled={busy || !inQuebec(picked)} onClick={() => void importTile(picked)}>
              Importer ce secteur
            </button>
            <button onClick={() => set({ pickedTile: null })}>Annuler</button>
          </div>
        </div>
      )}
      {sectors.length === 0 && !picked && (
        <p className="empty">Zoomez sur une ville du Québec, puis cliquez sur une case de la grille pour importer ses rues, ses immeubles, ses lignes d’autobus et ses feux. Au clavier, sur la carte : les flèches la déplacent (avec Maj, à petits pas), + et − zooment, Entrée choisit la case sous la mire.</p>
      )}
      <ul ref={list} className="sector-list">
        {sectors.map((sc) => (
          <li key={sc.id} className={sc.id === activeId ? 'active' : ''}>
            <button className="sector" onClick={() => set({ activeId: sc.id, selection: null, pickedTile: null })} aria-current={sc.id === activeId}>
              <span className="sector-name">{sc.name}</span>
              <span className="muted">
                {summary(sc.network)}
                {sc.edits.length ? `, ${sc.edits.length} changement${sc.edits.length > 1 ? 's' : ''}` : ''}
              </span>
              {sc.id === activeId && <span className="muted">{crossingSummary(sc.network.crossings)}</span>}
            </button>
            <button className="icon-button" onClick={() => removeSector(sc.id)} aria-label={`Retirer le secteur ${sc.name}`} title={`Retirer le secteur ${sc.name}`}>
              <Trash2 size={16} strokeWidth={1.75} />
            </button>
          </li>
        ))}
      </ul>
      {groupsEnabled() && <Groups />}
    </section>
  )
}

/** Groups of sectors, and the notices of the one under study. */
function Groups() {
  const groups = useStore((s) => s.groups)
  const sectors = useStore((s) => s.sectors)
  const activeId = useStore((s) => s.activeId)
  const set = useStore((s) => s.set)
  if (groups.length === 0) return null
  const notices = groups.find((g) => g.id === activeId)?.notices ?? []
  return (
    <>
      <h3 id="groups-title">Groupes</h3>
      <ul className="sector-list" aria-labelledby="groups-title">
        {groups.map((g) => (
          <li key={g.id} className={g.id === activeId ? 'active' : ''}>
            <button className="sector" onClick={() => set({ activeId: g.id, selection: null, pickedTile: null })} aria-current={g.id === activeId}>
              <span className="sector-name">{g.name}</span>
              <span className="muted">{g.members.map((m) => sectors.find((sc) => sc.id === m)?.name ?? m).join(' · ')}</span>
              <span className="muted">
                {summary(g.network)}
                {g.edits.length ? `, ${g.edits.length} changement${g.edits.length > 1 ? 's' : ''}` : ''}
              </span>
            </button>
            <button onClick={() => removeGroup(g.id)} aria-label={`Défaire le groupe ${g.name}`} title="Les secteurs du groupe restent">
              Défaire
            </button>
          </li>
        ))}
      </ul>
      {notices.length > 0 && (
        <div className="note" role="status">
          <p>Avis sur le groupe actif :</p>
          <ul>
            {notices.map((notice, i) => (
              <li key={i}>{notice}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

function summary(n: Network): string {
  const streets = n.segments.filter((s) => ROAD_CLASSES[s.roadClass].cars).length
  return `${fmt(streets)} tronçons, ${fmt(n.buildings.length)} immeubles, ${n.signals.length} feux, ${(n.stops ?? []).filter((st) => !st.yield).length} arrêts, ${(n.stops ?? []).filter((st) => st.yield).length} cédez-le-passage, ${n.transitLines.length} lignes`
}

function ReportButton() {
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
      <button disabled={stale} onClick={() => set({ reportAt: new Date().toISOString() })}>
        Rapport
      </button>
      {stale && <p className="note">Le rapport est disponible quand les résultats sont calculés et à jour.</p>}
    </section>
  )
}

function Changes() {
  const sector = useStore(activeSector)
  const removeEdit = useStore((s) => s.removeEdit)
  const updateSector = useStore((s) => s.updateSector)
  const tool = useStore((s) => s.tool)
  const set = useStore((s) => s.set)
  if (!sector) return null
  return (
    <section className="panel-section" aria-labelledby="changes-title">
      <h2 id="changes-title">Scénario</h2>
      <div className="actions">
        <button
          aria-pressed={tool === 'addRoad'}
          onClick={() =>
            set({
              tool: tool === 'addRoad' ? 'select' : 'addRoad',
              draft: null,
              pendingNode: null,
              selection: null,
            })
          }
        >
          {tool === 'addRoad' ? 'Annuler la rue' : 'Ajouter une rue'}
        </button>
        <button
          aria-pressed={tool === 'addSignal'}
          onClick={() =>
            set({
              tool: tool === 'addSignal' ? 'select' : 'addSignal',
              draft: null,
              selection: null,
            })
          }
        >
          {tool === 'addSignal' ? 'Annuler le feu' : 'Ajouter un feu'}
        </button>
        <button
          aria-pressed={tool === 'addStop'}
          onClick={() =>
            set({
              tool: tool === 'addStop' ? 'select' : 'addStop',
              draft: null,
              selection: null,
            })
          }
        >
          {tool === 'addStop' ? 'Annuler l’arrêt' : 'Ajouter un arrêt'}
        </button>
      </div>
      {tool === 'addRoad' && (
        <p className="note">
          Cliquez sur le départ : une intersection, n’importe quel point d’une rue (elle sera coupée) ou un terrain vide. Chaque clic dans le vide ajoute un point de passage. Terminez
          en cliquant sur une intersection ou une rue, ou par un double-clic ou Entrée pour une rue sans issue. Au clavier, Espace clique sous la mire. Échap annule.
        </p>
      )}
      {tool === 'reshape' && (
        <p className="note">
          Cliquez pour placer les points du nouveau tracé, dans un sens ou dans l’autre. Au clavier, Espace place un point sous la mire. Double-clic ou Entrée pour terminer, Échap pour annuler.{' '}
          <button className="link" onClick={() => set({ tool: 'select', draft: null, reshapeSeg: null })}>
            Annuler
          </button>
        </p>
      )}
      {tool === 'addSignal' && <p className="note">Cliquez sur une intersection (point blanc), ou sur un point d’une rue pour un feu de traverse. Au clavier, Entrée clique sous la mire. Échap annule.</p>}
      {tool === 'addStop' && <p className="note">Cliquez sur le point blanc devant l’approche à arrêter : l’arrêt se pose sur cette approche seulement. Au clavier, Entrée clique sous la mire. Échap annule.</p>}
      {tool === 'moveNode' && <p className="note">Cliquez sur le nouvel emplacement de l’intersection. Au clavier, Entrée la pose sous la mire. Échap annule.</p>}
      {sector.edits.length === 0 ? (
        <p className="empty">Cliquez sur une rue, une intersection, un feu ou un immeuble de la carte pour le modifier, ou choisissez-les dans « Rues et intersections ». Le secteur se recalcule à chaque changement.</p>
      ) : (
        <>
          <ol className="edit-list">
            {sector.edits.map((edit, i) => (
              <li key={i}>
                <span>{describeEdit(edit, sector.network)}</span>
                <button className="icon-button" onClick={() => removeEdit(i)} aria-label="Annuler ce changement" title="Annuler ce changement">
                  <Undo2 size={16} strokeWidth={1.75} />
                </button>
              </li>
            ))}
          </ol>
          <button onClick={() => updateSector(sector.id, { edits: [] })}>Revenir au réseau actuel</button>
        </>
      )}
    </section>
  )
}

const PARKING_ROWS = 50

/** Car parks read from OpenStreetMap, with the capacity each one uses. A capacity OSM does not give is estimated from the area and can be changed here. */
export function Parking() {
  const sector = useStore(activeSector)
  const updateSector = useStore((s) => s.updateSector)
  const lots = sector?.network.parkingLots ?? []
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
  const sorted = lots.map((lot, index) => ({ lot, index })).sort((a, b) => b.lot.capacity - a.lot.capacity)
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
        {sorted.slice(0, PARKING_ROWS).map(({ lot: l, index }) => (
          <li key={index}>
            <label className="field">
              {PARKING_KIND[l.kind]}
              {l.access && ` (accès : ${l.access})`}
              {l.capacityEstimated && ' · estimée'}
              {l.edited && ' · modifiée'}
              <input
                type="number"
                min={0}
                step={1}
                value={l.capacity}
                onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setCapacity(index, Math.max(0, Math.round(e.target.valueAsNumber)))}
              />
            </label>
          </li>
        ))}
      </ul>
      {lots.length > PARKING_ROWS && <p className="note">Les {PARKING_ROWS} plus grands sont affichés.</p>}
    </details>
  )
}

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
      <p className="note">
        Plans de feux : colonnes longitude, latitude, cycle_s (40 à 150) et vert_principal_pct (20 à 80). Chaque ligne vise le feu le plus proche, à moins de 30 m. Un changement
        par feu : annulez-les un à un dans la liste du scénario.
      </p>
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
      <p className="note">Données ouvertes CC-BY 4.0. Format CSV accepté : lat, lon, heure, vehicules, et en option nom, type, mode (auto, velo, bus ou camion), date (AAAA ou AAAA-MM-JJ).</p>
    </section>
  )
}

const GTFS_SOURCES = [
  ['STM', 'https://www.stm.info/a-propos/documents-donnees/donnees-ouvertes'],
  ['RTC', 'https://www.rtcquebec.ca/donnees-ouvertes'],
  ['exo et RTL', 'https://www.donneesquebec.ca/recherche/dataset/?res_format=GTFS'],
  ['STL', 'https://stlaval.ca/a-propos/diffusion/donnees-ouvertes'],
] as const

export function Timetables() {
  const sector = useStore(activeSector)
  const busy = useStore((s) => s.job.kind === 'busy')
  const file = useRef<HTMLInputElement>(null)
  if (!sector) return null
  const gtfs = sector.network.gtfs
  const lines = sector.network.transitLines
  return (
    <section className="panel-section" aria-labelledby="gtfs-title">
      <h2 id="gtfs-title">Horaires d’autobus (GTFS)</h2>
      <div className="source-list">
        <button disabled={busy} onClick={() => file.current?.click()}>
          <Upload size={16} strokeWidth={1.75} aria-hidden="true" /> Fichier GTFS (.zip) {gtfs && <span className="count">{gtfs.matched + gtfs.created}</span>}
        </button>
        <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={(e) => e.target.files?.[0] && void loadGtfsFile(e.target.files[0])} />
      </div>
      <p className="note">
        Téléchargez le zip sur la page officielle de la société, puis importez-le.{' '}
        {GTFS_SOURCES.map(([name, url], i) => (
          <span key={name}>
            {i > 0 && ', '}
            <a href={url} target="_blank" rel="noreferrer">
              {name}
            </a>
          </span>
        ))}
        . Le GTFS peut être celui d’une autre société que celle du secteur : les lignes sans arrêt dans le secteur sont listées plus bas. Un secteur garde un seul horaire : un
        nouvel import remplace le précédent, lignes créées et horaires préchargés compris.
      </p>
      {gtfs?.origin === 'preload' ? (
        <>
          <p className="fit">
            Horaires chargés automatiquement le {localDateOf(gtfs.importedAt)}, pour chaque société de la case :
          </p>
          {gtfs.agencies ? (
            <ul className="note">
              {gtfs.agencies.map((a) => (
                <li key={a.id}>
                  {a.name}, fichier du {a.fileDate}, journée décrite : {a.serviceDate}. {a.matched} ligne{a.matched > 1 ? 's' : ''} reliée{a.matched > 1 ? 's' : ''} à OpenStreetMap,{' '}
                  {a.created} créée{a.created > 1 ? 's' : ''} depuis les arrêts. {a.attribution}
                </li>
              ))}
            </ul>
          ) : (
            <p className="note">{gtfs.source}</p>
          )}
          <button disabled={busy} onClick={() => removeGtfs(sector.id)}>
            Retirer les horaires préchargés
          </button>
        </>
      ) : (
        gtfs && (
          <p className="fit">
            Source : {gtfs.source}, importé le {localDateOf(gtfs.importedAt)}. Journée décrite : {gtfs.serviceDate}. {gtfs.matched} ligne
            {gtfs.matched > 1 ? 's' : ''} reliée{gtfs.matched > 1 ? 's' : ''} à OpenStreetMap, {gtfs.created} créée{gtfs.created > 1 ? 's' : ''} depuis les arrêts.
          </p>
        )
      )}
      {!gtfs && sector.gtfsRemoved && <p className="note">Horaires préchargés retirés : ils ne reviennent pas seuls. Un fichier GTFS importé en remet.</p>}
      {gtfs && gtfs.unmatched.length > 0 && (
        <details>
          <summary>
            {gtfs.unmatched.length} ligne
            {gtfs.unmatched.length > 1 ? 's' : ''} du GTFS sans rue dans ce secteur
          </summary>
          <p className="note">{gtfs.unmatched.join(', ')}</p>
        </details>
      )}
      {lines.length > 0 && (
        <ul className="note">
          {lines.map((l) => (
            <li key={l.id}>
              {l.ref || l.name} : {l.gtfs ? `${fmtPassages(l.gtfs.passagesByHour)} passages par heure en pointe (GTFS)` : 'fréquence par défaut du modèle'}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const fmtPassages = (byHour: number[]) => Math.round(Math.max(...byHour) * 10) / 10

function ModalSplit() {
  const sector = useStore(activeSector)
  const base = useStore((s) => activeRun(s).base)
  const busy = useStore((s) => s.job.kind === 'busy')
  if (!sector) return null
  const [w, s, e, n] = sector.network.bbox
  const { survey, inside } = surveyFor((w + e) / 2, (s + n) / 2)
  const target = surveyTarget(survey)
  const sim = base ? simulatedShares(base.hours) : null
  const pct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} %`
  return (
    <div className="field">
      <strong>
        Enquête Origine-Destination : {survey.name} {survey.year}
      </strong>
      {!inside && <span className="note">Ce secteur est hors des territoires d’enquête : celle de Québec-Lévis sert par défaut.</span>}
      <table>
        <thead>
          <tr>
            <th />
            <th>Enquête</th>
            <th>Simulé</th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['Auto', 'car'],
              ['Transport en commun', 'transit'],
              ['Vélo et marche', 'bike'],
            ] as const
          ).map(([label, mode]) => (
            <tr key={mode}>
              <td>{label}</td>
              <td>{pct(target[mode])}</td>
              <td>{sim ? pct(sim[mode]) : 'n.d.'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <span className="note">
        Parts renormalisées sur ces trois modes. Le modèle n’a pas de marche : son vélo représente tous les déplacements non motorisés. Source : {survey.source}
      </span>
      <button disabled={busy} onClick={() => void calibrateModalSplit()}>
        Caler les préférences vélo et autobus sur l’enquête
      </button>
    </div>
  )
}

export function Assumptions() {
  const params = useStore((s) => s.params)
  const calibrate = useStore((s) => s.calibrate)
  const neighborRing = useStore((s) => s.neighborRing)
  const network = useStore(activeSector)?.network
  const set = useStore((s) => s.set)
  const update = (patch: Partial<DemandParams>) => set({ params: { ...params, ...patch } })
  const edgeSource = useMemo(() => {
    if (!network) return null
    if (!network.edgeSections) return 'Source des volumes de bord : calcul par classe partout (débits du MTMD non lus pour ce secteur).'
    const volumes = [...edgeVolumes(applyEdits(network, []), params).values()]
    const mtmd = volumes.filter((v) => v.section).length
    return `Source des volumes de bord : DJMA du MTMD / 2 par sens sur ${mtmd} entrée${mtmd > 1 ? 's' : ''}, calcul par classe sur ${volumes.length - mtmd}.`
  }, [network, params])
  const reset = (keys: (keyof DemandParams)[]) => set({ params: resetParams(params, keys) })
  const resetButton = (key: keyof DemandParams, sub?: string) => (
    <span className="note">
      Par défaut : {defaultText(key, sub)}{' '}
      {differsFromDefault(params, key, sub) && (
        <button type="button" onClick={() => set({ params: resetField(params, key, sub) })}>
          Rétablir
        </button>
      )}
    </span>
  )
  const number = (
    label: string,
    value: number,
    onChange: (v: number) => void,
    step = 0.1,
    help?: string,
    def?: { key: keyof DemandParams; sub?: string },
    min?: number,
    max?: number,
  ) => (
    <label className="field">
      {label}
      <input type="number" value={value} step={step} min={min} max={max} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && onChange(e.target.valueAsNumber)} />
      {help && <span className="note">{help}</span>}
      {def && resetButton(def.key, def.sub)}
    </label>
  )
  const series = (label: string, key: 'hourlyProfile' | 'outboundShare' | 'busesPerHour', help: string) => (
    <fieldset className="field">
      <legend>{label}</legend>
      {params[key].map((v, h) => (
        <label key={h} className="field">
          {h} h
          <input
            type="number"
            min={PARAM_LIMITS[key].min}
            max={Number.isFinite(PARAM_LIMITS[key].max) ? PARAM_LIMITS[key].max : undefined}
            step={key === 'busesPerHour' ? 1 : 0.01}
            value={v}
            onChange={(e) =>
              Number.isFinite(e.target.valueAsNumber) &&
              update({
                [key]: setHour(params[key], h, clamp(e.target.valueAsNumber, PARAM_LIMITS[key])),
              })
            }
          />
        </label>
      ))}
      <span className="note">{help}</span>
      {resetButton(key)}
    </fieldset>
  )

  return (
    <details className="panel-section">
      <summary>Hypothèses du modèle</summary>
      <label className="check">
        <input type="checkbox" checked={calibrate} onChange={(e) => set({ calibrate: e.target.checked })} />
        Recaler la demande sur les comptages importés
      </label>
      <label className="check">
        <input type="checkbox" checked={neighborRing} onChange={(e) => set({ neighborRing: e.target.checked })} />
        Charger les 8 cases voisines et lire leurs comptages
        <span className="note">Les cases voisines ne sont pas simulées. Seuls les comptages tout près du bord de la case servent au recalage.</span>
      </label>
      {number(
        'Déplacements par jour pour 100 m² de logement',
        params.tripsPer100m2Home,
        (v) => update({ tripsPer100m2Home: clamp(v, PARAM_LIMITS.tripsPer100m2Home) }),
        0.1,
        undefined,
        { key: 'tripsPer100m2Home' },
        PARAM_LIMITS.tripsPer100m2Home.min,
        PARAM_LIMITS.tripsPer100m2Home.max,
      )}
      {number(
        'Trafic qui entre par les bords (multiplicateur)',
        params.edgeTrafficFactor,
        (v) => update({ edgeTrafficFactor: clamp(v, PARAM_LIMITS.edgeTrafficFactor) }),
        0.1,
        edgeSource ?? undefined,
        { key: 'edgeTrafficFactor' },
        PARAM_LIMITS.edgeTrafficFactor.min,
        PARAM_LIMITS.edgeTrafficFactor.max,
      )}
      {number(
        'Trafic de bord d’une bretelle, part du volume de sa classe',
        params.rampEdgeFactor,
        (v) => update({ rampEdgeFactor: clamp(v, PARAM_LIMITS.rampEdgeFactor) }),
        0.05,
        'Une bretelle coupée au bord du secteur porte cette part du trafic de bord de sa classe.',
        { key: 'rampEdgeFactor' },
        PARAM_LIMITS.rampEdgeFactor.min,
        PARAM_LIMITS.rampEdgeFactor.max,
      )}
      {number(
        'Part du trafic de bord qui traverse le secteur (0 à 1)',
        params.throughShare,
        (v) => update({ throughShare: clamp(v, PARAM_LIMITS.throughShare) }),
        0.05,
        'Le reste s’arrête dans le secteur. Plus bas, moins de transit dans les rues locales.',
        { key: 'throughShare' },
        PARAM_LIMITS.throughShare.min,
        PARAM_LIMITS.throughShare.max,
      )}
      {number(
        'Matrice O-D : part dans le secteur à partir de laquelle une zone compte entière (0 à 1)',
        params.odWholeZoneShare,
        (v) => update({ odWholeZoneShare: clamp(v, PARAM_LIMITS.odWholeZoneShare) }),
        0.01,
        'Une zone d’enquête qui a au moins cette part de sa surface dans le secteur y compte entière, sans porte : un contour tracé à la main qui dépasse de quelques mètres ne fait pas passer les échanges aux portes sur la matrice. À 1, seule une zone entièrement dans le secteur compte entière.',
        { key: 'odWholeZoneShare' },
        PARAM_LIMITS.odWholeZoneShare.min,
        PARAM_LIMITS.odWholeZoneShare.max,
      )}
      {number(
        'Écart maximal d’un site au recalage (rapport modèle / comptage)',
        params.outlierRatio,
        (v) => update({ outlierRatio: clamp(v, PARAM_LIMITS.outlierRatio) }),
        0.5,
        'Un site modélisé à plus de ce multiple de son comptage (ou à moins de son inverse) est ignoré pour l’heure, tant qu’un autre site reste dans la borne. Un site dont le modèle ou le comptage est nul compte toujours.',
        { key: 'outlierRatio' },
        PARAM_LIMITS.outlierRatio.min,
      )}
      <CommuteDistance />
      <ModalSplit />
      {number(
        'Préférence pour le vélo',
        params.modeConstants.bike,
        (v) => update({ modeConstants: { ...params.modeConstants, bike: clamp(v, PARAM_LIMITS.modeConstants) } }),
        0.1,
        'Constante du choix modal. Plus bas, moins de vélo.',
        { key: 'modeConstants', sub: 'bike' },
        PARAM_LIMITS.modeConstants.min,
        PARAM_LIMITS.modeConstants.max,
      )}
      {number(
        'Préférence pour l’autobus',
        params.modeConstants.transit,
        (v) => update({ modeConstants: { ...params.modeConstants, transit: clamp(v, PARAM_LIMITS.modeConstants) } }),
        0.1,
        undefined,
        { key: 'modeConstants', sub: 'transit' },
        PARAM_LIMITS.modeConstants.min,
        PARAM_LIMITS.modeConstants.max,
      )}
      {number(
        'Poids d’une minute de trajet',
        params.timeWeightPerMin,
        (v) => update({ timeWeightPerMin: clamp(v, PARAM_LIMITS.timeWeightPerMin) }),
        0.01,
        undefined,
        { key: 'timeWeightPerMin' },
        PARAM_LIMITS.timeWeightPerMin.min,
        PARAM_LIMITS.timeWeightPerMin.max,
      )}
      {number(
        'Vitesse à vélo (km/h)',
        params.bikeSpeedKmh,
        (v) => update({ bikeSpeedKmh: clamp(v, PARAM_LIMITS.bikeSpeedKmh) }),
        1,
        undefined,
        { key: 'bikeSpeedKmh' },
        PARAM_LIMITS.bikeSpeedKmh.min,
        PARAM_LIMITS.bikeSpeedKmh.max,
      )}
      {number(
        'Marche jusqu’à l’arrêt (m)',
        params.walkAccessM,
        (v) => update({ walkAccessM: clamp(v, PARAM_LIMITS.walkAccessM) }),
        50,
        undefined,
        { key: 'walkAccessM' },
        PARAM_LIMITS.walkAccessM.min,
      )}
      {number(
        'Équivalent voiture d’un camion',
        params.truckPce,
        (v) => update({ truckPce: clamp(v, PARAM_LIMITS.truckPce) }),
        0.1,
        'Un camion charge les liens comme tant de voitures et ralentit celles-ci.',
        { key: 'truckPce' },
        PARAM_LIMITS.truckPce.min,
        PARAM_LIMITS.truckPce.max,
      )}
      <fieldset className="field">
        <legend>Vitesse sur une rue apaisée (km/h)</legend>
        {CALMING_KINDS.map(({ kind, label }) => (
          <label key={kind} className="field">
            {label}
            <input
              type="number"
              min={5}
              step={5}
              value={params.calmingSpeedKmh[kind]}
              onChange={(e) =>
                e.target.valueAsNumber >= 5 &&
                update({
                  calmingSpeedKmh: {
                    ...params.calmingSpeedKmh,
                    [kind]: e.target.valueAsNumber,
                  },
                })
              }
            />
            {resetButton('calmingSpeedKmh', kind)}
          </label>
        ))}
        <span className="note">Lue sur OpenStreetMap (traffic_calming). Sans balise, la rue garde sa vitesse. Par défaut 25 km/h pour un dos d’âne et 30 km/h pour les autres, comme en zone scolaire. Un tronçon à plusieurs ralentisseurs garde celui qui est noté sur la rue, sinon le plus lent aux vitesses par défaut (à égalité, le premier de la liste ci-dessus). Ce choix se fait à l’import.</span>
      </fieldset>
      {number(
        'Attente à un passage à niveau (s)',
        params.levelCrossingDelayS,
        (v) => update({ levelCrossingDelayS: clamp(v, PARAM_LIMITS.levelCrossingDelayS) }),
        5,
        'Délai moyen ajouté à chaque passage à niveau de la rue.',
        { key: 'levelCrossingDelayS' },
        PARAM_LIMITS.levelCrossingDelayS.min,
        PARAM_LIMITS.levelCrossingDelayS.max,
      )}
      <CountConfidenceParams />
      <ValueOfTimeParams />
      <HcmParams />
      <fieldset className="field">
        <legend>Attraction d’un lieu (poids relatif)</legend>
        {number(
          'Commerce, bureau ou autre service',
          params.attraction.point,
          (v) =>
            update({
              attraction: { ...params.attraction, point: clamp(v, PARAM_LIMITS.attraction) },
            }),
          0.1,
          undefined,
          { key: 'attraction', sub: 'point' },
          PARAM_LIMITS.attraction.min,
          PARAM_LIMITS.attraction.max,
        )}
        {POLES.map(({ kind, label }) => (
          <Fragment key={kind}>
            {number(
              label,
              params.attraction[kind],
              (v) =>
                update({
                  attraction: { ...params.attraction, [kind]: clamp(v, PARAM_LIMITS.attraction) },
                }),
              0.1,
              undefined,
              { key: 'attraction', sub: kind },
              PARAM_LIMITS.attraction.min,
              PARAM_LIMITS.attraction.max,
            )}
          </Fragment>
        ))}
        <span className="note">Sans type dans OpenStreetMap, un lieu garde le poids du commerce.</span>
      </fieldset>
      {POLES.map(({ kind, label }) => (
        <fieldset key={kind} className="field">
          <legend>Rythme des déplacements : {label.toLowerCase()} (poids par heure)</legend>
          {params.poleProfiles[kind].map((weight, h) => (
            <label key={h} className="field">
              {h} h
              <input
                type="number"
                min={PARAM_LIMITS.poleProfiles.min}
                step={0.1}
                value={weight}
                onChange={(e) =>
                  Number.isFinite(e.target.valueAsNumber) &&
                  update({
                    poleProfiles: {
                      ...params.poleProfiles,
                      [kind]: params.poleProfiles[kind].map((w, k) => (k === h ? clamp(e.target.valueAsNumber, PARAM_LIMITS.poleProfiles) : w)),
                    },
                  })
                }
              />
            </label>
          ))}
          {resetButton('poleProfiles', kind)}
        </fieldset>
      ))}
      <p className="note">
        Pointes : une école ou un cégep attire surtout à l’entrée (7 h à 9 h) et à la sortie des classes (15 h à 17 h), un hôpital répartit ses déplacements sur la journée avec de
        légères pointes aux changements de quart. Seule la forme compte : le total quotidien reste celui du poids de lieu.
      </p>
      <fieldset className="field">
        <legend>Part de camions par type de rue (% des véhicules)</legend>
        {(Object.keys(ROAD_CLASSES) as RoadClass[])
          .filter((c) => ROAD_CLASSES[c].cars)
          .map((c) => (
            <label key={c} className="field">
              {ROAD_CLASSES[c].label}
              <input
                type="number"
                min={PARAM_LIMITS.truckShare.min * 100}
                max={PARAM_LIMITS.truckShare.max * 100}
                step={0.5}
                value={Math.round(params.truckShare[c] * 1000) / 10}
                onChange={(e) =>
                  Number.isFinite(e.target.valueAsNumber) &&
                  update({
                    truckShare: {
                      ...params.truckShare,
                      [c]: clamp(e.target.valueAsNumber / 100, PARAM_LIMITS.truckShare),
                    },
                  })
                }
              />
              {resetButton('truckShare', c)}
            </label>
          ))}
      </fieldset>
      <fieldset className="field">
        <legend>Facteur horaire de la part de camions (1 = part du type de rue)</legend>
        {params.truckHourly.map((factor, h) => (
          <label key={h} className="field">
            {h} h
            <input
              type="number"
              min={PARAM_LIMITS.truckHourly.min}
              step={0.1}
              value={factor}
              onChange={(e) =>
                Number.isFinite(e.target.valueAsNumber) &&
                update({
                  truckHourly: params.truckHourly.map((f, k) => (k === h ? clamp(e.target.valueAsNumber, PARAM_LIMITS.truckHourly) : f)),
                })
              }
            />
          </label>
        ))}
        {resetButton('truckHourly')}
      </fieldset>
      {number(
        'Surface de plancher maximale comptée par immeuble (m²)',
        params.maxBuildingFloorM2,
        (v) => update({ maxBuildingFloorM2: clamp(v, PARAM_LIMITS.maxBuildingFloorM2) }),
        100_000,
        'Au-delà, la demande ne compte que ce maximum : un nombre d’étages erroné dans OpenStreetMap ne fausse plus les débits sans limite.',
        { key: 'maxBuildingFloorM2' },
        PARAM_LIMITS.maxBuildingFloorM2.min,
        PARAM_LIMITS.maxBuildingFloorM2.max,
      )}
      {number(
        'Part de logement d’un bâtiment « autre » (0 à 1)',
        params.otherHomeShare,
        (v) => update({ otherHomeShare: clamp(v, PARAM_LIMITS.otherHomeShare) }),
        0.05,
        'Part du poids résidentiel que porte un bâtiment de type autre.',
        { key: 'otherHomeShare' },
        PARAM_LIMITS.otherHomeShare.min,
        PARAM_LIMITS.otherHomeShare.max,
      )}
      {number(
        'Déclin des déplacements avec la distance (par km)',
        params.distanceDecayPerKm,
        (v) => update({ distanceDecayPerKm: clamp(v, PARAM_LIMITS.distanceDecayPerKm) }),
        0.05,
        `Plus haut, les déplacements restent plus courts. ${decayDefaultNote()}.`,
        { key: 'distanceDecayPerKm' },
        PARAM_LIMITS.distanceDecayPerKm.min,
      )}
      {number(
        'Taille d’une zone de demande (m)',
        params.zoneSizeM,
        (v) => update({ zoneSizeM: clamp(v, PARAM_LIMITS.zoneSizeM) }),
        25,
        'Côté des zones où les bâtiments sont regroupés. Plus petit, plus précis et plus lent.',
        { key: 'zoneSizeM' },
        PARAM_LIMITS.zoneSizeM.min,
      )}
      <fieldset className="field">
        <legend>Type donné à un bâtiment sans type, selon le landuse</legend>
        {Object.entries(params.landuseKinds).map(([landuse, kind]) => (
          <div key={landuse} className="field">
            <input
              type="text"
              aria-label="Valeur landuse"
              defaultValue={landuse}
              onBlur={(e) => {
                const next = renameLanduse(params.landuseKinds, landuse, e.target.value)
                if (next === params.landuseKinds) e.target.value = landuse
                else update({ landuseKinds: next })
              }}
            />
            <select
              aria-label={`Type pour ${landuse}`}
              value={kind}
              onChange={(e) =>
                update({
                  landuseKinds: setLanduseKind(params.landuseKinds, landuse, e.target.value as BuildingKind),
                })
              }
            >
              {(Object.keys(BUILDING_KIND_LABELS) as BuildingKind[]).map((k) => (
                <option key={k} value={k}>
                  {BUILDING_KIND_LABELS[k]}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                update({
                  landuseKinds: removeLanduse(params.landuseKinds, landuse),
                })
              }
            >
              Retirer
            </button>
          </div>
        ))}
        <button type="button" onClick={() => update({ landuseKinds: addLanduse(params.landuseKinds) })}>
          Ajouter une ligne
        </button>
        <span className="note">Un bâtiment « building=yes » dans une zone de ce landuse prend le type choisi. Sans ligne, il reste « autre ».</span>
        {resetButton('landuseKinds')}
      </fieldset>
      {series('Poids de chaque heure de la journée (profil des déplacements)', 'hourlyProfile', 'Seule la forme compte : le total quotidien reste celui des poids de lieu.')}
      {series('Part des déplacements qui partent de la maison, par heure (0 à 1)', 'outboundShare', 'Le reste est le retour vers la maison.')}
      {series('Autobus par heure sur une ligne sans horaire GTFS', 'busesPerHour', 'Fréquence par défaut des lignes qui n’ont pas d’horaire importé.')}
      <button type="button" onClick={() => reset(ASSUMPTION_KEYS)}>
        Rétablir toutes les hypothèses
      </button>
      <p className="note">
        Camions : les rues interdites (hgv=no, limite de poids sous 10 t) leur sont fermées, les routes de camionnage leur coûtent 20 % de moins. Journée de semaine type. Autobus :
        une ligne importée du GTFS garde sa fréquence et son temps de parcours planifié ; les autres suivent la fréquence par défaut du modèle (8 passages par heure en pointe). Arrêt : capacité minimale de {STOP_MIN_CAPACITY} uvp/h et délai plafonné à {STOP_MAX_DELAY_S} s par véhicule.
      </p>
    </details>
  )
}

const kmFmt = (km: number) => (Math.round(km * 10) / 10).toString().replace('.', ',')

/** Simulated median work-trip distance of the open sector, next to the 2021 census median of each city. */
function CommuteDistance() {
  const run = useStore(activeRun)
  const simulated = run.base?.workDistance
  return (
    <div className="field">
      <span>Distance des déplacements de travail</span>
      <span className="note">
        {simulated ? `Simulée dans ce secteur : médiane ${kmFmt(simulated.medianKm)} km, moyenne ${kmFmt(simulated.meanKm)} km.` : 'Aucune simulation pour ce secteur.'}
      </span>
      <ul className="note">
        {COMMUTE_TARGETS.map((t) => (
          <li key={t.city} title={t.source}>
            {t.city} (recensement 2021) : médiane {kmFmt(t.medianKm)} km
          </li>
        ))}
      </ul>
      <span className="note">
        Source : {COMMUTE_TARGETS[0].source}. Médiane de la ville, interpolée dans la tranche de 5 à 6,9 km (le tableau publie des tranches). {WORK_TRIP_RULE} Un secteur de 1 km ne contient pas de trajets aussi longs : la comparaison vaut pour un secteur étendu à la ville.
      </span>
    </div>
  )
}
