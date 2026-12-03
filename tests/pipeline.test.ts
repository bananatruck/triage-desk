import { describe, expect, it } from 'vitest'
import { FatalModelError, ScriptedModelClient, type ModelClient, type ScriptEntry } from '../src/core/model.ts'
import { runTriage, type RunOptions } from '../src/core/pipeline.ts'
import { renderMarkdown } from '../src/core/render.ts'
import type { TraceEvent } from '../src/core/trace.ts'
import { SAMPLE_ISSUES, SAMPLE_SNAPSHOT, SCRIPTS } from '../src/samples/index.ts'
import { fakeClock, NEW_ISSUE, tinySnapshot } from './helpers.ts'

const sample = (n: number) => SAMPLE_ISSUES.find((i) => i.number === n)!

async function runSample(n: number, over: Partial<RunOptions> = {}) {
  const model = new ScriptedModelClient(SCRIPTS[n]!)
  const result = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: sample(n), model, clock: fakeClock(), random: () => 0.5, ...over })
  return { result, model }
}

const types = (events: TraceEvent[]) => events.map((e) => e.type)

describe('scripted sample #41', () => {
  it('waits out the rate limit, rejects the bad reply, rejects then corrects the bad claim, and finds the duplicate', async () => {
    const { result, model } = await runSample(41)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(model.remaining).toBe(0)
    const ev = result.trace.events
    expect(ev.find((e) => e.type === 'model.retry')).toMatchObject({ reason: 'retry-after', waitMs: 2000 })
    expect(ev.find((e) => e.type === 'reply.rejected')).toMatchObject({ step: 'classify', errors: ['result.kind: expected one of bug, feature, question, docs, other, got "defect"'] })
    const checks = ev.filter((e) => e.type === 'check')
    expect(checks.map((c) => `${c.claim.id}:${c.ok}`)).toEqual(['F1:true', 'F2:true', 'F3:false', 'F4:true', 'F1:true', 'F2:true', 'F3:true', 'F4:true', 'D1:true'])
    expect(checks[2]).toMatchObject({
      reasons: ['quote "if (delayMs > MAX_DELAY)" is not in src/scheduler.ts lines 13-17', 'claim mentions `MAX_DELAY`, which is not in the cited text'],
    })
    expect(types(ev)).toContain('feedback')
    const { note } = result
    expect(note.classification.kind).toBe('bug')
    expect(note.findings.map((f) => f.id)).toEqual(['F1', 'F2', 'F3', 'F4'])
    expect(note.findings[2]!.evidence[0]).toMatchObject({ kind: 'issue', number: 27 })
    expect(note.duplicates.map((d) => [d.number, d.verdict])).toEqual([
      [27, 'duplicate'],
      [38, 'unrelated'],
      [9, 'unrelated'],
    ])
    expect(note.labels).toEqual(['bug', 'scheduler', 'duplicate'])
    expect(note.replyProblems).toEqual([])
    expect(note.sentBack.map((r) => `${r.step}:${r.claim.id}:${r.claim.text}`)).toEqual(['investigate:F3:`schedule` clamps long delays to `MAX_DELAY`.'])
    expect(note.rejected).toEqual([])
  })

  it('records a trace with ordered sequence numbers and times from the clock', async () => {
    const { result } = await runSample(41)
    const ev = result.trace.events
    expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1))
    expect(ev[0]).toMatchObject({ type: 'run.start', mode: 'scripted', issue: 41, synthetic: true, t: 0 })
    expect(ev.at(-1)).toMatchObject({ type: 'run.end', ok: true, modelCalls: 9 })
    for (let i = 1; i < ev.length; i++) expect(ev[i]!.t).toBeGreaterThanOrEqual(ev[i - 1]!.t)
    expect(JSON.parse(JSON.stringify(result.trace))).toEqual(result.trace)
  })
})

