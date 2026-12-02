// Text helpers shared by retrieval, tools and the evidence checker.

/** Extensions of the files a snapshot holds; the checker treats a name ending in one of them as a file path. */
export const TEXT_FILE_EXTENSIONS = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'md', 'py', 'rs', 'go', 'java', 'kt', 'rb', 'php', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'swift', 'toml', 'yml', 'yaml', 'sh', 'txt'] as const

/** Splits text into lines the way an editor numbers them (line 1 is index 0). */
export function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/)
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Renders lines with their numbers, the format every tool uses, e.g. "  18 | const x = 1". */
export function numbered(lines: string[], firstLine: number): string {
  const width = String(firstLine + lines.length - 1).length
  return lines.map((l, i) => `${String(firstLine + i).padStart(width + 2)} | ${l}`).join('\n')
}

const LINE_NUMBER_PREFIX = /^\s*\d+\s*\|\s?/

/**
 * Normalises text for quote matching: drops the line-number prefix a quote copied from a tool result
 * may carry, composes Unicode (NFC) so an accented letter matches however it was encoded, unifies quote
 * characters and dashes, and collapses all whitespace to single spaces.
 */
export function normalize(text: string): string {
  const lines = text.split(/\r?\n/)
  const stripped = lines.every((l) => l.trim() === '' || LINE_NUMBER_PREFIX.test(l))
    ? lines.map((l) => l.replace(LINE_NUMBER_PREFIX, ''))
    : lines
  return stripped
    .join('\n')
    .normalize('NFC')
    .replace(/[\u2018\u2019\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201F]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const STOPWORDS = new Set(
  'a an and are as at be but by can do does for from has have how i if in into is it its me my no not of on or so that the their then there these this to up was we what when which with you your'.split(
    ' ',
  ),
)

/** A deliberately light stemmer: plural "delays" and "jobs" match "delay" and "job". */
export function stem(word: string): string {
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') && !/^\d/.test(word)) return word.slice(0, -1)
  return word
}

/** The terms of one word; a word recurs many times in a repository, so its terms are kept once computed. */
function wordTerms(raw: string): readonly string[] {
  const cached = TERMS.get(raw)
  if (cached) return cached
  const parts = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_]+/)
    .map((p) => p.toLowerCase())
    .filter((p) => p.length > 1 && !STOPWORDS.has(p))
    .map(stem)
  const whole = raw.toLowerCase()
  if (parts.length > 1 && !STOPWORDS.has(whole)) parts.push(whole)
  // Bounded, so a long-lived page cannot grow it without limit; a full cache is simply started again.
  if (TERMS.size >= MAX_CACHED_WORDS) TERMS.clear()
  TERMS.set(raw, parts)
  return parts
}
const TERMS = new Map<string, readonly string[]>()
const MAX_CACHED_WORDS = 100_000

/** Lowercased search terms: identifiers are split on camelCase and snake_case, and the whole identifier is kept too. */
export function tokenize(text: string): string[] {
  const out: string[] = []
  for (const raw of text.match(/[A-Za-z_][A-Za-z0-9_]*|\d+/g) ?? []) {
    for (const t of wordTerms(raw)) out.push(t)
  }
  return out
}

/**
 * Numbers as written in prose or code, with digit separators removed: "30_000" and "30,000" both give "30000".
 * A comma counts as a separator only when exactly three digits follow it, so "f(1,2)" gives "1" and "2", not "12".
 */
export function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:_\d+)*(?:,\d{3}(?!\d))*(?:\.\d+)*/g) ?? []).map((n) => n.replace(/[_,]/g, ''))
}
