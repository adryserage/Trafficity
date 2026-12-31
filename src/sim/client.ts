import type { AnimationSample, SimulationInput } from '../engine/simulate'
import type { GtfsFeed } from '../engine/gtfs'
import type { RunResult } from '../engine/types'
import type { WorkerRequest, WorkerResponse } from '../workers/simulation.worker'

/** `Omit` that keeps a union's members apart. */
type WithoutId<T> = T extends unknown ? Omit<T, 'requestId'> : never

type Pending = {
  resolve: (value: never) => void
  reject: (error: Error) => void
  onProgress?: (share: number) => void
}

/** Promise wrapper around the simulation worker. One worker keeps every scenario's last run. */
export class SimulationClient {
  private worker: Worker | null = null
  private readonly pending = new Map<number, Pending>()
  private nextId = 1

  constructor() {
    this.start()
  }

  private start(): Worker {
    const worker = new Worker(new URL('../workers/simulation.worker.ts', import.meta.url), { type: 'module' })
    this.worker = worker
    // It could not load, or stopped: it will never answer. The next request starts another one.
    worker.onerror = () => {
      worker.terminate()
      this.worker = null
      for (const { reject } of this.pending.values()) reject(new Error('Le calcul n’a pas pu démarrer ou s’est arrêté. Vérifiez votre connexion, puis rechargez la page.'))
      this.pending.clear()
    }
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const message = event.data
      const entry = this.pending.get(message.requestId)
      if (!entry) return
      if (message.type === 'progress') {
        entry.onProgress?.(message.share)
        return
      }
      this.pending.delete(message.requestId)
      if (message.type === 'error') entry.reject(new Error(message.message))
      else if (message.type === 'gtfs') entry.resolve(message.feed as never)
      else if (message.type === 'result') entry.resolve(message.result as never)
      else entry.resolve(message.paths as never)
    }
    return worker
  }

  private send<T>(request: WithoutId<WorkerRequest>, onProgress?: (share: number) => void, transfer: Transferable[] = []): Promise<T> {
    const requestId = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, { resolve: resolve as (value: never) => void, reject, onProgress })
      ;(this.worker ?? this.start()).postMessage({ ...request, requestId } as WorkerRequest, transfer)
    })
  }

  simulate(input: SimulationInput, onProgress: (share: number) => void): Promise<RunResult> {
    return this.send<RunResult>({ type: 'simulate', input }, onProgress)
  }

  /** Reads a GTFS zip in the worker, so the page stays responsive. The buffer is handed over, not copied. */
  gtfs(buffer: ArrayBuffer): Promise<GtfsFeed> {
    return this.send<GtfsFeed>({ type: 'gtfs', buffer }, undefined, [buffer])
  }

  trips(scenarioKey: string, hour: number, max: number): Promise<AnimationSample | null> {
    return this.send<AnimationSample | null>({ type: 'paths', scenarioKey, hour, count: max })
  }
}

export const simulationClient = new SimulationClient()
