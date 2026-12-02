import { describe, expect, it } from 'vitest'
import { extractJson } from '../src/core/json.ts'

describe('extractJson', () => {
  it('reads a bare object', () => expect(extractJson('{"a": 1}')).toEqual({ ok: true, value: { a: 1 } }))
  it('reads an object inside a fence', () => expect(extractJson('Here:\n```json\n{"a": [1, 2]}\n```')).toEqual({ ok: true, value: { a: [1, 2] } }))
  it('reads an object surrounded by prose, with braces inside strings', () =>
    expect(extractJson('Sure! {"q": "if (x) { y }"} hope that helps }')).toEqual({ ok: true, value: { q: 'if (x) { y }' } }))
  it('handles escaped quotes inside strings', () => expect(extractJson('{"q": "say \\"}\\" now"}')).toEqual({ ok: true, value: { q: 'say "}" now' } }))
  it('reports a reply without JSON', () => expect(extractJson('I think it is a bug.')).toEqual({ ok: false, errors: ['reply contains no JSON object'] }))
  it('reports unbalanced braces', () => expect(extractJson('{"a": {"b": 1}')).toEqual({ ok: false, errors: ['reply has a JSON object that never closes (unbalanced braces)'] }))
  it('reports invalid JSON with the parser message', () => {
    const r = extractJson("{'a': 1}")
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors[0]).toMatch(/^reply is not valid JSON: /)
  })
})
