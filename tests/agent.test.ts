import { describe, expect, it } from 'vitest'
import { ModelCaller, StepSession } from '../src/core/agent.ts'
import { DEFAULT_RETRY, RateGate, ScriptedModelClient } from '../src/core/model.ts'
import { buildIndex } from '../src/core/retrieval.ts'
import { obj, str } from '../src/core/schema.ts'
import { Recorder } from '../src/core/trace.ts'
import { fakeClock, NEW_ISSUE, tinySnapshot } from './helpers.ts'

function setup(replies: string[], tools = false) {
  const clock = fakeClock()
  const recorder = new Recorder(clock.now)
  const model = new ScriptedModelClient(replies.map((reply) => ({ step: 'investigate' as const, reply })))
  const caller = new ModelCaller(model, new RateGate(600, clock), { clock, retry: DEFAULT_RETRY, maxCalls: 20, recorder })
  const snapshot = tinySnapshot()
  const session = new StepSession({
    step: 'investigate',
    system: 'sys',
    user: 'user',
    schema: obj({ answer: str({ min: 1 }) }),
    caller,
    recorder,
    ...(tools ? { tools: { snapshot, index: buildIndex(snapshot), issue: NEW_ISSUE } } : {}),
  })
  return { session, recorder }
}

describe('StepSession', () => {
  it('sends schema errors back and accepts the corrected reply', async () => {
    const { session } = setup(['{"action":"final","result":{"answer":""}}', '{"action":"final","result":{"answer":"ok"}}'])
    await expect(session.run()).resolves.toEqual({ answer: 'ok' })
    expect(session.messages[3]!.content).toBe('Your reply was rejected:\n- result.answer: must have at least 1 characters\nReply again with one JSON object only, in the format given.')
  })

  it('runs a tool and gives the result back, including tool errors', async () => {
    const { session, recorder } = setup(
      [
        '{"action":"tool","tool":"read_file","args":{"path":"missing.ts"}}',
        '{"action":"tool","tool":"read_file","args":{"path":"src/a.ts","startLine":1,"endLine":1}}',
        '{"action":"final","result":{"answer":"ok"}}',
      ],
      true,
    )
    await session.run()
    expect(session.messages[3]!.content).toContain('error: no file "missing.ts"')
    expect(session.messages[5]!.content).toContain('1 | export const LIMIT = 30_000')
    expect(recorder.events.filter((e) => e.type === 'tool.result').map((e) => (e.type === 'tool.result' ? e.ok : null))).toEqual([false, true])
  })

  it('refuses tool calls in a step without tools', async () => {
    const { session } = setup(['{"action":"tool","tool":"read_file","args":{}}', '{"action":"final","result":{"answer":"ok"}}'])
    await session.run()
    expect(session.messages[3]!.content).toContain('step investigate cannot call tools')
  })

  it('rejects an unknown action', async () => {
    const { session } = setup(['{"action":"think"}', '{"action":"final","result":{"answer":"ok"}}'])
    await session.run()
    expect(session.messages[3]!.content).toContain('action: expected one of tool, final, got "think"')
  })

  it('continues the same conversation on revise', async () => {
    const { session } = setup(['{"action":"final","result":{"answer":"a"}}', '{"action":"final","result":{"answer":"b"}}'])
    await session.run()
    await expect(session.revise('fix it')).resolves.toEqual({ answer: 'b' })
    expect(session.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user', 'assistant'])
  })
})
