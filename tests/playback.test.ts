import { describe, expect, it } from 'vitest'
import { InstantClock, PlaybackClock, runSample, WALKTHROUGH_ISSUE } from '../src/web/playback.ts'

describe('landing page walkthrough', () => {
  it('plays the real pipeline on sample #41 and ends on the note with the MAX_DELAY claim sent back', async () => {
    const result = await runSample(new InstantClock())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.note.issue.number).toBe(WALKTHROUGH_ISSUE)
    expect(result.note.mode).toBe('scripted')
    expect(result.note.findings.map((f) => f.id)).toEqual(['F1', 'F2', 'F3', 'F4'])
    expect(result.note.sentBack).toHaveLength(1)
    expect(result.note.sentBack[0]!.claim.text).toContain('MAX_DELAY')
    expect(result.note.rejected).toHaveLength(0)
    // The instant clock still adds up the waits, so the trace reads in the run's own seconds: a 2 s Retry-After and the 1 s rate gate of the app's scripted pacing.
    expect(result.trace.events.at(-1)!.t).toBe(10_000)
  })
})

describe('playback clock', () => {
  it('runs time faster by its speed and stops it while paused', () => {
    let real = 0
    const clock = new PlaybackClock(2.5, () => real)
    real = 1000
    expect(clock.now()).toBe(2500)
    clock.setPaused(true)
    real = 5000
    expect(clock.now()).toBe(2500)
    clock.setPaused(false)
    real = 5400
    expect(clock.now()).toBe(3500)
  })

  it('holds a wait while paused and finishes it after resuming', async () => {
    let real = 0
    const clock = new PlaybackClock(1, () => real, 1)
    let done = false
    const wait = clock.sleep(100).then(() => (done = true))
    clock.setPaused(true)
    real = 500
    await new Promise((r) => setTimeout(r, 10))
    expect(done).toBe(false)
    clock.setPaused(false)
    real = 600
    await wait
    expect(done).toBe(true)
  })

  it('rejects a wait when the run is cancelled', async () => {
    const clock = new PlaybackClock(1, () => 0, 1)
    const controller = new AbortController()
    const wait = clock.sleep(1000, controller.signal)
    controller.abort()
    await expect(wait).rejects.toThrow()
  })
})
