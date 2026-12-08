// Convertit les matrices de déplacements publiées par l'ARTM (enquêtes Origine-Destination de la région de Montréal) au format
// trafficity-od (docs/format-od.md). Le classeur et les contours se téléchargent à la main : le script ne fait aucun appel réseau.
// Lancer : npx rolldown scripts/convertir-od-artm.ts -f esm -d .bench --platform node
//          node .bench/convertir-od-artm.js pm23_matrice_2b4.xlsx limgeo_epm23.gpkg --bbox=-73.59,45.52,-73.57,45.53 --sortie od.json
// Options : --bbox=ouest,sud,est,nord garde les secteurs qui touchent la boîte et leurs échanges (avec « = » : une longitude
// négative passerait sinon pour une option) ; --profil profil.json donne la répartition horaire ({ "name": …, "shares": [24
// nombres] }) ; --annee 2018 pour le classeur de l'enquête 2018.
// La conversion elle-même est dans src/engine/odSurvey/ : ce fichier ne fait que lire les fichiers et écrire le résultat.
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { messageOf } from '../src/engine/messageOf'
import { OD_MODES, parseOdFile } from '../src/engine/od'
import { AM_PEAK_HOURS, artmToOd, DEFAULT_HOUR_PROFILE, odFileText, oversize, readArtmWorkbook, readHourProfile, selectArea } from '../src/engine/odSurvey/artm'
import { sectorZone } from '../src/engine/odSurvey/geopackage'
import type { Bbox } from '../src/engine/overpassQueries'

/** Couche des secteurs de pondération dans limgeo_epm23.gpkg, et son champ d'identifiant : celui des clés du classeur. */
const LAYER = 'SP_EPM23'
const ID_FIELD = 'SP23'
const USAGE = 'Usage : node .bench/convertir-od-artm.js <classeur.xlsx> <contours.gpkg> --sortie <fichier.json> [--bbox=ouest,sud,est,nord] [--profil profil.json] [--annee 2023]'

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

function readZones(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const geometry = db.prepare('SELECT column_name, srs_id FROM gpkg_geometry_columns WHERE table_name = ?').get(LAYER) as { column_name: string; srs_id: number } | undefined
    if (!geometry) fail(`Couche ${LAYER} absente de ${path} : il faut les contours de l'enquête de l'ARTM (limgeo_epm23.gpkg).`)
    if (geometry.srs_id !== 32188) fail(`La couche ${LAYER} est en EPSG:${geometry.srs_id} ; le script lit EPSG:32188.`)
    const rows = db.prepare(`SELECT "${ID_FIELD}" AS id, "${geometry.column_name}" AS geom FROM "${LAYER}" ORDER BY "${ID_FIELD}"`).all() as { id: number | string; geom: Uint8Array }[]
    return rows.map((r) => sectorZone(String(r.id), r.geom))
  } finally {
    db.close()
  }
}

function readBox(text: string): Bbox {
  // Number lit un champ vide ou fait de blancs comme 0.
  const box = text.split(',').map((field) => (field.trim() ? Number(field) : NaN))
  const [west, south, east, north] = box
  // Une comparaison avec NaN est fausse : un champ illisible est refusé ici aussi.
  if (box.length !== 4 || !(-180 <= west && west < east && east <= 180 && -90 <= south && south < north && north <= 90)) fail('--bbox attend ouest,sud,est,nord en degrés, par exemple --bbox=-73.59,45.52,-73.57,45.53.')
  return box as Bbox
}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: { sortie: { type: 'string' }, bbox: { type: 'string' }, profil: { type: 'string' }, annee: { type: 'string', default: '2023' } },
    })
  } catch (error) {
    return fail(`${messageOf(error)}\n${USAGE}`)
  }
}

const { values, positionals } = readArgs()
const [workbookPath, outlinesPath] = positionals
if (positionals.length !== 2 || !values.sortie) fail(USAGE)
const year = Number(values.annee)
if (!Number.isInteger(year) || year < 1900 || year > 2100) fail('--annee attend l’année de l’enquête, par exemple 2018.')

try {
  const profile = values.profil !== undefined ? readHourProfile(JSON.parse(readFileSync(values.profil, 'utf8'))) : DEFAULT_HOUR_PROFILE
  const zones = readZones(outlinesPath)
  const file = readFileSync(workbookPath)
  const rows = await readArtmWorkbook(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer)
  const picked = values.bbox !== undefined ? selectArea(rows, zones, readBox(values.bbox)) : { rows, zones }
  if (picked.zones.length === 0) fail('Aucun secteur de l’enquête ne touche cette boîte.')
  const od = artmToOd(picked.rows, picked.zones, profile, year)
  const text = odFileText(od)
  const bytes = Buffer.byteLength(text)
  const limit = oversize(od.zones.length, od.rows.length, bytes)
  if (limit) fail(`${limit} Limitez la conversion à la région étudiée avec --bbox=ouest,sud,est,nord : une boîte plus petite garde moins de secteurs.`)
  parseOdFile(text)
  writeFileSync(values.sortie, text)
  console.log(`${values.sortie} : ${od.zones.length} zones, ${od.rows.length} lignes, ${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo.`)
  console.log(`Source : ${od.source}`)
  for (const mode of OD_MODES) {
    const ofMode = od.rows.filter((r) => r.mode === mode)
    if (ofMode.length === 0) continue
    const sum = (list: typeof ofMode) => Math.round(list.reduce((s, r) => s + r.trips, 0))
    console.log(`${mode} : ${sum(ofMode)} déplacements par jour, dont ${sum(ofMode.filter((r) => AM_PEAK_HOURS.includes(r.hour)))} de 6 h à 8 h 59.`)
  }
} catch (error) {
  fail(messageOf(error))
}
