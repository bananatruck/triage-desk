// The triage pipeline: classify, investigate with tools, find duplicates, draft, with the evidence checker
// between each model step and the next. Only claims that pass the checker reach the note.

import { DEFAULT_LIMITS, ModelCaller, StepFailedError, StepSession, type StepLimits } from './agent.ts'
import { checkClaims, checkReply, type CheckContext } from './checker.ts'
import { DEFAULT_RETRY, RateGate, realClock, type Clock, type ModelClient, type RetryPolicy } from './model.ts'
import { claimFeedback, classifyPrompt, draftPrompt, duplicatesPrompt, investigatePrompt, replyFeedback } from './prompts.ts'
import { buildIndex } from './retrieval.ts'
import { arr, int, obj, oneOf, optional, refine, str, type Infer } from './schema.ts'
import { Recorder, type Trace, type TraceEvent } from './trace.ts'
import { claimSchema, ISSUE_KINDS, type Claim, type Issue, type Snapshot, type StepName } from './types.ts'

export const classificationSchema = obj({
  kind: oneOf(ISSUE_KINDS),
  component: str({ min: 1, max: 60 }),
  summary: str({ min: 1, max: 300 }),
  searchTerms: arr(str({ min: 1, max: 60 }), { min: 1, max: 6 }),
})
export type Classification = Infer<typeof classificationSchema>

function uniqueIds(claims: Claim[], taken: Set<string>): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  for (const c of claims) {
    if (seen.has(c.id) || taken.has(c.id)) errors.push(`claim id ${c.id} is already used; pick another`)
    seen.add(c.id)
  }
  return errors
}

export const DUPLICATE_VERDICTS = ['duplicate', 'related', 'unrelated'] as const
export type DuplicateVerdict = (typeof DUPLICATE_VERDICTS)[number]

export interface DuplicateResult {
  number: number
  title: string
  state: 'open' | 'closed'
  verdict: DuplicateVerdict
  /** The verified claim behind a duplicate or related verdict. */
  claim?: Claim
}

export interface RejectedClaim {
  step: StepName
  claim: Claim
  reasons: string[]
}

export interface TriageNote {
  issue: Issue
  snapshot: { name: string; synthetic: boolean; blobUrl?: string; issuesUrl?: string }
  mode: 'live' | 'scripted'
  modelLabel: string
  classification: Classification
  findings: Claim[]
  duplicates: DuplicateResult[]
  labels: string[]
  reply: string
  /** Empty when the reply passed the reply checker; otherwise why it should not be posted as is. */
  replyProblems: string[]
  /** Claims the checker rejected and sent back to the model during the run (the model then fixed or dropped them). */
  sentBack: RejectedClaim[]
  /** Claims still rejected after the last revision; they are not used anywhere in the note. */
  rejected: RejectedClaim[]
}

export type RunResult =
  | { ok: true; note: TriageNote; trace: Trace }
  | { ok: false; error: { name: string; message: string; step?: StepName; details?: string[] }; trace: Trace }

export interface RunOptions {
  snapshot: Snapshot
  issue: Issue
  model: ModelClient
  clock?: Clock
  retry?: RetryPolicy
  /** Requests per minute the client allows itself. */
  ratePerMinute?: number
  /** Model calls allowed for the whole run. */
  maxModelCalls?: number
  limits?: StepLimits
  /** Checker feedback rounds per step before a still-rejected claim is dropped. */
  maxRevisions?: number
  /** How many earlier issues the duplicate step considers. */
  duplicateCandidates?: number
  signal?: AbortSignal
  random?: () => number
  onEvent?: (e: TraceEvent) => void
}

export const DEFAULTS = { ratePerMinute: 30, maxModelCalls: 30, maxRevisions: 1, duplicateCandidates: 3 }

