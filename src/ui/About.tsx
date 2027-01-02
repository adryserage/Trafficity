import { useEffect, useState } from 'react'
import { inTauri } from '../state/files'
import { appVersion, checkForUpdate, openReleasePage, type UpdateStatus } from '../state/version'

/** App name, version and, on the desktop, whether a newer release is published. The browser build never contacts GitHub. */
export function About({ onClose }: { onClose: () => void }) {
  const [version, setVersion] = useState<string | null>(null)
  const [update, setUpdate] = useState<UpdateStatus | 'checking' | null>(null)
  const [openFailed, setOpenFailed] = useState(false)

  useEffect(() => {
    let live = true
    void (async () => {
      const current = await appVersion().catch(() => __APP_VERSION__)
      if (!live) return
      setVersion(current)
      if (!inTauri()) return
      setUpdate('checking')
      const status = await checkForUpdate(current)
      if (live) setUpdate(status)
    })()
    return () => {
      live = false
    }
  }, [])

  return (
    <section className="panel-section about" aria-labelledby="about-title">
      <div className="about-head">
        <h2 id="about-title">À propos</h2>
        <button className="link" onClick={onClose}>Fermer</button>
      </div>
      <p>
        <strong>Trafficity</strong>, version {version ?? '…'}
      </p>
      <p>
        <a href="https://adryserage.github.io/Trafficity/" target="_blank" rel="noreferrer">
          Voir la présentation de Trafficity
        </a>
      </p>
      <p>
        <a href="https://adryserage.github.io/Trafficity/guide/" target="_blank" rel="noreferrer">
          Lire le guide
        </a>
      </p>
      <div role="status" className="about-update">
        {update === 'checking' && <span className="muted">Vérification des mises à jour…</span>}
        {update !== null && update !== 'checking' && update.kind === 'latest' && <span className="muted">À jour</span>}
        {update !== null && update !== 'checking' && update.kind === 'unknown' && <span className="muted">Impossible de vérifier les mises à jour</span>}
        {update !== null && update !== 'checking' && update.kind === 'newer' && (
          <>
            <span>La version {update.version} est disponible.</span>
            <button className="link" onClick={() => void openReleasePage(update.url).catch(() => setOpenFailed(true))}>
              Télécharger la version {update.version}
            </button>
            {openFailed && <span className="muted">Le navigateur ne s’est pas ouvert. Adresse : {update.url}</span>}
          </>
        )}
      </div>
    </section>
  )
}
