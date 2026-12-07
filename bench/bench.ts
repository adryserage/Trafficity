// Banc d'essai du moteur : chronomètre `simulate` sur de vrais secteurs OpenStreetMap.
// Lancer : npm run bench                       (secteurs par défaut)
//          npm run bench -- mtl:2              (un secteur : ville:côté en km, ville = mtl ou qc)
//          npm run bench -- --workers=1 mtl:2  (sans worker ; par défaut les cœurs moins un, comme l'application)
//          npm run bench -- groupe:terrebonne  (un groupe de cases nommé dans GROUPS, simulé d'un seul tenant)
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import { assignDaySteps, runAssignment } from '../src/engine/assign'
import { AssignPool, type PoolReply, type PoolWorker } from '../src/engine/assignPool'
import { DEFAULT_DEMAND } from '../src/engine/demand'
import { applyEdits, buildGraph } from '../src/engine/graph'
import { buildGroupNetwork, buildNetwork, contextQuery, addContext, fetchOverpass, mergeResponses, streetsQuery, type OverpassResponse } from '../src/engine/osm'
import { busLines, simulate, simulateWith } from '../src/engine/simulate'
import { boxAround } from '../src/engine/studyArea'
import type { Network } from '../src/engine/types'
import { tileAt, tileBbox, type Tile } from '../src/state/tiles'

// Overpass refuse les requêtes sans User-Agent (Node n'en envoie pas, un navigateur oui).
const nativeFetch = globalThis.fetch
globalThis.fetch = (input, init) => nativeFetch(input, { ...init, headers: { 'User-Agent': 'trafficity-bench', ...init?.headers } })

const CENTERS: Record<string, [number, number]> = { mtl: [-73.5673, 45.5017], qc: [-71.2082, 46.8139] }
const DEFAULT_SECTORS = ['mtl:1', 'qc:1', 'mtl:2', 'mtl:3']
/** Groupes de cases de la grille de 1 km, simulés comme un seul réseau. */
const GROUPS: Record<string, Tile[]> = {
  terrebonne: [
    { x: -5739, y: 5086 },
    { x: -5738, y: 5086 },
    { x: -5737, y: 5086 },
    { x: -5738, y: 5085 },
  ],
}
const RUNS = Number(process.env.BENCH_RUNS ?? 5)
/** Au-delà de ce nombre de km², une seule passe : un recalcul dure déjà des minutes. */
const MAX_KM2_FOR_FULL_RUNS = 9
const CACHE = '.bench-cache'

