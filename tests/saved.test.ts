import { describe, expect, it } from 'vitest'
import { ScriptedModelClient } from '../src/core/model.ts'
import { runTriage } from '../src/core/pipeline.ts'
import { SAMPLE_ISSUES, SAMPLE_SNAPSHOT, SCRIPTS } from '../src/samples/index.ts'
import { citedText, CONTEXT_LINES, evidenceContext, parseSavedRun } from '../src/web/saved.ts'
import { fakeClock } from './helpers.ts'

describe('saved runs', () => {
  it('round-trips a run through JSON', async () => {
    const result = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: SAMPLE_ISSUES[2]!, model: new ScriptedModelClient(SCRIPTS[43]!), clock: fakeClock() })
    const parsed = parseSavedRun(JSON.stringify({ version: 1, result }))
    expect(parsed).toEqual({ version: 1, result })
  })

  it('explains why a file is not a saved run', () => {
    expect(parseSavedRun('nope')).toBe('it is not JSON')
    expect(parseSavedRun('{"version":2}')).toBe('it is not a saved Triage Desk run (version 1)')
    expect(parseSavedRun('{"version":1,"result":{"ok":true,"trace":{"version":1,"events":[]}}}')).toBe('it has no trace events')
    const ev = { type: 'run.start', seq: 1, t: 0, mode: 'scripted', label: 'l', issue: 1, snapshot: 's', synthetic: true }
    expect(parseSavedRun(JSON.stringify({ version: 1, result: { ok: true, trace: { version: 1, events: [{ ...ev, type: 'hack' }] } } }))).toBe('trace event 1 is not a known event')
    expect(parseSavedRun(JSON.stringify({ version: 1, result: { ok: true, trace: { version: 1, events: [ev] }, note: {} } }))).toBe('its note is incomplete: note.issue: required')
    expect(parseSavedRun(JSON.stringify({ version: 1, result: { ok: false, trace: { version: 1, events: [ev] }, error: {} } }))).toBe('its error is incomplete: error.name: required')
  })
})

describe('saved runs from an older or damaged file', () => {
  async function savedRun(): Promise<{ version: 1; result: { ok: true; note: Record<string, unknown>; trace: { version: 1; events: Record<string, unknown>[] } } }> {
    const result = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: SAMPLE_ISSUES[0]!, model: new ScriptedModelClient(SCRIPTS[41]!), clock: fakeClock() })
    return JSON.parse(JSON.stringify({ version: 1, result })) as never
  }

  it('refuses a note without a field the page draws, such as a run saved before replyProblems existed', async () => {
    const saved = await savedRun()
    delete saved.result.note.replyProblems
    expect(parseSavedRun(JSON.stringify(saved))).toBe('its note is incomplete: note.replyProblems: required')
    const noLabels = await savedRun()
    noLabels.result.note.labels = 'bug'
    expect(parseSavedRun(JSON.stringify(noLabels))).toBe('its note is incomplete: note.labels: expected array, got string')
  })

  it('refuses a claim in the note whose evidence is damaged', async () => {
    const saved = await savedRun()
    ;(saved.result.note.findings as { evidence: unknown }[])[0]!.evidence = [{ kind: 'file', path: 'src/x.ts' }]
    expect(parseSavedRun(JSON.stringify(saved))).toMatch(/^its note is incomplete: note\.findings\[0\]\.evidence\[0\]\.startLine: required/)
  })

  it('refuses a trace event that lacks a field its line in the trace is drawn from', async () => {
    const saved = await savedRun()
    const i = saved.result.trace.events.findIndex((e) => e.type === 'check')
    delete saved.result.trace.events[i]!.claim
    expect(parseSavedRun(JSON.stringify(saved))).toBe(`trace event ${i + 1} (check) is damaged: claim: required`)
    const rejected = await savedRun()
    const j = rejected.result.trace.events.findIndex((e) => e.type === 'reply.rejected')
    rejected.result.trace.events[j]!.errors = 'bad'
    expect(parseSavedRun(JSON.stringify(rejected))).toBe(`trace event ${j + 1} (reply.rejected) is damaged: errors: expected array, got string`)
  })
})

describe('saved failed runs', () => {
  const ev = { type: 'run.start', seq: 1, t: 0, mode: 'scripted', label: 'l', issue: 1, snapshot: 's', synthetic: true }
  const failed = (error: unknown) => JSON.stringify({ version: 1, result: { ok: false, trace: { version: 1, events: [ev] }, error } })

  it('refuses a failed run whose error details are not a list of strings, which the page draws as a list', () => {
    expect(parseSavedRun(failed({ name: 'Error', message: 'failed', details: 'bad' }))).toBe('its error is incomplete: error.details: expected array, got string')
    expect(parseSavedRun(failed({ name: 'Error', message: 'failed', details: [1] }))).toMatch(/^its error is incomplete: error\.details\[0\]/)
  })

  it('accepts a failed run with or without details and a step', () => {
    expect(parseSavedRun(failed({ name: 'Error', message: 'failed' }))).not.toBeTypeOf('string')
    expect(parseSavedRun(failed({ name: 'StepFailedError', message: 'failed', step: 'classify', details: ['labels: required'] }))).not.toBeTypeOf('string')
  })
})

