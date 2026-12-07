import { Trash2, Undo2, Upload } from './icons'
import { Fragment, useMemo, useRef, useState } from 'react'
import { STOP_MAX_DELAY_S, STOP_MIN_CAPACITY } from '../engine/assign'
import { simulatedShares, surveyFor, surveyTarget } from '../engine/modalSplit'
import { COMMUTE_TARGETS, decayDefaultNote, WORK_TRIP_RULE } from '../engine/commute'
import { ROAD_CLASSES } from '../engine/roadClasses'
import { localDateOf } from '../engine/localDate'
import { describeEdit } from '../engine/report'
import { edgeVolumes } from '../engine/simulate'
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
import { inQuebec } from '../state/tiles'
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
import { fmt, PARKING_KIND } from './format'
import { IdmSettings } from './IdmSettings'
import { Stats } from './Stats'
import { ValueOfTimeParams } from './ValueOfTimeParams'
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
  const hasSectors = useStore((s) => s.sectors.length > 0)
  const busy = useStore((s) => s.job.kind === 'busy')
  const [aboutOpen, setAboutOpen] = useState(false)
  const desktop = '__TAURI_INTERNALS__' in window
  return (
    <>
      <section className="panel-section project-files">
        <button onClick={() => void openProject()}>Ouvrir un projet</button>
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

function JobStatus() {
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
      {run.context !== null && <Progress label="Étape 2 sur 2 : immeubles, commerces et lignes d’autobus" share={run.context} />}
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

  return (
    <section className="panel-section" aria-labelledby="sectors-title">
      <h2 id="sectors-title">Secteurs</h2>
      {picked && (
        <div className="picked">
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
        <p className="empty">Zoomez sur une ville du Québec, puis cliquez une case de la grille pour importer ses rues, ses immeubles, ses lignes d’autobus et ses feux.</p>
      )}
      <ul className="sector-list">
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
      {sectors.length > 1 && (
        <button disabled={busy} onClick={() => void simulateAllSectors()}>
          Simuler tous les secteurs
        </button>
      )}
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
          Cliquez le départ : une intersection, n’importe quel point d’une rue (elle sera coupée) ou un terrain vide. Chaque clic dans le vide ajoute un point de passage. Terminez
          en cliquant une intersection ou une rue, ou par un double-clic ou Entrée pour une rue sans issue. Échap annule.
        </p>
      )}
      {tool === 'reshape' && (
        <p className="note">
          Cliquez les points du nouveau tracé, dans un sens ou dans l’autre. Double-clic ou Entrée pour terminer, Échap pour annuler.{' '}
          <button className="link" onClick={() => set({ tool: 'select', draft: null, reshapeSeg: null })}>
            Annuler
          </button>
        </p>
      )}
      {tool === 'addSignal' && <p className="note">Cliquez une intersection (point blanc), ou un point d’une rue pour un feu de traverse. Échap annule.</p>}
      {tool === 'addStop' && <p className="note">Cliquez le point blanc devant l’approche à arrêter : l’arrêt se pose sur cette approche seulement. Échap annule.</p>}
      {tool === 'moveNode' && <p className="note">Cliquez le nouvel emplacement de l’intersection.</p>}
      {sector.edits.length === 0 ? (
        <p className="empty">Cliquez une rue, une intersection, un feu ou un immeuble sur la carte pour le modifier. Le secteur se recalcule à chaque changement.</p>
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
function Parking() {
  const sector = useStore(activeSector)
  const updateSector = useStore((s) => s.updateSector)
  const lots = sector?.network.parkingLots ?? []
  if (!sector || lots.length === 0) return null
  const setCapacity = (id: number, capacity: number) =>
    updateSector(sector.id, {
      network: {
        ...sector.network,
        parkingLots: lots.map((l) => (l.id === id ? { ...l, capacity, capacityEstimated: false, edited: true } : l)),
      },
    })
  const total = lots.reduce((sum, l) => sum + l.capacity, 0)
  const estimated = lots.filter((l) => l.capacityEstimated).length
  const sorted = [...lots].sort((a, b) => b.capacity - a.capacity)
  return (
    <details className="panel-section">
      <summary>Stationnement hors rue</summary>
      <p className="note">
        {fmt(lots.length)} stationnements, {fmt(total)} places
        {estimated > 0 &&
          `, dont ${fmt(estimated)} à capacité estimée (aire du polygone ÷ 25 m² par place, 2 étages par défaut pour un stationnement étagé ; 0 pour un point sans capacité)`}
        .
      </p>
      <ul className="edit-list">
        {sorted.slice(0, PARKING_ROWS).map((l) => (
          <li key={l.id}>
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
                onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setCapacity(l.id, Math.max(0, Math.round(e.target.valueAsNumber)))}
              />
            </label>
          </li>
        ))}
      </ul>
      {lots.length > PARKING_ROWS && <p className="note">Les {PARKING_ROWS} plus grands sont affichés.</p>}
    </details>
  )
}

function RealData() {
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
      <p className="note">Données ouvertes CC-BY 4.0. Format CSV accepté : lat, lon, heure, vehicules, et en option nom, type, mode (auto, velo, bus ou camion).</p>
    </section>
  )
}

const GTFS_SOURCES = [
  ['STM', 'https://www.stm.info/a-propos/documents-donnees/donnees-ouvertes'],
  ['RTC', 'https://www.rtcquebec.ca/donnees-ouvertes'],
  ['exo et RTL', 'https://www.donneesquebec.ca/recherche/dataset/?res_format=GTFS'],
  ['STL', 'https://stlaval.ca/a-propos/diffusion/donnees-ouvertes'],
] as const

function Timetables() {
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
        Les sociétés ne permettent pas le téléchargement direct depuis un navigateur : téléchargez le zip sur la page officielle, puis importez-le.{' '}
        {GTFS_SOURCES.map(([name, url], i) => (
          <span key={name}>
            {i > 0 && ', '}
            <a href={url} target="_blank" rel="noreferrer">
              {name}
            </a>
          </span>
        ))}
        . Le GTFS peut être celui d’une autre société que celle du secteur : les lignes sans arrêt dans le secteur sont listées plus bas. Un secteur garde un seul horaire : un
        nouvel import remplace le précédent, lignes créées comprises.
      </p>
      {gtfs && (
        <>
          <p className="fit">
            Source : {gtfs.source}, importé le {localDateOf(gtfs.importedAt)}. Journée décrite : {gtfs.serviceDate}. {gtfs.matched} ligne
            {gtfs.matched > 1 ? 's' : ''} reliée{gtfs.matched > 1 ? 's' : ''} à OpenStreetMap, {gtfs.created} créée{gtfs.created > 1 ? 's' : ''} depuis les arrêts.
          </p>
          {gtfs.unmatched.length > 0 && (
            <details>
              <summary>
                {gtfs.unmatched.length} ligne
                {gtfs.unmatched.length > 1 ? 's' : ''} du GTFS sans rue dans ce secteur
              </summary>
              <p className="note">{gtfs.unmatched.join(', ')}</p>
            </details>
          )}
        </>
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
  const series = (label: string, key: 'hourlyProfile' | 'outboundShare' | 'busesPerHour', help: string, min: number, max?: number) => (
    <fieldset className="field">
      <legend>{label}</legend>
      {params[key].map((v, h) => (
        <label key={h} className="field">
          {h} h
          <input
            type="number"
            min={min}
            max={max}
            step={key === 'busesPerHour' ? 1 : 0.01}
            value={v}
            onChange={(e) =>
              Number.isFinite(e.target.valueAsNumber) &&
              update({
                [key]: setHour(params[key], h, clamp(e.target.valueAsNumber, min, max)),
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
      {number('Déplacements par jour pour 100 m² de logement', params.tripsPer100m2Home, (v) => update({ tripsPer100m2Home: v }), 0.1, undefined, { key: 'tripsPer100m2Home' }, 0)}
      {number(
        'Trafic qui entre par les bords (multiplicateur)',
        params.edgeTrafficFactor,
        (v) => update({ edgeTrafficFactor: v }),
        0.1,
        edgeSource ?? undefined,
        { key: 'edgeTrafficFactor' },
        0,
      )}
      {number(
        'Trafic de bord d’une bretelle, part du volume de sa classe',
        params.rampEdgeFactor,
        (v) => update({ rampEdgeFactor: v }),
        0.05,
        'Une bretelle coupée au bord du secteur porte cette part du trafic de bord de sa classe.',
        { key: 'rampEdgeFactor' },
        0,
      )}
      {number(
        'Part du trafic de bord qui traverse le secteur (0 à 1)',
        params.throughShare,
        (v) => update({ throughShare: Math.min(1, Math.max(0, v)) }),
        0.05,
        'Le reste s’arrête dans le secteur. Plus bas, moins de transit dans les rues locales.',
        { key: 'throughShare' },
        0,
        1,
      )}
      {number(
        'Matrice O-D : part dans le secteur à partir de laquelle une zone compte entière (0 à 1)',
        params.odWholeZoneShare,
        (v) => update({ odWholeZoneShare: Math.min(1, Math.max(0, v)) }),
        0.01,
        'Une zone d’enquête qui a au moins cette part de sa surface dans le secteur y compte entière, sans porte : un contour tracé à la main qui dépasse de quelques mètres ne fait pas passer les échanges aux portes sur la matrice. À 1, seule une zone entièrement dans le secteur compte entière.',
        { key: 'odWholeZoneShare' },
        0,
        1,
      )}
      {number(
        'Écart maximal d’un site au recalage (rapport modèle / comptage)',
        params.outlierRatio,
        (v) => update({ outlierRatio: Math.max(1, v) }),
        0.5,
        'Un site modélisé à plus de ce multiple de son comptage (ou à moins de son inverse) est ignoré pour l’heure, tant qu’un autre site reste dans la borne. Un site dont le modèle ou le comptage est nul compte toujours.',
        { key: 'outlierRatio' },
        1,
      )}
      <CommuteDistance />
      <ModalSplit />
      {number(
        'Préférence pour le vélo',
        params.modeConstants.bike,
        (v) => update({ modeConstants: { ...params.modeConstants, bike: v } }),
        0.1,
        'Constante du choix modal. Plus bas, moins de vélo.',
        { key: 'modeConstants', sub: 'bike' },
      )}
      {number('Préférence pour l’autobus', params.modeConstants.transit, (v) => update({ modeConstants: { ...params.modeConstants, transit: v } }), 0.1, undefined, {
        key: 'modeConstants',
        sub: 'transit',
      })}
      {number('Poids d’une minute de trajet', params.timeWeightPerMin, (v) => update({ timeWeightPerMin: v }), 0.01, undefined, { key: 'timeWeightPerMin' }, 0)}
      {number('Vitesse à vélo (km/h)', params.bikeSpeedKmh, (v) => update({ bikeSpeedKmh: v }), 1, undefined, { key: 'bikeSpeedKmh' }, 1)}
      {number('Marche jusqu’à l’arrêt (m)', params.walkAccessM, (v) => update({ walkAccessM: v }), 50, undefined, { key: 'walkAccessM' }, 0)}
      {number(
        'Équivalent voiture d’un camion',
        params.truckPce,
        (v) => update({ truckPce: v }),
        0.1,
        'Un camion charge les liens comme tant de voitures et ralentit celles-ci.',
        { key: 'truckPce' },
        1,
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
        <span className="note">Lue sur OpenStreetMap (traffic_calming). Sans balise, la rue garde sa vitesse. Par défaut 30 km/h, comme en zone scolaire.</span>
      </fieldset>
      {number(
        'Attente à un passage à niveau (s)',
        params.levelCrossingDelayS,
        (v) => update({ levelCrossingDelayS: Math.max(0, v) }),
        5,
        'Délai moyen ajouté à chaque passage à niveau de la rue.',
        { key: 'levelCrossingDelayS' },
      )}
      <ValueOfTimeParams />
      <HcmParams />
      <fieldset className="field">
        <legend>Attraction d’un lieu (poids relatif)</legend>
        {number(
          'Commerce, bureau ou autre service',
          params.attraction.point,
          (v) =>
            update({
              attraction: { ...params.attraction, point: Math.max(0, v) },
            }),
          0.1,
          undefined,
          { key: 'attraction', sub: 'point' },
        )}
        {POLES.map(({ kind, label }) => (
          <Fragment key={kind}>
            {number(
              label,
              params.attraction[kind],
              (v) =>
                update({
                  attraction: { ...params.attraction, [kind]: Math.max(0, v) },
                }),
              0.1,
              undefined,
              { key: 'attraction', sub: kind },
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
                min={0}
                step={0.1}
                value={weight}
                onChange={(e) =>
                  Number.isFinite(e.target.valueAsNumber) &&
                  update({
                    poleProfiles: {
                      ...params.poleProfiles,
                      [kind]: params.poleProfiles[kind].map((w, k) => (k === h ? Math.max(0, e.target.valueAsNumber) : w)),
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
                min={0}
                max={50}
                step={0.5}
                value={Math.round(params.truckShare[c] * 1000) / 10}
                onChange={(e) =>
                  Number.isFinite(e.target.valueAsNumber) &&
                  update({
                    truckShare: {
                      ...params.truckShare,
                      [c]: Math.min(0.5, Math.max(0, e.target.valueAsNumber / 100)),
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
              min={0}
              step={0.1}
              value={factor}
              onChange={(e) =>
                Number.isFinite(e.target.valueAsNumber) &&
                update({
                  truckHourly: params.truckHourly.map((f, k) => (k === h ? Math.max(0, e.target.valueAsNumber) : f)),
                })
              }
            />
          </label>
        ))}
        {resetButton('truckHourly')}
      </fieldset>
      {number(
        'Part de logement d’un bâtiment « autre » (0 à 1)',
        params.otherHomeShare,
        (v) => update({ otherHomeShare: clamp(v, 0, 1) }),
        0.05,
        'Part du poids résidentiel que porte un bâtiment de type autre.',
        { key: 'otherHomeShare' },
        0,
        1,
      )}
      {number(
        'Déclin des déplacements avec la distance (par km)',
        params.distanceDecayPerKm,
        (v) => update({ distanceDecayPerKm: Math.max(0, v) }),
        0.05,
        `Plus haut, les déplacements restent plus courts. ${decayDefaultNote()}.`,
        { key: 'distanceDecayPerKm' },
        0,
      )}
      {number(
        'Taille d’une zone de demande (m)',
        params.zoneSizeM,
        (v) => update({ zoneSizeM: Math.max(10, v) }),
        25,
        'Côté des zones où les bâtiments sont regroupés. Plus petit, plus précis et plus lent.',
        { key: 'zoneSizeM' },
        10,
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
      {series('Poids de chaque heure de la journée (profil des déplacements)', 'hourlyProfile', 'Seule la forme compte : le total quotidien reste celui des poids de lieu.', 0)}
      {series('Part des déplacements qui partent de la maison, par heure (0 à 1)', 'outboundShare', 'Le reste est le retour vers la maison.', 0, 1)}
      {series('Autobus par heure sur une ligne sans horaire GTFS', 'busesPerHour', 'Fréquence par défaut des lignes qui n’ont pas d’horaire importé.', 0)}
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
