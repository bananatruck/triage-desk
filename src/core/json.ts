import type { Result } from './schema.ts'

/**
 * Finds the JSON object in a model reply. Accepts a bare object, or one inside a ```json fence or
 * surrounded by prose, and returns precise errors otherwise.
 */
export function extractJson(text: string): Result<unknown> {
  // Fenced blocks first, ```json ones before plain ones, then the whole reply: an example in an earlier fence
  // must not hide the answer in a later one.
  const fences = [...text.matchAll(/```(json)?[^\n]*\n([\s\S]*?)\n?```/g)]
  const sources = [...fences.filter((m) => m[1]).map((m) => m[2]!), ...fences.filter((m) => !m[1]).map((m) => m[2]!), text]
  // When nothing parses, the error comes from the whole reply, the widest search.
  let last: Result<unknown> = { ok: false, errors: ['reply contains no JSON object'] }
  for (const source of sources) {
    last = objectIn(source)
    if (last.ok) return last
  }
  return last
}

function objectIn(source: string): Result<unknown> {
  let start = source.indexOf('{')
  if (start === -1) return { ok: false, errors: ['reply contains no JSON object'] }
  let firstError: string | undefined
  // A balanced block that is not JSON (prose such as "{placeholders}") is skipped as a whole, never searched
  // inside, so an object nested in something that is not JSON is not picked out of it.
  while (start !== -1) {
    const end = matchingBrace(source, start)
    if (end === -1) {
      return { ok: false, errors: [firstError ?? 'reply has a JSON object that never closes (unbalanced braces)'] }
    }
    try {
      return { ok: true, value: JSON.parse(source.slice(start, end + 1)) as unknown }
    } catch (err) {
      firstError ??= `reply is not valid JSON: ${err instanceof Error ? err.message : String(err)}`
    }
    start = source.indexOf('{', end + 1)
  }
  return { ok: false, errors: [firstError!] }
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
