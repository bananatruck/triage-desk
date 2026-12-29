// The evidence checker. Deterministic: no model call can change a verdict.
//
// A claim passes only if every piece of its evidence resolves and contains its quote, and every
// code identifier (in backticks, or camelCase and snake_case words), number, file path, issue number and link
// the claim mentions appears in what it cites.
// limit: this proves the cited text says what the claim quotes and mentions, not that the claim's
// reasoning follows from it. A claim that quotes the right line and draws the wrong conclusion in
// plain words passes. Catching that needs a judgement the checker deliberately does not make.

import { normalize, numbersIn, splitLines, TEXT_FILE_EXTENSIONS } from './text.ts'
import type { CheckVerdict, Claim, Evidence, Issue, Snapshot } from './types.ts'

export const MIN_QUOTE_CHARS = 8
const EXTENSIONS = TEXT_FILE_EXTENSIONS.join('|')
/** A file path as claims write it: optional folders, a name that may contain dots, and a known extension. */
const PATH_SOURCE = `(?:[\\w.-]+\\/)*[\\w-]+(?:\\.[\\w-]+)*\\.(?:${EXTENSIONS})\\b`
export const MAX_SPAN_LINES = 40
/** What joins the two ends of a line range: "12-14", "12 U+2013 14", "12 to 14", "12 through 14". */
const RANGE_SEP = `(?:\\s*[-\u2013]\\s*|\\s+(?:to|through)\\s+)`

export interface CheckContext {
  snapshot: Snapshot
  /** The issue being triaged; a claim may cite it for what the reporter said. */
  issue: Issue
}

interface Resolved {
  /** The full cited text: the whole line range, or the issue's title and body. */
  text: string
  label: string
}

function resolve(ev: Evidence, ctx: CheckContext): Resolved | string {
  if (ev.kind === 'file') {
    const file = ctx.snapshot.files.find((f) => f.path === ev.path)
    if (!file) return `${ev.path} does not exist in the snapshot`
    const lines = splitLines(file.text)
    if (ev.startLine > ev.endLine) return `${ev.path}: startLine ${ev.startLine} is after endLine ${ev.endLine}`
    // Checked here as well as in the schema, so a caller that skips the schema cannot read lines.slice(-1).
    if (ev.startLine < 1 || ev.endLine > lines.length) return `${ev.path}: lines ${ev.startLine}-${ev.endLine} are outside the file (${lines.length} lines)`
    if (ev.endLine - ev.startLine + 1 > MAX_SPAN_LINES) {
      return `${ev.path}: cites ${ev.endLine - ev.startLine + 1} lines; cite at most ${MAX_SPAN_LINES} so the evidence is specific`
    }
    return { text: lines.slice(ev.startLine - 1, ev.endLine).join('\n'), label: `${ev.path} lines ${ev.startLine}-${ev.endLine}` }
  }
  const issue = ev.number === ctx.issue.number ? ctx.issue : ctx.snapshot.issues.find((i) => i.number === ev.number)
  if (!issue) return `issue #${ev.number} does not exist`
  return { text: `${issue.title}\n${issue.body}`, label: `issue #${ev.number}` }
}

/** Spans written in backticks, e.g. `delayMs`. */
function codeSpans(text: string): string[] {
  return [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim()).filter((s) => s.length > 0)
}

/**
 * Identifiers written without backticks: camelCase (maxDelay), snake_case (retry_limit), PascalCase of two
 * or more words (TimeoutOverflowWarning) and PascalCase led by an acronym (URLSearchParams, HTTPError).
 * One capitalised word is prose, not a name, and so is a plural acronym (IDs, URLs): an acronym counts as the
 * start of a name only when a word of two or more lower-case letters follows it.
 * limit: a product name written in PascalCase (GitHub, ESLint) counts as a name and must be in the cited text.
 */
