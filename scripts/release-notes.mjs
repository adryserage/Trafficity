// Notes d'une version : sa section dans CHANGELOG.md et CHANGELOG.fr.md, puis les empreintes des installateurs.
// node scripts/release-notes.mjs X.Y.Z [fichier JSON des fichiers joints, tel que le rend l'API de GitHub]
import { readFileSync } from 'node:fs'

const [version, assetsFile] = process.argv.slice(2)

/** @param {string} file */
function section(file) {
  const parts = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').split(/^## /m)
  const body = parts.find((part) => part.startsWith(`${version} (`))?.replace(/^.*\n/, '').trim()
  if (!body) throw new Error(`${file} : section « ## ${version} (date) » absente ou vide.`)
  return body
}

/** Le tableau des téléchargements. Chaque installateur attendu doit être là, avec son empreinte. */
function downloads() {
  if (!assetsFile) return ''
  /** @type {{ name: string, digest: string | null }[]} */
  const assets = JSON.parse(readFileSync(assetsFile, 'utf8'))
  const rows = [
    ['Windows (64-bit)', `Trafficity_${version}_x64-setup.exe`],
    ['macOS on Apple Silicon', `Trafficity_${version}_aarch64.dmg`],
    ['Linux (x86_64)', `Trafficity_${version}_amd64.AppImage`],
  ].map(([system, name]) => {
    const digest = assets.find((asset) => asset.name === name)?.digest
    if (!digest?.startsWith('sha256:')) throw new Error(`${name} : fichier ou empreinte SHA-256 absent de la release.`)
    return `| ${system} | \`${name}\` | \`${digest.slice(7)}\` |`
  })
  return `## Download

| System | File | SHA-256 |
| --- | --- | --- |
${rows.join('\n')}

The installers do not carry a Windows or Apple signature. Windows: SmartScreen shows a warning, click "More info", then "Run anyway". macOS: right-click the application, choose "Open", then confirm.

`
}

try {
  process.stdout.write(`If you installed an earlier version, the application offers this update when it starts, or from "Rechercher une mise à jour" (check for updates) in the side panel.

${section('CHANGELOG.md')}

${downloads()}## Français

Si vous avez installé une version précédente, l'application propose cette mise à jour au démarrage, ou par « Rechercher une mise à jour » dans le panneau latéral.

${section('CHANGELOG.fr.md')}

Les installateurs n'ont pas de signature Windows ou Apple. Windows : SmartScreen affiche un avertissement, cliquez « Informations complémentaires », puis « Exécuter quand même ». macOS : clic droit sur l'application, « Ouvrir », puis confirmez.
`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
