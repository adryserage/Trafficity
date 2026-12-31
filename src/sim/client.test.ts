import { expect, it, vi } from 'vitest'
import type { SimulationInput } from '../engine/simulate'

class FakeWorker {
  static all: FakeWorker[] = []
  onmessage: ((event: unknown) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  sent: { requestId: number }[] = []
  terminate = vi.fn()
  constructor() {
    FakeWorker.all.push(this)
  }
  postMessage(message: { requestId: number }) {
    this.sent.push(message)
  }
}
vi.stubGlobal('Worker', FakeWorker)
const { SimulationClient } = await import('./client')

it('fails what waits for a worker that cannot load, then starts another one', async () => {
  const client = new SimulationClient()
  const broken = FakeWorker.all.at(-1)!
  const waiting = [client.simulate({} as SimulationInput, () => {}), client.gtfs(new ArrayBuffer(1))]
  const failures = Promise.allSettled(waiting)
  broken.onerror!({})
  for (const result of await failures) expect(result).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining('Le calcul n’a pas pu démarrer') } })
  expect(broken.terminate).toHaveBeenCalledOnce()

  const next = client.trips('a:base', 8, 10)
  const replacement = FakeWorker.all.at(-1)!
  expect(replacement).not.toBe(broken)
  replacement.onmessage!({ data: { type: 'paths', requestId: replacement.sent[0].requestId, paths: null } })
  expect(await next).toBeNull()
})
