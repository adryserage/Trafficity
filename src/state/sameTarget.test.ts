import { describe, expect, it } from 'vitest'
import type { Edit } from '../engine/types'
import { sameTarget } from './sameTarget'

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
