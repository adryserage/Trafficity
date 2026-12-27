import { useMemo, useState } from 'react'
import { applyEdits } from '../engine/graph'
import { activeSector, useStore, type Sector } from '../state/store'
import { fmt } from './format'
import { filterList, LIST_ROWS, streetList, type ListEntry } from './streetList'

/** The streets and intersections of the sector as a list: the same choice as a click on the map, without having to aim. */
export function StreetList() {
  const sector = useStore(activeSector)
  const [open, setOpen] = useState(false)
  if (!sector) return null
  return (
    <details className="panel-section" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Rues et intersections</summary>
      {open && <Lists sector={sector} />}
    </details>
  )
}

function Lists({ sector }: { sector: Sector }) {
  const [query, setQuery] = useState('')
  const all = useMemo(() => streetList(applyEdits(sector.network, sector.edits)), [sector])
  const streets = filterList(all.streets, query)
  const crossings = filterList(all.crossings, query)
  return (
    <>
      <label className="field">
        Filtrer par nom de rue
        <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <p role="status" className="note">
        {count(streets, 'tronçon')}, {count(crossings, 'intersection')}.
        {Math.max(streets.length, crossings.length) > LIST_ROWS && ` Chaque liste montre les ${LIST_ROWS} premiers noms : précisez le filtre pour voir les autres.`}
      </p>
      <Entries title="Rues" kind="segment" entries={streets} />
      <Entries title="Intersections" kind="node" entries={crossings} />
    </>
  )
}

const count = (entries: ListEntry[], noun: string) => `${fmt(entries.length)} ${noun}${entries.length > 1 ? 's' : ''}`

function Entries({ title, kind, entries }: { title: string; kind: 'segment' | 'node'; entries: ListEntry[] }) {
  const set = useStore((s) => s.set)
  if (entries.length === 0) return null
  return (
    <>
      <h3>{title}</h3>
      <ul className="sector-list street-list" aria-label={title}>
        {entries.slice(0, LIST_ROWS).map((entry) => (
          <li key={entry.ref}>
            <button className="sector" onClick={() => set({ selection: { kind, id: entry.id }, tool: 'select', draft: null, reshapeSeg: null, pendingNode: null, pickedTile: null })}>
              <span className="sector-name">{entry.name}</span>
              <span className="muted">{entry.detail}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