describe('scripted sample #42', () => {
  it('answers the question from the docs and links the related feature request', async () => {
    const { result, model } = await runSample(42)
    expect(model.remaining).toBe(0)
    if (!result.ok) throw new Error(result.error.message)
    expect(result.note.classification.kind).toBe('question')
    expect(result.note.findings.map((f) => f.id)).toEqual(['F1', 'F2'])
    expect(result.note.duplicates[0]).toMatchObject({ number: 19, verdict: 'related' })
    expect(result.note.labels).toEqual(['question', 'retries'])
    expect(result.trace.events.filter((e) => e.type === 'check').every((e) => e.ok)).toBe(true)
  })
})

describe('scripted sample #43', () => {
  it('rejects a label the repository lacks, then a reply naming an uncited file, then accepts the fix', async () => {
    const { result, model } = await runSample(43)
    expect(model.remaining).toBe(0)
    if (!result.ok) throw new Error(result.error.message)
    const ev = result.trace.events
    expect(ev.find((e) => e.type === 'reply.rejected')).toMatchObject({ step: 'draft', errors: ['result.labels: "backoff" is not one of the repository\'s labels'] })
    expect(ev.filter((e) => e.type === 'check.reply').map((e) => e.ok)).toEqual([false, true])
    expect(ev.find((e) => e.type === 'check.reply' && !e.ok)).toMatchObject({ reasons: ['reply names src/queue.ts, but no claim it cites rests on that file'] })
    expect(result.note.replyProblems).toEqual([])
    expect(result.note.labels).toEqual(['bug', 'retries'])
    expect(result.note.duplicates.map((d) => d.verdict)).toEqual(['related', 'unrelated', 'unrelated'])
  })
})

