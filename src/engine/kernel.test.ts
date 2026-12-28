import * as fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { delayOnMovements, moveExtras, newSums, OriginLoader, truckLinkCosts, type HourContext, type OriginContext, type OriginSums } from './assign'
import { DEFAULT_DEMAND, type Zone } from './demand'
import { applyEdits, buildGraph, type Graph, type ShortestPathTree } from './graph'
import { createKernel, TsKernel, WasmKernel, type AssignKernel } from './kernel'
import { buildNetwork, type OverpassResponse } from './osm'
import type { Edit, Network } from './types'

const STEP = 0.0012
const LAT0 = 45.5
const LON0 = -73.6

interface GridOptions {
  rows: number
  cols: number
  rowTags: (r: number) => Record<string, string>
  colTags: (c: number) => Record<string, string>
}

/** A street grid: rows drawn west to east, columns south to north, each one way named `R<r>` or `C<c>`. */
function grid({ rows, cols, rowTags, colTags }: GridOptions): Network {
  const elements: OverpassResponse['elements'] = []
  const id = (r: number, c: number) => (r + 1) * 100 + (c + 1)
  const point = (r: number, c: number) => ({ lat: LAT0 + r * STEP, lon: LON0 + c * STEP })
  const way = (wid: number, cells: [number, number][], tags: Record<string, string>) =>
    elements.push({ type: 'way', id: wid, nodes: cells.map(([r, c]) => id(r, c)), geometry: cells.map(([r, c]) => point(r, c)), tags })
  for (let r = 0; r < rows; r++) way(1000 + r, Array.from({ length: cols }, (_, k) => [r, k]), { name: `R${r}`, ...rowTags(r) })
  for (let c = 0; c < cols; c++) way(2000 + c, Array.from({ length: rows }, (_, k) => [k, c]), { name: `C${c}`, ...colTags(c) })
  const bbox: [number, number, number, number] = [LON0 - STEP, LAT0 - STEP, LON0 + cols * STEP, LAT0 + rows * STEP]
  return buildNetwork({ elements }, bbox)
}

/** Segments that meet at each node. */
function segmentsAt(net: Network): Map<number, Network['segments']> {
  const at = new Map<number, Network['segments']>()
  for (const sg of net.segments) for (const n of [sg.from, sg.to]) at.set(n, [...(at.get(n) ?? []), sg])
  return at
}

/** What happens at one crossing: a stop on one of its streets, a signal, nothing, and maybe one banned turn. */
type Crossing = {
  control: { kind: 'none' } | { kind: 'stops'; street: number } | { kind: 'signal'; cycleS: number; mainGreenShare: number }
  ban: { from: number; to: number } | null
}

const crossingArb: fc.Arbitrary<Crossing> = fc.record({
  control: fc.oneof(
    { arbitrary: fc.constant({ kind: 'none' as const }), weight: 55 },
    { arbitrary: fc.record({ kind: fc.constant('stops' as const), street: fc.nat() }), weight: 35 },
    {
      arbitrary: fc.record({
        kind: fc.constant('signal' as const),
        cycleS: fc.integer({ min: 0, max: 3 }).map((k) => 60 + k * 15),
        mainGreenShare: fc.double({ min: 0.4, max: 0.6, noNaN: true }),
      }),
      weight: 10,
    },
  ),
  ban: fc.oneof({ arbitrary: fc.constant(null), weight: 7 }, { arbitrary: fc.record({ from: fc.nat(), to: fc.nat() }), weight: 3 }),
})

/** Minor stops, one signal and a few banned turns at the crossings of a grid, one `Crossing` per crossing in order. */
function crossingEdits(net: Network, plan: Crossing[]): Edit[] {
  const edits: Edit[] = []
  const crossings = [...segmentsAt(net)].filter(([, sgs]) => sgs.length >= 3)
  for (const [k, [node, sgs]] of crossings.entries()) {
    const { control, ban } = plan[k]
    if (control.kind === 'stops') {
      const street = sgs[control.street % sgs.length].name
      edits.push({ kind: 'stops', node, segIds: sgs.filter((s) => s.name === street).map((s) => s.id) })
    } else if (control.kind === 'signal') edits.push({ kind: 'signal', node, cycleS: control.cycleS, mainGreenShare: control.mainGreenShare })
    if (ban) {
      const from = sgs[ban.from % sgs.length]
      const others = sgs.filter((s) => s !== from)
      edits.push({ kind: 'turn', node, fromSeg: from.id, toSeg: others[ban.to % others.length].id, allowed: false })
    }
  }
  return edits
}

