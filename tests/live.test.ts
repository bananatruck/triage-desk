import { describe, expect, it } from 'vitest'
import { HttpModelClient } from '../src/core/model.ts'
import { runTriage } from '../src/core/pipeline.ts'
import { SAMPLE_ISSUES, SAMPLE_SNAPSHOT, SCRIPTS } from '../src/samples/index.ts'
import { fakeClock } from './helpers.ts'

const KEY = 'test-key-that-must-not-leak-0123456789'

/** A fake OpenAI-compatible endpoint that answers with the scripted replies for #42, one 503 first, and usage numbers. */
function endpoint() {
  const replies = SCRIPTS[42]!.flatMap((e) => ('reply' in e ? [e.reply] : []))
  const bodies: Record<string, unknown>[] = []
  let failedOnce = false
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    if (!failedOnce) {
      failedOnce = true
      return new Response('busy', { status: 503 })
    }
    const content = replies.shift()
    return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), { status: 200 })
  }) as typeof fetch
  return { fetchFn, bodies }
}

describe('a live run against a fake endpoint', () => {
  it('retries the 503, sums token usage, asks for JSON mode, and never writes the key into the trace or note', async () => {
    const { fetchFn, bodies } = endpoint()
    const clock = fakeClock()
    const model = new HttpModelClient({ baseUrl: 'https://example.test/v1', apiKey: KEY, model: 'm', fetch: fetchFn, clock, jsonMode: true })
    const result = await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: SAMPLE_ISSUES[1]!, model, clock, random: () => 0 })
    if (!result.ok) throw new Error(result.error.message)
    expect(result.trace.events[0]).toMatchObject({ mode: 'live', label: 'm at example.test' })
    expect(result.trace.events.find((e) => e.type === 'model.retry')).toMatchObject({ error: 'server error (HTTP 503)', reason: 'backoff' })
    expect(result.trace.events.at(-1)).toMatchObject({ type: 'run.end', ok: true, modelCalls: 5, tokens: { input: 500, output: 100 } })
    expect(bodies.every((b) => (b.response_format as { type: string }).type === 'json_object')).toBe(true)
    expect(JSON.stringify(result)).not.toContain(KEY)
    expect(result.note.mode).toBe('live')
  })

  it('sends issue text and tool results fenced as data', async () => {
    const { fetchFn, bodies } = endpoint()
    const clock = fakeClock()
    const model = new HttpModelClient({ baseUrl: 'https://example.test/v1', apiKey: KEY, model: 'm', fetch: fetchFn, clock })
    await runTriage({ snapshot: SAMPLE_SNAPSHOT, issue: SAMPLE_ISSUES[1]!, model, clock, random: () => 0 })
    const messages = bodies.map((b) => b.messages as { role: string; content: string }[])
    expect(messages[0]![1]!.content).toMatch(/^<issue number="42">/)
    const afterTool = messages.find((m) => m.some((x) => x.content.startsWith('<tool-result tool="search_code">')))
    expect(afterTool).toBeDefined()
    expect(bodies[0]).not.toHaveProperty('response_format')
  })
})
