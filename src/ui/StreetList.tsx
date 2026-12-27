import { useMemo, useState } from 'react'
import { applyEdits } from '../engine/graph'
import { activeSector, useStore, type Sector } from '../state/store'
import { fmt } from './format'
import { filterList, LIST_ROWS, pageOf, streetList, type ListEntry } from './streetEntries'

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
      </p>
      {/* The keys start each list again from its first page when the filter or the sector changes. */}
      <Entries key={`segment:${sector.id}:${query}`} title="Rues" kind="segment" entries={streets} />
      <Entries key={`node:${sector.id}:${query}`} title="Intersections" kind="node" entries={crossings} />
    </>
  )
}

const count = (entries: ListEntry[], noun: string) => `${fmt(entries.length)} ${noun}${entries.length > 1 ? 's' : ''}`

function Entries({ title, kind, entries }: { title: string; kind: 'segment' | 'node'; entries: ListEntry[] }) {
  const set = useStore((s) => s.set)
  const [wanted, setPage] = useState(0)
  const { rows, page, last } = pageOf(entries, wanted)
  if (entries.length === 0) return null
  return (
    <>
      <h3>{title}</h3>
      {last > 0 && (
        <div className="actions list-pages" role="group" aria-label={`Pages de la liste ${title}`}>
          {/* Not `disabled` at either end: the button would lose the focus. */}
          <button aria-disabled={page === 0} onClick={() => setPage(Math.max(0, page - 1))}>
            Précédents
          </button>
          <button aria-disabled={page === last} onClick={() => setPage(Math.min(last, page + 1))}>
            Suivants
          </button>
          <span role="status" className="muted">
            {fmt(page * LIST_ROWS + 1)} à {fmt(page * LIST_ROWS + rows.length)} sur {fmt(entries.length)}
          </span>
        </div>
      )}
      {/* The key scrolls a new page back to its top. */}
      <ul key={page} className="sector-list street-list" aria-label={title}>
        {rows.map((entry) => (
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
