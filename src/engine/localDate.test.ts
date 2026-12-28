import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { localDate, localDateOf } from './localDate'

// Import dates are shown as local dates: pin the zone so evening hours in Quebec are tested on any machine.
vi.stubEnv('TZ', 'America/Toronto')

const pad = (n: number, w: number) => String(n).padStart(w, '0')
const ymd = (d: Date) => `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`
const anyInstant = fc.date({ min: new Date('1000-01-01T12:00:00Z'), max: new Date('9999-12-30T12:00:00Z'), noInvalidDate: true })
// 00 h to 04 h UTC: evening in Quebec in summer and in winter, the UTC date is already the next day.
const quebecEvening = fc
  .record({ day: fc.integer({ min: Date.UTC(2000, 0, 1) / 86_400_000, max: Date.UTC(2099, 11, 31) / 86_400_000 }), ms: fc.integer({ min: 0, max: 4 * 3_600_000 - 1 }) })
  .map(({ day, ms }) => new Date(day * 86_400_000 + ms))
// Every minute of the days when the clock changes in March and November.
const clockChange = fc
  .record({ year: fc.integer({ min: 2000, max: 2099 }), month: fc.constantFrom(2, 10), day: fc.integer({ min: 1, max: 14 }), minute: fc.integer({ min: 0, max: 48 * 60 - 1 }) })
  .map(({ year, month, day, minute }) => new Date(Date.UTC(year, month, day) + minute * 60_000))
const instant = fc.oneof(anyInstant, quebecEvening, clockChange)

describe('localDateOf', () => {
  it('shows an import made in the Quebec evening on that same day, not the UTC day', async () => {
    await fc.assert(
      fc.property(quebecEvening, (d) => {
        expect(localDateOf(d.toISOString())).toBe(ymd(d))
        expect(localDateOf(d.toISOString())).not.toBe(d.toISOString().slice(0, 10))
      }),
    )
  })

  it('is the local date of the import instant, for any instant', async () => {
    await fc.assert(
      fc.property(instant, (d) => {
        expect(localDateOf(d.toISOString())).toBe(ymd(d))
        expect(localDateOf(d.toISOString())).toBe(localDate(d))
      }),
    )
  })

  it('reads any stored toISOString value and keeps the YYYY-MM-DD format', async () => {
    await fc.assert(
      fc.property(anyInstant, (d) => {
        const stored = d.toISOString()
        expect(new Date(stored).toISOString()).toBe(stored)
        expect(localDateOf(stored)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      }),
    )
  })

  it('gives 2026-12-06 for an import at 20 h 28 in Montreal', () => {
    expect(localDateOf('2026-12-07T01:28:00.000Z')).toBe('2026-12-06')
  })

  it('keeps a bare date, and the first 10 characters of an unreadable value', () => {
    expect(localDateOf('2026-01-01')).toBe('2026-01-01')
    expect(localDateOf('pas une date')).toBe('pas une da')
  })
})

describe('localDateOf, any text', () => {
  it('returns a text without throwing', async () => {
    const text = fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.date({ noInvalidDate: true }).map((d) => d.toISOString()))
    await fc.assert(
      fc.property(text, (t) => {
        expect(typeof localDateOf(t)).toBe('string')
      }),
      { numRuns: 1000 },
    )
  })
})
