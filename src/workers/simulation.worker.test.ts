import * as fc from 'fast-check'
import { beforeAll, expect, it, vi } from 'vitest'
import { input, network } from '../engine/engine.fixtures'
import { streetsKey, type KeyedSample } from '../engine/simulate'
import type { Edit } from '../engine/types'
import type { WorkerRequest, WorkerResponse } from './simulation.worker'

const added: Edit = { kind: 'add', segId: 1_000_000, from: 0, to: network.nodes.length - 1, via: [], roadClass: 'residential', lanes: 1, speedKmh: 40 }

// The real worker, on one core: no pool.
const answers: WorkerResponse[] = []
const worker = { navigator: { hardwareConcurrency: 1 }, postMessage: (message: WorkerResponse) => answers.push(message), onmessage: null as unknown as (event: { data: WorkerRequest }) => void }
beforeAll(async () => {
  vi.stubGlobal('self', worker)
  await import('./simulation.worker')
})

let requestId = 0
/** The last answer to a request, which crosses to the worker as a copy. */
async function ask(request: object): Promise<WorkerResponse> {
  const id = ++requestId
  worker.onmessage({ data: structuredClone({ ...request, requestId: id }) as WorkerRequest })
  return vi.waitUntil(() => answers.find((a) => a.requestId === id && a.type !== 'progress'), { timeout: 60_000 })
}
const trips = async (scenarioKey: string): Promise<KeyedSample | null> => {
  const answer = await ask({ type: 'paths', scenarioKey, hour: 8, count: 1500 })
  if (answer.type !== 'paths') throw new Error(answer.type)
  return answer.paths
}

it('says which streets the paths were computed on: those of the last calculation', { timeout: 120_000 }, async () => {
  expect(await trips('a:scenario')).toBeNull()
  for (const edits of [[added], []]) {
    expect((await ask({ type: 'simulate', input: input(edits, { scenarioKey: 'a:scenario' }) })).type).toBe('result')
    const sample = (await trips('a:scenario'))!
    expect(sample.trips.length).toBeGreaterThan(0)
    expect(sample.streets).toBe(streetsKey({ network, edits }))
    expect(sample.streets).not.toBe(streetsKey({ network, edits: edits.length ? [] : [added] }))
  }
  expect(await trips('b:scenario')).toBeNull()
})

it('gives the same key to the same streets only', async () => {
  const unit = fc.record({
    importedAt: fc.constantFrom('2026-01-01', '2026-01-02'),
    edits: fc.array(fc.record({ kind: fc.constant('close' as const), segId: fc.nat(3), closed: fc.boolean() }), { maxLength: 3 }),
  })
  const key = ({ importedAt, edits }: { importedAt: string; edits: object[] }) => streetsKey({ network: { importedAt }, edits: edits as Edit[] })
  await fc.assert(
    fc.property(unit, unit, (a, b) => {
      expect(key(structuredClone(a))).toBe(key(a))
      expect(key(a) === key(b)).toBe(JSON.stringify(a) === JSON.stringify(b))
    }),
  )
})
