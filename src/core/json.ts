import type { Result } from './schema.ts'

/**
 * Finds the JSON object in a model reply. Accepts a bare object, or one inside a ```json fence or
 * surrounded by prose, and returns precise errors otherwise.
 */
export function extractJson(text: string, wanted: (value: unknown) => boolean = () => true): Result<unknown> {
  // Fenced blocks first, ```json ones before plain ones, then the whole reply: an example in an earlier fence
  // must not hide the answer in a later one.
  const fences = [...text.matchAll(/```(json)?[^\n]*\n([\s\S]*?)\n?```/g)]
  const sources = [...fences.filter((m) => m[1]).map((m) => m[2]!), ...fences.filter((m) => !m[1]).map((m) => m[2]!), text]
  // An object `wanted` refuses (such as `{}` quoted in prose) is passed over for a later one, and returned
  // only when nothing better is found, so the caller's own error says what is wrong with it.
  let fallback: Result<unknown> | undefined
  // When nothing parses, the error comes from the whole reply, the widest search.
  let last: Result<unknown> = { ok: false, errors: ['reply contains no JSON object'] }
  for (const source of sources) {
    const found = objectsIn(source)
    for (const value of found.values) {
      if (wanted(value)) return { ok: true, value }
      fallback ??= { ok: true, value }
    }
    last = found.error === undefined ? last : { ok: false, errors: [found.error] }
  }
  return fallback ?? last
}

/** Every top-level JSON object in `source`, in order, and the first reason a candidate failed. */
function objectsIn(source: string): { values: unknown[]; error: string | undefined } {
  const values: unknown[] = []
  let error: string | undefined
  let start = source.indexOf('{')
  if (start === -1) return { values, error: 'reply contains no JSON object' }
  // A balanced block that is not JSON (prose such as "{placeholders}") is skipped as a whole, never searched
  // inside, so an object nested in something that is not JSON is not picked out of it.
  const ends = new Map<number, number>()
  const opensObject = /\{\s*["}]/y
  while (start !== -1) {
    const end = ends.get(start) ?? matchingBrace(source, start, ends)
    if (end === -1) {
      // A brace that opens what looks like an object ({" or {}) and never closes is a cut-off answer: report it.
      // Any other unclosed brace is prose ("a lone { here") and must not hide an answer after it.
      opensObject.lastIndex = start
      if (opensObject.test(source)) {
        error ??= 'reply has a JSON object that never closes (unbalanced braces)'
        break
      }
      start = source.indexOf('{', start + 1)
      continue
    }
    try {
      values.push(JSON.parse(source.slice(start, end + 1)) as unknown)
    } catch (err) {
      error ??= `reply is not valid JSON: ${err instanceof Error ? err.message : String(err)}`
    }
    start = source.indexOf('{', end + 1)
  }
  return { values, error }
}

/**
 * The index of the brace that closes the one at `start`, or -1. One pass also records, in `ends`, the answer for
 * every other brace it passes outside a string: a scan from that brace would follow the same path, so passing
 * over thousands of unclosed braces costs one pass, not one per brace. A brace the pass saw inside a string is
 * not recorded and gets its own scan; scans that agree at one point agree from then on, so few are ever needed.
 */
function matchingBrace(s: string, start: number, ends: Map<number, number>): number {
  const open: number[] = []
  let inString = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{') open.push(i)
    else if (c === '}') {
      ends.set(open.pop()!, i)
      if (open.length === 0) return i
    }
  }
  for (const p of open) ends.set(p, -1)
  return -1
}
