import { applyEdits, type ScenarioNetwork } from '../engine/graph'
import { capacityUse } from '../engine/service'
import { activeRun, activeSector, useStore, type Sector } from '../state/store'
import { escapeHtml, fmt } from './format'

let lastScenario: { sector: Sector; net: ScenarioNetwork } | null = null

/** The tooltip runs on every mouse move: reuse the scenario network until the sector changes. */
function scenarioOf(sector: Sector): ScenarioNetwork {
  if (lastScenario?.sector !== sector) lastScenario = { sector, net: applyEdits(sector.network, sector.edits) }
  return lastScenario.net
}

export function roadTip(slot: number): string {
  const s = useStore.getState()
  const sector = activeSector(s)
  const run = activeRun(s)
  const shown = run.scenario ?? run.base
  if (!sector) return ''
  const net = scenarioOf(sector)
  const sg = net.segments[slot >> 1]
  if (!sg) return ''
  const name = escapeHtml(sg.name || (sg.roadClass === 'cycleway' ? 'Piste cyclable' : 'Rue sans nom'))
  if (!shown) return `<strong>${name}</strong>`
  const h = s.hour
  const car = Math.round(shown.car[h][slot] ?? 0)
  const bike = Math.round(shown.bike[h][slot] ?? 0)
  const bus = Math.round(shown.bus[h][slot] ?? 0)
  const truck = Math.round(shown.truck[h][slot] ?? 0)
  const cap = shown.carCapacity[slot]
  const use = capacityUse(shown, h, slot, s.params.truckPce)
  const lines = [`<strong>${name}</strong>`, `<div>À ${h} h dans ce sens : ${car} voitures, ${truck} camions, ${bike} vélos, ${bus} autobus</div>`]
  if (use !== null) lines.push(`<div>${fmt(use * 100)} % de la capacité (${Math.round(cap)} véh./h)</div>`)
  if (run.scenario && run.base && slot < run.base.nSlots) {
    const d = car - Math.round(run.base.car[h][slot])
    lines.push(`<div>${d > 0 ? '+' : ''}${d} voitures par rapport au réseau actuel</div>`)
  }
  if (sg.status === 'closed') lines.push('<div>Rue fermée dans ce scénario</div>')
  return lines.join('')
}
