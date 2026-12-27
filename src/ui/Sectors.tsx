import { useEffect, useRef } from 'react'
import { Trash2 } from './icons'
import { ROAD_CLASSES } from '../engine/roadClasses'
import type { Network } from '../engine/types'
import { importTile, removeGroup, removeSector } from '../state/actions'
import { crossingSummary } from './crossingLayer'
import { groupsEnabled } from '../state/group'
import { useStore } from '../state/store'
import { inQuebec, tileKey } from '../state/tiles'
import { focusFirst, focusLost, mapCanvas } from './focus'
import { fmt } from './format'
import { useNextAction } from './useNextAction'

export function Sectors() {
  const next = useNextAction()
  const sectors = useStore((s) => s.sectors)
  const activeId = useStore((s) => s.activeId)
  const picked = useStore((s) => s.pickedTile)
  const job = useStore((s) => s.job)
  const set = useStore((s) => s.set)
  const busy = job.kind === 'busy'
  const block = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  /** Key of the cell whose block is on screen. */
  const offered = useRef<string | null>(null)

  // The block of a cell just picked takes the focus. Gone, it hands it to the sector it imported, else to the map.
  useEffect(() => {
    if (picked) block.current!.focus()
    else if (offered.current && focusLost()) focusFirst(offered.current === activeId ? list.current!.querySelector('[aria-current="true"]') : null, mapCanvas())
    offered.current = picked && tileKey(picked)
  }, [picked]) // eslint-disable-line react-hooks/exhaustive-deps

  // The import disables its own button, which drops the focus: a failed import gives it back to the block.
  useEffect(() => {
    if (!busy && focusLost()) block.current?.focus()
  }, [busy])

  return (
    <section className="panel-section" aria-labelledby="sectors-title">
      <h2 id="sectors-title">Secteurs</h2>
      {picked && (
        <div ref={block} tabIndex={-1} role="group" aria-label="Case choisie" className="picked">
          <p>{inQuebec(picked) ? 'Case de 1 km² choisie sur la carte.' : 'Cette case est hors du Québec. La version 1 couvre la province.'}</p>
          <div className="actions">
            <button className={next === 'import' ? 'primary' : undefined} disabled={busy || !inQuebec(picked)} onClick={() => void importTile(picked)}>
              Importer ce secteur
            </button>
            <button className="quiet" onClick={() => set({ pickedTile: null })}>Annuler</button>
          </div>
        </div>
      )}
      {sectors.length === 0 && !picked && (
        <p className="empty">Zoomez sur une ville du Québec, puis cliquez sur une case de la grille pour importer ses rues, ses immeubles, ses lignes d’autobus et ses feux. Au clavier, sur la carte : les flèches la déplacent (avec Maj, à petits pas), + et − zooment, Entrée choisit la case sous la mire.</p>
      )}
      <ul ref={list} className="sector-list">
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
            <button className="quiet" onClick={() => removeGroup(g.id)} aria-label={`Défaire le groupe ${g.name}`} title="Les secteurs du groupe restent">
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
