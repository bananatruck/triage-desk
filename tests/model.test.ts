import { describe, expect, it } from 'vitest'
import {
  backoffDelay,
  CancelledError,
  DEFAULT_RETRY,
  FatalModelError,
  HttpModelClient,
  parseRetryAfter,
  RateGate,
  RateLimitError,
  ScriptedModelClient,
  ScriptMismatchError,
  TransientError,
  withRetry,
  type RetryEvent,
} from '../src/core/model.ts'
import { fakeClock } from './helpers.ts'

const policy = { maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 5000, maxRetryAfterMs: 30_000 }

function failing(errors: Error[], value = 'done') {
  let calls = 0
  return {
    fn: async () => {
      const e = errors[calls++]
      if (e) throw e
      return value
    },
    calls: () => calls,
  }
}

describe('withRetry', () => {
  it('waits exactly the Retry-After time on a rate limit', async () => {
    const clock = fakeClock()
    const events: RetryEvent[] = []
    const f = failing([new RateLimitError(2500)])
    await expect(withRetry(f.fn, policy, clock, { onRetry: (e) => events.push(e) })).resolves.toBe('done')
    expect(clock.sleeps).toEqual([2500])
    expect(events.map((e) => [e.attempt, e.reason, e.waitMs])).toEqual([[1, 'retry-after', 2500]])
  })

  it('backs off exponentially with full jitter when there is no Retry-After', async () => {
    const clock = fakeClock()
    const f = failing([new RateLimitError(undefined), new TransientError('503'), new TransientError('503')])
    await withRetry(f.fn, policy, clock, { random: () => 1 })
    expect(clock.sleeps).toEqual([1000, 2000, 4000])
    expect(backoffDelay(10, policy, () => 1)).toBe(5000)
    expect(backoffDelay(3, policy, () => 0.5)).toBe(2000)
  })

  it('gives up after maxAttempts and throws the last error', async () => {
    const f = failing([new TransientError('a'), new TransientError('b'), new TransientError('c'), new TransientError('d')])
    await expect(withRetry(f.fn, policy, fakeClock(), { random: () => 0 })).rejects.toThrow('d')
    expect(f.calls()).toBe(4)
  })

  it('never retries a fatal error', async () => {
    const f = failing([new FatalModelError('bad key', 401)])
    await expect(withRetry(f.fn, policy, fakeClock())).rejects.toBeInstanceOf(FatalModelError)
    expect(f.calls()).toBe(1)
  })

  it('does not wait out a Retry-After longer than the policy allows', async () => {
    const clock = fakeClock()
    await expect(withRetry(failing([new RateLimitError(120_000)]).fn, policy, clock)).rejects.toBeInstanceOf(RateLimitError)
    expect(clock.sleeps).toEqual([])
  })

  it('stops when cancelled', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(withRetry(async () => 'x', policy, fakeClock(), { signal: ac.signal })).rejects.toBeInstanceOf(CancelledError)
  })
})

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates', () => {
    expect(parseRetryAfter('3', 0)).toBe(3000)
    expect(parseRetryAfter('0.5', 0)).toBe(500)
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:10 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))).toBe(10_000)
    expect(parseRetryAfter(null, 0)).toBeUndefined()
    expect(parseRetryAfter('soon', 0)).toBeUndefined()
  })
})

describe('RateGate', () => {
  it('spaces requests to the configured rate and lets the first one through', async () => {
    const clock = fakeClock()
    const gate = new RateGate(30, clock)
    expect(await gate.acquire()).toBe(0)
    expect(await gate.acquire()).toBe(2000)
    expect(await gate.acquire()).toBe(2000)
    expect(clock.time()).toBe(4000)
  })

  it('does not wait when requests are already far enough apart', async () => {
    const clock = fakeClock()
    const gate = new RateGate(60, clock)
    await gate.acquire()
    await clock.sleep(5000)
    expect(await gate.acquire()).toBe(0)
  })

  it('serialises concurrent callers', async () => {
    const clock = fakeClock()
    const gate = new RateGate(60, clock)
    const waits = await Promise.all([gate.acquire(), gate.acquire(), gate.acquire()])
    expect(waits).toEqual([0, 1000, 1000])
  })

  it('refuses a non-positive rate', () => {
    expect(() => new RateGate(0, fakeClock())).toThrow('perMinute must be positive')
  })
})

