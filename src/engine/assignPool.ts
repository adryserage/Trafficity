import { addSums, newSums, originsOfPart, OriginLoader, type AssignStep, type HourContext, type OriginContext, type OriginSums } from './assign'

/** Messages to a pool worker. Each worker keeps the context it was given until the next `init`. */
export type PoolMessage =
  | { type: 'init'; ctx: OriginContext; part: number; parts: number }
  | { type: 'hour'; hour: HourContext }
  | { type: 'run'; routing: Float64Array; extras: Float32Array }

export type PoolReply = { type: 'sums'; sums: OriginSums } | { type: 'error'; message: string }

/** A pool worker that failed to start or to answer, as opposed to an error of the run itself. */
export class PoolError extends Error {}

/** What `AssignPool` needs of a worker: a browser `Worker` fits, and so does a thin adapter over Node's `worker_threads`. */
export interface PoolWorker {
  postMessage(message: PoolMessage): void
  terminate(): void | Promise<unknown>
  onmessage: ((event: { data: PoolReply }) => void) | null
  onerror: ((event: unknown) => void) | null
}

/** The worker side: call it with every message, and it answers through `post`. */
export function poolHandler(post: (reply: PoolReply) => void): (message: PoolMessage) => void {
  let loader: OriginLoader | null = null
  let hour: HourContext | null = null
  let sums: OriginSums | null = null
  return (message) => {
    try {
      if (message.type === 'init') {
        loader = new OriginLoader(message.ctx, originsOfPart(message.ctx.zones.length, message.part, message.parts))
        sums = newSums(message.ctx)
      } else if (message.type === 'hour') {
        hour = message.hour
      } else if (loader && hour && sums) {
        loader.run(hour, message.routing, message.extras, sums)
        post({ type: 'sums', sums })
      } else {
        throw new Error('Travail demandé avant le contexte du calcul.')
      }
    } catch (error) {
      post({ type: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }
}

/**
 * Shares the origin zones of an assignment among worker threads. The calling thread loads the first share itself while
 * the workers load theirs, so `parts` counts it. Each iteration sends the routing costs out and the loads back.
 */
export class AssignPool {
  readonly parts: number
  private readonly workers: PoolWorker[]

  /** `create` makes one worker; the pool makes `parts - 1` of them. */
  constructor(create: () => PoolWorker, parts: number) {
    this.parts = Math.max(1, Math.floor(parts))
    this.workers = []
    try {
      for (let k = 1; k < this.parts; k++) this.workers.push(create())
    } catch (error) {
      this.dispose()
      throw new PoolError(error instanceof Error ? error.message : String(error))
    }
  }

  dispose() {
    for (const worker of this.workers) void worker.terminate()
    this.workers.length = 0
  }

  async run<T>(steps: Generator<AssignStep, T, OriginSums>): Promise<T> {
    let ctx: OriginContext | null = null
    let hour: HourContext | null = null
    let local!: OriginLoader
    let total!: OriginSums
    let next = steps.next()
    while (!next.done) {
      const step = next.value
      if (step.ctx !== ctx) {
        ctx = step.ctx
        local = new OriginLoader(ctx, originsOfPart(ctx.zones.length, 0, this.parts))
        total = newSums(ctx)
        this.workers.forEach((worker, k) => worker.postMessage({ type: 'init', ctx: step.ctx, part: k + 1, parts: this.parts }))
        hour = null
      }
      if (step.hour !== hour) {
        hour = step.hour
        for (const worker of this.workers) worker.postMessage({ type: 'hour', hour: step.hour })
      }
      const replies = this.workers.map((worker) => new Promise<OriginSums>((resolve, reject) => {
        worker.onmessage = (event) => (event.data.type === 'sums' ? resolve(event.data.sums) : reject(new PoolError(event.data.message)))
        worker.onerror = (event) => reject(new PoolError(event instanceof Error ? event.message : 'Un worker du calcul a échoué.'))
        worker.postMessage({ type: 'run', routing: step.routing, extras: step.extras })
      }))
      local.run(step.hour, step.routing, step.extras, total)
      for (const reply of await Promise.all(replies)) addSums(total, reply)
      next = steps.next(total)
    }
    return next.value
  }
}