const ADJUSTED = { ...DEFAULT_DEMAND.hcm, adjust: 1 }
const CLASSES = ['residential', 'residential', 'tertiary', 'secondary', 'primary']
const MAX_SIDE = 6

const tagsArb: fc.Arbitrary<Record<string, string>> = fc
  .record({
    highway: fc.constantFrom(...CLASSES),
    oneway: fc.oneof({ arbitrary: fc.constant(false), weight: 3 }, { arbitrary: fc.constant(true), weight: 1 }),
    hgv: fc.oneof(
      { arbitrary: fc.constant(undefined), weight: 72 },
      { arbitrary: fc.constant('no'), weight: 20 },
      { arbitrary: fc.constant('designated'), weight: 8 },
    ),
  })
  .map(({ highway, oneway, hgv }) => ({ highway, ...(oneway ? { oneway: 'yes' } : {}), ...(hgv ? { hgv } : {}) }))

/** A grid of 3 to 6 rows and columns with one-way streets, streets closed to trucks, stops with a gap per movement, a signal and turn bans. */
const graphArb: fc.Arbitrary<Graph> = fc
  .record({
    rows: fc.integer({ min: 3, max: MAX_SIDE }),
    cols: fc.integer({ min: 3, max: MAX_SIDE }),
    rowTags: fc.array(tagsArb, { minLength: MAX_SIDE, maxLength: MAX_SIDE }),
    colTags: fc.array(tagsArb, { minLength: MAX_SIDE, maxLength: MAX_SIDE }),
    plan: fc.array(crossingArb, { minLength: MAX_SIDE * MAX_SIDE, maxLength: MAX_SIDE * MAX_SIDE }),
  })
  .map(({ rows, cols, rowTags, colTags, plan }) => {
    const net = grid({ rows, cols, rowTags: (r) => rowTags[r], colTags: (c) => colTags[c] })
    return buildGraph(applyEdits(net, crossingEdits(net, plan)), 'car', undefined, undefined, ADJUSTED)
  })

/** What one iteration routes on: link costs of 10 to 25 by steps of 5 (ties on purpose), truck costs and movement delays from loads. */
function costsArb(g: Graph) {
  const perLink = <T>(arb: fc.Arbitrary<T>) => fc.array(arb, { minLength: g.nLinks, maxLength: g.nLinks })
  return fc
    .record({
      costs: perLink(fc.constantFrom(10, 15, 20, 25)),
      pcu: perLink(fc.integer({ min: 0, max: 5 }).map((k) => k * 150)),
      leftShare: perLink(fc.double({ min: 0, max: 0.3, noNaN: true })),
    })
    .map(({ costs, pcu, leftShare }) => {
      const linkCosts = Float64Array.from(costs)
      const pcuLoads = Float64Array.from(pcu)
      const leftPcu = Float64Array.from(pcuLoads, (v, l) => v * leftShare[l])
      return { costs: linkCosts, trucks: truckLinkCosts(g, linkCosts), extras: moveExtras(g, pcuLoads, leftPcu) }
    })
}

/** The movement index of the turn from `link` onto `next`. */
const moveOf = (g: Graph, link: number, next: number) => g.moveStart[link] + g.outPos[next]

/** Whether the router refuses the turn from `link` onto `next`: a U-turn on the same street, or a banned turn. */
function refused(g: Graph, link: number, next: number): boolean {
  const node = g.to[link]
  const uTurn = g.to[next] === g.from[link] && g.slot[next] >> 1 === g.slot[link] >> 1 && g.outStart[node + 1] - g.outStart[node] > 1
  return uTurn || g.banned.has(link * g.nLinks + next)
}

