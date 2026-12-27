import { Fragment } from 'react'
import { useStore } from '../state/store'
import { DEFAULT_DEMAND } from '../engine/demand'
import { HCM_SOURCE, vehicleCapacity, type HcmParams as Values, type StopMovement } from '../engine/hcm'
import { inLimits, PARAM_LIMITS } from '../engine/paramLimits'
import { fmt } from './format'

interface Field {
  key: 'baseSaturation' | 'allWayStopFlow' | 'referenceLaneWidthM' | 'parkingManeuversPerHour'
  label: string
  step: number
  help: string
}

const FIELDS: Field[] = [
  {
    key: 'baseSaturation',
    label: 'Débit de saturation de base aux feux (uvp/h par voie)',
    step: 50,
    help: 'Le HCM 2000 donne 1 900 par défaut ; Trafficity garde 1 800, sa valeur d’origine.',
  },
  {
    key: 'allWayStopFlow',
    label: 'Débit d’un arrêt toutes directions (uvp/h par voie)',
    step: 50,
    help: 'Partagé entre les approches du carrefour.',
  },
  {
    key: 'referenceLaneWidthM',
    label: 'Largeur de voie de référence (m)',
    step: 0.1,
    help: 'Facteur de largeur fw = 1 + (W − largeur de référence) / 9, avec W la largeur lue sur OpenStreetMap. Sans largeur connue, fw = 1.',
  },
  {
    key: 'parkingManeuversPerHour',
    label: 'Manœuvres de stationnement par heure le long du trottoir',
    step: 1,
    help: 'Facteur de stationnement fp = (N − 0,1 − 18 × manœuvres / 3 600) / N, au moins 0,05, pour N voies. Sans stationnement sur rue, fp = 1.',
  },
]

const MOVES: { move: StopMovement; label: string }[] = [
  { move: 'left', label: 'Virage à gauche' },
  { move: 'through', label: 'Traversée' },
  { move: 'right', label: 'Virage à droite' },
]

const GAP_LABELS = { criticalGapS: 'créneau critique (s)', followUpS: 'temps de suite (s)' } as const

/** Saturation flows and stop-sign gaps of the Highway Capacity Manual, with the switch for the adjustments that change results. */
export function HcmParams() {
  const params = useStore((s) => s.params)
  const set = useStore((s) => s.set)
  const hcm = params.hcm
  const update = (patch: Partial<Values>) => set({ params: { ...params, hcm: { ...hcm, ...patch } } })
  const setGap = (move: StopMovement, key: keyof typeof GAP_LABELS, value: number) =>
    update({ stopGaps: { ...hcm.stopGaps, [move]: { ...hcm.stopGaps[move], [key]: value } } })
  return (
    <fieldset className="field">
      <legend>Capacité des carrefours (HCM)</legend>
      <label className="check">
        <input type="checkbox" checked={hcm.adjust === 1} onChange={(e) => update({ adjust: e.target.checked ? 1 : 0 })} />
        Appliquer la largeur des voies, le stationnement sur rue et un créneau par mouvement aux arrêts
      </label>
      <span className="note">
        Désactivé par défaut : ces ajustements changent les résultats. Sans eux, chaque mouvement d’une approche à l’arrêt prend un créneau de 6,5 s et un temps
        de suite de 3,5 s.
      </span>
      {FIELDS.map(({ key, label, step, help }) => {
        const limits = PARAM_LIMITS[`hcm.${key}`]
        return (
          <label key={key} className="field">
            {label}
            <input
              type="number"
              min={limits.min}
              max={limits.max}
              step={step}
              value={hcm[key]}
              onChange={(e) => inLimits(e.target.valueAsNumber, limits) && update({ [key]: e.target.valueAsNumber })}
            />
            <span className="note">{help}</span>
          </label>
        )
      })}
      {MOVES.map(({ move, label }) => (
        <Fragment key={move}>
          <div className="field-row">
            {(Object.keys(GAP_LABELS) as (keyof typeof GAP_LABELS)[]).map((key) => {
              const limits = PARAM_LIMITS[`hcm.stopGaps.${move}.${key}`]
              return (
                <label key={key}>
                  {label} depuis la rue secondaire, {GAP_LABELS[key]}
                  <input
                    type="number"
                    min={limits.min}
                    max={limits.max}
                    step={0.1}
                    value={hcm.stopGaps[move][key]}
                    onChange={(e) => inLimits(e.target.valueAsNumber, limits) && setGap(move, key, e.target.valueAsNumber)}
                  />
                </label>
              )
            })}
          </div>
          {/* Below this limit, Harders' formula (`stopCapacity`) rises with the conflicting flow. */}
          {hcm.stopGaps[move].criticalGapS < hcm.stopGaps[move].followUpS / 2 && (
            <span className="note caution" role="status">
              {label} : le créneau critique devrait valoir au moins la moitié du temps de suite. En dessous, la capacité à l’arrêt monte avec le trafic à croiser.
            </span>
          )}
        </Fragment>
      ))}
      <span className="note">
        Avec 10 % de camions comptés chacun pour {params.truckPce} voitures, une voie à {fmt(hcm.baseSaturation)} uvp/h écoule{' '}
        {fmt(vehicleCapacity(hcm.baseSaturation, 0.1, params.truckPce))} véhicules par heure. Les volumes comptent déjà les camions en équivalents voiture :
        aucun facteur de véhicules lourds ne s’applique à la capacité.
      </span>
      <button className="quiet" onClick={() => update(structuredClone(DEFAULT_DEMAND.hcm))}>Valeurs de la source</button>
      <span className="note">
        Valeurs par défaut : {HCM_SOURCE.manual}, {HCM_SOURCE.edition}. Saturation : {HCM_SOURCE.saturation}. Créneaux : {HCM_SOURCE.stopGaps}. Stationnement : {HCM_SOURCE.parking}.
      </span>
    </fieldset>
  )
}
