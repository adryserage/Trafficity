/** Binary min-heap keyed by float cost, with lazy deletion handled by the caller. */
export class MinHeap {
  private nodes = new Int32Array(1024)
  private keys = new Float64Array(1024)
  size = 0
  lastKey = 0

  push(node: number, key: number): void {
    if (this.size === this.nodes.length) {
      const nodes = new Int32Array(this.size * 2)
      nodes.set(this.nodes)
      this.nodes = nodes
      const keys = new Float64Array(this.size * 2)
      keys.set(this.keys)
      this.keys = keys
    }
    let i = this.size++
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (this.keys[parent] <= key) break
      this.nodes[i] = this.nodes[parent]
      this.keys[i] = this.keys[parent]
      i = parent
    }
    this.nodes[i] = node
    this.keys[i] = key
  }

  /** Pops the minimum; its key is left in `lastKey`. */
  pop(): number {
    const top = this.nodes[0]
    this.lastKey = this.keys[0]
    const node = this.nodes[--this.size]
    const key = this.keys[this.size]
    let i = 0
    for (;;) {
      let child = 2 * i + 1
      if (child >= this.size) break
      if (child + 1 < this.size && this.keys[child + 1] < this.keys[child]) child++
      if (this.keys[child] >= key) break
      this.nodes[i] = this.nodes[child]
      this.keys[i] = this.keys[child]
      i = child
    }
    this.nodes[i] = node
    this.keys[i] = key
    return top
  }
}
