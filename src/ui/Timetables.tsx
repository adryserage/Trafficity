import { Upload } from './icons'
import { useRef } from 'react'
import { localDateOf } from '../engine/localDate'
import { loadGtfsFile, removeGtfs } from '../state/actions'
import { activeSector, useStore } from '../state/store'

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
          <button className="quiet" disabled={busy} onClick={() => removeGtfs(sector.id)}>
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
        <details>
          <summary>
            {lines.length} ligne{lines.length > 1 ? 's' : ''} d’autobus dans ce secteur
          </summary>
          <ul className="note">
            {lines.map((l) => (
              <li key={l.id}>
                {l.ref || l.name} : {l.gtfs ? `${fmtPassages(l.gtfs.passagesByHour)} passages par heure en pointe (GTFS)` : 'fréquence par défaut du modèle'}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

const fmtPassages = (byHour: number[]) => Math.round(Math.max(...byHour) * 10) / 10
