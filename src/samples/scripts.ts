// Scripted samples. Every model reply below was written by hand for the synthetic ferryq repository;
// none was produced by a model. The pipeline replays them through the same code a live run uses:
// the tool calls they ask for really run, their claims really go through the checker, and the faults
// marked "fault" are raised through the same error types a live endpoint produces.
// Some replies are wrong on purpose, to show what the pipeline does with them.

import type { ScriptEntry } from '../core/model.ts'
import type { StepName } from '../core/types.ts'

const final = (step: StepName, result: unknown): ScriptEntry => ({ step, reply: JSON.stringify({ action: 'final', result }) })
const tool = (step: StepName, name: string, args: unknown): ScriptEntry => ({ step, reply: JSON.stringify({ action: 'tool', tool: name, args }) })

const file = (path: string, startLine: number, endLine: number, quote: string) => ({ kind: 'file', path, startLine, endLine, quote })
const issue = (number: number, quote: string) => ({ kind: 'issue', number, quote })

// #41: a duplicate of #27. Shows a rate limit waited out, a reply that fails the schema,
// tool calls, and a claim the checker rejects and the model then corrects.
const F1_41 = {
  id: 'F1',
  text: '`schedule` hands `delayMs` to `setTimeout` unchanged; nothing caps it.',
  evidence: [file('src/scheduler.ts', 13, 21, '}, delayMs)')],
}
const F2_41 = {
  id: 'F2',
  text: '`add` sends any positive `delayMs` to the scheduler.',
  evidence: [file('src/queue.ts', 51, 57, 'this.scheduler.schedule(job, opts.delayMs)')],
}
const F4_41 = {
  id: 'F4',
  text: 'The reporter uses `delayMs: 30 * 24 * 60 * 60 * 1000` and says one-hour delays work.',
  evidence: [issue(41, 'Shorter delays like one hour work fine.')],
}

const script41: ScriptEntry[] = [
  { step: 'classify', fault: { status: 429, retryAfterSeconds: 2 } },
  // Wrong on purpose: "defect" is not one of the allowed kinds.
  { step: 'classify', reply: '{"action": "final", "result": {"kind": "defect", "component": "scheduler", "summary": "Long delays fire at once.", "searchTerms": ["delayMs", "setTimeout"]}}' },
  final('classify', {
    kind: 'bug',
    component: 'scheduler',
    summary: 'A job delayed by about 30 days runs at once, while one-hour delays work.',
    searchTerms: ['delayMs', 'setTimeout', 'schedule'],
  }),
  tool('investigate', 'search_code', { query: 'delayMs setTimeout schedule' }),
  tool('investigate', 'read_file', { path: 'src/scheduler.ts', startLine: 13, endLine: 23 }),
  final('investigate', {
    findings: [
      F1_41,
      F2_41,
      // Wrong on purpose: there is no MAX_DELAY in the scheduler.
      {
        id: 'F3',
        text: '`schedule` clamps long delays to `MAX_DELAY`.',
        evidence: [file('src/scheduler.ts', 13, 17, 'if (delayMs > MAX_DELAY)')],
      },
      F4_41,
    ],
  }),
  tool('investigate', 'get_issue', { number: 27 }),
  final('investigate', {
    findings: [
      F1_41,
      F2_41,
      {
        id: 'F3',
        text: 'Issue #27 reports that delays above 2147483647 ms fire at once, with a `TimeoutOverflowWarning` from Node.',
        evidence: [issue(27, 'Any delay above 2147483647 ms (about 24.8 days) seems affected.')],
      },
      F4_41,
    ],
  }),
  final('duplicates', {
    verdicts: [
      {
        number: 27,
        verdict: 'duplicate',
        claim: {
          id: 'D1',
          text: '#27 reports the same symptom: a job with a very long `delayMs` runs straight away.',
          evidence: [issue(27, 'I add a job with `delayMs` of 40 days and it runs straight away.')],
        },
      },
      { number: 38, verdict: 'unrelated' },
      { number: 9, verdict: 'unrelated' },
    ],
  }),
  final('draft', {
    labels: ['bug', 'scheduler', 'duplicate'],
    reply:
      'Thanks for the clear report. This looks like the same problem as #27 [D1]: delays above 2147483647 ms fire at once [F3], because `schedule` passes `delayMs` to `setTimeout` without a cap [F1]. Your delay of 30 days [F4] is above that limit. Closing as a duplicate of #27; please follow that issue for the fix.',
    cites: ['D1', 'F3', 'F1', 'F4'],
  }),
]

