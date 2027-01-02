import { X } from './icons'
import { useEffect, useRef, useState } from 'react'
import { defaultSignal, MAX_LEFT_PHASE, SIGNAL_LOST_S, signalApproaches, usableGreen, type ScenarioNetwork } from '../engine/graph'
import { BIKE_INFRA, ROAD_CLASSES } from '../engine/roadClasses'
import { turnLanesOf } from '../engine/turnLanes'
import type { BikeInfra, Direction, ParkingSide, RunResult, Segment } from '../engine/types'
import { RIGHT_ON_RED_RED_SHARE, LEFT_CRITICAL_GAP_S, LEFT_FOLLOW_UP_S } from '../engine/assign'
import { MONTREAL_GRID_ROTATION_DEG } from '../engine/counts'
import { onIslandOfMontreal, rightOnRedDefault } from '../engine/rules'
import { activeRun, activeSector, scenarioNetwork, useStore } from '../state/store'
import { closingEdit } from '../state/sameTarget'
import { capacityUse, DELAY_THRESHOLDS, intersectionService, SERVICE_LEVELS, type ServiceLevel } from '../engine/service'
import { focusFirst, focusLost, mapCanvas } from './focus'
import { fmt, fmt1, PARKING_SIDE, PARKING_SOURCE, SIGNAL_SOURCE, streetName } from './format'
import { approachesOf, carSegmentsByNode, signOnApproach } from './controlHandles'
import { NumberInput } from './NumberInput'
import { noteTarget, noteText, noteUrl, type NoteTarget } from './osmNote'
import { withParking } from './parkingEdit'
import { BUILDING_LABELS, LOS_COLORS } from './roadLayer'
import { approachSign, firstSignedApproach, removeLabel, stopControlKind, type ApproachSign } from './stopControl'

const SPEEDS = [20, 30, 40, 50, 60, 70, 80, 90, 100]

/** Details and changes for the selected street, intersection or building. */
export function Inspector() {
  const sector = useStore(activeSector)
  const selection = useStore((s) => s.selection)
  const run = useStore(activeRun)
  const hour = useStore((s) => s.hour)
  const set = useStore((s) => s.set)
  const net = sector && scenarioNetwork(sector)
  const card = useRef<HTMLElement>(null)
  /** What had the focus when the card opened; null while the card is closed. */
  const origin = useRef<Element | null>(null)
  const open = Boolean(net && selection)

  // Each choice makes a new selection object, so a change made in the card leaves the focus where it is.
  useEffect(() => {
    if (open) {
      // Choosing another element replaces the card, and the focus it held is lost: the origin stays the first one.
      if (!card.current!.contains(document.activeElement) && !(origin.current && focusLost())) origin.current = document.activeElement
      card.current!.focus()
    } else if (origin.current) {
      if (focusLost()) focusFirst(origin.current, mapCanvas())
      origin.current = null
    }
  }, [open, selection])

  if (!net || !selection) return null

  return (
    // The key gives each element a fresh card: scrolled to the top, sections folded, description empty.
    <aside key={`${sector!.id}:${selection.kind}:${selection.id}`} ref={card} tabIndex={-1} className="inspector" aria-labelledby="inspector-title">
      <button className="icon-button close" onClick={() => set({ selection: null })} aria-label="Fermer la fiche" title="Fermer la fiche">
        <X size={18} strokeWidth={1.75} />
      </button>
      {selection.kind === 'segment' && <SegmentCard net={net} id={selection.id} run={run.scenario ?? run.base} base={run.base} hour={hour} />}
      {selection.kind === 'node' && <NodeCard net={net} id={selection.id} run={run.scenario ?? run.base} base={run.base} hour={hour} />}
      {selection.kind === 'building' && <BuildingCard net={net} id={selection.id} />}
      <ReportError target={noteTarget(sector!.network, net, selection)} />
    </aside>
  )
}