export async function runTriage(opts: RunOptions): Promise<RunResult> {
  const clock = opts.clock ?? realClock
  const recorder = new Recorder(() => clock.now(), opts.onEvent)
  const { snapshot, issue, model } = opts
  const caller = new ModelCaller(model, new RateGate(opts.ratePerMinute ?? DEFAULTS.ratePerMinute, clock), {
    clock,
    retry: opts.retry ?? DEFAULT_RETRY,
    maxCalls: opts.maxModelCalls ?? DEFAULTS.maxModelCalls,
    recorder,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.random ? { random: opts.random } : {}),
  })
  const limits = opts.limits ?? DEFAULT_LIMITS
  const maxRevisions = opts.maxRevisions ?? DEFAULTS.maxRevisions
  const index = buildIndex(snapshot)
  const checkCtx: CheckContext = { snapshot, issue }
  const rejected: RejectedClaim[] = []
  const sentBack: RejectedClaim[] = []
  const usedIds = new Set<string>()

  recorder.emit({ type: 'run.start', mode: model.kind, label: model.label, issue: issue.number, snapshot: snapshot.name, synthetic: snapshot.synthetic })

  /** Checks claims, sends rejections back to the same conversation up to maxRevisions times, and returns the final answer. */
  async function checked<T>(step: StepName, session: StepSession<T>, claimsOf: (v: T) => Claim[]): Promise<{ value: T; verified: Claim[] }> {
    let value = await session.run()
    for (let round = 0; ; round++) {
      const claims = claimsOf(value)
      const verdicts = checkClaims(claims, checkCtx)
      claims.forEach((claim, i) => recorder.emit({ type: 'check', step, claim, ok: verdicts[i]!.ok, reasons: verdicts[i]!.reasons }))
      const bad = claims.flatMap((claim, i) => (verdicts[i]!.ok ? [] : [{ claim, reasons: verdicts[i]!.reasons }]))
      if (bad.length === 0 || round >= maxRevisions) {
        for (const b of bad) rejected.push({ step, ...b })
        const verified = claims.filter((_, i) => verdicts[i]!.ok)
        for (const c of claims) usedIds.add(c.id)
        return { value, verified }
      }
      for (const b of bad) sentBack.push({ step, ...b })
      value = await session.revise(claimFeedback(bad))
    }
  }

  try {
    // 1. classify
    recorder.emit({ type: 'step.start', step: 'classify' })
    const classifyP = classifyPrompt(snapshot, issue)
    const classification = await new StepSession({ step: 'classify', ...classifyP, schema: classificationSchema, caller, recorder, limits }).run()
    recorder.emit({ type: 'step.end', step: 'classify', output: classification })

    // 2. investigate, with tools
    recorder.emit({ type: 'step.start', step: 'investigate' })
    // An empty list is allowed: the checker's feedback tells the model to drop a claim it cannot fix.
    const findingsSchema = refine(obj({ findings: arr(claimSchema, { max: 6 }) }), (v) => uniqueIds(v.findings, usedIds))
    const investigate = new StepSession({
      step: 'investigate',
      ...investigatePrompt(snapshot, issue, classification),
      schema: findingsSchema,
      caller,
      recorder,
      tools: { snapshot, index, issue },
      limits,
    })
    const { verified: findings } = await checked('investigate', investigate, (v) => v.findings)
    recorder.emit({ type: 'step.end', step: 'investigate', output: { verified: findings.map((c) => c.id) } })

    // 3. duplicates: retrieval picks the candidates, the model judges them
    const query = `${issue.title}\n${issue.body}`
    const candidates = index.issues
      .search(query, (opts.duplicateCandidates ?? DEFAULTS.duplicateCandidates) + 1)
      .map((h) => h.item)
      .filter((c) => c.number !== issue.number)
      .slice(0, opts.duplicateCandidates ?? DEFAULTS.duplicateCandidates)
    let duplicates: DuplicateResult[] = []
    if (candidates.length === 0) {
      recorder.emit({ type: 'step.skip', step: 'duplicates', reason: 'no earlier issue shares any search term' })
    } else {
      recorder.emit({ type: 'step.start', step: 'duplicates', detail: `candidates ${candidates.map((c) => `#${c.number}`).join(', ')}` })
      const numbers = new Set(candidates.map((c) => c.number))
      const verdictsSchema = refine(
        obj({ verdicts: arr(obj({ number: int({ min: 1 }), verdict: oneOf(DUPLICATE_VERDICTS), claim: optional(claimSchema) }), { min: 1, max: 10 }) }),
        (v) => {
          const errors: string[] = []
          const judged = new Set<number>()
          v.verdicts.forEach((d, i) => {
            if (!numbers.has(d.number)) errors.push(`result.verdicts[${i}].number: #${d.number} is not a candidate`)
            if (judged.has(d.number)) errors.push(`result.verdicts[${i}].number: #${d.number} is judged twice`)
            judged.add(d.number)
            if (d.verdict !== 'unrelated' && !d.claim) errors.push(`result.verdicts[${i}].claim: required for a ${d.verdict} verdict`)
            if (d.claim && !d.claim.evidence.some((e) => e.kind === 'issue' && e.number === d.number)) {
              errors.push(`result.verdicts[${i}].claim: must cite issue #${d.number}`)
            }
          })
          for (const n of numbers) if (!judged.has(n)) errors.push(`result.verdicts: candidate #${n} is not judged`)
          return [...errors, ...uniqueIds(v.verdicts.flatMap((d) => (d.claim ? [d.claim] : [])), usedIds)]
        },
      )
      const session = new StepSession({ step: 'duplicates', ...duplicatesPrompt(snapshot, issue, candidates), schema: verdictsSchema, caller, recorder, limits })
      const { value, verified } = await checked('duplicates', session, (v) => v.verdicts.flatMap((d) => (d.claim ? [d.claim] : [])))
      const ok = new Set(verified.map((c) => c.id))
      duplicates = value.verdicts.flatMap((d): DuplicateResult[] => {
        const c = candidates.find((x) => x.number === d.number)!
        const base = { number: d.number, title: c.title, state: c.state }
        if (d.verdict === 'unrelated') return [{ ...base, verdict: d.verdict }]
        // A duplicate or related verdict whose claim failed the checker is not reported.
        return d.claim && ok.has(d.claim.id) ? [{ ...base, verdict: d.verdict, claim: d.claim }] : []
      })
      recorder.emit({ type: 'step.end', step: 'duplicates', output: duplicates.map((d) => ({ number: d.number, verdict: d.verdict })) })
    }

    // 4. draft: labels and a first reply built only from verified claims
    recorder.emit({ type: 'step.start', step: 'draft' })
    const verifiedClaims = new Map<string, Claim>()
    for (const c of findings) verifiedClaims.set(c.id, c)
    for (const d of duplicates) if (d.claim) verifiedClaims.set(d.claim.id, d.claim)
    const labelNames = new Set(snapshot.labels.map((l) => l.name))
    const draftSchema = refine(
      // A repository with no labels gets none; otherwise at least one from its own set.
      obj({ labels: arr(str({ min: 1, max: 60 }), { min: labelNames.size === 0 ? 0 : 1, max: 5 }), reply: str({ min: 1, max: 2_000 }), cites: arr(str({ min: 1, max: 20 }), { max: 12 }) }),
      (v) => [
        ...v.labels.filter((l) => !labelNames.has(l)).map((l) => `result.labels: ${JSON.stringify(l)} is not one of the repository's labels`),
        ...v.labels.filter((l, i) => v.labels.indexOf(l) !== i).map((l) => `result.labels: ${JSON.stringify(l)} is listed twice`),
        ...v.cites.filter((id) => !verifiedClaims.has(id)).map((id) => `result.cites: ${id} is not a verified claim`),
      ],
    )
    const draft = new StepSession({
      step: 'draft',
      ...draftPrompt(snapshot, issue, {
        kind: classification.kind,
        component: classification.component,
        verified: [...verifiedClaims.values()],
        duplicates: duplicates.map((d) => (d.claim ? { number: d.number, verdict: d.verdict, claimId: d.claim.id } : { number: d.number, verdict: d.verdict })),
        labels: snapshot.labels,
      }),
      schema: draftSchema,
      caller,
      recorder,
      limits,
    })
    let drafted = await draft.run()
    let replyProblems = checkReply(drafted.reply, drafted.cites, verifiedClaims, checkCtx)
    recorder.emit({ type: 'check.reply', step: 'draft', ok: replyProblems.length === 0, reasons: replyProblems })
    for (let round = 0; replyProblems.length > 0 && round < maxRevisions; round++) {
      drafted = await draft.revise(replyFeedback(replyProblems))
      replyProblems = checkReply(drafted.reply, drafted.cites, verifiedClaims, checkCtx)
      recorder.emit({ type: 'check.reply', step: 'draft', ok: replyProblems.length === 0, reasons: replyProblems })
    }
    recorder.emit({ type: 'step.end', step: 'draft', output: { labels: drafted.labels, cites: drafted.cites } })

    recorder.emit({ type: 'run.end', ok: true, modelCalls: caller.calls, ...(caller.tokens ? { tokens: caller.tokens } : {}) })
    const snap: TriageNote['snapshot'] = { name: snapshot.name, synthetic: snapshot.synthetic }
    if (snapshot.blobUrl) snap.blobUrl = snapshot.blobUrl
    if (snapshot.issuesUrl) snap.issuesUrl = snapshot.issuesUrl
    return {
      ok: true,
      trace: recorder.toJSON(),
      note: {
        issue,
        snapshot: snap,
        mode: model.kind,
        modelLabel: model.label,
        classification,
        findings,
        duplicates,
        labels: drafted.labels,
        reply: drafted.reply,
        replyProblems,
        sentBack,
        rejected,
      },
    }
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err))
    const error: { name: string; message: string; step?: StepName; details?: string[] } = { name: e.name, message: e.message }
    if (e instanceof StepFailedError) {
      error.step = e.step
      error.details = e.errors
    }
    recorder.emit({
      type: 'run.end',
      ok: false,
      error: error.step ? { name: error.name, message: error.message, step: error.step } : { name: error.name, message: error.message },
      modelCalls: caller.calls,
      ...(caller.tokens ? { tokens: caller.tokens } : {}),
    })
    return { ok: false, error, trace: recorder.toJSON() }
  }
}