function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = []
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return respond(String(url), init ?? {})
  }) as typeof fetch
  return { fn, calls }
}

const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 3 } }), { status: 200 })

describe('HttpModelClient', () => {
  const base = { baseUrl: 'https://example.test/v1/', apiKey: 'k-123', model: 'some-model' }

  it('posts a chat completions request with the key only in the Authorization header', async () => {
    const f = fakeFetch(() => ok('{"a":1}'))
    const client = new HttpModelClient({ ...base, fetch: f.fn })
    const reply = await client.complete({ step: 'classify', messages: [{ role: 'user', content: 'hi' }] })
    expect(reply).toEqual({ text: '{"a":1}', usage: { inputTokens: 10, outputTokens: 3 } })
    expect(f.calls[0]!.url).toBe('https://example.test/v1/chat/completions')
    const headers = f.calls[0]!.init.headers as Record<string, string>
    expect(headers.authorization).toBe('Bearer k-123')
    const body = JSON.parse(String(f.calls[0]!.init.body)) as Record<string, unknown>
    expect(body).toEqual({ model: 'some-model', messages: [{ role: 'user', content: 'hi' }], temperature: 0 })
    expect(String(f.calls[0]!.init.body)).not.toContain('k-123')
    expect(client.label).toBe('some-model at example.test')
  })

  it('maps 429 with Retry-After, 5xx and 4xx to the right error types', async () => {
    const req = { step: 'classify' as const, messages: [] }
    const c429 = new HttpModelClient({ ...base, fetch: fakeFetch(() => new Response('', { status: 429, headers: { 'retry-after': '7' } })).fn })
    await expect(c429.complete(req)).rejects.toMatchObject({ name: 'RateLimitError', retryAfterMs: 7000 })
    const c503 = new HttpModelClient({ ...base, fetch: fakeFetch(() => new Response('', { status: 503 })).fn })
    await expect(c503.complete(req)).rejects.toBeInstanceOf(TransientError)
    const c401 = new HttpModelClient({ ...base, fetch: fakeFetch(() => new Response('invalid key', { status: 401 })).fn })
    await expect(c401.complete(req)).rejects.toMatchObject({ name: 'FatalModelError', status: 401, message: 'request refused (HTTP 401): invalid key' })
  })

  it('releases the body of a 429 or 5xx reply before retrying, so retries do not leave connections held open', async () => {
    for (const status of [429, 503]) {
      let cancelled = false
      const body = new ReadableStream({ cancel: () => void (cancelled = true) })
      const client = new HttpModelClient({ ...base, fetch: fakeFetch(() => new Response(body, { status })).fn })
      await expect(client.complete({ step: 'classify', messages: [] })).rejects.toThrow()
      expect(cancelled).toBe(true)
    }
  })

  it('does not wait for a body whose cancellation never settles before reporting a 429', async () => {
    const body = new ReadableStream({ cancel: () => new Promise<void>(() => {}) })
    const client = new HttpModelClient({ ...base, fetch: fakeFetch(() => new Response(body, { status: 429 })).fn })
    await expect(client.complete({ step: 'classify', messages: [] })).rejects.toBeInstanceOf(RateLimitError)
  })

  it('removes the key from an error body that echoes it, so it cannot reach the trace, a saved run or the terminal', async () => {
    const echo = new HttpModelClient({ ...base, fetch: fakeFetch(() => new Response('Incorrect API key provided: k-123. Check k-123.', { status: 401 })).fn })
    await expect(echo.complete({ step: 'classify', messages: [] })).rejects.toMatchObject({
      message: 'request refused (HTTP 401): Incorrect API key provided: [key removed]. Check [key removed].',
    })
  })

  it('treats a network failure and a reply without content as transient', async () => {
    const req = { step: 'classify' as const, messages: [] }
    const down = new HttpModelClient({ ...base, fetch: fakeFetch(() => Promise.reject(new TypeError('failed to fetch'))).fn })
    await expect(down.complete(req)).rejects.toThrow('network error: failed to fetch')
    const empty = new HttpModelClient({ ...base, fetch: fakeFetch(() => new Response('{"choices":[]}', { status: 200 })).fn })
    await expect(empty.complete(req)).rejects.toThrow('reply had no message content')
  })

  it('times out a request that never answers', async () => {
    const hang = fakeFetch(
      (_u, init) => new Promise<Response>((_r, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    )
    const client = new HttpModelClient({ ...base, fetch: hang.fn, timeoutMs: 20 })
    await expect(client.complete({ step: 'classify', messages: [] })).rejects.toThrow('no reply within 20 ms')
  })

  it('keeps the timeout and Cancel armed while the body is read, so a body that stalls after the headers cannot hang the run', async () => {
    // Like a real fetch: the headers arrive, then the body stream errors only when the request signal aborts.
    const stalled = () =>
      fakeFetch(
        (_u, init) =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"choices": ['))
                init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
              },
            }),
            { status: 200 },
          ),
      )
    const req = { step: 'classify' as const, messages: [] }
    await expect(new HttpModelClient({ ...base, fetch: stalled().fn, timeoutMs: 20 }).complete(req)).rejects.toThrow('no reply within 20 ms')
    const cancel = new AbortController()
    const pending = new HttpModelClient({ ...base, fetch: stalled().fn, timeoutMs: 60_000 }).complete(req, cancel.signal)
    setTimeout(() => cancel.abort(), 10)
    await expect(pending).rejects.toBeInstanceOf(CancelledError)
  })

  it('sends nothing, and so not the key, when it is asked with a signal that was already cancelled', async () => {
    const f = fakeFetch(() => ok('{"a":1}'))
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(new HttpModelClient({ ...base, fetch: f.fn }).complete({ step: 'classify', messages: [] }, cancelled.signal)).rejects.toBeInstanceOf(CancelledError)
    expect(f.calls).toHaveLength(0)
  })

  it('refuses plain http except on localhost, and a missing key or model', () => {
    expect(() => new HttpModelClient({ ...base, baseUrl: 'http://example.test/v1' })).toThrow('https')
    expect(() => new HttpModelClient({ ...base, baseUrl: 'http://localhost:11434/v1' })).not.toThrow()
    expect(() => new HttpModelClient({ ...base, apiKey: ' ' })).toThrow('API key')
    expect(() => new HttpModelClient({ ...base, model: '' })).toThrow('model name')
    for (const baseUrl of ['https://', 'https://bad host/v1']) {
      expect(() => new HttpModelClient({ ...base, baseUrl })).toThrow(new FatalModelError(`the endpoint ${JSON.stringify(baseUrl)} is not a valid URL`))
    }
  })
})

