import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyEdits, nextRef } from '../engine/graph'
import type { Edit, Network } from '../engine/types'
import { closingEdit, sameTarget } from './sameTarget'

const turnLanes = (forward: boolean, segId = 0): Edit => ({ kind: 'turnLanes', segId, forward, left: 1, through: 1, right: 1 })

describe('sameTarget for turnLanes', () => {
  it('keeps both directions of the same street', () => {
    expect(sameTarget(turnLanes(true), turnLanes(false))).toBe(false)
  })
  it('replaces an edit of the same direction of the same street', () => {
    expect(sameTarget(turnLanes(true), turnLanes(true))).toBe(true)
  })
  it('keeps edits of different streets', () => {
    expect(sameTarget(turnLanes(true, 0), turnLanes(true, 1))).toBe(false)
  })
})

describe('closingEdit', () => {
  const nodes = [0, 1, 2].map((i) => ({ lon: i * 0.01, lat: 0, gateway: false }))
  const street = (id: number) => ({ id, from: id, to: id + 1, coords: [[id * 0.01, 0], [(id + 1) * 0.01, 0]], roadClass: 'residential', lanesForward: 1, lanesBackward: 1 })
  const network = { nodes, segments: [street(0), street(1)], signals: [], buildings: [] } as unknown as Network
  const closed = (edits: Edit[]) => applyEdits(network, edits).segments.filter((sg) => sg.status === 'closed')

  it('property: every closed piece can be reopened, whatever the order of the cuts and closures', async () => {
    const step = fc.record({ cut: fc.boolean(), pick: fc.nat() })
    await fc.assert(
      fc.property(fc.array(step, { maxLength: 8 }), fc.nat(), (steps, pick) => {
        const edits: Edit[] = []
        for (const { cut, pick } of steps) {
          const { segments } = applyEdits(network, edits)
          const sg = segments[pick % segments.length]
          const [a, b] = [sg.coords[0], sg.coords[sg.coords.length - 1]]
          if (cut) edits.push({ kind: 'node', ref: nextRef(edits), lon: (a[0] + b[0]) / 2, lat: 0, onSeg: sg.ref })
          else if (sg.status === 'open') edits.push({ kind: 'close', segId: sg.ref })
        }
        const pieces = closed(edits)
        if (!pieces.length) return
        const { ref } = pieces[pick % pieces.length]
        const index = closingEdit(edits, ref)
        expect(edits[index]?.kind).toBe('close')
        expect(closed(edits.filter((_, i) => i !== index)).map((sg) => sg.ref)).not.toContain(ref)
      }),
    )
  })

  it('finds nothing for an open street', () => {
    expect(closingEdit([{ kind: 'close', segId: 0 }], 1)).toBe(-1)
  })
})
