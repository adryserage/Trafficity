import { Fragment, useMemo } from 'react'
import { STOP_MAX_DELAY_S, STOP_MIN_CAPACITY } from '../engine/assign'
import { simulatedShares, surveyFor, surveyTarget } from '../engine/modalSplit'
import { COMMUTE_TARGETS, decayDefaultNote, WORK_TRIP_RULE } from '../engine/commute'
import { ROAD_CLASSES } from '../engine/roadClasses'
import { edgeVolumes } from '../engine/simulate'
import { PARAM_LIMITS } from '../engine/paramLimits'
import { applyEdits } from '../engine/graph'
import { CALMING_KINDS, POLES, type BuildingKind, type DemandParams, type RoadClass } from '../engine/types'
import { calibrateModalSplit } from '../state/actions'
import { activeRun, activeSector, useStore } from '../state/store'
import { addLanduse, ASSUMPTION_KEYS, BUILDING_KIND_LABELS, clamp, removeLanduse, defaultText, differsFromDefault, renameLanduse, resetField, resetParams, setHour, setLanduseKind } from './assumptions'
import { ValueOfTimeParams } from './ValueOfTimeParams'
import { CountConfidenceParams } from './CountConfidenceParams'
import { HcmParams } from './HcmParams'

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
        <button type="button" className="quiet" onClick={() => set({ params: resetField(params, key, sub) })}>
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
      <button type="button" className="quiet" onClick={() => reset(ASSUMPTION_KEYS)}>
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
