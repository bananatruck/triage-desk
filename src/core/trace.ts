import type { Claim, StepName } from './types.ts'

export type TraceEventBody =
  | { type: 'run.start'; mode: 'live' | 'scripted'; label: string; issue: number; snapshot: string; synthetic: boolean }
  | { type: 'step.start'; step: StepName; detail?: string }
  | { type: 'step.skip'; step: StepName; reason: string }
  | { type: 'rate.wait'; step: StepName; waitMs: number }
  | { type: 'model.request'; step: StepName; call: number; messages: number; chars: number }
  | { type: 'model.reply'; step: StepName; call: number; text: string; usage?: { inputTokens: number; outputTokens: number } }
  | { type: 'model.retry'; step: StepName; attempt: number; error: string; waitMs: number; reason: 'retry-after' | 'backoff' }
  | { type: 'reply.rejected'; step: StepName; errors: string[]; retriesLeft: number }
  | { type: 'tool.call'; step: StepName; tool: string; args: unknown }
  | { type: 'tool.result'; step: StepName; tool: string; ok: boolean; summary: string; text: string }
  | { type: 'check'; step: StepName; claim: Claim; ok: boolean; reasons: string[] }
  | { type: 'check.reply'; step: StepName; ok: boolean; reasons: string[] }
  | { type: 'feedback'; step: StepName; message: string }
  | { type: 'step.end'; step: StepName; output: unknown }
  | {
      type: 'run.end'
      ok: boolean
      error?: { name: string; message: string; step?: StepName }
      modelCalls: number
      /** Summed from the endpoint's usage reports; absent when it sent none (scripted runs never do). */
      tokens?: { input: number; output: number }
    }

export type TraceEvent = TraceEventBody & { seq: number; t: number }

export interface Trace {
  version: 1
  events: TraceEvent[]
}

/** Append-only event log. Times are milliseconds since the run started, from the injected clock. */
export class Recorder {
  readonly events: TraceEvent[] = []
  private readonly start: number

  private readonly now: () => number
  private readonly listener: ((e: TraceEvent) => void) | undefined

  constructor(now: () => number, listener?: (e: TraceEvent) => void) {
    this.now = now
    this.listener = listener
    this.start = now()
  }

  emit(body: TraceEventBody): TraceEvent {
    const event = { ...body, seq: this.events.length + 1, t: Math.max(0, this.now() - this.start) } as TraceEvent
    this.events.push(event)
    this.listener?.(event)
    return event
  }

  toJSON(): Trace {
    return { version: 1, events: this.events }
  }
}

/** One line per event, for the CLI and for the trace list in the web app. */
export function describe(e: TraceEvent): string {
  switch (e.type) {
    case 'run.start':
      return `run started: issue #${e.issue} on ${e.snapshot}${e.synthetic ? ' (synthetic)' : ''}, ${e.mode === 'scripted' ? 'SCRIPTED replies' : 'live model'}: ${e.label}`
    case 'step.start':
      return `${e.step}: started${e.detail ? ` (${e.detail})` : ''}`
    case 'step.skip':
      return `${e.step}: skipped, ${e.reason}`
    case 'rate.wait':
      return `${e.step}: rate gate held the request ${e.waitMs} ms`
    case 'model.request':
      return `${e.step}: model call ${e.call} (${e.messages} messages, ${e.chars} characters)`
    case 'model.reply':
      return `${e.step}: reply to call ${e.call} (${e.text.length} characters${e.usage ? `, ${e.usage.inputTokens} + ${e.usage.outputTokens} tokens` : ''})`
    case 'model.retry':
      return `${e.step}: ${e.error}; attempt ${e.attempt} failed, waiting ${e.waitMs} ms (${e.reason === 'retry-after' ? 'Retry-After header' : 'backoff'})`
    case 'reply.rejected':
      return `${e.step}: reply rejected (${e.errors.length} ${e.errors.length === 1 ? 'error' : 'errors'}), ${e.retriesLeft} ${e.retriesLeft === 1 ? 'retry' : 'retries'} left`
    case 'tool.call':
      return `${e.step}: tool ${e.tool} ${JSON.stringify(e.args)}`
    case 'tool.result':
      return `${e.step}: ${e.tool} -> ${e.summary}`
    case 'check':
      return `${e.step}: claim ${e.claim.id} ${e.ok ? 'VERIFIED' : `REJECTED: ${e.reasons.join('; ')}`}`
    case 'check.reply':
      return `${e.step}: reply ${e.ok ? 'passes the checks' : `fails: ${e.reasons.join('; ')}`}`
    case 'feedback':
      return `${e.step}: checker findings sent back to the model`
    case 'step.end':
      return `${e.step}: done`
    case 'run.end':
      return e.ok ? `run finished: ${e.modelCalls} model calls${e.tokens ? `, ${e.tokens.input} input and ${e.tokens.output} output tokens` : ''}` : `run FAILED${e.error?.step ? ` in ${e.error.step}` : ''}: ${e.error?.name}: ${e.error?.message}`
  }
}