interface Case {
  g: Graph
  targets: number[]
  costs: Float64Array
  trucks: Float64Array
  extras: Float32Array
}

/** A generated grid, at least 2 targets in node order, and the costs of one iteration. */
const caseArb: fc.Arbitrary<Case> = graphArb.chain((g) =>
  fc
    .record({ targets: fc.subarray([...Array(g.nNodes).keys()], { minLength: 2 }), costs: costsArb(g) })
    .map(({ targets, costs }) => ({ g, targets, ...costs })),
)

/** One origin's loads on a kernel: crossing cars, cars and trucks to every target, and the trees they followed. */
function loadOrigin(kernel: AssignKernel, c: Case, origin: number, sums: OriginSums) {
  kernel.begin()
  const demand = { car: 0, through: 0, truck: 0 }
  const car = kernel.run(origin, 0)
  const carCost = Float64Array.from(c.targets, (t) => car.cost[t])
  const carTree = snapshot(car)
  for (const [n, t] of c.targets.entries()) {
    if (t === origin) continue
    // Trips also wait at unreachable targets: the kernel drops them.
    kernel.nodeFlow[t] += 1 + n * 0.37
    kernel.throughNodeFlow[t] += 0.5 + (n % 3) * 0.11
    if (Number.isFinite(carCost[n])) {
      demand.car += 1 + n * 0.37
      demand.through += 0.5 + (n % 3) * 0.11
    }
  }
  kernel.load(0)
  kernel.load(1)
  const truck = kernel.run(origin, 1)
  const truckTree = snapshot(truck)
  for (const [n, t] of c.targets.entries()) {
    if (t === origin) continue
    kernel.nodeFlow[t] += 0.2 + n * 0.05
    if (Number.isFinite(truck.cost[t])) demand.truck += 0.2 + n * 0.05
  }
  kernel.load(2)
  kernel.collect(sums)
  return { demand, carTree, truckTree }
}

/** The tree's arrays outlive the next `run` of the kernel only as copies. */
function snapshot(t: ShortestPathTree): ShortestPathTree {
  return { cost: t.cost.slice(), predLink: t.predLink.slice(), linkCost: t.linkCost.slice(), linkPred: t.linkPred.slice(), order: t.order.slice(), settled: t.settled }
}

/** A WebAssembly kernel whose trees stop at `targets`. */
function wasmWith(g: Graph, targets: number[]): WasmKernel {
  const kernel = new WasmKernel(g)
  kernel.setTargets(targets)
  return kernel
}

function prepare(kernel: AssignKernel, c: Case) {
  kernel.setCosts(0, c.costs)
  kernel.setCosts(1, c.trucks)
  kernel.setExtras(c.extras)
}

const RUNS = { numRuns: 30 }

/** One fixed draw, for the tests that are not properties. */
const sample = async <T>(arb: fc.Arbitrary<T>, seed: number): Promise<T> => (await fc.sample(arb, { seed, numRuns: 1 }))[0]
const LOADS = ['aux', 'throughAux', 'truckAux', 'moveAux'] as const

/** Runs every origin of a case through both kernels. */
function origins(c: Case) {
  const ctx = { car: c.g, zones: c.targets.map((node) => ({ node })) } as unknown as OriginContext
  const ts = new TsKernel(c.g)
  const wasm = wasmWith(c.g, c.targets)
  prepare(ts, c)
  prepare(wasm, c)
  return c.targets.map((origin) => {
    const sums = { ts: newSums(ctx), wasm: newSums(ctx) }
    const run = { ts: loadOrigin(ts, c, origin, sums.ts), wasm: loadOrigin(wasm, c, origin, sums.wasm) }
    return { origin, sums, run }
  })
}

