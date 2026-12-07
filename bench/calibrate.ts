// Calage de la décroissance avec la distance sur la distance de navettage du recensement.
// Lancer : npm run calibrate            (carré de CALIBRATION_SIDE_KM, 16 km, sur Montréal et sur Québec)
//          npm run calibrate -- 12      (côté du carré en km, 11 au moins)
// À 12 km, l'eau et les parcs laissent trop peu de zones loin du centre : même sans décroissance, la médiane reste sous
// la cible (Montréal 5,25 km, Québec 4,39 km). 16 km l'atteint dans les deux villes.
// Les zones de chaque case de 1 km sont celles que l'app construit pour un secteur ; réunies, elles forment un secteur
// étendu à la ville, où seule la demande est calculée (pas d'affectation). Les réponses OSM restent dans `.bench-cache`.
// Source des données : le proxy OSM de la variable OSM_PROXY_URL s'il est donné, sinon Overpass.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { CALIBRATION_SIDE_KM, calibrateDecay, COMMUTE_TARGETS, workTripDistance } from '../src/engine/commute'
import { buildDemand, DEFAULT_DEMAND, type Zone } from '../src/engine/demand'
import { addContext, buildNetwork, fetchCell, type OverpassResponse, type QueryKind } from '../src/engine/osm'
import { referenceZones } from '../src/engine/simulate'
import { tileAt, tileBbox } from '../src/state/tiles'

const nativeFetch = globalThis.fetch
globalThis.fetch = (input, init) => nativeFetch(input, { ...init, headers: { 'User-Agent': 'trafficity-calibrate', ...init?.headers } })

const CITIES: { key: string; city: string; center: [number, number] }[] = [
  { key: 'mtl', city: 'Montréal', center: [-73.5673, 45.5017] },
  { key: 'qc', city: 'Québec', center: [-71.2082, 46.8139] },
]
const SIDE = Number(process.argv[2] ?? CALIBRATION_SIDE_KM)
if (!Number.isInteger(SIDE) || SIDE < 11) throw new Error('Côté invalide : 11 km au moins, sinon la médiane du recensement est hors d’atteinte.')
const PROXY = (process.env.OSM_PROXY_URL ?? '').trim().replace(/\/+$/, '')
const CACHE = '.bench-cache/cases'
/** The proxy answers 30 requests a minute per address: one every 2.1 s stays under it. */
const SPACING_MS = 2100
let nextSlot = 0

async function cell(kind: QueryKind, bbox: [number, number, number, number], name: string): Promise<OverpassResponse> {
  mkdirSync(CACHE, { recursive: true })
  const file = `${CACHE}/${name}-${kind}.json`
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
  let response: OverpassResponse | undefined
  const slot = Math.max(nextSlot, Date.now())
  nextSlot = slot + SPACING_MS
  await new Promise((resolve) => setTimeout(resolve, slot - Date.now()))
  for (let wait = 15_000; !response; wait *= 2) {
    try {
      response = await fetchCell(kind, bbox, () => {}, { proxyUrl: PROXY })
    } catch (error) {
      if (wait > 240_000) throw error
      console.error(`${name} ${kind} : ${(error as Error).message} Nouvel essai dans ${wait / 1000} s.`)
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  writeFileSync(file, JSON.stringify(response))
  return response
}

/** Internal zones of every 1 km cell of a side × side square centred on the city. */
async function cityZones(key: string, center: [number, number]): Promise<Zone[]> {
  const t0 = tileAt(...center)
  const half = Math.floor(SIDE / 2)
  const zones: Zone[] = []
  for (let dy = -half; dy < SIDE - half; dy++) {
    for (let dx = -half; dx < SIDE - half; dx++) {
      const tile = { x: t0.x + dx, y: t0.y + dy }
      const bbox = tileBbox(tile)
      const name = `${tile.x}_${tile.y}`
      const [streets, context] = await Promise.all([cell('streets', bbox, name), cell('context', bbox, name)])
      const network = addContext(buildNetwork(streets, bbox), context)
      for (const z of referenceZones(network, DEFAULT_DEMAND)) if (z.kind === 'internal') zones.push(z)
    }
    console.error(`${key} : rangée ${dy + half + 1} sur ${SIDE}, ${zones.length} zones`)
  }
  return zones
}

const rows: string[] = []
for (const { key, city, center } of CITIES) {
  const target = COMMUTE_TARGETS.find((t) => t.city === city)!
  const zones = await cityZones(key, center)
  const started = performance.now()
  const fit = calibrateDecay(zones, DEFAULT_DEMAND, target.medianKm)
  const atDefault = workTripDistance(zones, buildDemand(zones, DEFAULT_DEMAND).outbound)?.medianKm
  const seconds = ((performance.now() - started) / 1000).toFixed(0)
  rows.push(
    fit
      ? `| ${city} | ${zones.length} | ${target.medianKm} | ${fit.distanceDecayPerKm.toFixed(3)} | ${fit.medianKm.toFixed(2)} | ${fit.converged} | ${atDefault?.toFixed(2) ?? '-'} | ${seconds} |`
      : `| ${city} | ${zones.length} | ${target.medianKm} | - | - | aucun trajet | - | ${seconds} |`,
  )
}

console.log(`Carré de ${SIDE} km centré sur chaque ville, zones de ${DEFAULT_DEMAND.zoneSizeM} m, tolérance 5 %.\n`)
console.log(`| Ville | Zones | Cible (km) | Décroissance (1/km) | Médiane simulée (km) | converged | Médiane à ${DEFAULT_DEMAND.distanceDecayPerKm} (km) | Calage (s) |`)
console.log('| --- | --- | --- | --- | --- | --- | --- | --- |')
console.log(rows.join('\n'))
