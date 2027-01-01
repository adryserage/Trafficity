/// <reference lib="webworker" />
import { AssignPool, PoolError, type PoolWorker } from '../engine/assignPool'
import { messageOf } from '../engine/messageOf'
import { sampleTrips, simulate, simulateWith, streetsKey, type KeyedSample, type Simulation, type SimulationInput } from '../engine/simulate'
import { readGtfsZip, type GtfsFeed } from '../engine/gtfs'
import type { RunResult } from '../engine/types'

export type WorkerRequest =
  | { type: 'simulate'; requestId: number; input: SimulationInput }
  | { type: 'paths'; requestId: number; scenarioKey: string; hour: number; count: number }
  | { type: 'gtfs'; requestId: number; buffer: ArrayBuffer }

export type WorkerResponse =
  | { type: 'progress'; requestId: number; share: number }
  | { type: 'result'; requestId: number; result: RunResult }
  | { type: 'paths'; requestId: number; paths: KeyedSample | null }
  | { type: 'gtfs'; requestId: number; feed: GtfsFeed }
  | { type: 'error'; requestId: number; message: string }

/** Last run per scenario key (sector and variant), kept for the vehicle animation. */
const runs = new Map<string, { sim: Simulation; input: SimulationInput }>()
const post = (message: WorkerResponse) => self.postMessage(message)

/** Most workers the assignment is shared among, this one included. */
const MAX_PARTS = 8
let pool: AssignPool | null | undefined

/** One thread stays free for the interface; without workers or with a single core, the run stays on this thread. */
function assignPool(): AssignPool | null {
  if (pool !== undefined) return pool
  pool = null
  const parts = Math.min(MAX_PARTS, (self.navigator.hardwareConcurrency || 1) - 1)
  if (parts > 1 && typeof Worker !== 'undefined') {
    try {
      pool = new AssignPool(() => new Worker(new URL('./assign.worker.ts', import.meta.url), { type: 'module' }) as PoolWorker, parts)
    } catch {
      pool = null
    }
  }
  return pool
}

async function runSimulation(input: SimulationInput, onProgress: (share: number) => void): Promise<Simulation> {
  const shared = assignPool()
  if (shared) {
    try {
      return await simulateWith(shared, input, onProgress)
    } catch (error) {
      if (!(error instanceof PoolError)) throw error
      // A worker that cannot start or answer (nested workers refused, for one) leaves the run to this thread, for good.
      shared.dispose()
      pool = null
    }
  }
  return simulate(input, onProgress)
}

// Requests wait for each other: a run uses the whole pool, and the animation paths read the last run.
let queue: Promise<void> = Promise.resolve()
self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  queue = queue.then(() => handle(event.data))
}

async function handle(request: WorkerRequest) {
  try {
    if (request.type === 'gtfs') {
      post({ type: 'gtfs', requestId: request.requestId, feed: await readGtfsZip(request.buffer) })
    } else if (request.type === 'simulate') {
      let last = 0
      const sim = await runSimulation(request.input, (share) => {
        if (share - last >= 0.02 || share === 1) {
          last = share
          post({ type: 'progress', requestId: request.requestId, share })
        }
      })
      runs.set(request.input.scenarioKey, { sim, input: request.input })
      post({ type: 'result', requestId: request.requestId, result: sim.result })
    } else {
      const run = runs.get(request.scenarioKey)
      const paths = run ? { ...sampleTrips(run.sim, run.input.params, request.hour, request.count), streets: streetsKey(run.input) } : null
      post({ type: 'paths', requestId: request.requestId, paths })
    }
  } catch (error) {
    post({ type: 'error', requestId: request.requestId, message: messageOf(error) })
  }
}