describe('assignment kernel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads the WebAssembly module', async () => {
    const { g } = await sample(caseArb, 7)
    expect(createKernel(g)).toBeInstanceOf(WasmKernel)
    expect(createKernel(g, false)).toBeInstanceOf(TsKernel)
  })

  it('falls back on TypeScript when the module does not load', async () => {
    const { g } = await sample(caseArb, 7)
    vi.spyOn(WebAssembly, 'Instance').mockImplementation(() => {
      throw new WebAssembly.CompileError('WebAssembly interdit')
    })
    expect(createKernel(g)).toBeInstanceOf(TsKernel)
  })

  it('gives the loads of the TypeScript path with WebAssembly, minor stops with a gap per movement included', async () => {
    const all = (): Record<string, string> => ({ highway: 'residential' })
    const net = grid({ rows: 6, cols: 6, rowTags: (r) => ({ highway: r === 2 ? 'primary' : 'residential', ...(r === 4 ? { oneway: 'yes' } : {}) }), colTags: all })
    const at = segmentsAt(net)
    const edits: Edit[] = [...at]
      .filter(([, sgs]) => sgs.length === 4)
      .map(([node, sgs]) => ({ kind: 'stops', node, segIds: sgs.filter((s) => s.name.startsWith('C')).map((s) => s.id) }))
    const g = buildGraph(applyEdits(net, edits), 'car', undefined, undefined, ADJUSTED)
    const c: Case = { g, targets: [...Array(g.nNodes).keys()].filter((n) => n % 3 === 0), ...(await sample(costsArb(g), 11)) }
    // With a gap per movement, a minor stop puts its delay on the movements.
    const stopLinks = [...Array(g.nLinks).keys()].filter((l) => g.stop[l] === 1 && delayOnMovements(g, l))
    expect(stopLinks.length).toBeGreaterThan(0)
    expect(stopLinks.some((l) => c.extras[g.moveStart[l]] > 0)).toBe(true)

    const ctx = { car: g, zones: c.targets.map((node) => ({ node })) } as unknown as OriginContext
    const totals = { ts: newSums(ctx), wasm: newSums(ctx) }
    const ts = new TsKernel(g)
    const wasm = wasmWith(g, c.targets)
    prepare(ts, c)
    prepare(wasm, c)
    for (const origin of c.targets) {
      const sums = { ts: newSums(ctx), wasm: newSums(ctx) }
      loadOrigin(ts, c, origin, sums.ts)
      loadOrigin(wasm, c, origin, sums.wasm)
      for (const key of LOADS) for (let k = 0; k < sums.ts[key].length; k++) {
        totals.ts[key][k] += sums.ts[key][k]
        totals.wasm[key][k] += sums.wasm[key][k]
      }
    }
    for (const key of LOADS) {
      expect(Math.max(...totals.ts[key])).toBeGreaterThan(0)
      for (let k = 0; k < totals.ts[key].length; k++) expect(Math.abs(totals.wasm[key][k] - totals.ts[key][k])).toBeLessThanOrEqual(1e-9)
    }
    // Trips through a stop load its movements.
    expect(stopLinks.some((l) => totals.wasm.moveAux.subarray(g.moveStart[l], g.moveStart[l + 1]).some((v) => v > 0))).toBe(true)
  })
})

/**
 * A one-way chain of `n` links, node `i` to node `i + 1`, with one banned turn from `ban` onto `ban + 1`.
 * Only the fields both kernels read are filled.
 */
function chain(n: number, ban: number): Graph {
  const idx = (k: number) => Int32Array.from({ length: k }, (_, i) => i)
  return {
    nNodes: n + 1,
    nLinks: n,
    from: idx(n),
    to: Int32Array.from({ length: n }, (_, i) => i + 1),
    slot: Int32Array.from({ length: n }, (_, i) => i * 2),
    outStart: Int32Array.from({ length: n + 2 }, (_, i) => Math.min(i, n)),
    outLinks: idx(n),
    // Every link but the last has one movement: onto the next link.
    moveStart: Int32Array.from({ length: n + 1 }, (_, i) => Math.min(i, n - 1)),
    outPos: new Int32Array(n),
    moveKind: new Uint8Array(n - 1),
    banned: new Set([ban * n + ban + 1]),
  } as unknown as Graph
}

