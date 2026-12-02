// Saved runs and evidence lookup for the web app. No DOM here, so it is tested like the core.

import type { RunResult } from '../core/pipeline.ts'
import type { TraceEvent } from '../core/trace.ts'
import { splitLines } from '../core/text.ts'
import type { Evidence, Issue, Snapshot } from '../core/types.ts'

export interface SavedRun {
  version: 1
  result: RunResult
}

const EVENT_TYPES = new Set<TraceEvent['type']>([
  'run.start',
  'step.start',
  'step.skip',
  'rate.wait',
  'model.request',
  'model.reply',
  'model.retry',
  'reply.rejected',
  'tool.call',
  'tool.result',
  'check',
  'check.reply',
  'feedback',
  'step.end',
  'run.end',
])

/**
 * Reads a file saved with "Download run". Checks the structure the viewer relies on and returns a reason
 * instead of throwing. It does not re-verify the claims: a saved run shows what that run recorded.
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
    const ev = e as { type?: unknown; seq?: unknown; t?: unknown }
    if (typeof ev?.type !== 'string' || !EVENT_TYPES.has(ev.type as TraceEvent['type']) || typeof ev.seq !== 'number' || typeof ev.t !== 'number') {
      return `trace event ${i + 1} is not a known event`
    }
  }
  if (d.result.ok === true) {
    const note = d.result.note as { issue?: unknown; findings?: unknown; duplicates?: unknown; rejected?: unknown; classification?: unknown } | undefined
    if (!note || typeof note.issue !== 'object' || !Array.isArray(note.findings) || !Array.isArray(note.duplicates) || !Array.isArray(note.rejected) || !Array.isArray((note as { sentBack?: unknown }).sentBack) || typeof note.classification !== 'object') {
      return 'its note is incomplete'
    }
  } else if (d.result.ok === false) {
    if (typeof (d.result.error as { message?: unknown } | undefined)?.message !== 'string') return 'its error is incomplete'
  } else return 'it does not say whether the run succeeded'
  return data as SavedRun
}

export interface CitedLine {
  number: number
  text: string
  cited: boolean
  /** Character range of the quote inside this line, when the quote fits on one line. */
  marked?: [number, number]
}

export type Cited = { kind: 'file'; lines: CitedLine[] } | { kind: 'issue'; title: string; body: string }

export const CONTEXT_LINES = 3

/** The text a piece of evidence points at, with a few lines of context around a file range. */
export function citedText(ev: Evidence, snapshot: Snapshot, current?: Issue): Cited | undefined {
  if (ev.kind === 'issue') {
    const issue = current?.number === ev.number ? current : snapshot.issues.find((i) => i.number === ev.number)
    return issue ? { kind: 'issue', title: `#${issue.number} ${issue.title}`, body: issue.body } : undefined
  }
  const file = snapshot.files.find((f) => f.path === ev.path)
  if (!file) return undefined
  const all = splitLines(file.text)
  const from = Math.max(1, ev.startLine - CONTEXT_LINES)
  const to = Math.min(all.length, ev.endLine + CONTEXT_LINES)
  const quote = ev.quote.trim()
  const lines: CitedLine[] = []
  for (let n = from; n <= to; n++) {
    const text = all[n - 1] ?? ''
    const cited = n >= ev.startLine && n <= ev.endLine
    const at = cited && quote ? text.indexOf(quote) : -1
    lines.push(at >= 0 ? { number: n, text, cited, marked: [at, at + quote.length] } : { number: n, text, cited })
  }
  return { kind: 'file', lines }
}
