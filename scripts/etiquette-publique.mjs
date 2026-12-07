// Avant de publier la release vX.Y.Z : l'étiquette publique vX.Y.Z doit déjà exister et pointer sur
// le commit « Trafficity X.Y.Z » posé par la copie du code. Sinon, publier le brouillon ferait créer
// l'étiquette par GitHub sur la tête de main, et la copie ne pourrait plus la poser.
// Usage : node scripts/etiquette-publique.mjs <owner/dépôt> vX.Y.Z (lit l'API par gh, sort en code 1 si refus).
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Raison du refus, ou null si la release peut être publiée.
 * `lire(chemin)` rend le JSON d'un chemin de l'API GitHub, ou null si la ressource n'existe pas (404).
 */
export function refus(depot, etiquette, lire) {
  const version = etiquette.replace(/^v/, '')
  const ref = lire(`repos/${depot}/git/ref/tags/${etiquette}`)
  if (ref === null || ref.ref !== `refs/tags/${etiquette}`)
    return `L'étiquette ${etiquette} n'existe pas dans le dépôt public : la copie du code n'a pas abouti. La release reste en brouillon.`
  let objet = ref.object
  // Étiquette annotée : l'objet visé est l'étiquette, son commit est un cran plus loin.
  if (objet.type === 'tag') objet = lire(`repos/${depot}/git/tags/${objet.sha}`)?.object
  if (objet?.type !== 'commit')
    return `L'étiquette ${etiquette} du dépôt public ne pointe pas sur un commit. La release reste en brouillon.`
  const commit = lire(`repos/${depot}/git/commits/${objet.sha}`)
  const attendu = `Trafficity ${version}`
  const message = commit?.message?.replace(/\n+$/, '')
  if (message !== attendu)
    return `L'étiquette ${etiquette} du dépôt public pointe sur le commit ${objet.sha}, de message « ${message ?? '?'} » au lieu de « ${attendu} ». La release reste en brouillon.`
  return null
}

/** Lecture par `gh api` : null sur un 404, exception sur toute autre erreur. */
function lireParGh(chemin) {
  try {
    return JSON.parse(execFileSync('gh', ['api', chemin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  } catch (erreur) {
    if (/HTTP 404/.test(String(erreur.stderr ?? ''))) return null
    throw erreur
  }
}

// Chemin réel des deux côtés : lancé par un lien symbolique, le script vérifie quand même.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [depot, etiquette] = process.argv.slice(2)
  if (!depot || !/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(etiquette ?? '')) {
    console.error('Usage : node scripts/etiquette-publique.mjs <owner/dépôt> vX.Y.Z')
    process.exit(2)
  }
  const raison = refus(depot, etiquette, lireParGh)
  if (raison) {
    console.error(`::error::${raison}`)
    process.exit(1)
  }
  console.log(`L'étiquette ${etiquette} du dépôt public pointe sur le commit Trafficity ${etiquette.slice(1)}.`)
}