// #42: a usage question answered by the docs, related to the closed feature request #19. A clean run.
const script42: ScriptEntry[] = [
  final('classify', {
    kind: 'question',
    component: 'retries',
    summary: 'How to stop retrying one job whose input can never succeed.',
    searchTerms: ['UnrecoverableError', 'maxAttempts', 'retry'],
  }),
  tool('investigate', 'search_code', { query: 'UnrecoverableError maxAttempts' }),
  final('investigate', {
    findings: [
      {
        id: 'F1',
        text: 'The docs say throwing `UnrecoverableError` moves the job to `failed` at once, whatever `maxAttempts` is.',
        evidence: [file('docs/configuration.md', 20, 22, 'The job moves to `failed` at once, whatever `maxAttempts` is.')],
      },
      {
        id: 'F2',
        text: 'The queue fails the job without scheduling a retry when the error is an `UnrecoverableError`.',
        evidence: [file('src/queue.ts', 97, 98, "if (err instanceof UnrecoverableError || job.attempts >= this.maxAttempts) {")],
      },
    ],
  }),
  final('duplicates', {
    verdicts: [
      {
        number: 19,
        verdict: 'related',
        claim: {
          id: 'D1',
          text: '#19 asked for the same thing, and it was added in 0.4.0 as `UnrecoverableError`.',
          evidence: [issue(19, 'Added in 0.4.0: throw `UnrecoverableError` from the processor.')],
        },
      },
      { number: 33, verdict: 'unrelated' },
      { number: 22, verdict: 'unrelated' },
    ],
  }),
  final('draft', {
    labels: ['question', 'retries'],
    reply:
      'Yes: throw `UnrecoverableError` from your processor for that job. It moves to `failed` at once, whatever `maxAttempts` is [F1][F2]. This was added for the same need in #19 [D1].',
    cites: ['F1', 'F2', 'D1'],
  }),
]

// #43: a real bug with no duplicate. Shows the draft rejected twice: once by the schema (a label the
// repository does not have) and once by the reply checker (a file path no cited claim rests on).
const claims43 = [
  {
    id: 'F1',
    text: 'With `jitter` on, `computeDelay` returns `Math.random() * exponential` and never applies `maxDelay`.',
    evidence: [file('src/backoff.ts', 20, 26, 'return Math.round(Math.random() * exponential)')],
  },
  {
    id: 'F2',
    text: 'With `jitter` off, the delay is `Math.min(exponential, opts.maxDelay)`.',
    evidence: [file('src/backoff.ts', 22, 25, 'return Math.min(exponential, opts.maxDelay)')],
  },
  {
    id: 'F3',
    text: 'The docs describe `backoff.maxDelay` as the upper bound for any single retry delay.',
    evidence: [file('docs/configuration.md', 10, 10, 'Upper bound for any single retry delay, in milliseconds.')],
  },
]
const script43: ScriptEntry[] = [
  final('classify', {
    kind: 'bug',
    component: 'retries',
    summary: 'With jitter on, retry delays exceed maxDelay.',
    searchTerms: ['computeDelay', 'jitter', 'maxDelay'],
  }),
  tool('investigate', 'search_code', { query: 'computeDelay jitter maxDelay' }),
  final('investigate', { findings: claims43 }),
  final('duplicates', {
    verdicts: [
      {
        number: 12,
        verdict: 'related',
        claim: {
          id: 'D1',
          text: '#12 added the jitter option in 0.5.0 as `backoff.jitter`.',
          evidence: [issue(12, 'Added in 0.5.0 as `backoff.jitter`.')],
        },
      },
      { number: 19, verdict: 'unrelated' },
      { number: 27, verdict: 'unrelated' },
    ],
  }),
  // Wrong on purpose: "backoff" is not one of the repository's labels.
  final('draft', {
    labels: ['bug', 'backoff'],
    reply: 'Confirmed [F1].',
    cites: ['F1'],
  }),
  // Wrong on purpose: names src/queue.ts, which no cited claim rests on.
  final('draft', {
    labels: ['bug', 'retries'],
    reply:
      'Thanks, confirmed. With `jitter` on, `computeDelay` never applies `maxDelay` [F1], unlike the path without jitter [F2], although the docs promise an upper bound [F3]. The fix belongs in src/queue.ts.',
    cites: ['F1', 'F2', 'F3'],
  }),
  final('draft', {
    labels: ['bug', 'retries'],
    reply:
      'Thanks, confirmed. With `jitter` on, `computeDelay` never applies `maxDelay` [F1], unlike the path without jitter [F2], although the docs promise an upper bound for any single retry delay [F3]. The jitter option came from #12 [D1]. Capping the jittered delay with `maxDelay` should fix it.',
    cites: ['F1', 'F2', 'F3', 'D1'],
  }),
]

export const SCRIPTS: Readonly<Record<number, readonly ScriptEntry[]>> = { 41: script41, 42: script42, 43: script43 }