/** Un worker_threads de Node, vu comme le `Worker` du navigateur que `AssignPool` attend. */
class NodeWorker implements PoolWorker {
  onmessage: ((event: { data: PoolReply }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  private readonly worker = new Worker(new URL('./assignWorker.js', import.meta.url))
  constructor() {
    this.worker.on('message', (data: PoolReply) => this.onmessage?.({ data }))
    this.worker.on('error', (error) => this.onerror?.(error))
  }
  postMessage(message: Parameters<PoolWorker['postMessage']>[0]) {
    this.worker.postMessage(message)
  }
  terminate() {
    return this.worker.terminate()
  }
}

const args = process.argv.slice(2)
const workersArg = args.find((a) => a.startsWith('--workers='))
const PARTS = Math.max(1, workersArg ? Number(workersArg.slice('--workers='.length)) : Math.min(8, availableParallelism() - 1))
const pool = PARTS > 1 ? new AssignPool(() => new NodeWorker(), PARTS) : null

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]
const time = <T>(fn: () => T): [T, number] => {
  const t = performance.now()
  const out = fn()
  return [out, performance.now() - t]
}

/** Square of side×side tiles of the 1 km grid, starting at the tile holding the city centre. */
function sectorBbox(city: string, side: number): [number, number, number, number] {
  const [lon, lat] = CENTERS[city]
  const t0 = tileAt(lon, lat)
  const boxes = []
  for (let dy = 0; dy < side; dy++) for (let dx = 0; dx < side; dx++) boxes.push(tileBbox({ x: t0.x + dx, y: t0.y + dy }))
  return boxAround(boxes)
}

async function cached(name: string, query: string): Promise<OverpassResponse> {
  mkdirSync(CACHE, { recursive: true })
  const file = `${CACHE}/${name}.json`
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
  // Les serveurs publics sont souvent saturés : on réessaie avec une attente qui double.
  let response: OverpassResponse | undefined
  for (let wait = 15_000; !response; wait *= 2) {
    try {
      response = await fetchOverpass(query)
    } catch (error) {
      if (wait > 240_000) throw error
      console.error(`${name} : serveur saturé, nouvel essai dans ${wait / 1000} s`)
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  writeFileSync(file, JSON.stringify(response))
  return response
}

const rows: string[] = []
const specs = args.filter((a) => !a.startsWith('--'))
/** Le réseau d'un secteur `ville:côté` ou d'un groupe `groupe:nom`, depuis le cache, et sa surface en km². */
async function load(spec: string): Promise<{ km2: number; build: () => Network }> {
  const [city, sideText] = spec.split(':')
  if (city === 'groupe') {
    const tiles = GROUPS[sideText]
    if (!tiles) throw new Error(`Groupe inconnu : ${sideText} (groupes : ${Object.keys(GROUPS).join(', ')})`)
    const cells = tiles.map(tileBbox)
    const streets: OverpassResponse[] = []
    const contexts: OverpassResponse[] = []
    for (const [k, t] of tiles.entries()) {
      streets.push(await cached(`${sideText}-${t.x}_${t.y}-streets`, streetsQuery(cells[k])))
      contexts.push(await cached(`${sideText}-${t.x}_${t.y}-context`, contextQuery(cells[k])))
    }
    return { km2: tiles.length, build: () => addContext(buildGroupNetwork(streets, cells), mergeResponses(contexts)) }
  }
  const side = Number(sideText)
  if (!CENTERS[city] || !Number.isInteger(side) || side < 1) throw new Error(`Secteur invalide : ${spec}`)
  const bbox = sectorBbox(city, side)
  const streets = await cached(`${city}-${side}-rues`, streetsQuery(bbox))
  const context = await cached(`${city}-${side}-contexte`, contextQuery(bbox))
  return { km2: side * side, build: () => addContext(buildNetwork(streets, bbox), context) }
}

for (const spec of specs.length ? specs : DEFAULT_SECTORS) {
  const { km2, build } = await load(spec)
  const network = build()
  const input = { scenarioKey: spec, network, edits: [], params: DEFAULT_DEMAND, sites: [], factors: null, calibrate: false }

  const graph: number[] = []
  const assign: number[] = []
  const total: number[] = []
  let sim!: ReturnType<typeof simulate>
  const runs = km2 <= MAX_KM2_FOR_FULL_RUNS ? RUNS : 1
  const run = async () => (pool ? simulateWith(pool, input) : simulate(input))
  if (runs > 1) await run() // passe de chauffe, non comptée
  // Construction du réseau depuis les réponses déjà lues, comme l'application après son cache.
  const built = Array.from({ length: RUNS }, () => time(build)[1])
  for (let i = 0; i < runs; i++) {
    const net = applyEdits(network, [])
    graph.push(time(() => [buildGraph(net, 'car', undefined, DEFAULT_DEMAND), buildGraph(net, 'bike', DEFAULT_DEMAND.bikeSpeedKmh)])[1])
    let started = performance.now()
    sim = await run()
    total.push(performance.now() - started)
    const steps = assignDaySteps(sim.car, sim.bike, sim.demand, DEFAULT_DEMAND, busLines(sim.net), sim.result.nSlots, { through: new Array(24).fill(1), local: new Array(24).fill(1) }, () => {})
    started = performance.now()
    await (pool ? pool.run(steps) : runAssignment(steps))
    assign.push(performance.now() - started)
  }
  console.error(`${spec} : ${median(total).toFixed(0)} ms`)
  rows.push(`| ${spec} | ${km2} | ${runs} | ${network.segments.length} | ${median(built).toFixed(0)} | ${median(graph).toFixed(0)} | ${median(assign).toFixed(0)} | ${median(total).toFixed(0)} |`)
}

console.log('| Secteur | km² | Passes | Segments | Réseau (ms) | buildGraph (ms) | assignDay (ms) | simulate total (ms) |')
console.log('| --- | --- | --- | --- | --- | --- | --- | --- |')
console.log(rows.join('\n'))
pool?.dispose()
console.log(`\n${PARTS} fil${PARTS > 1 ? 's' : ''} pour l'affectation (${PARTS > 1 ? 'celui du banc et ' + (PARTS - 1) + ' workers' : 'sans worker'}).`)
console.log(`Médiane des passes (${RUNS} jusqu'à ${MAX_KM2_FOR_FULL_RUNS} km², une seule au-delà ; ${RUNS} pour la construction du réseau). Seuil de décision : 2000 ms par recalcul de 1 km² ; 2000 ms pour construire un groupe de 4 cases.`)
