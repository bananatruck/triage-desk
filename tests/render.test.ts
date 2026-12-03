import { describe, expect, it } from 'vitest'
import { ScriptedModelClient } from '../src/core/model.ts'
import { runTriage, type TriageNote } from '../src/core/pipeline.ts'
import { evidenceHref, evidenceLabel, renderMarkdown, replyParts } from '../src/core/render.ts'
import { describe as describeEvent } from '../src/core/trace.ts'
import { SAMPLE_ISSUES, SAMPLE_SNAPSHOT, SCRIPTS } from '../src/samples/index.ts'
import { fakeClock } from './helpers.ts'

async function note41(): Promise<{ note: TriageNote; lines: string[] }> {
  const r = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: SAMPLE_ISSUES[0]!, model: new ScriptedModelClient(SCRIPTS[41]!), clock: fakeClock() })
  if (!r.ok) throw new Error(r.error.message)
  return { note: r.note, lines: r.trace.events.map(describeEvent) }
}

describe('render', () => {
  it('labels a scripted run and synthetic data at the top of the note', async () => {
    const md = renderMarkdown((await note41()).note)
    expect(md.split('\n').slice(2, 4)).toEqual([
      '> Scripted sample: the model replies in this run were written by hand, not produced by a model.',
      '> The repository ferryq and its issues are synthetic sample data.',
    ])
    expect(md).toContain('- **F1** `schedule` hands `delayMs` to `setTimeout` unchanged; nothing caps it. (`src/scheduler.ts:13-21`)')
    expect(md).toContain('- #27 (open) Delayed jobs with very long delays fire immediately: **duplicate**')
  })

  it('links evidence when the snapshot has link bases', async () => {
    const { note } = await note41()
    const linked = { ...note, snapshot: { ...note.snapshot, blobUrl: 'https://github.com/o/r/blob/abc123/', issuesUrl: 'https://github.com/o/r/issues' } }
    const md = renderMarkdown(linked)
    expect(md).toContain('[src/scheduler.ts:13-21](https://github.com/o/r/blob/abc123/src/scheduler.ts#L13-L21)')
    expect(md).toContain('[#27](https://github.com/o/r/issues/27)')
    expect(evidenceHref({ kind: 'issue', number: 3, quote: 'q' }, note)).toBeUndefined()
    expect(evidenceLabel({ kind: 'file', path: 'a.ts', startLine: 4, endLine: 4, quote: 'q' })).toBe('a.ts:4')
  })

  it('encodes each part of a file path in a link, so #, ?, % and spaces stay part of the path', () => {
    const note = { snapshot: { name: 'r', synthetic: false, blobUrl: 'https://github.com/o/r/blob/abc' } }
    const ev = { kind: 'file' as const, path: 'docs/a#b?c%d e.md', startLine: 2, endLine: 3, quote: 'q' }
    expect(evidenceHref(ev, note)).toBe('https://github.com/o/r/blob/abc/docs/a%23b%3Fc%25d%20e.md#L2-L3')
  })

  it('shows evidence whose path holds a lone surrogate without a link instead of throwing', () => {
    const note = { snapshot: { name: 'r', synthetic: false, blobUrl: 'https://github.com/o/r/blob/abc' } }
    const ev = { kind: 'file' as const, path: 'docs/a\uD800.md', startLine: 2, endLine: 3, quote: 'q' }
    expect(evidenceHref(ev, note)).toBeUndefined()
  })

  it('splits a reply into text, code spans and claim markers, keeping brackets inside a code span as code', () => {
    expect(replyParts('Read `list[F1]` and `go`, see [F1] and [X9].', new Set(['F1']))).toEqual([
      { kind: 'text', text: 'Read ' },
      { kind: 'code', text: 'list[F1]' },
      { kind: 'text', text: ' and ' },
      { kind: 'code', text: 'go' },
      { kind: 'text', text: ', see ' },
      { kind: 'marker', id: 'F1' },
      { kind: 'text', text: ' and ' },
      { kind: 'text', text: '[X9]' },
      { kind: 'text', text: '.' },
    ])
  })

  it('describes every trace event in one line', async () => {
    const { lines } = await note41()
    expect(lines[0]).toBe('run started: issue #41 on ferryq (synthetic), SCRIPTED replies: scripted sample (replies written by hand)')
    expect(lines).toContain('classify: rate limited (HTTP 429, scripted fault); attempt 1 failed, waiting 2000 ms (Retry-After header)')
    expect(lines.at(-1)).toBe('run finished: 9 model calls')
    expect(lines.every((l) => !l.includes('\n'))).toBe(true)
  })
})