describe('ScriptedModelClient', () => {
  it('replays in order and raises scripted faults as real error types', async () => {
    const c = new ScriptedModelClient([
      { step: 'classify', fault: { status: 429, retryAfterSeconds: 1 } },
      { step: 'classify', fault: { status: 503 } },
      { step: 'classify', reply: 'x' },
    ])
    const req = { step: 'classify' as const, messages: [] }
    await expect(c.complete(req)).rejects.toMatchObject({ name: 'RateLimitError', retryAfterMs: 1000 })
    await expect(c.complete(req)).rejects.toBeInstanceOf(TransientError)
    await expect(c.complete(req)).resolves.toEqual({ text: 'x' })
    expect(c.kind).toBe('scripted')
  })

  it('refuses a request for another step and running past the end', async () => {
    const c = new ScriptedModelClient([{ step: 'classify', reply: 'x' }])
    await expect(c.complete({ step: 'draft', messages: [] })).rejects.toBeInstanceOf(ScriptMismatchError)
    await c.complete({ step: 'classify', messages: [] })
    await expect(c.complete({ step: 'classify', messages: [] })).rejects.toThrow('script ended')
  })

  it('has a default retry policy that waits out a short rate limit', () => {
    expect(DEFAULT_RETRY.maxAttempts).toBeGreaterThan(1)
    expect(DEFAULT_RETRY.maxRetryAfterMs).toBeGreaterThanOrEqual(2000)
  })
})