describe('assignment kernel, grands graphes', () => {
  it('respecte un virage interdit au-delà de 65 536 liens', () => {
    const n = 70_000
    const ban = n - 3
    const g = chain(n, ban)
    const targets = [0, ban, ban + 1, ban + 2, n]
    const ones = new Float64Array(n).fill(1)
    const c: Case = { g, targets, costs: ones, trucks: ones, extras: new Float32Array(n - 1) }
    const ctx = { car: g, zones: targets.map((node) => ({ node })) } as unknown as OriginContext
    const ts = new TsKernel(g)
    const wasm = wasmWith(g, targets)
    prepare(ts, c)
    prepare(wasm, c)
    const sums = { ts: newSums(ctx), wasm: newSums(ctx) }
    const run = { ts: loadOrigin(ts, c, 0, sums.ts), wasm: loadOrigin(wasm, c, 0, sums.wasm) }
    for (const kernel of ['ts', 'wasm'] as const) {
      const tree = run[kernel].carTree
      expect(tree.linkCost[ban], kernel).toBe(ban + 1)
      expect(tree.linkCost[ban + 1], kernel).toBe(Infinity)
      expect(tree.cost[ban + 2], kernel).toBe(Infinity)
    }
    for (const t of targets) expect(run.wasm.carTree.cost[t], `zone ${t}`).toBe(run.ts.carTree.cost[t])
    for (const key of LOADS) {
      const a = sums.ts[key]
      const b = sums.wasm[key]
      for (let k = 0; k < a.length; k++) expect(Math.abs(b[k] - a[k]), `${key}[${k}]`).toBeLessThanOrEqual(1e-9)
    }
    expect(sums.ts.aux[ban]).toBeGreaterThan(0)
    expect(sums.wasm.aux[ban + 1]).toBe(0)
  })
})

