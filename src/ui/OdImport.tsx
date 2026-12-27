import { useMemo, useRef } from 'react'
import { odTotals } from '../engine/od'
import { studyCells } from '../engine/studyArea'
import { localDateOf } from '../engine/localDate'
import { referenceZones } from '../engine/simulate'
import { loadOdFile, removeOd } from '../state/actions'
import { activeSector, useStore } from '../state/store'
import { fmt, fmt1 } from './format'
import { Upload } from './icons'

const SHOWN_PURPOSES = 10
const SHOWN_PARTS = 10

/** Import, summary and removal of the active sector's Origin-Destination matrix. */
export function OdImport() {
  const sector = useStore(activeSector)
  const busy = useStore((s) => s.job.kind === 'busy')
  const params = useStore((s) => s.params)
  const file = useRef<HTMLInputElement>(null)
  const network = sector?.network
  const od = sector?.od
  // Same zones and same split as the reference run: the totals are the trips the computation uses.
  const totals = useMemo(() => (network && od ? odTotals(referenceZones(network, params), od, studyCells(network), params.odWholeZoneShare) : null), [network, od, params])
  if (!sector) return null
  const purposes = totals?.purposes ?? []
  const more = purposes.length - SHOWN_PURPOSES
  const parts = totals?.parts ?? []
  const moreParts = parts.length - SHOWN_PARTS

  return (
    <section className="panel-section" aria-labelledby="od-title">
      <h2 id="od-title">Matrice Origine-Destination</h2>
      <div className="source-list">
        <button disabled={busy} onClick={() => file.current?.click()}>
          <Upload size={16} strokeWidth={1.75} aria-hidden="true" /> {od ? 'Remplacer la matrice (JSON)' : 'Importer une matrice (JSON)'}
        </button>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void loadOdFile(f)
          }}
        />
      </div>
      <details>
        <summary>Format de la matrice</summary>
        <p className="note">
          Fichier JSON au format trafficity-od, 20 Mo au plus : zones avec leur contour en longitude et latitude, puis lignes origine, destination, heure (0 à 23),
          motif, mode et nombre de déplacements.
        </p>
      </details>
      <details>
        <summary>Comment la matrice entre dans le calcul</summary>
        <p className="note">
          Chaque cellule de demande suit la zone d’enquête qui contient son centre. Entre deux cellules couvertes, la matrice remplace le modèle heure par heure, puis le
          choix modal du modèle répartit les personnes entre voiture, vélo et autobus. Une zone plus grande que le secteur n’y garde que la part de sa surface située
          dans le secteur, à chaque bout d’un déplacement ; le reste de la zone compte comme l’extérieur. Une zone dont la part dans le secteur atteint le
          seuil des hypothèses du modèle, ici {fmt1(params.odWholeZoneShare * 100)} %, y compte entière, sans porte. Une zone hors du secteur passe par la porte ouverte la plus
          proche, le reste d’une zone coupée par les portes ouvertes situées dans la zone, et seuls les conducteurs y comptent. Le trafic qui traverse le secteur reste
          au modèle.
        </p>
      </details>
      {od && totals ? (
        <>
          <p className="fit">
            Source : {od.source}. Enquête {od.year}, importée le {localDateOf(od.importedAt)}. {fmt(od.zones.length)} zone{od.zones.length > 1 ? 's' : ''},{' '}
            {fmt(od.rows.length)} ligne{od.rows.length > 1 ? 's' : ''}.
          </p>
          <p className="note">
            Motifs : {purposes.slice(0, SHOWN_PURPOSES).join(', ')}
            {more > 0 ? ` et ${more} autre${more > 1 ? 's' : ''}` : ''}.
          </p>
          <p className="note">
            Utilisés par jour sur le réseau de référence : {fmt(totals.persons)} déplacements entre cellules du secteur, {fmt(totals.cars)} voitures avec
            l’extérieur. Écartés : {fmt(totals.ignored)} déplacements qui touchent les cellules du secteur (marche, autres modes, déplacements dans une même
            cellule, échanges avec l’extérieur autrement qu’en voiture ou sans porte ouverte, zones du secteur sans immeuble).
          </p>
          {parts.length > 0 ? (
            <p className="note">
              Zones plus grandes que le secteur, part gardée (sous le seuil de {fmt1(params.odWholeZoneShare * 100)} %) :{' '}
              {parts
                .slice(0, SHOWN_PARTS)
                .map((p) => `${p.id} ${fmt1(p.part * 100)} %`)
                .join(', ')}
              {moreParts > 0 ? ` et ${moreParts} autre${moreParts > 1 ? 's' : ''}` : ''}.
            </p>
          ) : null}
          <button className="quiet" disabled={busy} onClick={() => removeOd(sector.id)}>Retirer la matrice</button>
        </>
      ) : (
        <p className="note">Sans matrice, toute la demande vient du modèle gravitaire, d’après les immeubles du secteur.</p>
      )}
    </section>
  )
}
