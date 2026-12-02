import { describe, expect, it } from 'vitest'
import { extractJson } from '../src/core/json.ts'

describe('extractJson', () => {
  it('reads a bare object', () => expect(extractJson('{"a": 1}')).toEqual({ ok: true, value: { a: 1 } }))
  it('reads an object inside a fence', () => expect(extractJson('Here:\n```json\n{"a": [1, 2]}\n```')).toEqual({ ok: true, value: { a: [1, 2] } }))
  it('reads an object surrounded by prose, with braces inside strings', () =>
    expect(extractJson('Sure! {"q": "if (x) { y }"} hope that helps }')).toEqual({ ok: true, value: { q: 'if (x) { y }' } }))
  it('handles escaped quotes inside strings', () => expect(extractJson('{"q": "say \\"}\\" now"}')).toEqual({ ok: true, value: { q: 'say "}" now' } }))
  it('skips braces in prose before the object', () =>
    expect(extractJson('I will fill in {placeholders} later. {"action": "final", "result": {}}')).toEqual({ ok: true, value: { action: 'final', result: {} } }))
  it('does not pick an object nested inside a block that is not JSON', () => {
    const r = extractJson('{x {"a": 1}}')
    expect(r.ok).toBe(false)
  })
  it('reads a json fence that follows an unrelated fence', () =>
    expect(extractJson('For example:\n```\nnpm test\n```\nAnswer:\n```json\n{"a": 1}\n```')).toEqual({ ok: true, value: { a: 1 } }))
  it('passes over an object the caller does not want, such as {} quoted in the prose, to the answer after it', () => {
    const wanted = (v: unknown) => typeof v === 'object' && v !== null && 'action' in v
    expect(extractJson('For the `{}` case:\n{"action": "final"}', wanted)).toEqual({ ok: true, value: { action: 'final' } })
    expect(extractJson('Only {} here.', wanted)).toEqual({ ok: true, value: {} })
  })
  it('reports a reply without JSON', () => expect(extractJson('I think it is a bug.')).toEqual({ ok: false, errors: ['reply contains no JSON object'] }))
  it('passes over a lone brace in prose that is not the start of an object, to the answer after it', () => {
    expect(extractJson('A lone { brace in prose, then the answer:\n{"action": "final", "result": {}}')).toEqual({ ok: true, value: { action: 'final', result: {} } })
  })
  it('skips many unclosed braces in one pass over the reply, not one pass per brace', () => {
    // Scanning again from every brace is quadratic: 100,000 braces took over 10 seconds that way.
    const reply = '{'.repeat(100_000) + '{"action": "final", "result": {}}'
    const t = performance.now()
    expect(extractJson(reply)).toEqual({ ok: true, value: { action: 'final', result: {} } })
    expect(performance.now() - t).toBeLessThan(2000)
  })
  it('passes over a prose brace whose scan runs into a string, to an object that a fresh scan finds', () => {
    expect(extractJson('Say "{ hi" then {"a": 1}')).toEqual({ ok: true, value: { a: 1 } })
  })
  it('reports unbalanced braces', () => expect(extractJson('{"a": {"b": 1}')).toEqual({ ok: false, errors: ['reply has a JSON object that never closes (unbalanced braces)'] }))
  it('reports invalid JSON with the parser message', () => {
    const r = extractJson("{'a': 1}")
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors[0]).toMatch(/^reply is not valid JSON: /)
  })
})