describe('assignment kernel, propriétés sur des graphes générés', () => {
  it('propriété : le noyau WebAssembly donne les charges de TsKernel, lien par lien (donc slot par slot)', async () => {
    await fc.assert(
      fc.property(caseArb, (c) => {
        for (const { origin, sums } of origins(c)) {
          for (const key of LOADS) {
            const a = sums.ts[key]
            const b = sums.wasm[key]
            for (let k = 0; k < a.length; k++) expect(Math.abs(b[k] - a[k]), `origine ${origin}, ${key}[${k}]`).toBeLessThanOrEqual(1e-9)
          }
        }
      }),
      RUNS,
    )
  })

  it('propriété : les flux qui quittent une origine égalent la demande vers les destinations atteintes', async () => {
    // Each trip enters its route on exactly one first link: a link the tree reaches with no predecessor.
    const leaving = (tree: ShortestPathTree, load: Float64Array) => {
      let sum = 0
      for (let k = 0; k < tree.settled; k++) if (tree.linkPred[tree.order[k]] === -1) sum += load[tree.order[k]]
      return sum
    }
    await fc.assert(
      fc.property(caseArb, (c) => {
        for (const { origin, sums, run } of origins(c)) {
          for (const kernel of ['ts', 'wasm'] as const) {
            const { demand, carTree, truckTree } = run[kernel]
            const label = `origine ${origin}, ${kernel}`
            expect(leaving(carTree, sums[kernel].aux), label).toBeCloseTo(demand.car, 9)
            expect(leaving(carTree, sums[kernel].throughAux), label).toBeCloseTo(demand.through, 9)
            expect(leaving(truckTree, sums[kernel].truckAux), label).toBeCloseTo(demand.truck, 9)
          }
        }
      }),
      RUNS,
    )
  })

  it('propriété : aucun camion sur un lien interdit, aucun flux sur un demi-tour ou un virage interdit', async () => {
    let checked = 0
    await fc.assert(
      fc.property(caseArb, (c) => {
        const { g } = c
        for (const { sums } of origins(c)) {
          for (const kernel of ['ts', 'wasm'] as const) {
            for (let l = 0; l < g.nLinks; l++) if (g.truck[l] === 1) expect(sums[kernel].truckAux[l]).toBe(0)
            for (let l = 0; l < g.nLinks; l++) {
              for (let p = g.outStart[g.to[l]]; p < g.outStart[g.to[l] + 1]; p++) {
                const next = g.outLinks[p]
                if (!refused(g, l, next)) continue
                checked++
                expect(sums[kernel].moveAux[moveOf(g, l, next)]).toBe(0)
              }
            }
          }
        }
      }),
      RUNS,
    )
    expect(checked).toBeGreaterThan(0)
  })

  it('propriété : les distances respectent chaque virage permis et sont les mêmes dans les deux noyaux', async () => {
    let checked = 0
    await fc.assert(
      fc.property(caseArb, (c) => {
        const { g } = c
        for (const { origin, run } of origins(c)) {
          for (const kernel of ['ts', 'wasm'] as const) {
            for (const [tree, costs] of [[run[kernel].carTree, c.costs], [run[kernel].truckTree, c.trucks]] as const) {
              // The WebAssembly kernel stops right after settling its last target, before relaxing it.
              const relaxed = kernel === 'wasm' ? tree.settled - 1 : tree.settled
              for (let k = 0; k < relaxed; k++) {
                const link = tree.order[k]
                expect(tree.cost[g.to[link]]).toBeLessThanOrEqual(tree.linkCost[link])
                for (let p = g.outStart[g.to[link]]; p < g.outStart[g.to[link] + 1]; p++) {
                  const next = g.outLinks[p]
                  if (refused(g, link, next)) continue
                  checked++
                  const bound = tree.linkCost[link] + costs[next] + c.extras[moveOf(g, link, next)]
                  expect(tree.linkCost[next], `origine ${origin}, ${kernel}, lien ${link} vers ${next}`).toBeLessThanOrEqual(bound)
                }
              }
            }
          }
          for (const which of ['carTree', 'truckTree'] as const) for (const t of c.targets) expect(run.wasm[which].cost[t]).toBe(run.ts[which].cost[t])
        }
      }),
      RUNS,
    )
    expect(checked).toBeGreaterThan(0)
  })

  it('propriété : rejouer la même origine deux fois de suite donne le même arbre et les mêmes charges', async () => {
    await fc.assert(
      fc.property(caseArb, (c) => {
        const ctx = { car: c.g, zones: c.targets.map((node) => ({ node })) } as unknown as OriginContext
        for (const kernel of [new TsKernel(c.g), wasmWith(c.g, c.targets)]) {
          prepare(kernel, c)
          // Every origin but the first follows another one: state left by `begin` would show here.
          for (const origin of c.targets) {
            const sums = [newSums(ctx), newSums(ctx)]
            // `order` is valid up to `settled` only: the rest is scratch space.
            const runs = sums.map((s) => loadOrigin(kernel, c, origin, s)).map(({ demand, carTree, truckTree }) => ({
              demand,
              trees: [carTree, truckTree].map((t) => ({ ...t, order: t.order.subarray(0, t.settled) })),
            }))
            expect(runs[1], `origine ${origin}`).toEqual(runs[0])
            expect(sums[1], `origine ${origin}`).toEqual(sums[0])
          }
        }
      }),
      RUNS,
    )
  })

  it('propriété : le coût de chaque cible ne dépend pas de l\'ordre des cibles passées à WasmKernel', async () => {
    const permuted = caseArb.chain((c) =>
      fc.shuffledSubarray(c.targets, { minLength: c.targets.length, maxLength: c.targets.length }).map((order) => ({ c, order })),
    )
    await fc.assert(
      fc.property(permuted, ({ c, order }) => {
        const ctx = { car: c.g, zones: c.targets.map((node) => ({ node })) } as unknown as OriginContext
        const sorted = wasmWith(c.g, c.targets)
        const shuffled = wasmWith(c.g, order)
        prepare(sorted, c)
        prepare(shuffled, c)
        for (const origin of c.targets) {
          const a = loadOrigin(sorted, c, origin, newSums(ctx))
          const b = loadOrigin(shuffled, c, origin, newSums(ctx))
          for (const which of ['carTree', 'truckTree'] as const) {
            for (const t of c.targets) expect(b[which].cost[t], `origine ${origin}, cible ${t}, ${which}`).toBe(a[which].cost[t])
          }
        }
      }),
      RUNS,
    )
  })
})

