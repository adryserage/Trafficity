import { KERNEL_WASM_BASE64 } from './kernelWasm'
import { Router, type Graph, type ShortestPathTree } from './graph'
import type { OriginSums } from './assign'

/** Which car costs a shortest-path tree routes on: 0 the cars' (or their generalized cost), 1 the trucks'. */
export type CostSet = 0 | 1
/** Which flows `load` pushes up the tree: 0 crossing cars, 1 cars (both with their movements), 2 trucks. */
export type LoadKind = 0 | 1 | 2

/**
 * The inner loop of an assignment: a shortest-path tree from an origin, and the trips of its destinations pushed back
 * up it. `WasmKernel` runs it in WebAssembly, `TsKernel` in TypeScript with the same results.
 * Flows and trees live inside the kernel; the arrays it hands out are only valid until the next `run`.
 */
export interface AssignKernel {
  /** Trips waiting at each node for the next `load`, as persons or vehicles per hour. */
  readonly nodeFlow: Float64Array
  readonly throughNodeFlow: Float64Array
  setCosts(which: CostSet, costs: ArrayLike<number>): void
  /** Seconds added per movement, indexed like `Graph.moveStart`. */
  setExtras(extras: ArrayLike<number>): void
  /** The nodes the next trees must reach, duplicates allowed. With none, as in a new kernel, the trees are complete. */
  setTargets(nodes: ArrayLike<number>): void
  /** Zeroes the loads and flows of a new iteration. */
  begin(): void
  /**
   * The shortest-path tree from `origin`. Only the costs of the targets (`setTargets`) are defined: the WebAssembly
   * kernel stops once it has reached them all, so other nodes may stay at Infinity. Callers read and load targets only.
   */
  run(origin: number, which: CostSet): ShortestPathTree
  /** Pushes `nodeFlow` (or `throughNodeFlow` for kind 0) up the last tree and adds it to the matching load. */
  load(kind: LoadKind): void
  /** Copies the loads added since `begin` into `sums`. */
  collect(sums: OriginSums): void
}

/**
 * Pushes trips from each destination back up its shortest-path tree. Trips reach a node on its best arriving link,
 * then follow each link's predecessor; links are visited in reverse settle order, so children come before parents.
 */
export function loadTree(g: Graph, tree: ShortestPathTree, nodeFlow: Float64Array, linkFlow: Float64Array, target: Float64Array, moves?: Float64Array) {
  for (let k = tree.settled - 1; k >= 0; k--) {
    const link = tree.order[k]
    const node = g.to[link]
    let flow = linkFlow[link]
    if (tree.predLink[node] === link && nodeFlow[node] !== 0) {
      flow += nodeFlow[node]
      nodeFlow[node] = 0
    }
    if (flow === 0) continue
    linkFlow[link] = 0
    target[link] += flow
    const before = tree.linkPred[link]
    if (before !== -1) {
      linkFlow[before] += flow
      if (moves) moves[g.moveStart[before] + g.outPos[link]] += flow
    }
  }
  nodeFlow.fill(0)
}

export class TsKernel implements AssignKernel {
  readonly nodeFlow: Float64Array
  readonly throughNodeFlow: Float64Array
  private readonly router: Router
  private readonly linkFlow: Float64Array
  private readonly throughLinkFlow: Float64Array
  private readonly aux: Float64Array
  private readonly throughAux: Float64Array
  private readonly truckAux: Float64Array
  private readonly moveAux: Float64Array
  private readonly costs: [ArrayLike<number>, ArrayLike<number>] = [[], []]
  private extras: ArrayLike<number> | undefined
  private tree!: ShortestPathTree

  private readonly g: Graph

  constructor(g: Graph) {
    this.g = g
    this.router = new Router(g)
    this.nodeFlow = new Float64Array(g.nNodes)
    this.throughNodeFlow = new Float64Array(g.nNodes)
    this.linkFlow = new Float64Array(g.nLinks)
    this.throughLinkFlow = new Float64Array(g.nLinks)
    this.aux = new Float64Array(g.nLinks)
    this.throughAux = new Float64Array(g.nLinks)
    this.truckAux = new Float64Array(g.nLinks)
    this.moveAux = new Float64Array(g.moveKind.length)
  }

  setCosts(which: CostSet, costs: ArrayLike<number>) {
    this.costs[which] = costs
  }

  setExtras(extras: ArrayLike<number>) {
    this.extras = extras
  }

  /** `Router` builds complete trees: they hold every target. */
  setTargets() {}

  begin() {
    for (const v of [this.nodeFlow, this.throughNodeFlow, this.linkFlow, this.throughLinkFlow, this.aux, this.throughAux, this.truckAux, this.moveAux]) v.fill(0)
  }

  run(origin: number, which: CostSet) {
    this.tree = this.router.run(origin, this.costs[which], this.extras)
    return this.tree
  }

  load(kind: LoadKind) {
    const { g, tree } = this
    if (kind === 0) loadTree(g, tree, this.throughNodeFlow, this.throughLinkFlow, this.throughAux, this.moveAux)
    else if (kind === 1) loadTree(g, tree, this.nodeFlow, this.linkFlow, this.aux, this.moveAux)
    else loadTree(g, tree, this.nodeFlow, this.linkFlow, this.truckAux)
  }

  collect(sums: OriginSums) {
    sums.aux.set(this.aux)
    sums.throughAux.set(this.throughAux)
    sums.moveAux.set(this.moveAux)
    sums.truckAux.set(this.truckAux)
  }
}

