import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { messageOf } from './messageOf'

const text = fc.string({ unit: 'binary' })
const errorClass = fc.constantFrom(Error, TypeError, RangeError, SyntaxError)

const anything = fc.anything({ withNullPrototype: true })

const errorWith = (message: unknown) => Object.assign(new Error(), { message })

const boom = (): never => {
  throw new Error('boom')
}

// Factories, not values: fast-check inspects what it generates, and a revoked proxy throws when inspected.
const unreadable: Record<string, () => unknown> = {
  'an object without a prototype': () => Object.create(null),
  'an array holding one': () => [Object.create(null)],
  'toString and valueOf that are not functions': () => ({ toString: 1, valueOf: 1 }),
  'a toString that throws': () => ({ toString: boom }),
  'a revoked proxy': () => {
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    return proxy
  },
  'an Error whose message getter throws': () => Object.defineProperty(new Error(), 'message', { get: boom }),
  'an Error whose message cannot be converted': () => errorWith(Object.create(null)),
}

const thrown: fc.Arbitrary<() => unknown> = fc.oneof(
  anything.map((value) => () => value),
  anything.map((message) => () => errorWith(message)),
  text.map((s) => () => Symbol(s)),
  fc.constantFrom(...Object.values(unreadable)),
)

/** `fc.anything` also builds values `String` rejects: no prototype, or an own `toString` key that is not a function. */
function convertible(value: unknown): boolean {
  try {
    String(value)
    return true
  } catch {
    return false
  }
}

describe('messageOf', () => {
  it('gives exactly the message of any Error, empty included', async () => {
    await fc.assert(
      fc.property(errorClass, text, (Class, message) => {
        expect(messageOf(new Class(message))).toBe(message)
      }),
      { examples: [[Error, '']] },
    )
  })

  it('converts with String any other value that String accepts', async () => {
    const value = fc.oneof(anything, text.map((s) => Symbol(s))).filter(convertible)
    await fc.assert(
      fc.property(value, (v) => {
        expect(messageOf(v)).toBe(String(v))
      }),
    )
  })

  it('returns a thrown string unchanged', async () => {
    await fc.assert(
      fc.property(text, (s) => {
        expect(messageOf(s)).toBe(s)
      }),
    )
  })

  it('gives a string for any value, without throwing', async () => {
    await fc.assert(
      fc.property(thrown, (make) => {
        expect(typeof messageOf(make())).toBe('string')
      }),
    )
  })

  it('gives the same text when applied twice', async () => {
    await fc.assert(
      fc.property(thrown, (make) => {
        const once = messageOf(make())
        expect(messageOf(once)).toBe(once)
      }),
    )
  })

  it.each(Object.entries(unreadable))('gives the fallback text for %s', (_, make) => {
    expect(messageOf(make())).toBe('erreur sans message lisible')
  })

  it.each([
    [42, '42'],
    [undefined, 'undefined'],
  ])('converts an Error message of %s with String', (message, expected) => {
    expect(messageOf(errorWith(message))).toBe(expected)
  })
})
