import { describe, expect, it } from 'vitest'
import { ScriptedModelClient } from '../src/core/model.ts'
import { runTriage } from '../src/core/pipeline.ts'
import { SAMPLE_ISSUES, SAMPLE_SNAPSHOT, SCRIPTS } from '../src/samples/index.ts'
import { citedText, CONTEXT_LINES, parseSavedRun } from '../src/web/saved.ts'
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
    const ev = { type: 'run.start', seq: 1, t: 0 }
    expect(parseSavedRun(JSON.stringify({ version: 1, result: { ok: true, trace: { version: 1, events: [{ ...ev, type: 'hack' }] } } }))).toBe('trace event 1 is not a known event')
    expect(parseSavedRun(JSON.stringify({ version: 1, result: { ok: true, trace: { version: 1, events: [ev] }, note: {} } }))).toBe('its note is incomplete')
    expect(parseSavedRun(JSON.stringify({ version: 1, result: { ok: false, trace: { version: 1, events: [ev] }, error: {} } }))).toBe('its error is incomplete')
  })
})

describe('citedText', () => {
  it('returns the cited lines with context and marks a one-line quote', () => {
    const c = citedText({ kind: 'file', path: 'src/scheduler.ts', startLine: 21, endLine: 21, quote: '}, delayMs)' }, SAMPLE_SNAPSHOT)
    if (c?.kind !== 'file') throw new Error('expected file')
    expect(c.lines.map((l) => l.number)).toEqual([21 - CONTEXT_LINES, 19, 20, 21, 22, 23, 24])
    expect(c.lines.find((l) => l.cited)).toEqual({ number: 21, text: '    }, delayMs)', cited: true, marked: [4, 15] })
  })

  it('finds earlier issues and the issue being triaged, and nothing for unknown places', () => {
    expect(citedText({ kind: 'issue', number: 27, quote: 'q' }, SAMPLE_SNAPSHOT)).toMatchObject({ kind: 'issue', title: '#27 Delayed jobs with very long delays fire immediately' })
    expect(citedText({ kind: 'issue', number: 41, quote: 'q' }, SAMPLE_SNAPSHOT, SAMPLE_ISSUES[0])).toMatchObject({ kind: 'issue' })
    expect(citedText({ kind: 'issue', number: 41, quote: 'q' }, SAMPLE_SNAPSHOT)).toBeUndefined()
    expect(citedText({ kind: 'file', path: 'nope.ts', startLine: 1, endLine: 1, quote: 'q' }, SAMPLE_SNAPSHOT)).toBeUndefined()
  })
})
