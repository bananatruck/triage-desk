import { describe, expect, it } from 'vitest'
import { arr, bool, int, literal, obj, oneOf, optional, refine, str, tagged } from '../src/core/schema.ts'

describe('schema', () => {
  const s = obj({ name: str({ min: 1, max: 5 }), n: int({ min: 0 }), tags: arr(oneOf(['a', 'b'] as const), { max: 2 }), note: optional(str()) })

  it('accepts a valid object and omits absent optional fields', () => {
    expect(s.parse({ name: 'x', n: 1, tags: ['a'] })).toEqual({ ok: true, value: { name: 'x', n: 1, tags: ['a'] } })
  })

  it('reports every error with its path', () => {
    const r = s.parse({ name: '', n: 1.5, tags: ['c', 'a', 'b'], extra: 1 })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toEqual([
      'name: must have at least 1 characters',
      'n: expected integer, got number',
      'tags: must have at most 2 items, got 3',
      'extra: unknown field',
    ])
  })

  it('reports missing required fields and wrong types inside arrays', () => {
    const r = obj({ list: arr(obj({ id: str() })) }).parse({ list: [{ id: 'a' }, { id: 3 }, {}] })
    expect(r).toEqual({ ok: false, errors: ['list[1].id: expected string, got number', 'list[2].id: required'] })
  })

  it('checks string length limits and patterns', () => {
    expect(str({ max: 3 }).parse('abcd').ok).toBe(false)
    expect(str({ pattern: /^F\d$/ }).parse('F1').ok).toBe(true)
    expect(str({ pattern: /^F\d$/ }).parse('G1').ok).toBe(false)
  })

  it('checks literals, booleans and integer ranges', () => {
    expect(literal('x').parse('y').ok).toBe(false)
    expect(bool().parse('true').ok).toBe(false)
    expect(int({ max: 3 }).parse(4)).toEqual({ ok: false, errors: ['reply: must be between -Infinity and 3, got 4'] })
  })

  it('treats names inherited from Object.prototype as unknown tags and unknown fields, not as branches or keys', () => {
    const t = tagged('kind', { a: obj({ kind: literal('a'), x: int() }) })
    for (const tag of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(t.parse({ kind: tag })).toEqual({ ok: false, errors: [`kind: expected one of a, got ${JSON.stringify(tag)}`] })
    }
    expect(obj({ x: int() }).parse({ x: 1, constructor: 2 })).toEqual({ ok: false, errors: ['constructor: unknown field'] })
  })

  it('picks the tagged branch and reports errors from it', () => {
    const t = tagged('kind', { a: obj({ kind: literal('a'), x: int() }), b: obj({ kind: literal('b'), y: str() }) })
    expect(t.parse({ kind: 'b', y: 'ok' }).ok).toBe(true)
    expect(t.parse({ kind: 'a', x: 'no' })).toEqual({ ok: false, errors: ['x: expected integer, got string'] })
    expect(t.parse({ kind: 'c' })).toEqual({ ok: false, errors: ['kind: expected one of a, b, got "c"'] })
    expect(t.parse([])).toEqual({ ok: false, errors: ['reply: expected object, got array'] })
  })

  it('runs refinements only after the shape is valid', () => {
    const r = refine(arr(int()), (v) => (v.length % 2 === 0 ? [] : ['odd length']))
    expect(r.parse([1, 2]).ok).toBe(true)
    expect(r.parse([1])).toEqual({ ok: false, errors: ['odd length'] })
    expect(r.parse(['x'])).toEqual({ ok: false, errors: ['[0]: expected integer, got string'] })
  })
})
