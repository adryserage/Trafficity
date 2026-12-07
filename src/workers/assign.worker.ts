/// <reference lib="webworker" />
import { poolHandler, type PoolMessage } from '../engine/assignPool'

// One share of the origin zones of a day's assignment, loaded for `simulation.worker.ts`.
const handle = poolHandler((reply) => self.postMessage(reply))
self.onmessage = (event: MessageEvent<PoolMessage>) => handle(event.data)