/** A grid and its costs, then origins drawn with their own targets: none, the origin alone, duplicates, any node. */
const routedArb = graphArb.chain((g) => {
  const node = fc.nat({ max: g.nNodes - 1 })
  const step = node.chain((origin) =>
    fc.record({
      origin: fc.constant(origin),
      targets: fc.oneof(fc.constant<number[]>([]), fc.constant<number[]>([origin]), fc.array(node, { minLength: 1, maxLength: 8 }).map((t) => [...t, t[0]])),
    }),
  )
  return fc.record({ g: fc.constant(g), costs: costsArb(g), steps: fc.array(step, { minLength: 1, maxLength: 8 }) })
})

/** Cost and links of the tree's route to `node`, read from the destination back. */
function route(tree: ShortestPathTree, node: number) {
  const links: number[] = []
  for (let l = tree.predLink[node]; l !== -1; l = tree.linkPred[l]) links.push(l)
  return { cost: tree.cost[node], links }
}

describe('assignment kernel, cibles par origine', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("propriété : l'arbre borné donne à chaque cible le coût et le chemin de l'arbre complet", async () => {
    let unreached = 0
    let stopped = 0
    await fc.assert(
      fc.property(routedArb, ({ g, costs, steps }) => {
        const full = new TsKernel(g)
        const bounded = new WasmKernel(g)
        for (const kernel of [full, bounded]) prepare(kernel, { g, targets: [], ...costs })
        for (const { origin, targets } of steps) {
          bounded.setTargets(targets)
          for (const which of [0, 1] as const) {
            const whole = full.run(origin, which)
            const tree = bounded.run(origin, which)
            if (tree.settled < whole.settled) stopped++
            // With no target the tree is complete: every node is compared.
            for (const t of targets.length ? targets : Array.from({ length: g.nNodes }, (_, n) => n)) {
              if (!Number.isFinite(whole.cost[t])) unreached++
              expect(route(tree, t), `origine ${origin}, cible ${t}, coûts ${which}`).toEqual(route(whole, t))
            }
          }
        }
      }),
      RUNS,
    )
    expect(stopped).toBeGreaterThan(0)
    expect(unreached).toBeGreaterThan(0)
  })

  it("propriété : le résultat d'une origine ne dépend pas des arbres calculés avant sur le même noyau", async () => {
    await fc.assert(
      fc.property(routedArb, ({ g, costs, steps }) => {
        const ctx = { car: g, zones: [] } as unknown as OriginContext
        for (const make of [() => new TsKernel(g), () => new WasmKernel(g)]) {
          const used: AssignKernel = make()
          prepare(used, { g, targets: [], ...costs })
          for (const { origin, targets } of steps) {
            const [after, alone] = [used, make()].map((kernel) => {
              if (kernel !== used) prepare(kernel, { g, targets: [], ...costs })
              kernel.setTargets(targets)
              const sums = newSums(ctx)
              const { carTree, truckTree } = loadOrigin(kernel, { g, targets, ...costs }, origin, sums)
              return { sums, trees: [carTree, truckTree].map((t) => ({ ...t, order: t.order.subarray(0, t.settled) })) }
            })
            expect(after, `origine ${origin}`).toEqual(alone)
          }
        }
      }),
      RUNS,
    )
  })

  it('propriété : WasmKernel et TsKernel donnent les mêmes charges avec des cibles par origine', async () => {
    await fc.assert(
      fc.property(routedArb, ({ g, costs, steps }) => {
        const ctx = { car: g, zones: [] } as unknown as OriginContext
        const kernels = [new TsKernel(g), new WasmKernel(g)]
        for (const kernel of kernels) prepare(kernel, { g, targets: [], ...costs })
        for (const { origin, targets } of steps) {
          const [ts, wasm] = kernels.map((kernel) => {
            kernel.setTargets(targets)
            const sums = newSums(ctx)
            loadOrigin(kernel, { g, targets, ...costs }, origin, sums)
            return sums
          })
          for (const key of LOADS) for (let k = 0; k < ts[key].length; k++) expect(Math.abs(wasm[key][k] - ts[key][k]), `origine ${origin}, ${key}[${k}]`).toBeLessThanOrEqual(1e-9)
        }
      }),
      RUNS,
    )
  })

  // `OriginLoader` chooses the targets: a node that receives trips and is not one would lose them without an error.
  it("propriété : les cibles choisies par origine donnent les sommes des arbres complets, trajets non desservis compris", async () => {
    const HOUR = 8
    const loadedArb = graphArb.chain((g) =>
      fc.integer({ min: 2, max: 7 }).chain((n) => {
        // Mostly zeros: an origin often has few destinations, or none.
        const matrix = fc.array(fc.oneof({ arbitrary: fc.constant(0), weight: 8 }, { arbitrary: fc.integer({ min: 1, max: 400 }), weight: 1 }), { minLength: n * n, maxLength: n * n }).map((v) => Float64Array.from(v))
        return fc.record({
          g: fc.constant(g),
          costs: costsArb(g),
          nodes: fc.array(fc.nat({ max: g.nNodes - 1 }), { minLength: n, maxLength: n }),
          demand: fc.record({ outbound: matrix, inbound: matrix, external: matrix, through: matrix }),
          od: fc.option(fc.record({ covered: fc.array(fc.boolean(), { minLength: n * n, maxLength: n * n }), person: matrix, external: matrix }), { nil: undefined }),
          truckShare: fc.constantFrom(0, 0.05, 0.2),
          carCostPerKm: fc.constantFrom(0, 0.4),
        })
      }),
    )
    let loaded = 0
    let unserved = 0
    await fc.assert(
      fc.property(loadedArb, ({ g, costs, nodes, demand, od, truckShare, carCostPerKm }) => {
        const n = nodes.length
        const zones = nodes.map((node) => ({ node, truckShare, hourly: null }) as unknown as Zone)
        const hours = (v: Float64Array) => Array.from({ length: 24 }, () => v)
        const ctx: OriginContext = {
          car: g,
          zones,
          demand: { ...demand, od: od && { covered: Uint8Array.from(od.covered, Number), person: hours(od.person), external: hours(od.external) } } as unknown as OriginContext['demand'],
          params: { ...DEFAULT_DEMAND, valueOfTime: { ...DEFAULT_DEMAND.valueOfTime, carCostPerKm } },
          bikeMin: new Float64Array(n * n).fill(12),
        }
        const hour: HourContext = { hour: HOUR, share: 0.1, throughShare: 0.1, local: 1, out: 0.6, transit: new Float64Array(n * n).fill(Infinity) }
        // No link enters the first zone: it is out of reach of every other node.
        const routing = costs.costs.map((c, l) => (g.to[l] === nodes[0] ? Infinity : c))
        const load = () => {
          const sums = newSums(ctx)
          new OriginLoader(ctx, [...zones.keys()]).run(hour, routing, costs.extras, sums)
          return sums
        }
        const bounded = load()
        const spy = vi.spyOn(WasmKernel.prototype, 'setTargets').mockImplementation(() => {})
        const complete = load()
        spy.mockRestore()
        expect(bounded).toEqual(complete)
        loaded += bounded.modeTrips.car + bounded.modeTrips.truck
        unserved += bounded.unserved
      }),
      { numRuns: 60 },
    )
    expect(loaded).toBeGreaterThan(0)
    expect(unserved).toBeGreaterThan(0)
  })

  it("la mémoire du noyau WebAssembly ne grandit plus après une première passe sur toutes les origines", async () => {
    const c = await sample(caseArb, 7)
    const kernel = new WasmKernel(c.g)
    prepare(kernel, c)
    const { memory } = (kernel as unknown as { x: { memory: WebAssembly.Memory } }).x
    const nodes = Array.from({ length: c.g.nNodes }, (_, n) => n)
    const pass = () => {
      for (const origin of nodes) {
        kernel.setTargets([...nodes, ...nodes].filter((n) => (n + origin) % 3 === 0))
        kernel.run(origin, 0)
        kernel.load(1)
      }
    }
    pass()
    const after = memory.buffer.byteLength
    for (let k = 0; k < 500; k++) pass()
    expect(memory.buffer.byteLength).toBe(after)
  })
})