interface KernelExports {
  memory: WebAssembly.Memory
  alloc(bytes: number): number
  init(...args: number[]): void
  clear_targets(): void
  add_target(node: number): void
  run_tree(origin: number, which: number): void
  load_tree(kind: number): void
  clear_loads(): void
  use_extras(on: number): void
  settled(): number
  costs_ptr(which: number): number
  [name: string]: unknown
}

let compiled: WebAssembly.Module | undefined

function wasmModule(): WebAssembly.Module {
  if (!compiled) {
    const text = atob(KERNEL_WASM_BASE64)
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
    compiled = new WebAssembly.Module(bytes)
  }
  return compiled
}

/** The same computation in WebAssembly (`engine-wasm/`). Throws when the module cannot be built or started. */
export class WasmKernel implements AssignKernel {
  private readonly x: KernelExports
  private readonly nNodes: number
  private readonly nLinks: number
  private readonly nMoves: number
  private buffer: ArrayBufferLike
  private v!: {
    nodeFlow: Float64Array
    throughNodeFlow: Float64Array
    extras: Float64Array
    costs: [Float64Array, Float64Array]
    aux: Float64Array
    throughAux: Float64Array
    truckAux: Float64Array
    moveAux: Float64Array
    tree: ShortestPathTree
  }

  constructor(g: Graph) {
    const x = new WebAssembly.Instance(wasmModule(), {}).exports as unknown as KernelExports
    this.x = x
    this.nNodes = g.nNodes
    this.nLinks = g.nLinks
    this.nMoves = g.moveKind.length
    const put = (array: Int32Array | Float64Array) => {
      const ptr = x.alloc(array.byteLength)
      new (array.constructor as typeof Int32Array)(x.memory.buffer, ptr, array.length).set(array)
      return ptr
    }
    // One banned turn is `inLink * nLinks + outLink`; it stays exact in a double.
    x.init(g.nNodes, g.nLinks, this.nMoves, put(g.from), put(g.to), put(g.slot), put(g.outStart), put(g.outLinks), put(g.moveStart), put(g.outPos), put(Float64Array.from(g.banned)), g.banned.size)
    this.buffer = x.memory.buffer
    this.bind()
  }

  private ptr(name: string): number {
    return (this.x[name] as () => number)()
  }

  private bind() {
    const { memory } = this.x
    const f64 = (name: string, n: number) => new Float64Array(memory.buffer, this.ptr(name), n)
    const i32 = (name: string, n: number) => new Int32Array(memory.buffer, this.ptr(name), n)
    const { nNodes } = this
    this.buffer = memory.buffer
    this.v = {
      nodeFlow: f64('node_flow_ptr', nNodes),
      throughNodeFlow: f64('through_node_flow_ptr', nNodes),
      extras: new Float64Array(memory.buffer, this.ptr('extras_ptr'), this.nMoves),
      costs: [0, 1].map((w) => new Float64Array(memory.buffer, this.x.costs_ptr(w), this.nLinks)) as [Float64Array, Float64Array],
      aux: f64('aux_ptr', this.nLinks),
      throughAux: f64('through_aux_ptr', this.nLinks),
      truckAux: f64('truck_aux_ptr', this.nLinks),
      moveAux: f64('move_aux_ptr', this.nMoves),
      tree: {
        cost: f64('cost_ptr', nNodes),
        predLink: i32('pred_link_ptr', nNodes),
        linkCost: f64('reach_ptr', this.nLinks),
        linkPred: i32('link_pred_ptr', this.nLinks),
        order: i32('order_ptr', this.nLinks),
        settled: 0,
      },
    }
  }

  /** The module's memory grows when its heap does, which detaches every view: make them again. */
  private sync() {
    if (this.x.memory.buffer !== this.buffer) this.bind()
  }

  get nodeFlow() {
    this.sync()
    return this.v.nodeFlow
  }

  get throughNodeFlow() {
    this.sync()
    return this.v.throughNodeFlow
  }

  setCosts(which: CostSet, costs: ArrayLike<number>) {
    this.sync()
    this.v.costs[which].set(costs)
  }

  setExtras(extras: ArrayLike<number>) {
    this.sync()
    this.v.extras.set(extras)
    this.x.use_extras(1)
  }

  // One call per node: `alloc` never frees, so a list copied for each origin would grow the memory.
  setTargets(nodes: ArrayLike<number>) {
    this.x.clear_targets()
    for (let k = 0; k < nodes.length; k++) this.x.add_target(nodes[k])
  }

  begin() {
    this.x.clear_loads()
  }

  run(origin: number, which: CostSet) {
    this.x.run_tree(origin, which)
    this.sync()
    this.v.tree.settled = this.x.settled()
    return this.v.tree
  }

  load(kind: LoadKind) {
    this.x.load_tree(kind)
  }

  collect(sums: OriginSums) {
    this.sync()
    sums.aux.set(this.v.aux)
    sums.throughAux.set(this.v.throughAux)
    sums.moveAux.set(this.v.moveAux)
    sums.truckAux.set(this.v.truckAux)
  }
}

/** The WebAssembly kernel, or the TypeScript one when the module does not load. */
export function createKernel(g: Graph, wasm = true): AssignKernel {
  if (wasm) {
    try {
      return new WasmKernel(g)
    } catch {
      // WebAssembly forbidden or unavailable: same results, slower.
    }
  }
  return new TsKernel(g)
}
