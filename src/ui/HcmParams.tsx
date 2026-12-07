import { useStore } from '../state/store'
import { DEFAULT_DEMAND } from '../engine/demand'
import { HCM_SOURCE, vehicleCapacity, type HcmParams as Values, type StopMovement } from '../engine/hcm'
import { fmt } from './format'

interface Field {
  key: 'baseSaturation' | 'allWayStopFlow' | 'referenceLaneWidthM' | 'parkingManeuversPerHour'
  label: string
  min: number
  max: number
  step: number
  help: string
}

const FIELDS: Field[] = [
  {
    key: 'baseSaturation',
    label: 'Débit de saturation de base aux feux (uvp/h par voie)',
    min: 100,
    max: 3000,
    step: 50,
    help: 'Le HCM 2000 donne 1 900 par défaut ; Trafficity garde 1 800, sa valeur d’origine.',
  },
  {
    key: 'allWayStopFlow',
    label: 'Débit d’un arrêt toutes directions (uvp/h par voie)',
    min: 100,
    max: 4000,
    step: 50,
    help: 'Partagé entre les approches du carrefour.',
  },
  {
    key: 'referenceLaneWidthM',
    label: 'Largeur de voie de référence (m)',
    min: 2.4,
    max: 4.8,
    step: 0.1,
    help: 'Facteur de largeur fw = 1 + (W − largeur de référence) / 9, avec W la largeur lue sur OpenStreetMap. Sans largeur connue, fw = 1.',
  },
  {
    key: 'parkingManeuversPerHour',
    label: 'Manœuvres de stationnement par heure le long du trottoir',
    min: 0,
    max: 180,
    step: 1,
    help: 'Facteur de stationnement fp = (N − 0,1 − 18 × manœuvres / 3 600) / N, au moins 0,05, pour N voies. Sans stationnement sur rue, fp = 1.',
  },
]

const MOVES: { move: StopMovement; label: string }[] = [
  { move: 'left', label: 'Virage à gauche' },
  { move: 'through', label: 'Traversée' },
  { move: 'right', label: 'Virage à droite' },
]

const GAP_LIMITS = {
  criticalGapS: { label: 'créneau critique (s)', min: 1, max: 15 },
  followUpS: { label: 'temps de suite (s)', min: 1, max: 10 },
} as const

const inRange = (v: number, min: number, max: number) => Number.isFinite(v) && v >= min && v <= max

/** Saturation flows and stop-sign gaps of the Highway Capacity Manual, with the switch for the adjustments that change results. */
export function HcmParams() {
  const params = useStore((s) => s.params)
  const set = useStore((s) => s.set)
  const hcm = params.hcm
  const update = (patch: Partial<Values>) => set({ params: { ...params, hcm: { ...hcm, ...patch } } })
  const setGap = (move: StopMovement, key: keyof typeof GAP_LIMITS, value: number) =>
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
      {FIELDS.map(({ key, label, min, max, step, help }) => (
        <label key={key} className="field">
          {label}
          <input
            type="number"
            min={min}
            max={max}
            step={step}
            value={hcm[key]}
            onChange={(e) => inRange(e.target.valueAsNumber, min, max) && update({ [key]: e.target.valueAsNumber })}
          />
          <span className="note">{help}</span>
        </label>
      ))}
      {MOVES.map(({ move, label }) => (
        <div key={move} className="field-row">
          {(Object.keys(GAP_LIMITS) as (keyof typeof GAP_LIMITS)[]).map((key) => {
            const { label: what, min, max } = GAP_LIMITS[key]
            return (
              <label key={key}>
                {label} depuis la rue secondaire, {what}
                <input
                  type="number"
                  min={min}
                  max={max}
                  step={0.1}
                  value={hcm.stopGaps[move][key]}
                  onChange={(e) => inRange(e.target.valueAsNumber, min, max) && setGap(move, key, e.target.valueAsNumber)}
                />
              </label>
            )
          })}
        </div>
      ))}
      <span className="note">
        Avec 10 % de camions comptés chacun pour {params.truckPce} voitures, une voie à {fmt(hcm.baseSaturation)} uvp/h écoule{' '}
        {fmt(vehicleCapacity(hcm.baseSaturation, 0.1, params.truckPce))} véhicules par heure. Les volumes comptent déjà les camions en équivalents voiture :
        aucun facteur de véhicules lourds ne s’applique à la capacité.
      </span>
      <button onClick={() => update(structuredClone(DEFAULT_DEMAND.hcm))}>Valeurs de la source</button>
      <span className="note">
        Valeurs par défaut : {HCM_SOURCE.manual}, {HCM_SOURCE.edition}. Saturation : {HCM_SOURCE.saturation}. Créneaux : {HCM_SOURCE.stopGaps}. Stationnement : {HCM_SOURCE.parking}.
      </span>
    </fieldset>
  )
}