describe('failure handling', () => {
  it('fails the run with the step and errors when a step never gives a valid reply', async () => {
    const bad: ScriptEntry = { step: 'classify', reply: 'I think this is a bug.' }
    const result = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: sample(41), model: new ScriptedModelClient([bad, bad, bad]), clock: fakeClock() })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toMatchObject({ name: 'StepFailedError', step: 'classify', details: ['reply contains no JSON object'] })
    expect(result.trace.events.filter((e) => e.type === 'reply.rejected').map((e) => e.retriesLeft)).toEqual([2, 1, 0])
    expect(result.trace.events.at(-1)).toMatchObject({ type: 'run.end', ok: false, error: { step: 'classify' } })
  })

  it('stops at the model call budget', async () => {
    const { result } = await runSample(41, { maxModelCalls: 4 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatchObject({ name: 'BudgetExceededError', message: 'the run used its budget of 4 model calls' })
  })

  it('does not retry a refused key, and reports it', async () => {
    let calls = 0
    const refusing: ModelClient = {
      kind: 'live',
      label: 'test',
      complete: async () => {
        calls++
        throw new FatalModelError('request refused (HTTP 401)', 401)
      },
    }
    const result = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: sample(41), model: refusing, clock: fakeClock() })
    expect(calls).toBe(1)
    expect(result.ok ? undefined : result.error.name).toBe('FatalModelError')
  })

  it('stops when cancelled', async () => {
    const ac = new AbortController()
    const { result } = await runSample(41, {
      signal: ac.signal,
      onEvent: (e) => {
        if (e.type === 'step.start' && e.step === 'investigate') ac.abort()
      },
    })
    expect(result.ok ? undefined : result.error.name).toBe('CancelledError')
  })

  it('treats a tool call over the budget as an invalid reply', async () => {
    const { result } = await runSample(41, { limits: { maxToolCalls: 1, maxInvalidReplies: 2 } })
    const rejected = result.trace.events.filter((e) => e.type === 'reply.rejected' && e.step === 'investigate')
    expect(rejected[0]).toMatchObject({ errors: ['tool budget used (1 calls); reply with {"action": "final", ...} now'] })
  })

  it('drops a claim that is still wrong after the revision and reports it', async () => {
    const wrong = { id: 'F1', text: '`go` uses `MAX_DELAY`.', evidence: [{ kind: 'file', path: 'src/a.ts', startLine: 1, endLine: 3, quote: 'setTimeout(run, delayMs)' }] }
    const right = { id: 'F2', text: '`go` calls `setTimeout`.', evidence: [{ kind: 'file', path: 'src/a.ts', startLine: 2, endLine: 3, quote: 'setTimeout(run, delayMs)' }] }
    const fin = (step: 'classify' | 'investigate' | 'duplicates' | 'draft', result: unknown): ScriptEntry => ({ step, reply: JSON.stringify({ action: 'final', result }) })
    const script: ScriptEntry[] = [
      fin('classify', { kind: 'bug', component: 'timers', summary: 's', searchTerms: ['delay'] }),
      fin('investigate', { findings: [wrong, right] }),
      fin('investigate', { findings: [wrong, right] }),
      fin('duplicates', { verdicts: [{ number: 1, verdict: 'duplicate', claim: { id: 'D1', text: 'Same as #1.', evidence: [{ kind: 'issue', number: 1, quote: 'not in the issue' }] } }] }),
      fin('duplicates', { verdicts: [{ number: 1, verdict: 'duplicate', claim: { id: 'D1', text: 'Same as #1.', evidence: [{ kind: 'issue', number: 1, quote: 'not in the issue' }] } }] }),
      fin('draft', { labels: ['bug'], reply: 'See #1 [F2].', cites: ['F2'] }),
      fin('draft', { labels: ['bug'], reply: 'See #1 [F2].', cites: ['F2'] }),
    ]
    const result = await runTriage({ snapshot: tinySnapshot(), issue: NEW_ISSUE, model: new ScriptedModelClient(script), clock: fakeClock() })
    if (!result.ok) throw new Error(result.error.message)
    expect(result.note.findings.map((f) => f.id)).toEqual(['F2'])
    expect(result.note.rejected.map((r) => `${r.step}:${r.claim.id}`)).toEqual(['investigate:F1', 'duplicates:D1'])
    expect(result.note.sentBack.map((r) => `${r.step}:${r.claim.id}`)).toEqual(['investigate:F1', 'duplicates:D1'])
    // The duplicate verdict rested on a rejected claim, so it is not reported.
    expect(result.note.duplicates).toEqual([])
    expect(result.note.replyProblems).toEqual(['reply names issue #1, but no claim it cites is about #1'])
    expect(renderMarkdown(result.note)).toContain('> Do not post as is.')
  })

  it('sends a reply with a number no cited claim backs back to the model, and marks it when the revision keeps it', async () => {
    const right = { id: 'F1', text: '`go` calls `setTimeout`.', evidence: [{ kind: 'file', path: 'src/a.ts', startLine: 2, endLine: 3, quote: 'setTimeout(run, delayMs)' }] }
    const fin = (step: 'classify' | 'investigate' | 'duplicates' | 'draft', result: unknown): ScriptEntry => ({ step, reply: JSON.stringify({ action: 'final', result }) })
    const start = [
      fin('classify', { kind: 'bug', component: 'timers', summary: 's', searchTerms: ['delay'] }),
      fin('investigate', { findings: [right] }),
      fin('duplicates', { verdicts: [{ number: 1, verdict: 'unrelated' }] }),
      fin('draft', { labels: ['bug'], reply: '`go` caps the delay at 60000 ms [F1].', cites: ['F1'] }),
    ]
    const run = (last: string) =>
      runTriage({ snapshot: tinySnapshot(), issue: NEW_ISSUE, model: new ScriptedModelClient([...start, fin('draft', { labels: ['bug'], reply: last, cites: ['F1'] })]), clock: fakeClock() })

    const fixed = await run('`go` passes the delay to `setTimeout` without a cap [F1].')
    if (!fixed.ok) throw new Error(fixed.error.message)
    const feedback = fixed.trace.events.flatMap((e) => (e.type === 'feedback' && e.step === 'draft' ? [e.message] : []))
    expect(feedback[0]).toContain('reply states the number 60000, which no claim it cites backs')
    expect(fixed.note.replyProblems).toEqual([])

    const kept = await run('`go` caps the delay at 60000 ms [F1].')
    if (!kept.ok) throw new Error(kept.error.message)
    expect(kept.note.replyProblems).toEqual(['reply states the number 60000, which no claim it cites backs'])
    expect(renderMarkdown(kept.note)).toContain('> Do not post as is.')
  })

  it('accepts a revision that drops every finding the checker rejected, as the feedback allows', async () => {
    const fin = (step: 'classify' | 'investigate' | 'draft', result: unknown): ScriptEntry => ({ step, reply: JSON.stringify({ action: 'final', result }) })
    const short = { id: 'F1', text: 'The readme title is tiny.', evidence: [{ kind: 'file', path: 'README.md', startLine: 1, endLine: 1, quote: '# tiny' }] }
    const script: ScriptEntry[] = [
      fin('classify', { kind: 'docs', component: 'readme', summary: 's', searchTerms: ['readme'] }),
      fin('investigate', { findings: [short] }),
      fin('investigate', { findings: [] }),
      fin('draft', { labels: ['bug'], reply: 'Thanks.', cites: [] }),
    ]
    const issue = { number: 50, title: 'Typo zebra', body: 'Quokka.', state: 'open' as const, labels: [] }
    const result = await runTriage({ snapshot: tinySnapshot(), issue, model: new ScriptedModelClient(script), clock: fakeClock() })
    if (!result.ok) throw new Error(result.error.message)
    expect(result.trace.events.filter((e) => e.type === 'reply.rejected')).toEqual([])
    expect(result.note.findings).toEqual([])
    expect(result.note.sentBack.map((r) => r.claim.id)).toEqual(['F1'])
    expect(result.note.rejected).toEqual([])
  })

  it('accepts a draft with no labels when the repository has no labels to choose from', async () => {
    const fin = (step: 'classify' | 'investigate' | 'draft', result: unknown): ScriptEntry => ({ step, reply: JSON.stringify({ action: 'final', result }) })
    const script: ScriptEntry[] = [
      fin('classify', { kind: 'docs', component: 'readme', summary: 's', searchTerms: ['readme'] }),
      fin('investigate', { findings: [] }),
      fin('draft', { labels: [], reply: 'Thanks.', cites: [] }),
    ]
    const issue = { number: 50, title: 'Typo zebra', body: 'Quokka.', state: 'open' as const, labels: [] }
    const result = await runTriage({ snapshot: tinySnapshot({ labels: [] }), issue, model: new ScriptedModelClient(script), clock: fakeClock() })
    if (!result.ok) throw new Error(result.error.message)
    expect(result.note.labels).toEqual([])
    expect(renderMarkdown(result.note)).toContain('**Labels:** none')
  })

  it('skips the duplicate step when no earlier issue shares a term', async () => {
    const fin = (step: 'classify' | 'investigate' | 'draft', result: unknown): ScriptEntry => ({ step, reply: JSON.stringify({ action: 'final', result }) })
    const short = { id: 'F1', text: 'The readme title is tiny.', evidence: [{ kind: 'file', path: 'README.md', startLine: 1, endLine: 1, quote: '# tiny' }] }
    const script: ScriptEntry[] = [
      fin('classify', { kind: 'docs', component: 'readme', summary: 's', searchTerms: ['readme'] }),
      // Rejected (quote too short), sent back once, still rejected: the run goes on with no verified finding.
      fin('investigate', { findings: [short] }),
      fin('investigate', { findings: [short] }),
      fin('draft', { labels: ['bug'], reply: 'Thanks.', cites: [] }),
    ]
    const issue = { number: 50, title: 'Typo zebra', body: 'Quokka.', state: 'open' as const, labels: [] }
    const result = await runTriage({ snapshot: tinySnapshot(), issue, model: new ScriptedModelClient(script), clock: fakeClock() })
    expect(result.trace.events.find((e) => e.type === 'step.skip')).toMatchObject({ step: 'duplicates' })
    if (!result.ok) throw new Error(result.error.message)
    expect(result.note.findings).toEqual([])
    expect(result.note.rejected.map((r) => r.reasons[0])).toEqual(['quote "# tiny" is too short; quote at least 8 characters'])
  })
})
