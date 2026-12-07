// Audit des licences des dépendances npm : lit package-lock.json, sort en code 1
// si un paquet a une licence hors de la liste ou n'en déclare aucune.
import { readFileSync } from 'node:fs'

const AUTORISEES = new Set([
  'MIT',
  'Apache-2.0',
  'MPL-2.0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'OFL-1.1',
  '0BSD',
  'CC0-1.0',
  'Zlib',
  'BlueOak-1.0.0',
])

/**
 * Évalue une expression SPDX : `AND` lie plus fort que `OR`, les parenthèses se lisent d'abord.
 * Un identifiant hors liste vaut faux ; une expression mal formée est refusée.
 */
function autorisee(expression) {
  const jetons = expression.match(/\(|\)|[^\s()]+/g) ?? []
  let i = 0
  const lireOr = () => {
    let ok = lireAnd()
    while (jetons[i] === 'OR') {
      i += 1
      ok = lireAnd() || ok
    }
    return ok
  }
  const lireAnd = () => {
    let ok = lireTerme()
    while (jetons[i] === 'AND') {
      i += 1
      ok = lireTerme() && ok
    }
    return ok
  }
  const lireTerme = () => {
    const jeton = jetons[i]
    i += 1
    if (jeton === '(') {
      const ok = lireOr()
      if (jetons[i] !== ')') throw new Error('parenthèse non fermée')
      i += 1
      return ok
    }
    if (jeton === undefined || jeton === ')' || jeton === 'AND' || jeton === 'OR') throw new Error('expression mal formée')
    return AUTORISEES.has(jeton)
  }
  try {
    const ok = lireOr()
    return i === jetons.length && ok
  } catch {
    return false
  }
}

const verrou = JSON.parse(readFileSync(process.argv[2] ?? 'package-lock.json', 'utf8'))
const comptes = new Map()
const refus = []
let total = 0

for (const [chemin, paquet] of Object.entries(verrou.packages ?? {})) {
  if (chemin === '') continue // le projet lui-même
  total += 1
  const licence = typeof paquet.license === 'string' ? paquet.license : ''
  comptes.set(licence || '(aucune)', (comptes.get(licence || '(aucune)') ?? 0) + 1)
  if (!licence || !autorisee(licence)) refus.push(`${chemin.replace(/^.*node_modules\//, '')} : ${licence || 'aucune licence déclarée'}`)
}

if (total === 0) {
  console.error('Aucun paquet lu : le fichier doit être un package-lock.json avec un champ `packages`.')
  process.exit(1)
}

console.log(`${total} paquets npm`)
for (const [licence, n] of [...comptes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) console.log(`${String(n).padStart(5)}  ${licence}`)

if (refus.length > 0) {
  console.error(`\n${refus.length} paquet(s) hors de la liste autorisée :`)
  for (const ligne of refus) console.error(`  ${ligne}`)
  process.exit(1)
}
