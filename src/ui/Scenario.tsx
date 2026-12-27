import { Undo2 } from './icons'
import { describeEdit } from '../engine/report'
import { activeSector, useStore } from '../state/store'
import { useNextAction } from './useNextAction'

export function Changes() {
  const next = useNextAction()
  const sector = useStore(activeSector)
  const removeEdit = useStore((s) => s.removeEdit)
  const updateSector = useStore((s) => s.updateSector)
  const tool = useStore((s) => s.tool)
  const set = useStore((s) => s.set)
  if (!sector) return null
  return (
    <section className="panel-section" aria-labelledby="changes-title">
      <h2 id="changes-title">Scénario</h2>
      <div className="actions">
        <button
          className={next === 'change' && tool !== 'addRoad' ? 'primary' : undefined}
          aria-pressed={tool === 'addRoad'}
          onClick={() =>
            set({
              tool: tool === 'addRoad' ? 'select' : 'addRoad',
              draft: null,
              pendingNode: null,
              selection: null,
            })
          }
        >
          {tool === 'addRoad' ? 'Annuler la rue' : 'Ajouter une rue'}
        </button>
        <button
          aria-pressed={tool === 'addSignal'}
          onClick={() =>
            set({
              tool: tool === 'addSignal' ? 'select' : 'addSignal',
              draft: null,
              selection: null,
            })
          }
        >
          {tool === 'addSignal' ? 'Annuler le feu' : 'Ajouter un feu'}
        </button>
        <button
          aria-pressed={tool === 'addStop'}
          onClick={() =>
            set({
              tool: tool === 'addStop' ? 'select' : 'addStop',
              draft: null,
              selection: null,
            })
          }
        >
          {tool === 'addStop' ? 'Annuler l’arrêt' : 'Ajouter un arrêt'}
        </button>
      </div>
      {tool === 'addRoad' && (
        <p className="note">
          Cliquez sur le départ : une intersection, n’importe quel point d’une rue (elle sera coupée) ou un terrain vide. Chaque clic dans le vide ajoute un point de passage. Terminez
          en cliquant sur une intersection ou une rue, ou par un double-clic ou Entrée pour une rue sans issue. Au clavier, Espace clique sous la mire. Échap annule.
        </p>
      )}
      {tool === 'reshape' && (
        <p className="note">
          Cliquez pour placer les points du nouveau tracé, dans un sens ou dans l’autre. Au clavier, Espace place un point sous la mire. Double-clic ou Entrée pour terminer, Échap pour annuler.{' '}
          <button className="link" onClick={() => set({ tool: 'select', draft: null, reshapeSeg: null })}>
            Annuler
          </button>
        </p>
      )}
      {tool === 'addSignal' && <p className="note">Cliquez sur une intersection (point blanc), ou sur un point d’une rue pour un feu de traverse. Au clavier, Entrée clique sous la mire. Échap annule.</p>}
      {tool === 'addStop' && <p className="note">Cliquez sur le point blanc devant l’approche à arrêter : l’arrêt se pose sur cette approche seulement. Au clavier, Entrée clique sous la mire. Échap annule.</p>}
      {tool === 'moveNode' && <p className="note">Cliquez sur le nouvel emplacement de l’intersection. Au clavier, Entrée la pose sous la mire. Échap annule.</p>}
      {sector.edits.length === 0 ? (
        <p className="empty">Cliquez sur une rue, une intersection, un feu ou un immeuble de la carte pour le modifier, ou choisissez-les dans « Rues et intersections », sous l’onglet Secteur. Le secteur se recalcule à chaque changement.</p>
      ) : (
        <>
          <ol className="edit-list">
            {sector.edits.map((edit, i) => (
              <li key={i}>
                <span>{describeEdit(edit, sector.network)}</span>
                <button className="icon-button" onClick={() => removeEdit(i)} aria-label="Annuler ce changement" title="Annuler ce changement">
                  <Undo2 size={16} strokeWidth={1.75} />
                </button>
              </li>
            ))}
          </ol>
          <button className="quiet" onClick={() => updateSector(sector.id, { edits: [] })}>Revenir au réseau actuel</button>
        </>
      )}
    </section>
  )
}