function bareIdentifiers(text: string): string[] {
  const prose = text.replace(/`[^`]*`/g, ' ')
  return [...new Set(prose.match(/\b(?:[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*|[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+|[A-Z]{2,}[a-z]{2,}[A-Za-z0-9]*)\b/g) ?? [])]
}

/**
 * Numbers with their sign: a minus written straight before the digits, and not after a name, digit or closing
 * bracket (which makes it subtraction, as in x-1), is part of the number, so -1 is not backed by 1.
 */
function signedNumbers(text: string): string[] {
  const out: string[] = []
  // The minus sign U+2212 counts as a minus, as normalize() treats it.
  for (const m of text.matchAll(/[-\u2212]?\d+(?:_\d+)*(?:,\d{3}(?!\d))*(?:\.\d+)*/g)) {
    const before = text[m.index - 1] ?? ''
    const signed = /^[-\u2212]/.test(m[0]) && !(IDENT_CHAR.test(before) || /[)\]]/.test(before))
    out.push(...numbersIn(m[0]).map((n) => (signed ? `-${n}` : n)))
  }
  return out
}

/** Numbers the claim states as facts. Issue numbers, line numbers and numbers inside code spans are checked elsewhere. */
function claimedNumbers(text: string): string[] {
  const prose = text
    .replace(/`[^`]*`/g, ' ')
    .replace(/#\d+/g, ' ')
    .replace(new RegExp(`\\blines?\\s+\\d+(?:${RANGE_SEP}\\d+)?`, 'gi'), ' ')
    // Only the path as filePaths reads it, and its line suffix: a number written straight before it stays checked.
    .replace(new RegExp(`${PATH_SOURCE}(?::\\d+(?:-\\d+)?)?`, 'gi'), ' ')
  return signedNumbers(prose)
}

const IDENT_CHAR = /[\p{ID_Continue}$]/u

/**
 * True when `needle` occurs in `haystack` as a whole name: where it starts or ends with an identifier character,
 * the character next to it in the haystack is not one, so `delay` does not match inside `delayMs`.
 */
export function containsName(haystack: string, needle: string): boolean {
  const checkStart = IDENT_CHAR.test(needle[0] ?? '')
  const checkEnd = IDENT_CHAR.test(needle.at(-1) ?? '')
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1)) {
    const before = haystack[i - 1] ?? ''
    const after = haystack[i + needle.length] ?? ''
    if ((!checkStart || !IDENT_CHAR.test(before)) && (!checkEnd || !IDENT_CHAR.test(after))) return true
  }
  return false
}

