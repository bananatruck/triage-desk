// Clocks for the landing page's walkthrough. The walkthrough runs the real pipeline on the scripted sample;
// these clocks only decide how fast its waits (the scripted rate limit and the rate gate) pass on screen.
// Trace times stay in the run's own seconds, so the trace reads the same as in the app.

import { runTriage, type RunResult } from '../core/pipeline.ts'
import { CancelledError, ScriptedModelClient, type Clock } from '../core/model.ts'
import type { TraceEvent } from '../core/trace.ts'
import { SAMPLE_ISSUES, SAMPLE_SNAPSHOT, SCRIPTS } from '../samples/index.ts'

/** The sample issue the walkthrough plays: the run where the checker rejects the invented MAX_DELAY claim. */
export const WALKTHROUGH_ISSUE = 41
/** The same pacing the app uses for scripted runs. */
export const WALKTHROUGH_RPM = 60

/** A clock whose waits pass at once; the run's times still add up as if they had been waited. */
export class InstantClock implements Clock {
  private t = 0
  now(): number {
    return this.t
  }
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new CancelledError())
    this.t += Math.max(0, ms)
    return Promise.resolve()
  }
}

/**
 * Run time that passes `speed` times faster than real time and stops while paused. Waits poll it, so pausing
 * holds every wait of the run where it is, and resuming continues it.
 */
export class PlaybackClock implements Clock {
  private virtual = 0
  private last: number
  private paused = false

  private readonly speed: number
  private readonly realNow: () => number
  private readonly pollMs: number

  constructor(speed: number, realNow: () => number = () => performance.now(), pollMs = 50) {
    if (!(speed > 0)) throw new Error('speed must be positive')
    this.speed = speed
    this.realNow = realNow
    this.pollMs = pollMs
    this.last = realNow()
  }

  private advance(): void {
    const r = this.realNow()
    if (!this.paused) this.virtual += (r - this.last) * this.speed
    this.last = r
  }

  /** Whole milliseconds, as Date.now gives in the app, so waits in the trace read as whole numbers. */
  now(): number {
    this.advance()
    return Math.round(this.virtual)
  }

  get isPaused(): boolean {
    return this.paused
  }

  setPaused(paused: boolean): void {
    this.advance()
    this.paused = paused
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    const until = this.now() + Math.max(0, ms)
    return new Promise((resolve, reject) => {
      const poll = (): void => {
        if (signal?.aborted) return reject(new CancelledError())
        if (this.now() >= until) return resolve()
        setTimeout(poll, this.pollMs)
      }
      poll()
    })
  }
}

/** Runs the scripted sample of issue 41 through the real pipeline with the given clock. */
export function runSample(clock: Clock, onEvent?: (e: TraceEvent) => void, signal?: AbortSignal): Promise<RunResult> {
  const issue = SAMPLE_ISSUES.find((i) => i.number === WALKTHROUGH_ISSUE)
  const script = SCRIPTS[WALKTHROUGH_ISSUE]
  if (!issue || !script) throw new Error(`the sample issue #${WALKTHROUGH_ISSUE} or its script is missing`)
  return runTriage({
    snapshot: SAMPLE_SNAPSHOT,
    issue,
    model: new ScriptedModelClient(script),
    clock,
    ratePerMinute: WALKTHROUGH_RPM,
    ...(signal ? { signal } : {}),
    ...(onEvent ? { onEvent } : {}),
  })
}
