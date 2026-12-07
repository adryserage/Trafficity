// Worker du banc d'essai : charge une part des zones d'origine pour `AssignPool` (équivalent Node de `src/workers/assign.worker.ts`).
import { parentPort } from 'node:worker_threads'
import { poolHandler, type PoolMessage } from '../src/engine/assignPool'

const handle = poolHandler((reply) => parentPort!.postMessage(reply))
parentPort!.on('message', (message: PoolMessage) => handle(message))
