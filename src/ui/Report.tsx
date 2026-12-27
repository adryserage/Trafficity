import { useEffect, useMemo, useRef } from 'react'
import { buildReport, csvFileName, toCsv, type ReportTable } from '../engine/report'
import { activeRun, activeSector, useStore } from '../state/store'
import { isDemo } from '../state/demo'
import { groupTiles, isGroup } from '../state/group'
import { tileKey } from '../state/tiles'
import { focusFirst, mapCanvas } from './focus'
import { fmt1, showCell } from './format'

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Table({ table }: { table: ReportTable }) {
  const align = (i: number) => (table.columns[i].format === 'text' ? 'left' : 'right')
  return (
    <table className="report-table">
      <caption>{table.title}</caption>
      <thead>
        <tr>
          {table.columns.map((c) => (
            <th key={c.label} scope="col" style={{ textAlign: 'left' }}>
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, r) => (
          <tr key={r}>
            {row.map((cell, i) => (
              <td key={i} style={{ textAlign: align(i) }}>
                {showCell(cell, table.columns[i].format)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Study report for the active sector. The page prints as the report alone: "Enregistrer en PDF" in the print dialog. */
export function ReportActions({ report, onClose }: { report: ReturnType<typeof buildReport>; onClose: () => void }) {
  const { header } = report
  if (isDemo()) {
    return (
      <>
        <button className="quiet" onClick={onClose}>Fermer</button>
        <p className="note">Démo : l’impression et l’export CSV sont réservés à la version complète.</p>
      </>
    )
  }
  return (
    <>
      <button className="primary" onClick={() => window.print()}>Imprimer ou enregistrer en PDF</button>
      {report.csvTables.map((t) => (
        <button key={t.id} onClick={() => download(csvFileName(header.sectorName, t.id, header.reportDate), toCsv(t))}>
          CSV : {t.id}
        </button>
      ))}
      <button className="quiet" onClick={onClose}>Fermer</button>
      <p className="note">CSV : séparateur point-virgule, virgule décimale, UTF-8 avec BOM, pour Excel en français. Les valeurs y gardent toute leur précision.</p>
    </>
  )
}

export function Report() {
  const reportAt = useStore((s) => s.reportAt)
  const sector = useStore(activeSector)
  const sectors = useStore((s) => s.sectors)
  const run = useStore(activeRun)
  const params = useStore((s) => s.params)
  const calibrate = useStore((s) => s.calibrate)
  const set = useStore((s) => s.set)
  const report = useMemo(
    () => (reportAt && sector && run.base ? buildReport({ sector, base: run.base, scenario: sector.edits.length > 0 ? run.scenario : null, params, calibrate, now: new Date(reportAt) }) : null),
    [reportAt, sector, run.base, run.scenario, params, calibrate],
  )
  const dialog = useRef<HTMLDivElement>(null)
  const open = Boolean(report && sector)

  // While the report covers the page, the rest of it is out of reach; closing gives the focus back.
  useEffect(() => {
    if (!open) return
    const origin = document.activeElement
    const covered = [...dialog.current!.parentElement!.children].filter((el): el is HTMLElement => el !== dialog.current)
    for (const el of covered) el.inert = true
    dialog.current!.focus()
    // Caught before the map's own Escape, which would also close the card behind.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      set({ reportAt: null })
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      for (const el of covered) el.inert = false
      focusFirst(origin, mapCanvas())
    }
  }, [open, set])

  if (!report || !sector) return null
  const { header, validation } = report
  const date = header.reportDate
  const group = isGroup(sector)
  const nameOf = (key: string) => sectors.find((s) => tileKey(s.tile) === key)?.name

  return (
    <div ref={dialog} tabIndex={-1} className="report-overlay" role="dialog" aria-modal="true" aria-labelledby="report-heading">
      <div className="report-toolbar">
        <ReportActions report={report} onClose={() => set({ reportAt: null })} />
      </div>
      <article className="report">
        <header>
          <h1 id="report-heading">Rapport d’étude de circulation</h1>
          <dl className="report-meta">
            <dt>{group ? 'Groupe' : 'Secteur'}</dt>
            <dd>{header.sectorName}</dd>
            <dt>{group ? 'Cases du groupe' : 'Case de la grille'}</dt>
            {/* One dd: a second one would fall in the label column of the grid. */}
            <dd>
              {group
                ? groupTiles(sector)
                    .map(tileKey)
                    .map((key) => (
                      <div key={key}>
                        {key}, {nameOf(key)}
                      </div>
                    ))
                : header.tile}
            </dd>
            <dt>Données OpenStreetMap importées le</dt>
            <dd>{header.importedAt}</dd>
            <dt>Rapport du</dt>
            <dd>{date}</dd>
            <dt>Année des comptages</dt>
            <dd>{[...header.countYears, ...(header.undatedCounts ? ['date inconnue'] : [])].join(', ') || 'Aucun comptage'}</dd>
            {header.communityCounts.length > 0 && (
              <>
                <dt>Comptages de la communauté</dt>
                <dd>
                  {header.communityCounts.map((line) => (
                    <div key={line.id}>{line.text}</div>
                  ))}
                </dd>
              </>
            )}
          </dl>
        </header>

        <section>
          <h2>Hypothèses</h2>
          <Table table={report.assumptions} />
        </section>

        <section>
          <h2>Changements du scénario</h2>
          {report.changes === null ? (
            <p>Aucun scénario : ce rapport décrit le réseau actuel, sans modification.</p>
          ) : (
            <ol>
              {report.changes.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ol>
          )}
        </section>

        <section>
          <h2>Indicateurs</h2>
          <Table table={report.hourly} />
        </section>

        <section>
          <h2>Comparaison avec le réseau actuel</h2>
          {report.comparison ? <Table table={report.comparison} /> : <p>Aucun scénario : pas de comparaison.</p>}
        </section>

        <section>
          <h2>Validation contre les comptages</h2>
          {validation ? (
            <>
              <p>
                {validation.hoursCompared > 0
                  ? `${fmt1((validation.hoursUnder5 / validation.hoursCompared) * 100)} % des heures comparées ont un GEH sous 5 (${validation.hoursUnder5} sur ${validation.hoursCompared}).`
                  : 'Aucune heure comparable.'}
              </p>
              {validation.unmatchedSites.length > 0 && <p>Sites non appariés au réseau : {validation.unmatchedSites.join(', ')}.</p>}
              <Table table={validation.table} />
            </>
          ) : (
            <p>Aucune validation : pas de comptage.</p>
          )}
        </section>
      </article>
    </div>
  )
}