/** File names as a snapshot holds them: optional folders, a name that may contain dots (foo.test.ts), and a known extension. */
function filePaths(text: string): string[] {
  return [...text.replace(/`/g, ' ').matchAll(new RegExp(`(?:[\\w.-]+\\/)*[\\w-]+(?:\\.[\\w-]+)*\\.(?:${EXTENSIONS})\\b`, 'gi'))].map((m) => m[0])
}

/** Lines the claim text points at: "line 12", "lines 12-14", or "path.ts:12" and "path.ts:12-14". */
function lineRefs(text: string): { label: string; path?: string; start: number; end: number }[] {
  const out: { label: string; path?: string; start: number; end: number }[] = []
  const prose = text.replace(/`/g, ' ')
  for (const m of prose.matchAll(new RegExp(`((?:[\\w.-]+\\/)*[\\w-]+(?:\\.[\\w-]+)*\\.(?:${EXTENSIONS})):(\\d+)(?:\\s*[-\u2013]\\s*(\\d+))?\\b`, 'gi'))) {
    const start = Number(m[2])
    out.push({ label: m[0], path: m[1]!, start, end: m[3] ? Number(m[3]) : start })
  }
  // "line 12 of src/a.ts" and "lines 3-4 in a.ts" keep their file, so another file's ranges cannot back them.
  const qualified = new RegExp(`\\blines?\\s+(\\d+)(?:${RANGE_SEP}(\\d+))?(?:\\s+(?:of|in)\\s+(${PATH_SOURCE}))?`, 'gi')
  for (const m of prose.replace(new RegExp(`\\S+\\.(?:${EXTENSIONS}):\\d+(?:\\s*[-\u2013]\\s*\\d+)?`, 'gi'), ' ').matchAll(qualified)) {
    const start = Number(m[1])
    const lines = m[2] ? `lines ${start}-${m[2]}` : `line ${start}`
    out.push({ label: m[3] ? `${lines} of ${m[3]}` : lines, ...(m[3] ? { path: m[3] } : {}), start, end: m[2] ? Number(m[2]) : start })
  }
  return out
}

/**
 * Whether a claim backs a line reference: the lines lie inside one range the claim cites, of the named file when
 * the reference names one. A claim that cites no file can only back a line its cited issue text states.
 * A reversed range ("lines 8-7") is never backed.
 */
function lineBacked(ref: { path?: string; start: number; end: number }, claim: Claim, citedNumbers: Set<string>): boolean {
  if (ref.start > ref.end) return false
  const ranges = claim.evidence.flatMap((e) => (e.kind === 'file' ? [e] : []))
  if (ranges.length === 0) return ref.path === undefined && citedNumbers.has(String(ref.start)) && citedNumbers.has(String(ref.end))
  return ranges.some((r) => (ref.path === undefined || r.path === ref.path || r.path.endsWith(`/${ref.path}`)) && ref.start >= r.startLine && ref.end <= r.endLine)
}

/** Links with a scheme (http or https), without the punctuation that ends the sentence around them. */
function links(text: string): string[] {
  return [...text.matchAll(/\bhttps?:\/\/[^\s<>"'`()[\]]+/gi)].map((m) => m[0].replace(/[.,;:!?]+$/, ''))
}

function issueRefs(text: string): number[] {
  return [...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))
}

export function checkClaim(claim: Claim, ctx: CheckContext): CheckVerdict {
  const reasons: string[] = []
  const cited: Resolved[] = []

  for (const ev of claim.evidence) {
    const r = resolve(ev, ctx)
    if (typeof r === 'string') {
      reasons.push(r)
      continue
    }
    const quote = normalize(ev.quote)
    if (quote.length < MIN_QUOTE_CHARS) {
      reasons.push(`quote ${JSON.stringify(ev.quote)} is too short; quote at least ${MIN_QUOTE_CHARS} characters`)
    } else if (!normalize(r.text).includes(quote)) {
      reasons.push(`quote ${JSON.stringify(ev.quote.slice(0, 80))} is not in ${r.label}`)
    }
    cited.push(r)
  }

  // Mentions are checked against everything cited, so a claim may span two pieces of evidence.
  if (cited.length === claim.evidence.length) {
    const all = normalize(cited.map((c) => c.text).join('\n'))
    // A signed number in the cited text also backs its digits alone: "-1" in the code backs "1" in a claim.
    const citedText = cited.map((c) => c.text).join('\n')
    const allNumbers = new Set([...numbersIn(citedText), ...signedNumbers(citedText)])
    for (const span of codeSpans(claim.text)) {
      if (!containsName(all, normalize(span))) reasons.push(`claim mentions \`${span}\`, which is not in the cited text`)
    }
    for (const id of bareIdentifiers(claim.text)) {
      if (!containsName(all, id)) reasons.push(`claim mentions ${id}, which is not in the cited text`)
    }
    for (const n of claimedNumbers(claim.text)) {
      if (!allNumbers.has(n)) reasons.push(`claim states the number ${n}, which is not in the cited text`)
    }
    const citedPaths = new Set(claim.evidence.flatMap((e) => (e.kind === 'file' ? [e.path] : [])))
    for (const p of filePaths(claim.text)) {
      if (![...citedPaths].some((c) => c === p || c.endsWith(`/${p}`))) reasons.push(`claim names ${p} but does not cite it`)
    }
    // Whole references: #4 is not backed by a cited text that mentions only #41.
    // A line the claim names must lie inside a cited range, of the named file when it names one.
    for (const ref of lineRefs(claim.text)) {
      if (!lineBacked(ref, claim, allNumbers)) reasons.push(`claim names ${ref.label}, which is outside the cited lines`)
    }
    // A link must be in the cited text as written, so a hostile issue cannot slip its own link into a checked claim.
    for (const url of links(claim.text)) {
      if (!all.includes(url)) reasons.push(`claim links to ${url}, which is not in the cited text`)
    }
    const citedIssues = new Set([...claim.evidence.flatMap((e) => (e.kind === 'issue' ? [e.number] : [])), ...issueRefs(all)])
    for (const n of issueRefs(claim.text)) {
      if (!citedIssues.has(n)) reasons.push(`claim names issue #${n} but does not cite it`)
    }
  }

  return { claimId: claim.id, ok: reasons.length === 0, reasons }
}

export function checkClaims(claims: Claim[], ctx: CheckContext): CheckVerdict[] {
  const seen = new Set<string>()
  return claims.map((c) => {
    const v = checkClaim(c, ctx)
    if (seen.has(c.id)) return { ...v, ok: false, reasons: [...v.reasons, `claim id ${c.id} is used twice`] }
    seen.add(c.id)
    return v
  })
}

/**
 * Checks the draft reply's prose against the verified claims it cites (its markers and its "cites" list).
 * Everything the reply names must be backed by one of those claims, by the claim's own text or by the text the
 * claim cites: every code name (in backticks, or a camelCase, snake_case or multi-word PascalCase word), every
 * number, every line, every file path, every issue number and every link. Exempt: the claim markers themselves, the numbers
 * of a Markdown list, and the number of the issue being triaged. A claim the reply does not cite backs nothing.
 * Returns the reasons it fails; empty when it passes.
 */
export function checkReply(reply: string, citedIds: string[], verified: Map<string, Claim>, ctx: CheckContext): string[] {
  const reasons: string[] = []
  // Brackets inside a code span, such as `list[idx]`, are code, not claim markers; the span rule is the page's (replyParts).
  const markerPattern = /\[([A-Za-z][A-Za-z0-9_-]*)\]/g
  const markers = [...reply.replace(/`[^`]+`/g, ' ').matchAll(markerPattern)].map((m) => m[1]!)
  for (const id of markers) {
    if (!verified.has(id)) reasons.push(`reply cites [${id}], which is not a verified claim`)
  }
  const backing = [...new Set([...markers, ...citedIds])].flatMap((id) => {
    const c = verified.get(id)
    return c ? [c] : []
  })
  // Code spans split the same way the page draws them (replyParts); the prose outside them loses its markers,
  // so [F1] is not read as the number 1.
  const pieces = reply.split(/(`[^`]+`)/g)
  const spans = pieces.filter((p) => p.length > 2 && p.startsWith('`') && p.endsWith('`')).map((p) => p.slice(1, -1).trim())
  const prose = pieces
    .filter((p) => !(p.length > 2 && p.startsWith('`') && p.endsWith('`')))
    .join(' ')
    .replace(markerPattern, ' ')
    // The number of a Markdown list item ("1." or "2)" at the start of a line) is not a fact the reply states.
    .replace(/^[ \t]*\d+[.)](?=\s)/gm, ' ')
  const backingText = backing
    .flatMap((c) => [c.text, ...c.evidence.flatMap((e) => {
      const r = resolve(e, ctx)
      return typeof r === 'string' ? [] : [r.text]
    })])
    .join('\n')
  const all = normalize(backingText)
  const allNumbers = new Set([...numbersIn(backingText), ...signedNumbers(backingText)])
  for (const span of spans) {
    // A span that is only a file path, a file line (src/a.ts:9) or an issue number is held to the path, line and
    // issue rules below.
    const isPath = filePaths(span).some((p) => p === span) || lineRefs(span).some((r) => r.label === span)
    if (span === '' || isPath || /^#\d+$/.test(span)) continue
    if (!containsName(all, normalize(span))) reasons.push(`reply mentions \`${span}\`, which no claim it cites backs`)
  }
  for (const id of bareIdentifiers(prose)) {
    if (!containsName(all, id)) reasons.push(`reply mentions ${id}, which no claim it cites backs`)
  }
  for (const n of claimedNumbers(prose)) {
    if (!allNumbers.has(n)) reasons.push(`reply states the number ${n}, which no claim it cites backs`)
  }
  // The same rule as for a claim: one cited claim must back the whole line reference.
  const citedNumbers = backing.map((c) => {
    const text = c.evidence.flatMap((e) => {
      const r = resolve(e, ctx)
      return typeof r === 'string' ? [] : [r.text]
    }).join('\n')
    return new Set([...numbersIn(text), ...signedNumbers(text)])
  })
  // Line references are read from the reply with its code spans kept, so "line 9 of `src/a.ts`" keeps its file.
  for (const ref of lineRefs(reply.replace(markerPattern, ' '))) {
    if (!backing.some((c, i) => lineBacked(ref, c, citedNumbers[i]!))) reasons.push(`reply names ${ref.label}, which is outside the lines its cited claims rest on`)
  }
  // As for a claim: an issue a cited claim cites, or names in its text or in the text it cites.
  const backedIssues = new Set([...issueRefs(backingText), ...backing.flatMap((c) => c.evidence.flatMap((e) => (e.kind === 'issue' ? [e.number] : [])))])
  backedIssues.add(ctx.issue.number)
  for (const n of issueRefs(reply)) {
    if (!backedIssues.has(n)) reasons.push(`reply names issue #${n}, but no claim it cites is about #${n}`)
  }
  for (const url of links(reply)) {
    if (!all.includes(url)) reasons.push(`reply links to ${url}, which no claim it cites backs`)
  }
  const backedPaths = backing.flatMap((c) => c.evidence.flatMap((e) => (e.kind === 'file' ? [e.path] : [])))
  for (const p of filePaths(reply)) {
    if (!backedPaths.some((b) => b === p || b.endsWith(`/${p}`))) reasons.push(`reply names ${p}, but no claim it cites rests on that file`)
  }
  return reasons
}
