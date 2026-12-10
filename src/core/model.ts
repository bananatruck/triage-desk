// The one narrow interface through which the pipeline reaches a language model.
// Everything else in the pipeline is deterministic and does not know which client it has.

import type { StepName } from './types.ts'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ModelRequest {
  step: StepName
  messages: ChatMessage[]
}

export interface ModelReply {
  text: string
  usage?: { inputTokens: number; outputTokens: number }
}

export interface ModelClient {
  /** 'scripted' replies were written by hand; 'live' replies come from a model endpoint. Shown wherever replies are. */
  readonly kind: 'live' | 'scripted'
  readonly label: string
  complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelReply>
}

/** The model endpoint asked us to slow down (HTTP 429). */
export class RateLimitError extends Error {
  override readonly name = 'RateLimitError'
  readonly retryAfterMs: number | undefined
  constructor(retryAfterMs: number | undefined, message = 'rate limited (HTTP 429)') {
    super(message)
    this.retryAfterMs = retryAfterMs
  }
}

/** A failure that may pass if tried again: HTTP 5xx, a network error or a timeout. */
export class TransientError extends Error {
  override readonly name = 'TransientError'
}

/** A failure that will not pass if tried again, such as a bad key (HTTP 401) or a bad request. */
export class FatalModelError extends Error {
  override readonly name = 'FatalModelError'
  readonly status: number | undefined
  constructor(message: string, status?: number) {
    super(message)
    this.status = status
  }
}

export class BudgetExceededError extends Error {
  override readonly name = 'BudgetExceededError'
}

export class CancelledError extends Error {
  override readonly name = 'CancelledError'
  constructor() {
    super('run cancelled')
  }
}

export interface Clock {
  now(): number
  sleep(ms: number, signal?: AbortSignal): Promise<void>
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new CancelledError())
      const t = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = () => {
        clearTimeout(t)
        reject(new CancelledError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    }),
}

export interface RetryPolicy {
  /** Attempts per request, including the first. */
  maxAttempts: number
  baseDelayMs: number
  maxDelayMs: number
  /** A Retry-After longer than this is not waited out; the run fails with the rate-limit error instead. */
  maxRetryAfterMs: number
}

export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 4, baseDelayMs: 1_000, maxDelayMs: 20_000, maxRetryAfterMs: 60_000 }

export type RetryEvent = { attempt: number; error: Error; waitMs: number; reason: 'retry-after' | 'backoff' }

/** Delay before retry number `attempt` (1 for the first retry): exponential with full jitter, capped. */
export function backoffDelay(attempt: number, policy: RetryPolicy, random: () => number): number {
  const exp = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1))
  return Math.round(random() * exp)
}

/**
 * Runs `fn`, retrying rate limits and transient failures. Fatal errors and cancellation are never retried.
 * A rate limit with Retry-After waits exactly that long; without one it backs off like a transient error.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  policy: RetryPolicy,
  clock: Clock,
  opts: { signal?: AbortSignal; random?: () => number; onRetry?: (e: RetryEvent) => void } = {},
): Promise<T> {
  const random = opts.random ?? Math.random
  for (let attempt = 1; ; attempt++) {
    if (opts.signal?.aborted) throw new CancelledError()
    try {
      return await fn()
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      const retryable = error instanceof RateLimitError || error instanceof TransientError
      if (!retryable || attempt >= policy.maxAttempts) throw error
      let waitMs: number
      let reason: RetryEvent['reason']
      if (error instanceof RateLimitError && error.retryAfterMs !== undefined) {
        if (error.retryAfterMs > policy.maxRetryAfterMs) throw error
        waitMs = error.retryAfterMs
        reason = 'retry-after'
      } else {
        waitMs = backoffDelay(attempt, policy, random)
        reason = 'backoff'
      }
      opts.onRetry?.({ attempt, error, waitMs, reason })
      await clock.sleep(waitMs, opts.signal)
    }
  }
}

/**
 * Spaces requests out to at most `perMinute`, one at a time, before the endpoint has to say 429.
 */
export class RateGate {
  private last = -Infinity
  private chain: Promise<void> = Promise.resolve()

  private readonly perMinute: number
  private readonly clock: Clock

  constructor(perMinute: number, clock: Clock) {
    if (!(perMinute > 0)) throw new Error('perMinute must be positive')
    this.perMinute = perMinute
    this.clock = clock
  }

  get intervalMs(): number {
    return 60_000 / this.perMinute
  }

  /** Resolves with the time waited, once the caller may send. */
  acquire(signal?: AbortSignal): Promise<number> {
    const turn = this.chain.then(async () => {
      const wait = Math.max(0, this.last + this.intervalMs - this.clock.now())
      if (wait > 0) await this.clock.sleep(wait, signal)
      this.last = this.clock.now()
      return wait
    })
    this.chain = turn.then(
      () => undefined,
      () => undefined,
    )
    return turn
  }
}

/** Parses Retry-After: either seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null || value.trim() === '') return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const date = Date.parse(value)
  return Number.isNaN(date) ? undefined : Math.max(0, date - now)
}

export interface HttpClientOptions {
  /** e.g. https://api.openai.com/v1 or any endpoint that speaks the same chat completions format. */
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs?: number
  temperature?: number
  /** Ask the endpoint for a JSON object reply (response_format json_object). Not every endpoint supports it. */
  jsonMode?: boolean
  fetch?: typeof fetch
  clock?: Clock
}

