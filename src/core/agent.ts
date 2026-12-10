// Runs one model-driven step: a conversation that ends in a final answer validated against the step's schema.
// Tool calls are validated and executed in between; invalid replies are sent back with the exact errors.

import { extractJson } from './json.ts'
import { BudgetExceededError, RateGate, withRetry, type ChatMessage, type Clock, type ModelClient, type RetryPolicy } from './model.ts'
import { fence } from './prompts.ts'
import { literal, obj, str, tagged, type Schema } from './schema.ts'
import { runTool, type ToolContext } from './tools.ts'
import type { Recorder } from './trace.ts'
import type { StepName } from './types.ts'

export class StepFailedError extends Error {
  override readonly name = 'StepFailedError'
  readonly step: StepName
  readonly errors: string[]
  constructor(step: StepName, message: string, errors: string[]) {
    super(message)
    this.step = step
    this.errors = errors
  }
}

/** Shared by every step of one run: one model, one budget, one rate gate, one trace. */
export class ModelCaller {
  calls = 0
  tokens: { input: number; output: number } | undefined
  private readonly model: ModelClient
  private readonly gate: RateGate
  private readonly opts: { clock: Clock; retry: RetryPolicy; maxCalls: number; recorder: Recorder; signal?: AbortSignal; random?: () => number }

  constructor(
    model: ModelClient,
    gate: RateGate,
    opts: { clock: Clock; retry: RetryPolicy; maxCalls: number; recorder: Recorder; signal?: AbortSignal; random?: () => number },
  ) {
    this.model = model
    this.gate = gate
    this.opts = opts
  }

  async call(step: StepName, messages: ChatMessage[]): Promise<string> {
    const { recorder, signal } = this.opts
    if (this.calls >= this.opts.maxCalls) {
      throw new BudgetExceededError(`the run used its budget of ${this.opts.maxCalls} model calls`)
    }
    const call = ++this.calls
    recorder.emit({ type: 'model.request', step, call, messages: messages.length, chars: messages.reduce((n, m) => n + m.content.length, 0) })
    const reply = await withRetry(
      async () => {
        const waitMs = await this.gate.acquire(signal)
        if (waitMs > 0) recorder.emit({ type: 'rate.wait', step, waitMs })
        return this.model.complete({ step, messages }, signal)
      },
      this.opts.retry,
      this.opts.clock,
      {
        ...(signal ? { signal } : {}),
        ...(this.opts.random ? { random: this.opts.random } : {}),
        onRetry: (e) => recorder.emit({ type: 'model.retry', step, attempt: e.attempt, error: e.error.message, waitMs: e.waitMs, reason: e.reason }),
      },
    )
    if (reply.usage) {
      this.tokens = { input: (this.tokens?.input ?? 0) + reply.usage.inputTokens, output: (this.tokens?.output ?? 0) + reply.usage.outputTokens }
      recorder.emit({ type: 'model.reply', step, call, text: reply.text, usage: reply.usage })
    } else recorder.emit({ type: 'model.reply', step, call, text: reply.text })
    return reply.text
  }
}

const envelope = tagged('action', {
  tool: obj({ action: literal('tool'), tool: str({ min: 1, max: 40 }), args: { description: 'object', parse: (v) => ({ ok: true, value: v }) } as Schema<unknown> }),
  final: obj({ action: literal('final'), result: { description: 'object', parse: (v) => ({ ok: true, value: v }) } as Schema<unknown> }),
})

export interface StepLimits {
  maxToolCalls: number
  maxInvalidReplies: number
}

export const DEFAULT_LIMITS: StepLimits = { maxToolCalls: 6, maxInvalidReplies: 2 }

/**
 * A step's conversation. `run` drives it to a valid final answer; `revise` adds checker feedback to the same
 * conversation and drives it again, so the model sees its own earlier answer and what was wrong with it.
 */
export class StepSession<T> {
  readonly messages: ChatMessage[]
  private toolCalls = 0
  private readonly step: StepName
  private readonly caller: ModelCaller
  private readonly recorder: Recorder
  private readonly schema: Schema<T>
  private readonly tools: ToolContext | undefined
  private readonly limits: StepLimits

  constructor(opts: {
    step: StepName
    system: string
    user: string
    schema: Schema<T>
    caller: ModelCaller
    recorder: Recorder
    /** Present when the step may call tools. */
    tools?: ToolContext
    limits?: StepLimits
  }) {
    this.step = opts.step
    this.caller = opts.caller
    this.recorder = opts.recorder
    this.schema = opts.schema
    this.tools = opts.tools
    this.limits = opts.limits ?? DEFAULT_LIMITS
    this.messages = [
      { role: 'system', content: opts.system },
      { role: 'user', content: opts.user },
    ]
  }

  revise(feedback: string): Promise<T> {
    this.recorder.emit({ type: 'feedback', step: this.step, message: feedback })
    this.messages.push({ role: 'user', content: feedback })
    return this.run()
  }

  async run(): Promise<T> {
    let invalid = 0
    // Every turn either ends the step, spends a tool call or spends an invalid reply, so this always ends.
    for (;;) {
      const text = await this.caller.call(this.step, this.messages)
      this.messages.push({ role: 'assistant', content: text })
      const errors = this.handle(text)
      if (errors === 'continue') continue
      if (errors.ok) return errors.value
      invalid++
      // maxInvalidReplies corrective attempts follow the first answer, so after `invalid` rejections this many remain.
      const left = this.limits.maxInvalidReplies + 1 - invalid
      this.recorder.emit({ type: 'reply.rejected', step: this.step, errors: errors.errors, retriesLeft: Math.max(0, left) })
      if (left <= 0) {
        throw new StepFailedError(this.step, `${this.step}: no valid reply after ${invalid} attempts`, errors.errors)
      }
      this.messages.push({
        role: 'user',
        content: `Your reply was rejected:\n${errors.errors.map((e) => `- ${e}`).join('\n')}\nReply again with one JSON object only, in the format given.`,
      })
    }
  }

  private handle(text: string): 'continue' | { ok: true; value: T } | { ok: false; errors: string[] } {
    const json = extractJson(text, (v) => typeof v === 'object' && v !== null && 'action' in v)
    if (!json.ok) return json
    const env = envelope.parse(json.value)
    if (!env.ok) return env
    if (env.value.action === 'final') {
      const result = this.schema.parse(env.value.result, 'result')
      return result
    }
    const { tool, args } = env.value as { tool: string; args: unknown }
    if (!this.tools) return { ok: false, errors: [`step ${this.step} cannot call tools; reply with {"action": "final", ...}`] }
    if (this.toolCalls >= this.limits.maxToolCalls) {
      return { ok: false, errors: [`tool budget used (${this.limits.maxToolCalls} calls); reply with {"action": "final", ...} now`] }
    }
    this.toolCalls++
    this.recorder.emit({ type: 'tool.call', step: this.step, tool, args })
    const result = runTool(tool, args, this.tools)
    this.recorder.emit({ type: 'tool.result', step: this.step, tool, ok: result.ok, summary: result.summary, text: result.text })
    const left = this.limits.maxToolCalls - this.toolCalls
    this.messages.push({
      role: 'user',
      content: `${fence('tool-result', ` tool="${tool}"`, result.text)}\n\n${left > 0 ? `${left} tool calls left.` : 'No tool calls left; give your final answer now.'}`,
    })
    return 'continue'
  }
}