function SegmentCard({ net, id, run, base, hour }: { net: ScenarioNetwork; id: number; run: RunResult | null; base: RunResult | null; hour: number }) {
  const addEdit = useStore((s) => s.addEdit)
  const set = useStore((s) => s.set)
  const sector = useStore(activeSector)
  const truckPce = useStore((s) => s.params.truckPce)
  const sg = net.segments[id]
  if (!sg) return null
  const parking = sg.parking
  const setParking = (side: 'left' | 'right', value: ParkingSide) => {
    if (!sector) return
    useStore.getState().updateSector(sector.id, { network: withParking(sector.network, sg, side, value) })
  }
  const cars = ROAD_CLASSES[sg.roadClass].cars
  const direction: Direction = sg.lanesForward > 0 && sg.lanesBackward > 0 ? 'both' : sg.lanesForward > 0 ? 'forward' : 'backward'
  const lanes = Math.max(sg.lanesForward, sg.lanesBackward)
  const row = (slot: number, label: string) => {
    if (!run) return null
    const car = run.car[hour][slot] ?? 0
    const use = capacityUse(run, hour, slot, truckPce)
    const before = base && run !== base && slot < base.nSlots ? base.car[hour][slot] : null
    return (
      <tr key={slot}>
        <th scope="row">{label}</th>
        <td>{fmt(car)}{before !== null && <span className="delta">{car - before >= 0 ? '+' : '−'}{fmt(Math.abs(car - before))}</span>}</td>
        <td>{use !== null ? `${fmt(use * 100)} %` : 'n/d'}</td>
        <td>{fmt(run.bike[hour][slot] ?? 0)}</td>
        <td>{fmt(run.bus[hour][slot] ?? 0)}</td>
      </tr>
    )
  }

  return (
    <>
      <h2 id="inspector-title">{streetName(sg)}</h2>
      <p className="muted">
        {ROAD_CLASSES[sg.roadClass].label}, {fmt(sg.lengthM)} m{sg.added ? ', ajoutée au scénario' : ''}
        {sg.status === 'closed' ? '. Fermée dans ce scénario.' : '.'}
        {sg.trucks === 'banned' && ' Interdite aux camions (OpenStreetMap : hgv=no ou limite de poids).'}
        {((sg.busLanesForward ?? 0) > 0 || (sg.busLanesBackward ?? 0) > 0) && ` Voie réservée aux autobus (OpenStreetMap) : ${sg.busLanesForward ?? 0} dans le sens du tracé, ${sg.busLanesBackward ?? 0} en sens inverse, déjà retirées des voies pour voitures.`}
        {sg.trucks === 'route' && ' Route de camionnage : les camions la préfèrent.'}
        {sg.laneWidthM !== undefined && ` Voies de ${fmt1(sg.laneWidthM)} m de large (OpenStreetMap).`}
      </p>
      {run && (
        <table className="stats compact">
          <thead>
            <tr>
              <th scope="col">À {hour} h</th>
              <th scope="col">Voit.</th>
              <th scope="col">Capacité</th>
              <th scope="col">Vélos</th>
              <th scope="col">Bus</th>
            </tr>
          </thead>
          <tbody>
            {(sg.lanesForward > 0 || !cars) && row(id * 2, 'Sens du tracé')}
            {(sg.lanesBackward > 0 || !cars) && row(id * 2 + 1, 'Sens inverse')}
          </tbody>
        </table>
      )}

      <div className="actions">
        {sg.status === 'open' ? (
          <button onClick={() => addEdit({ kind: 'close', segId: sg.ref })}>Fermer la rue</button>
        ) : (
          <button onClick={() => reopen(sg.ref)}>Rouvrir la rue</button>
        )}
      </div>

      {cars && (
        <>
          <fieldset className="segmented">
            <legend>Sens de circulation</legend>
            {(['both', 'forward', 'backward'] as Direction[]).map((d) => (
              <label key={d}>
                <input type="radio" name="direction" checked={direction === d} onChange={() => addEdit({ kind: 'direction', segId: sg.ref, direction: d })} />
                {d === 'both' ? 'Double sens' : d === 'forward' ? 'Sens unique, tracé' : 'Sens unique, inverse'}
              </label>
            ))}
          </fieldset>
          <label className="field">
            Limite de vitesse
            <select value={sg.speedKmh} onChange={(e) => addEdit({ kind: 'speed', segId: sg.ref, speedKmh: Number(e.target.value) })}>
              {[...new Set([...SPEEDS, sg.speedKmh])].sort((a, b) => a - b).map((v) => (
                <option key={v} value={v}>{v} km/h</option>
              ))}
            </select>
          </label>

          <details className="card-section">
            <summary>Voies et virages</summary>
            <label className="field">
              Voies par sens
              <span className="stepper">
                <button aria-label="Retirer une voie" disabled={lanes <= 1} onClick={() => addEdit({ kind: 'lanes', segId: sg.ref, lanes: lanes - 1 })}>−</button>
                <output>{lanes}</output>
                <button aria-label="Ajouter une voie" disabled={lanes >= Math.max(lanes, ROAD_CLASSES[sg.roadClass].maxLanes)} onClick={() => addEdit({ kind: 'lanes', segId: sg.ref, lanes: lanes + 1 })}>+</button>
              </span>
            </label>
            {lanes >= ROAD_CLASSES[sg.roadClass].maxLanes && (
              <p className="note">Une {ROAD_CLASSES[sg.roadClass].label.toLowerCase()} n’a pas l’emprise pour plus de voies. Changez le type de rue pour en ajouter.</p>
            )}
            {([true, false] as const).map((forward) =>
              (forward ? sg.lanesForward : sg.lanesBackward) > 0 ? <TurnLanesRow key={String(forward)} sg={sg} forward={forward} /> : null,
            )}
          </details>
          <details className="card-section">
            <summary>Vélo et stationnement</summary>
            <label className="field">
              Aménagement cyclable
              <select
                value={sg.bike}
                disabled={!ROAD_CLASSES[sg.roadClass].bikeAllowed || sg.ramp}
                onChange={(e) => addEdit({ kind: 'bike', segId: sg.ref, bike: e.target.value as BikeInfra })}
              >
                {(['none', 'lane', 'track'] as BikeInfra[]).map((b) => (
                  <option key={b} value={b}>{BIKE_INFRA[b].label}</option>
                ))}
              </select>
              {(!ROAD_CLASSES[sg.roadClass].bikeAllowed || sg.ramp) && <span className="note">Le vélo est interdit sur les autoroutes et leurs bretelles.</span>}
            </label>
            {parking && !sg.added && (
              <fieldset className="field">
                <legend>Stationnement sur rue</legend>
                {(['left', 'right'] as const).map((side) => (
                  <label key={side} className="field">
                    {side === 'left' ? 'Côté gauche (sens du tracé)' : 'Côté droit (sens du tracé)'}
                    <select value={parking[side]} onChange={(e) => setParking(side, e.target.value as ParkingSide)}>
                      {(Object.keys(PARKING_SIDE) as ParkingSide[]).map((v) => (
                        <option key={v} value={v}>{PARKING_SIDE[v]}</option>
                      ))}
                    </select>
                  </label>
                ))}
                <span className="note">Source : {PARKING_SOURCE[parking.source]}.</span>
              </fieldset>
            )}
          </details>
        </>
      )}

      <details className="card-section">
        <summary>Nom et tracé</summary>
        <label className="field">
          Nom de la rue
          <input
            type="text"
            defaultValue={sg.name}
            key={`${sg.ref}:${sg.name}`}
            placeholder="Rue sans nom"
            onBlur={(e) => e.target.value !== sg.name && addEdit({ kind: 'rename', segId: sg.ref, name: e.target.value.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </label>
        <div className="actions">
          <button
            onClick={() =>
              set({
                tool: 'reshape',
                reshapeSeg: sg.ref,
                draft: { start: { kind: 'node', ref: net.nodeRefs[sg.from], at: sg.coords[0] }, via: [] },
                selection: null,
              })
            }
          >
            Modifier le tracé
          </button>
        </div>
      </details>

      <div className="actions danger-zone">
        <ConfirmButton label="Supprimer la rue" confirm="Confirmer la suppression" onConfirm={() => { addEdit({ kind: 'delete', segId: sg.ref }); set({ selection: null }) }} />
      </div>
    </>
  )

  function reopen(segId: number) {
    const s = useStore.getState()
    const sector = activeSector(s)
    if (!sector) return
    const index = closingEdit(sector.edits, segId)
    if (index !== -1) s.removeEdit(index)
  }
}

const COMPASS = ['nord', 'nord-est', 'est', 'sud-est', 'sud', 'sud-ouest', 'ouest', 'nord-ouest']

/** Heading in degrees (0 = north) from a node along a segment, and the compass word for it. */
function heading(net: ScenarioNetwork, segId: number, node: number): number {
  const sg = net.segments[segId]
  const a = sg.from === node ? sg.coords[0] : sg.coords[sg.coords.length - 1]
  const b = sg.from === node ? sg.coords[1] : sg.coords[sg.coords.length - 2]
  const dx = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180)
  return ((Math.atan2(dx, b[1] - a[1]) * 180) / Math.PI + 360) % 360
}

const compass = (deg: number) => COMPASS[Math.round(deg / 45) % 8]

/** Left, straight or right for a car arriving on `fromSeg` and leaving on `toSeg`. */
function turnKind(net: ScenarioNetwork, node: number, fromSeg: number, toSeg: number): string {
  const arriving = (heading(net, fromSeg, node) + 180) % 360
  const leaving = heading(net, toSeg, node)
  const delta = ((leaving - arriving + 540) % 360) - 180
  if (Math.abs(delta) < 35) return 'Tout droit'
  return delta > 0 ? 'Virage à droite' : 'Virage à gauche'
}

const LevelBadge = ({ level }: { level: ServiceLevel }) => (
  <strong className="los-badge" style={{ background: LOS_COLORS[level] }}>
    {level}
  </strong>
)

/** Level of service of each signalized or stopped approach and of the intersection, with the thresholds behind the letters. */
function ServiceSection({ id, run, base, hour, label }: { id: number; run: RunResult; base: RunResult | null; hour: number; label: (segId: number) => string }) {
  const truckPce = useStore((s) => s.params.truckPce)
  const now = intersectionService(run, hour, id, truckPce)
  if (now.approaches.length === 0) return null
  const before = base && base !== run ? intersectionService(base, hour, id, truckPce) : null
  const bounds = (type: 'signal' | 'stop') => SERVICE_LEVELS.slice(0, 5).map((l, k) => `${l} ≤ ${DELAY_THRESHOLDS[type][k]} s`).join(', ')
  return (
    <section className="service" aria-label="Niveau de service">
      <h3>Niveau de service à {hour} h</h3>
      {now.level && (
        <p>
          <LevelBadge level={now.level} /> Intersection : {fmt(now.delayS!)} s par véhicule, v/c {now.vc!.toFixed(2)}
          {before?.level && (
            <span className="delta">
              {' '}
              (réseau actuel : {before.level}, {fmt(before.delayS!)} s)
            </span>
          )}
        </p>
      )}
      <table className="stats compact">
        <thead>
          <tr>
            <th scope="col">Approche</th>
            <th scope="col">Niveau</th>
            <th scope="col">Délai</th>
            <th scope="col">v/c</th>
            {before && <th scope="col">Actuel</th>}
          </tr>
        </thead>
        <tbody>
          {now.approaches.map((a) => {
            const prev = before?.approaches.find((b) => b.slot === a.slot)
            return (
              <tr key={a.slot}>
                <th scope="row">{label(a.slot >> 1)}</th>
                <td><LevelBadge level={a.level} /></td>
                <td>{fmt(a.delayS)} s</td>
                <td>{a.vc.toFixed(2)}</td>
                {before && <td>{prev ? `${prev.level}, ${fmt(prev.delayS)} s` : 'n/d'}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="note">
        Délai moyen par véhicule (HCM). Feux : {bounds('signal')}, F au-delà de 80 s. Arrêts : {bounds('stop')}, F au-delà de 50 s. F aussi quand le volume dépasse la capacité (v/c supérieur à 1). Le niveau est calculé par approche, pas par mouvement.
      </p>
    </section>
  )
}

type Control = 'none' | 'stops' | 'yield' | 'allStop' | 'mixed' | 'signal'

function NodeCard({ net, id, run, base, hour }: { net: ScenarioNetwork; id: number; run: RunResult | null; base: RunResult | null; hour: number }) {
  const addEdit = useStore((s) => s.addEdit)
  const set = useStore((s) => s.set)
  const node = net.nodes[id]
  const ref = net.nodeRefs[id]
  const signal = net.signals.find((sp) => sp.node === id)
  const segs = carSegmentsByNode(net).get(id) ?? []
  const label = (segId: number) => `${net.segments[segId].name || 'rue sans nom'} (${compass(heading(net, segId, id))})`
  const arriving = approachesOf(segs, id)
  const leaving = segs.filter((sg) => (sg.from === id ? sg.lanesForward : sg.lanesBackward) > 0)
  const stopControl = net.stops.find((st) => st.node === id)
  const stopped = new Set(stopControl?.segIds ?? [])
  const control: Control = signal ? 'signal' : stopControlKind(stopControl, arriving.map((sg) => sg.id))
  const streets = [...new Set(segs.map((sg) => sg.name).filter(Boolean))]
  const usable = signal ? usableGreen(signal) * signal.cycleS : 0
  // The main axis starts the cycle.
  const mainAxis = signal ? [...new Set([...(signalApproaches(net).get(id) ?? [])].filter(([, a]) => a.start === 0).map(([segId]) => net.segments[segId].name).filter(Boolean))] : []
  const leftS = signal ? Math.round((signal.leftPhaseShare ?? 0) * signal.cycleS) : 0
  const rightOnRedSet = net.rightOnRed?.find((r) => r.node === id)?.allowed
  const rightOnRed = rightOnRedSet ?? rightOnRedDefault(node.lon, node.lat)
  const moves = (run?.turns ?? []).filter((t) => t.node === id && t.vph[hour] > 0.5)

  // A change of control can remove the button, box or list that made it: the focus goes to the control now chosen, or to the card.
  const title = useRef<HTMLHeadingElement>(null)
  const changed = useRef(false)
  useEffect(() => {
    if (changed.current && focusLost()) {
      const card = title.current!.closest('.inspector')
      focusFirst(card?.querySelector('input[name="control"]:checked'), card)
    }
    changed.current = false
  }, [control])

  const setControl = (next: Control) => {
    if (next === control) return
    changed.current = true
    if (next !== 'signal' && signal) addEdit({ kind: 'removeSignal', node: ref })
    if (next === 'signal') addEdit({ kind: 'signal', ...defaultSignal(ref) })
    if (next === 'none') addEdit({ kind: 'stops', node: ref, segIds: [] })
    if (next === 'allStop') addEdit({ kind: 'stops', node: ref, segIds: arriving.map((sg) => sg.ref) })
    if (next === 'stops' || next === 'yield') {
      const first = firstSignedApproach(arriving)
      addEdit({ kind: 'stops', node: ref, segIds: first ? [first.ref] : [], yield: next === 'yield' })
    }
  }
  const setSign = (segId: number, sign: ApproachSign) => {
    changed.current = true
    addEdit(signOnApproach(net, id, segId, sign))
  }
  const toggleStop = (segId: number) => setSign(segId, stopped.has(segId) ? 'none' : control === 'yield' ? 'yield' : 'stop')
  const banned = (from: number, to: number) => net.turnBans.some((b) => b.node === id && b.fromSeg === from && b.toSeg === to)

  return (
    <>
      <h2 id="inspector-title" ref={title}>{streets.length ? streets.join(' / ') : 'Intersection'}</h2>
      {node.gateway && <p className="muted">Entrée du secteur : le trafic de l’extérieur passe ici.</p>}
      {(signal || stopped.size > 0) && (
        <div className="actions">
          {signal && <button onClick={() => setControl('none')}>Retirer le feu</button>}
          {stopped.size > 0 && <button onClick={() => setControl('none')}>Retirer {removeLabel(stopControl)}</button>}
        </div>
      )}
      {segs.length >= 3 && (
        <fieldset className="segmented">
          <legend>Contrôle de l’intersection</legend>
          {(
            [
              ['none', 'Aucun panneau'],
              ['stops', 'Arrêt sur certaines approches'],
              ['yield', 'Cédez le passage sur certaines approches'],
              ['allStop', 'Arrêt toutes directions'],
              ['mixed', 'Arrêt ou cédez le passage selon l’approche'],
              ['signal', 'Feux de circulation'],
            ] as [Control, string][]
          )
            .filter(([value]) => value !== 'mixed' || control === 'mixed')
            .map(([value, text]) => (
              <label key={value}>
                <input type="radio" name="control" checked={control === value} onChange={() => setControl(value)} />
                {text}
              </label>
            ))}
        </fieldset>
      )}
      {run && <ServiceSection id={id} run={run} base={base} hour={hour} label={label} />}
      {(control === 'stops' || control === 'yield') && (
        <fieldset className="segmented">
          <legend>{control === 'yield' ? 'Approches avec cédez le passage' : 'Approches avec arrêt obligatoire'}</legend>
          {arriving.map((sg) => (
            <label key={sg.id}>
              <input type="checkbox" checked={stopped.has(sg.id)} onChange={() => toggleStop(sg.id)} />
              {label(sg.id)}
            </label>
          ))}
          <p className="note">
            {control === 'yield'
              ? 'Le véhicule ralentit sans s’arrêter et s’insère dans un créneau de la circulation des autres approches : intervalle critique de 5,5 s, sans pénalité d’arrêt complet.'
              : 'Arrêt complet, puis le véhicule attend un créneau dans la circulation des approches sans arrêt.'}
          </p>
        </fieldset>
      )}
      {control === 'mixed' && (
        <fieldset className="segmented">
          <legend>Panneau de chaque approche</legend>
          {arriving.map((sg) => (
            <label key={sg.id}>
              <select value={approachSign(stopControl, sg.id)} onChange={(e) => setSign(sg.id, e.target.value as ApproachSign)}>
                <option value="stop">Arrêt</option>
                <option value="yield">Cédez le passage</option>
                <option value="none">Aucun</option>
              </select>{' '}
              {label(sg.id)}
            </label>
          ))}
          <p className="note">Arrêt : arrêt complet, puis attente d’un créneau. Cédez le passage : le véhicule ralentit et s’insère dans un créneau (intervalle critique de 5,5 s). Les approches sans panneau ont la priorité.</p>
        </fieldset>
      )}
      {signal && (
        <>
          <p className="muted">{SIGNAL_SOURCE[signal.source ?? 'osm']}</p>
          <label className="field">
            Durée du cycle : <strong>{signal.cycleS} s</strong>
            <input type="range" min={40} max={150} step={5} value={signal.cycleS} onChange={(e) => addEdit({ kind: 'signal', node: ref, cycleS: Number(e.target.value), mainGreenShare: signal.mainGreenShare, leftPhaseShare: signal.leftPhaseShare })} />
          </label>
          <label className="field">
            Vert à l’axe principal : <strong>{Math.round(signal.mainGreenShare * 100)} %</strong>
            <input type="range" min={0.2} max={0.8} step={0.05} value={signal.mainGreenShare} onChange={(e) => addEdit({ kind: 'signal', node: ref, cycleS: signal.cycleS, mainGreenShare: Number(e.target.value), leftPhaseShare: signal.leftPhaseShare })} />
          </label>
          <label className="field">
            Gauche protégée : <strong>{Math.round((signal.leftPhaseShare ?? 0) * 100)} % du cycle</strong>
            <input type="range" min={0} max={MAX_LEFT_PHASE} step={0.05} value={signal.leftPhaseShare ?? 0} onChange={(e) => addEdit({ kind: 'signal', node: ref, cycleS: signal.cycleS, mainGreenShare: signal.mainGreenShare, leftPhaseShare: Number(e.target.value) })} />
          </label>
          <label>
            <input type="checkbox" checked={rightOnRed} onChange={(e) => addEdit({ kind: 'rightOnRed', node: ref, allowed: e.target.checked })} />
            Virage à droite au feu rouge permis
          </label>
          <p className="note">
            {rightOnRedSet === undefined
              ? `Valeur par défaut : ${rightOnRedDefault(node.lon, node.lat) ? 'permis au Québec' : 'interdit dans l’agglomération de Montréal'}.`
              : 'Règle fixée pour cette intersection.'}{' '}
            Hypothèses : le virage à droite au rouge utilise {Math.round(RIGHT_ON_RED_RED_SHARE * 100)} % du rouge ; un virage à gauche sans phase protégée attend un intervalle de {LEFT_CRITICAL_GAP_S} s dans la circulation en sens inverse, puis {LEFT_FOLLOW_UP_S} s par véhicule suivant ; les voies de virage à gauche sont celles de la fiche de chaque rue.
          </p>
          <p className="note">
            Vert utile par cycle : {Math.round(usable * signal.mainGreenShare)} s pour l’axe principal{mainAxis.length > 0 && ` (${mainAxis.join(', ')})`}, {Math.round(usable * (1 - signal.mainGreenShare))} s pour l’axe secondaire, après {SIGNAL_LOST_S} s de jaune et de rouge intégral{leftS > 0 && ` et ${leftS} s de gauche protégée`}. Les minuteries réelles ne sont pas publiées en données ouvertes : ces valeurs sont un point de départ.
          </p>
        </>
      )}
      {moves.length > 0 && (
        <table className="moves">
          <caption>Délai par mouvement, à {hour} h</caption>
          <thead>
            <tr>
              <th scope="col">Mouvement</th>
              <th scope="col">Voitures/h</th>
              <th scope="col">Délai (s)</th>
            </tr>
          </thead>
          <tbody>
            {moves.map((t) => (
              <tr key={`${t.inSlot}:${t.outSlot}`}>
                <th scope="row">
                  {['Tout droit', 'Gauche', 'Droite'][t.kind]} depuis {net.segments[t.inSlot >> 1]?.name || 'rue sans nom'} ({t.code})
                </th>
                <td>{fmt(t.vph[hour])}</td>
                <td>{fmt(t.delayS[hour])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {moves.length > 0 && onIslandOfMontreal(node.lon, node.lat) && (
        <p className="note">
          Dans l’agglomération de Montréal, les directions des codes de mouvement suivent la grille de rues, tournée de {MONTREAL_GRID_ROTATION_DEG}° dans le sens antihoraire, comme sur les feuilles de comptage.
        </p>
      )}
      {arriving.length > 0 && leaving.length > 1 && (
        <details className="turns">
          <summary>Virages permis ({net.turnBans.filter((b) => b.node === id).length} interdits)</summary>
          {arriving.map((from) => (
            <fieldset key={from.id} className="segmented">
              <legend>En arrivant par {label(from.id)}</legend>
              {leaving
                .filter((to) => to.id !== from.id)
                .map((to) => (
                  <label key={to.id}>
                    <input
                      type="checkbox"
                      checked={!banned(from.id, to.id)}
                      onChange={(e) => addEdit({ kind: 'turn', node: ref, fromSeg: from.ref, toSeg: to.ref, allowed: e.target.checked })}
                    />
                    {turnKind(net, id, from.id, to.id)} vers {label(to.id)}
                  </label>
                ))}
            </fieldset>
          ))}
        </details>
      )}
      <div className="actions">
        <button onClick={() => set({ tool: 'moveNode', pendingNode: id })}>Déplacer l’intersection</button>
      </div>
      <div className="actions danger-zone">
        <ConfirmButton
          label="Supprimer l’intersection"
          confirm="Confirmer : les rues y seront coupées"
          onConfirm={() => {
            addEdit({ kind: 'deleteNode', node: ref })
            set({ selection: null })
          }}
        />
      </div>
    </>
  )
}

function BuildingCard({ net, id }: { net: ScenarioNetwork; id: number }) {
  const addEdit = useStore((s) => s.addEdit)
  const set = useStore((s) => s.set)
  const maxFloorM2 = useStore((s) => s.params.maxBuildingFloorM2)
  const b = net.buildings.find((x) => x.id === id)
  if (!b) return <p id="inspector-title" className="muted">Cet immeuble est retiré dans ce scénario.</p>
  return (
    <>
      <h2 id="inspector-title">{BUILDING_LABELS[b.kind]}</h2>
      <p className="muted">Surface de plancher estimée : {fmt(b.floorM2)} m² (emprise au sol multipliée par le nombre d’étages d’OpenStreetMap).</p>
      {b.floorM2 > maxFloorM2 && <p className="note">La demande n’en compte que {fmt(maxFloorM2)} m², le maximum par immeuble des hypothèses du modèle.</p>}
      <p className="note">Retirer l’immeuble supprime les déplacements qui en partent ou qui y vont. Utile pour étudier une expropriation ou une démolition.</p>
      <div className="actions">
        <ConfirmButton label="Retirer l’immeuble" confirm="Confirmer le retrait" onConfirm={() => { addEdit({ kind: 'removeBuilding', buildingId: id }); set({ selection: null }) }} />
      </div>
    </>
  )
}

function ReportError({ target }: { target: NoteTarget | null }) {
  const [description, setDescription] = useState('')
  const [copied, setCopied] = useState<boolean | null>(null)
  if (!target) return null
  const describe = (text: string) => {
    setDescription(text)
    setCopied(null)
  }
  return <ReportForm target={target} description={description} copied={copied} onDescription={describe} onCopied={setCopied} />
}

/** Copies the note text and opens the OpenStreetMap note page. `copied` is null until the copy is tried. */
export function ReportForm({
  target,
  description,
  copied,
  onDescription,
  onCopied,
}: {
  target: NoteTarget
  description: string
  copied: boolean | null
  onDescription: (description: string) => void
  onCopied: (copied: boolean) => void
}) {
  const text = noteText(description, target)
  const label = 'Copier le texte et ouvrir la note'
  // Not awaited by the click, which must still follow the link. Without a clipboard, the call throws.
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      onCopied(true)
    } catch {
      onCopied(false)
    }
  }
  return (
    <details className="osm-note">
      <summary>Signaler une erreur de réseau</summary>
      <label className="field">
        Décrivez le problème
        <textarea rows={3} value={description} placeholder="Exemple : sens unique inversé, virage interdit manquant" onChange={(e) => onDescription(e.target.value)} />
      </label>
      <div className="actions">
        {description.trim() ? (
          <a className="button" href={noteUrl(target.at)} target="_blank" rel="noreferrer" onClick={() => void copy()}>
            {label}
          </a>
        ) : (
          <button disabled>{label}</button>
        )}
      </div>
      <p role="status" className="note">
        {copied === true && 'Texte copié. Collez-le dans la note, puis envoyez-la sur OpenStreetMap.'}
        {copied === false && 'La copie a échoué. Copiez le texte ci-dessous, collez-le dans la note, puis envoyez-la sur OpenStreetMap.'}
      </p>
      {copied === false && <textarea rows={5} readOnly value={text} aria-label="Texte de la note" onFocus={(e) => e.target.select()} />}
      <p className="note">
        La correction se fait dans OpenStreetMap et arrive dans Trafficity au prochain import du secteur. La note est publique : n’y mettez aucun renseignement personnel.
      </p>
    </details>
  )
}

/** A destructive change asks for a second click on the same button instead of a modal. */
function ConfirmButton({ label, confirm, onConfirm }: { label: string; confirm: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false)
  return (
    <button className={armed ? 'danger' : ''} onClick={() => (armed ? onConfirm() : setArmed(true))} onBlur={() => setArmed(false)}>
      {armed ? confirm : label}
    </button>
  )
}

const TURN_ORIGIN = { osm: 'OpenStreetMap', default: 'Défaut du Code de la sécurité routière', edit: 'Modifié' } as const

/** Lanes that allow each movement at the end of one direction of a street, with where the value comes from. */
function TurnLanesRow({ sg, forward }: { sg: Segment & { ref: number }; forward: boolean }) {
  const addEdit = useStore((s) => s.addEdit)
  const lanes = forward ? sg.lanesForward : sg.lanesBackward
  const turn = turnLanesOf(sg, forward)
  const change = (move: 'left' | 'through' | 'right', value: number) =>
    addEdit({ kind: 'turnLanes', segId: sg.ref, forward, left: turn.left, through: turn.through, right: turn.right, [move]: value })
  return (
    <fieldset className="field">
      <legend>Voies de virage, {forward ? 'sens du tracé' : 'sens inverse'}</legend>
      <div className="field-row">
        {(['left', 'through', 'right'] as const).map((move) => (
          <label key={move}>
            {move === 'left' ? 'Gauche' : move === 'through' ? 'Tout droit' : 'Droite'}
            <NumberInput min={0} max={lanes} value={turn[move]} onValue={(value) => change(move, Math.round(value))} />
          </label>
        ))}
      </div>
      <p className="note">Origine : {TURN_ORIGIN[turn.source]}. Sur {lanes} voie{lanes > 1 ? 's' : ''}. {turn.source === 'default' ? 'Le calcul compte une voie de virage à gauche.' : `Le calcul compte ${Math.max(1, turn.left)} voie${turn.left > 1 ? 's' : ''} de virage à gauche.`}</p>
    </fieldset>
  )
}