/**
 * A client for any OpenAI-compatible chat completions endpoint.
 * The key is sent only as the Authorization header of requests to `baseUrl`.
 */
export class HttpModelClient implements ModelClient {
  readonly kind = 'live'
  readonly label: string
  private readonly fetchFn: typeof fetch
  private readonly clock: Clock

  private readonly opts: HttpClientOptions

  constructor(opts: HttpClientOptions) {
    this.opts = opts
    if (!/^https:\/\//.test(opts.baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(opts.baseUrl)) {
      throw new FatalModelError('the endpoint must use https (or http on localhost)')
    }
    if (opts.apiKey.trim() === '') throw new FatalModelError('an API key is required for a live run')
    if (opts.model.trim() === '') throw new FatalModelError('a model name is required for a live run')
    let host: string
    try {
      host = new URL(opts.baseUrl).host
    } catch {
      throw new FatalModelError(`the endpoint ${JSON.stringify(opts.baseUrl)} is not a valid URL`)
    }
    this.label = `${opts.model} at ${host}`
    this.fetchFn = opts.fetch ?? globalThis.fetch.bind(globalThis)
    this.clock = opts.clock ?? realClock
  }

  async complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelReply> {
    // An abort listener added to a signal that has already fired never runs, so the request (and the key)
    // would go out after Cancel; refuse it here, as the scripted client does.
    if (signal?.aborted) throw new CancelledError()
    const url = `${this.opts.baseUrl.replace(/\/+$/, '')}/chat/completions`
    const timeoutMs = this.opts.timeoutMs ?? 60_000
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), timeoutMs)
    const onAbort = () => timeout.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    /** Why the request was stopped, if it was: the caller cancelled it, or it ran past the timeout. */
    const stopped = (): Error | undefined => {
      if (signal?.aborted) return new CancelledError()
      if (timeout.signal.aborted) return new TransientError(`no reply within ${timeoutMs} ms`)
      return undefined
    }
    // The timeout and the caller's signal stay armed until the body has been read: headers can arrive
    // long before the body does, and a body that stalls must not hang the run.
    try {
      let res: Response
      try {
        res = await this.fetchFn(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.opts.apiKey}` },
          body: JSON.stringify({
            model: this.opts.model,
            messages: req.messages,
            temperature: this.opts.temperature ?? 0,
            ...(this.opts.jsonMode ? { response_format: { type: 'json_object' } } : {}),
          }),
          signal: timeout.signal,
        })
      } catch (err) {
        throw stopped() ?? new TransientError(`network error: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (res.status === 429 || res.status >= 500) {
        // The body is not read; release it so a retry does not leave the connection held. Not awaited:
        // a stream whose cancellation never settles must not hold back the retryable error.
        void res.body?.cancel().catch(() => undefined)
        if (res.status === 429) throw new RateLimitError(parseRetryAfter(res.headers.get('retry-after'), this.clock.now()))
        throw new TransientError(`server error (HTTP ${res.status})`)
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        const halted = stopped()
        if (halted) throw halted
        // Some endpoints echo the key they were sent; it must not reach the error, and through it the trace.
        const detail = text.split(this.opts.apiKey).join('[key removed]').slice(0, 300)
        throw new FatalModelError(`request refused (HTTP ${res.status})${detail ? `: ${detail}` : ''}`, res.status)
      }
      const body: unknown = await res.json().catch(() => undefined)
      const halted = stopped()
      if (halted) throw halted
      const choice = (body as { choices?: { message?: { content?: unknown } }[] } | undefined)?.choices?.[0]
      const text = choice?.message?.content
      if (typeof text !== 'string') throw new TransientError('reply had no message content')
      const usage = (body as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } }).usage
      return typeof usage?.prompt_tokens === 'number' && typeof usage.completion_tokens === 'number'
        ? { text, usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens } }
        : { text }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
}

/** One scripted turn: the reply text for a step, or a fault to raise through the same error types a live endpoint would. */
export type ScriptEntry =
  | { step: StepName; reply: string }
  | { step: StepName; fault: { status: 429; retryAfterSeconds?: number } | { status: 503 } }

export class ScriptMismatchError extends Error {
  override readonly name = 'ScriptMismatchError'
}

/**
 * Replays hand-written replies in order. It refuses a request for a different step than the next entry was
 * written for, and running past the end, so a scripted sample cannot silently drift from the pipeline.
 */
export class ScriptedModelClient implements ModelClient {
  readonly kind = 'scripted'
  private position = 0

  private readonly entries: readonly ScriptEntry[]
  readonly label: string

  constructor(entries: readonly ScriptEntry[], label = 'scripted sample (replies written by hand)') {
    this.entries = entries
    this.label = label
  }

  get remaining(): number {
    return this.entries.length - this.position
  }

  async complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelReply> {
    if (signal?.aborted) throw new CancelledError()
    const entry = this.entries[this.position]
    if (!entry) throw new ScriptMismatchError(`script ended, but step ${req.step} asked for another reply`)
    if (entry.step !== req.step) {
      throw new ScriptMismatchError(`script entry ${this.position + 1} was written for step ${entry.step}, but step ${req.step} asked`)
    }
    this.position++
    if ('fault' in entry) {
      if (entry.fault.status === 429) {
        const after = entry.fault.retryAfterSeconds
        throw new RateLimitError(after === undefined ? undefined : after * 1000, 'rate limited (HTTP 429, scripted fault)')
      }
      throw new TransientError('server error (HTTP 503, scripted fault)')
    }
    return { text: entry.reply }
  }
}
