// Saved runs and evidence lookup for the web app. No DOM here, so it is tested like the core.

import { classificationSchema, DUPLICATE_VERDICTS, type RunResult } from '../core/pipeline.ts'
import { arr, bool, literal, obj, oneOf, optional, str, type Schema } from '../core/schema.ts'
import type { TraceEvent } from '../core/trace.ts'
import { splitLines } from '../core/text.ts'
import { claimSchema, issueSchema, STEP_NAMES, type Evidence, type Issue, type Snapshot } from '../core/types.ts'

export interface SavedRun {
  version: 1
  result: RunResult
}

const num: Schema<number> = {
  description: 'number',
  parse: (v, path = '') => (typeof v === 'number' && Number.isFinite(v) ? { ok: true, value: v } : { ok: false, errors: [`${path || 'value'}: expected number`] }),
}
const anything: Schema<unknown> = { description: 'any', parse: (v) => ({ ok: true, value: v }) }
const step = oneOf(STEP_NAMES)
const strings = arr(str())
const tokens = optional(obj({ input: num, output: num }))
const at = { seq: num, t: num }
/** A failed run's error, as the page draws it: details, when present, become a list. */
const errorSchema = obj({ name: str(), message: str(), step: optional(step), details: optional(strings) })

/** What each event must hold for the trace list (describe) and the detail view to draw it. */
const EVENT_SCHEMAS: Record<TraceEvent['type'], Schema<unknown>> = {
  'run.start': obj({ type: literal('run.start'), ...at, mode: oneOf(['live', 'scripted'] as const), label: str(), issue: num, snapshot: str(), synthetic: bool() }),
  'step.start': obj({ type: literal('step.start'), ...at, step, detail: optional(str()) }),
  'step.skip': obj({ type: literal('step.skip'), ...at, step, reason: str() }),
  'rate.wait': obj({ type: literal('rate.wait'), ...at, step, waitMs: num }),
  'model.request': obj({ type: literal('model.request'), ...at, step, call: num, messages: num, chars: num }),
  'model.reply': obj({ type: literal('model.reply'), ...at, step, call: num, text: str(), usage: optional(obj({ inputTokens: num, outputTokens: num })) }),
  'model.retry': obj({ type: literal('model.retry'), ...at, step, attempt: num, error: str(), waitMs: num, reason: oneOf(['retry-after', 'backoff'] as const) }),
  'reply.rejected': obj({ type: literal('reply.rejected'), ...at, step, errors: strings, retriesLeft: num }),
  'tool.call': obj({ type: literal('tool.call'), ...at, step, tool: str(), args: optional(anything) }),
  'tool.result': obj({ type: literal('tool.result'), ...at, step, tool: str(), ok: bool(), summary: str(), text: str() }),
  check: obj({ type: literal('check'), ...at, step, claim: claimSchema, ok: bool(), reasons: strings }),
  'check.reply': obj({ type: literal('check.reply'), ...at, step, ok: bool(), reasons: strings }),
  feedback: obj({ type: literal('feedback'), ...at, step, message: str() }),
  'step.end': obj({ type: literal('step.end'), ...at, step, output: optional(anything) }),
  'run.end': obj({
    type: literal('run.end'),
    ...at,
    ok: bool(),
    error: optional(obj({ name: str(), message: str(), step: optional(step) })),
    modelCalls: num,
    tokens,
  }),
}

const checkedClaim = obj({ step, claim: claimSchema, reasons: strings })

/** Every field of the note that the page or the Markdown export reads. */
const noteSchema = obj({
  issue: issueSchema,
  snapshot: obj({ name: str(), synthetic: bool(), blobUrl: optional(str()), issuesUrl: optional(str()) }),
  mode: oneOf(['live', 'scripted'] as const),
  modelLabel: str(),
  classification: classificationSchema,
  findings: arr(claimSchema),
  duplicates: arr(obj({ number: num, title: str(), state: oneOf(['open', 'closed'] as const), verdict: oneOf(DUPLICATE_VERDICTS), claim: optional(claimSchema) })),
  labels: strings,
  reply: str(),
  replyProblems: strings,
  sentBack: arr(checkedClaim),
  rejected: arr(checkedClaim),
})

/**
 * Reads a file saved with "Download run". Checks every field the viewer draws, so an older or damaged file
 * is refused with a reason instead of breaking the page part way through. It does not re-verify the claims:
 * a saved run shows what that run recorded.
 */
