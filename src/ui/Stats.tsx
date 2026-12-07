import { MODES, type HourStats, type Mode } from '../engine/types'
import { isGroup } from '../state/group'
import { activeRun, activeSector, useStore } from '../state/store'
import { fmt, fmt1, signed } from './format'

const MODE_LABEL: Record<Mode, string> = { car: 'Voiture', bike: 'Vélo', transit: 'Autobus', truck: 'Camion' }

/** The three modes side by side for the chosen hour, with the change against the current network. */
export function Stats() {
  const run = useStore(activeRun)
  const hour = useStore((s) => s.hour)
  const group = useStore((s) => {
    const unit = activeSector(s)
    return unit !== null && isGroup(unit)
  })
  const base = run.base?.hours[hour]
  const scenario = run.scenario?.hours[hour]
  if (!base) return null
  return <StatsPanel hour={hour} base={base} scenario={scenario} group={group} />
}

/** The panel for one hour; `scenario` set means comparison mode, with one change under each figure. */
export function StatsPanel({ hour, base, scenario, group = false }: { hour: number; base: HourStats; scenario?: HourStats; group?: boolean }) {
  const shown: HourStats = scenario ?? base
  const compare = Boolean(scenario)

  return (
    <section className="panel-section" aria-labelledby="stats-title">
      <h2 id="stats-title">
        À {hour} h {compare ? <span className="muted">scénario comparé au réseau actuel</span> : <span className="muted">réseau actuel</span>}
      </h2>
      <table className="stats">
        <thead>
          <tr>
            <th scope="col">Mode</th>
            <th scope="col">Déplacements</th>
            <th scope="col">Durée moyenne</th>
          </tr>
        </thead>
        <tbody>
          {MODES.map((m) => (
            <tr key={m}>
              <th scope="row">{MODE_LABEL[m]}</th>
              <td>
                {fmt(shown.modes[m].trips)}
                {compare && <Delta value={shown.modes[m].trips - base.modes[m].trips} />}
              </td>
              <td>
                {fmt1(shown.modes[m].avgMinutes)} min
                {compare && <Delta value={shown.modes[m].avgMinutes - base.modes[m].avgMinutes} digits={1} worseWhenUp />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="figures">
        <div>
          <dt>Retard des voitures</dt>
          <dd>
            {fmt1(shown.carDelayHours)} véh.-h
            {compare && <Delta value={shown.carDelayHours - base.carDelayHours} digits={1} worseWhenUp />}
          </dd>
        </div>
        <div>
          <dt>Tronçons saturés</dt>
          <dd>
            {fmt(shown.congestedSlots)}
            {compare && <Delta value={shown.congestedSlots - base.congestedSlots} worseWhenUp />}
          </dd>
        </div>
        <div>
          <dt>Voitures-km</dt>
          <dd>
            {fmt(shown.modes.car.vehKm)}
            {compare && <Delta value={shown.modes.car.vehKm - base.modes.car.vehKm} />}
          </dd>
        </div>
        <div>
          <dt>Camions et camions-km</dt>
          <dd>
            {fmt(shown.modes.truck.trips)} · {fmt(shown.modes.truck.vehKm)}
            {compare && <Delta value={shown.modes.truck.vehKm - base.modes.truck.vehKm} />}
          </dd>
        </div>
        {shown.unservedTrips > 0.5 && (
          <div className="warn">
            <dt>Déplacements impossibles</dt>
            <dd>{fmt(shown.unservedTrips)}</dd>
          </div>
        )}
      </dl>
      <p className="note">
        Déplacements de personnes par heure dans le {group ? 'groupe' : 'secteur'}, y compris le trafic qui le traverse ; pour les camions, ce sont des véhicules. Le retard compte le temps perdu par rapport à la
        circulation libre, attente aux feux comprise.
      </p>
    </section>
  )
}

function Delta({ value, digits = 0, worseWhenUp = false }: { value: number; digits?: number; worseWhenUp?: boolean }) {
  const text = signed(value, digits)
  if (text === '0') return <span className="delta">sans changement</span>
  const worse = worseWhenUp ? value > 0 : false
  const better = worseWhenUp ? value < 0 : false
  return <span className={`delta${worse ? ' worse' : better ? ' better' : ''}`}>{text}</span>
}
