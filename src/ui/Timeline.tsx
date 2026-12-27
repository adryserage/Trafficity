import { Pause, Play } from './icons'
import { useState } from 'react'
import { activeRun, useStore } from '../state/store'
import { fmt1 } from './format'

const HEIGHT = 64
/** Simulated seconds per real second. ×1 is real time. */
const SPEEDS = [0.5, 1, 2, 5, 10, 30]

/** Hours each key moves by. */
const HOUR_KEYS: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }

/** The day hour by hour: car delay on the current network and in the scenario. Click an hour to show it on the map. */
export function Timeline() {
  const run = useStore(activeRun)
  const hour = useStore((s) => s.hour)
  const playing = useStore((s) => s.playing)
  const speed = useStore((s) => s.speed)
  const set = useStore((s) => s.set)
  const [hovered, setHovered] = useState<number | null>(null)
  const base = run.base?.hours ?? null
  const scenario = run.scenario?.hours ?? null
  const max = Math.max(1, ...(base ?? []).map((h) => h.carDelayHours), ...(scenario ?? []).map((h) => h.carDelayHours))
  const delays = (h: number) => (base ? `${fmt1(base[h].carDelayHours)} véh.-h${scenario ? ` actuel, ${fmt1(scenario[h].carDelayHours)} avec le scénario` : ''}` : null)
  const shown = hovered ?? hour

  return (
    <div className="timeline">
      <div className="playback">
        <button className="icon-button" onClick={() => set({ playing: !playing })} aria-label={playing ? 'Arrêter les véhicules' : 'Animer les véhicules'} title={playing ? 'Arrêter les véhicules' : 'Animer les véhicules'}>
          {playing ? <Pause size={18} strokeWidth={1.75} /> : <Play size={18} strokeWidth={1.75} />}
        </button>
        <label className="speed">
          Vitesse
          <select value={speed} onChange={(e) => set({ speed: Number(e.target.value) })}>
            {SPEEDS.map((v) => (
              <option key={v} value={v}>
                ×{String(v).replace('.', ',')}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="timeline-body">
        <div className="timeline-head">
          <span>Retard des voitures par heure</span>
          {scenario && (
            <span className="legend-inline">
              <i className="swatch base" aria-hidden="true" /> Réseau actuel <i className="swatch scenario" aria-hidden="true" /> Scénario
            </span>
          )}
          {base && (
            <span className="readout">
              {shown} h : {delays(shown)}
            </span>
          )}
        </div>
        <div
          className="hours"
          role="slider"
          tabIndex={0}
          aria-label="Heure affichée"
          aria-valuemin={0}
          aria-valuemax={23}
          aria-valuenow={hour}
          aria-valuetext={base ? `${hour} h, retard des voitures : ${delays(hour)}` : `${hour} h`}
          onKeyDown={(e) => {
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? 23 : e.key in HOUR_KEYS ? (hour + HOUR_KEYS[e.key] + 24) % 24 : null
            if (next === null) return
            e.preventDefault()
            set({ hour: next })
          }}
          onMouseLeave={() => setHovered(null)}
        >
          {Array.from({ length: 24 }, (_, h) => {
            const b = base ? (base[h].carDelayHours / max) * HEIGHT : 0
            const s = scenario ? (scenario[h].carDelayHours / max) * HEIGHT : 0
            return (
              <div key={h} className={`hour${h === hour ? ' current' : ''}`} onClick={() => set({ hour: h })} onMouseEnter={() => setHovered(h)}>
                <span className="bars" style={{ height: HEIGHT }}>
                  <span className="bar base" style={{ height: Math.max(b, base ? 1 : 0) }} />
                  {scenario && <span className="bar scenario" style={{ height: Math.max(s, 1) }} />}
                </span>
                <span className="hour-label">{h % 3 === 0 ? h : ''}</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
