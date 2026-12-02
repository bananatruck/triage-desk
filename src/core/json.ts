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
  while (start !== -1) {
    const end = matchingBrace(source, start)
    if (end === -1) {
      // A brace that opens what looks like an object ({" or {}) and never closes is a cut-off answer: report it.
      // Any other unclosed brace is prose ("a lone { here") and must not hide an answer after it.
      if (/^\{\s*["}]/.test(source.slice(start))) {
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

function matchingBrace(s: string, start: number): number {
  let depth = 0
  let inString = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}