describe('citedText', () => {
  it('returns the cited lines with context and marks a one-line quote', () => {
    const c = citedText({ kind: 'file', path: 'src/scheduler.ts', startLine: 21, endLine: 21, quote: '}, delayMs)' }, SAMPLE_SNAPSHOT)
    if (c?.kind !== 'file') throw new Error('expected file')
    expect(c.lines.map((l) => l.number)).toEqual([21 - CONTEXT_LINES, 19, 20, 21, 22, 23, 24])
    expect(c.lines.find((l) => l.cited)).toEqual({ number: 21, text: '    }, delayMs)', cited: true, marked: [4, 15] })
  })

  it('marks a quote the checker accepts although its spacing differs from the text, in a file line, an issue body or an issue title', () => {
    const snap = {
      ...SAMPLE_SNAPSHOT,
      files: [{ path: 'a.ts', text: 'const  limit =\t30_000\n' }],
      issues: [{ number: 5, title: 'Timer fires early', state: 'open' as const, labels: [], body: 'A long delay\nfires at once.' }],
    }
    const line = citedText({ kind: 'file', path: 'a.ts', startLine: 1, endLine: 1, quote: 'const limit = 30_000' }, snap)
    if (line?.kind !== 'file') throw new Error('expected file')
    expect(line.lines[0]!.marked).toEqual([0, 21])
    const body = citedText({ kind: 'issue', number: 5, quote: 'long delay fires at' }, snap)
    if (body?.kind !== 'issue') throw new Error('expected issue')
    expect(body.body.slice(...body.bodyMarked!)).toBe('long delay\nfires at')
    expect(body.titleMarked).toBeUndefined()
    const title = citedText({ kind: 'issue', number: 5, quote: 'Timer fires early' }, snap)
    if (title?.kind !== 'issue') throw new Error('expected issue')
    expect(title.title.slice(...title.titleMarked!)).toBe('Timer fires early')
    expect(title.bodyMarked).toBeUndefined()
  })

  it('finds earlier issues and the issue being triaged, and nothing for unknown places', () => {
    expect(citedText({ kind: 'issue', number: 27, quote: 'q' }, SAMPLE_SNAPSHOT)).toMatchObject({ kind: 'issue', title: '#27 Delayed jobs with very long delays fire immediately' })
    expect(citedText({ kind: 'issue', number: 41, quote: 'q' }, SAMPLE_SNAPSHOT, SAMPLE_ISSUES[0])).toMatchObject({ kind: 'issue' })
    expect(citedText({ kind: 'issue', number: 41, quote: 'q' }, SAMPLE_SNAPSHOT)).toBeUndefined()
    expect(citedText({ kind: 'file', path: 'nope.ts', startLine: 1, endLine: 1, quote: 'q' }, SAMPLE_SNAPSHOT)).toBeUndefined()
  })
})

describe('evidenceContext', () => {
  it('keeps the snapshot and issue a run in this tab used, even after another snapshot with the same name is loaded', async () => {
    const result = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: SAMPLE_ISSUES[0]!, model: new ScriptedModelClient(SCRIPTS[41]!), clock: fakeClock() })
    const reloaded = { ...SAMPLE_SNAPSHOT, files: [] }
    const ownIssue = { ...SAMPLE_ISSUES[0]!, body: 'the text this run was given' }
    expect(evidenceContext({ snapshot: SAMPLE_SNAPSHOT, issue: ownIssue }, result, reloaded)).toEqual({ snapshot: SAMPLE_SNAPSHOT, issue: ownIssue })
  })

  it('looks up an opened run only in a snapshot with the name it recorded, using the issue it recorded', async () => {
    const result = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: SAMPLE_ISSUES[0]!, model: new ScriptedModelClient(SCRIPTS[41]!), clock: fakeClock() })
    expect(evidenceContext(undefined, result, SAMPLE_SNAPSHOT)).toEqual({ snapshot: SAMPLE_SNAPSHOT, issue: SAMPLE_ISSUES[0] })
    expect(evidenceContext(undefined, result, { ...SAMPLE_SNAPSHOT, name: 'other' })).toBeUndefined()
    const failed = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: SAMPLE_ISSUES[0]!, model: new ScriptedModelClient([]), clock: fakeClock() })
    expect(evidenceContext(undefined, failed, SAMPLE_SNAPSHOT)).toEqual({ snapshot: SAMPLE_SNAPSHOT, issue: undefined })
    expect(evidenceContext(undefined, failed, { ...SAMPLE_SNAPSHOT, name: 'other' })).toBeUndefined()
  })
})