export function parseSavedRun(text: string): SavedRun | string {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return 'it is not JSON'
  }
  const d = data as { version?: unknown; result?: { ok?: unknown; trace?: { version?: unknown; events?: unknown }; note?: unknown; error?: unknown } }
  if (d?.version !== 1 || typeof d.result !== 'object' || d.result === null) return 'it is not a saved Triage Desk run (version 1)'
  const events = d.result.trace?.events
  if (d.result.trace?.version !== 1 || !Array.isArray(events) || events.length === 0) return 'it has no trace events'
  for (const [i, e] of events.entries()) {
    const type = (e as { type?: unknown } | null)?.type
    const schema = typeof type === 'string' && Object.hasOwn(EVENT_SCHEMAS, type) ? EVENT_SCHEMAS[type as TraceEvent['type']] : undefined
    if (!schema) return `trace event ${i + 1} is not a known event`
    const parsed = schema.parse(e)
    if (!parsed.ok) return `trace event ${i + 1} (${type as string}) is damaged: ${parsed.errors[0]}`
  }
  if (d.result.ok === true) {
    const note = noteSchema.parse(d.result.note, 'note')
    if (!note.ok) return `its note is incomplete: ${note.errors[0]}`
  } else if (d.result.ok === false) {
    const error = errorSchema.parse(d.result.error, 'error')
    if (!error.ok) return `its error is incomplete: ${error.errors[0]}`
  } else return 'it does not say whether the run succeeded'
  return data as SavedRun
}

/** The repository and issue a run's evidence is looked up in. */
export interface RunContext {
  snapshot: Snapshot
  issue: Issue | undefined
}

/**
 * Where to look up the evidence of the run on screen. A run made in this tab keeps the snapshot and issue it
 * ran on, even after another snapshot is loaded. An opened file uses the page's snapshot only when it has the
 * name the run recorded, and its own copy of the issue; otherwise nothing is looked up and the recorded quote is shown.
 */
export function evidenceContext(inTab: RunContext | undefined, result: RunResult | undefined, page: Snapshot): RunContext | undefined {
  if (inTab) return inTab
  if (!result) return undefined
  const first = result.trace.events[0]
  const name = result.ok ? result.note.snapshot.name : first?.type === 'run.start' ? first.snapshot : undefined
  if (name !== page.name) return undefined
  return { snapshot: page, issue: result.ok ? result.note.issue : undefined }
}

export interface CitedLine {
  number: number
  text: string
  cited: boolean
  /** Character range of the quote inside this line, when the quote fits on one line. */
  marked?: [number, number]
}

export type Cited =
  | { kind: 'file'; lines: CitedLine[] }
  /** The quote's character range in the title or the body, where it is found. */
  | { kind: 'issue'; title: string; body: string; titleMarked?: [number, number]; bodyMarked?: [number, number] }

export const CONTEXT_LINES = 3

/**
 * Where `quote` is in `text`, with any run of whitespace in the quote matching any run in the text, as the checker
 * compares them: a quote that joins two lines with a space, or collapses an indent, is still found.
 */
export function findQuote(text: string, quote: string): [number, number] | undefined {
  const words = quote.trim().split(/\s+/).filter((w) => w !== '')
  if (words.length === 0) return undefined
  const m = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')).exec(text)
  return m ? [m.index, m.index + m[0].length] : undefined
}

/** The text a piece of evidence points at, with a few lines of context around a file range. */
export function citedText(ev: Evidence, snapshot: Snapshot, current?: Issue): Cited | undefined {
  if (ev.kind === 'issue') {
    const issue = current?.number === ev.number ? current : snapshot.issues.find((i) => i.number === ev.number)
    if (!issue) return undefined
    const cited: Cited = { kind: 'issue', title: `#${issue.number} ${issue.title}`, body: issue.body }
    // The checker reads the title and the body, so a quote from either is marked.
    const inBody = findQuote(cited.body, ev.quote)
    const inTitle = inBody ? undefined : findQuote(cited.title, ev.quote)
    if (inBody) cited.bodyMarked = inBody
    if (inTitle) cited.titleMarked = inTitle
    return cited
  }
  const file = snapshot.files.find((f) => f.path === ev.path)
  if (!file) return undefined
  const all = splitLines(file.text)
  const from = Math.max(1, ev.startLine - CONTEXT_LINES)
  const to = Math.min(all.length, ev.endLine + CONTEXT_LINES)
  const lines: CitedLine[] = []
  for (let n = from; n <= to; n++) {
    const text = all[n - 1] ?? ''
    const cited = n >= ev.startLine && n <= ev.endLine
    const marked = cited ? findQuote(text, ev.quote) : undefined
    lines.push(marked ? { number: n, text, cited, marked } : { number: n, text, cited })
  }
  return { kind: 'file', lines }
}
