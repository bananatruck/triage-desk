// The landing page's hero: the real pipeline running the scripted sample of issue 41 in this page, shown in
// a workbench with a live stage rail and the app's own claim rows. It loops with a docked pause control;
// with reduced motion it is a still of the finished note. It never calls a model.

import type { RunResult, TriageNote } from '../core/pipeline.ts'
import { describe, type TraceEvent } from '../core/trace.ts'
import { claimView } from './claim.ts'
import { append, clear, h, inlineCode } from './dom.ts'
import { InstantClock, PlaybackClock, runSample, WALKTHROUGH_ISSUE } from './playback.ts'

/** How long the finished note stays on screen before the walkthrough starts again, in run time. */
const HOLD_MS = 9000

export const SAMPLE_DISCLOSURE =
  'Scripted sample: the model replies are written by hand and replayed through the real pipeline, running in this page. No model is called. The repository ferryq and its issues are synthetic.'

type StageKey = 'classify' | 'investigate' | 'checker' | 'duplicates' | 'draft'
type StageStatus = 'idle' | 'active' | 'passed' | 'caught'

const STAGES: { key: StageKey; label: string }[] = [
  { key: 'classify', label: '1 Classify' },
  { key: 'investigate', label: '2 Investigate' },
  { key: 'checker', label: 'Checker gate' },
  { key: 'duplicates', label: '3 Duplicates' },
  { key: 'draft', label: '4 Draft' },
]

function tone(e: TraceEvent): string {
  if (e.type === 'check' || e.type === 'check.reply') return e.ok ? 'good' : 'bad'
  if (e.type === 'reply.rejected' || (e.type === 'run.end' && !e.ok)) return 'bad'
  return 'plain'
}

/** The finished note in the window: what the checker caught first, then the findings that passed. */
export function finalNote(note: TriageNote): HTMLElement[] {
  const caught = [...note.sentBack, ...note.rejected]
  const parts: (HTMLElement | null)[] = [
    h('h3', { class: 'wt-heading' }, `Triage note for #${note.issue.number}`),
    h('p', { class: 'wt-summary' }, note.classification.summary),
    h(
      'p',
      { class: 'wt-tally' },
      `${note.findings.length} findings passed the checker. ${note.sentBack.length} ${note.sentBack.length === 1 ? 'claim was' : 'claims were'} rejected and sent back to the model; ${note.rejected.length} dropped.`,
    ),
    caught.length > 0 ? h('h4', {}, 'What the checker caught') : null,
    ...caught.map((r) => h('div', { class: 'caught wt-caught' }, claimView(r.claim, 'rejected'), h('ul', { class: 'reasons' }, r.reasons.map((x) => h('li', {}, ...inlineCode(x)))))),
    h('h4', {}, 'Findings'),
    h('div', { class: 'claims' }, note.findings.map((f) => claimView(f, 'verified'))),
  ]
  return parts.filter((x): x is HTMLElement => x !== null)
}

export function mountWalkthrough(root: HTMLElement, reducedMotion: boolean): { done: Promise<RunResult> } {
  const events = h('ol', { class: 'wt-events', 'aria-label': 'Run trace events' })
  const note = h('div', { class: 'wt-note-body' })
  const pause = h('button', { type: 'button', class: 'wt-pause', 'aria-pressed': 'false', 'data-cursor': 'self' }, 'Pause the walkthrough')

  const stageEls = new Map<StageKey, HTMLElement>()
  const stageList = h(
    'ol',
    { class: 'wt-stages', 'aria-label': 'Pipeline stages' },
    STAGES.map((s) => {
      const item = h('li', { class: 'wt-stage', 'data-stage': s.key, 'data-status': 'idle' }, s.label)
      stageEls.set(s.key, item)
      return item
    }),
  )

  const setStage = (key: StageKey, status: StageStatus): void => {
    const el = stageEls.get(key)
    if (el) el.dataset.status = status
  }

  const resetStages = (): void => {
    for (const s of STAGES) setStage(s.key, 'idle')
  }

  let checkerCaught = false

  const updateStages = (e: TraceEvent): void => {
    if (e.type === 'step.start') {
      if (e.step === 'classify') setStage('classify', 'active')
      else if (e.step === 'investigate') setStage('investigate', 'active')
      else if (e.step === 'duplicates') setStage('duplicates', 'active')
      else if (e.step === 'draft') setStage('draft', 'active')
    } else if (e.type === 'step.end') {
      if (e.step === 'classify') setStage('classify', 'passed')
      else if (e.step === 'investigate') setStage('investigate', 'passed')
      else if (e.step === 'duplicates') setStage('duplicates', 'passed')
      else if (e.step === 'draft') setStage('draft', 'passed')
    } else if (e.type === 'check' || e.type === 'check.reply') {
      if (!e.ok) {
        checkerCaught = true
        setStage('checker', 'caught')
      } else if (!checkerCaught) {
        setStage('checker', 'passed')
      }
    }
  }

  const frame = h(
    'div',
    { class: 'window' },
    h(
      'div',
      { class: 'window-bar' },
      h('span', { class: 'window-title' }, 'Triage Desk'),
      h('span', { class: 'window-issue' }, `ferryq #${WALKTHROUGH_ISSUE}`),
      h('span', { class: 'sample-pill' }, 'Scripted sample'),
      reducedMotion ? null : pause,
    ),
    stageList,
    h(
      'div',
      { class: 'window-body' },
      h('section', { class: 'wt-trace', 'aria-label': 'Run trace' }, h('h3', { class: 'wt-label' }, 'Run trace'), events),
      h('section', { class: 'wt-note', 'aria-label': 'Triage note' }, note),
    ),
    h('p', { class: 'window-foot sample-disclosure' }, SAMPLE_DISCLOSURE, reducedMotion ? ' Shown as a still because your system asks for reduced motion.' : null),
  )
  clear(root)
  append(root, [frame])

  const addEvent = (e: TraceEvent): void => {
    updateStages(e)
    events.append(
      h('li', { class: `wt-event ${tone(e)}` }, h('span', { class: 'time' }, `${(e.t / 1000).toFixed(1)}s`), h('span', { class: 'text' }, ...inlineCode(describe(e)))),
    )
    // Scroll only the list, never the page.
    events.scrollTop = events.scrollHeight
    if (e.type === 'check') {
      if (note.querySelector('.wt-checking') === null) append(note, [h('h3', { class: 'wt-heading wt-checking' }, 'Checking claims as they arrive')])
      note.append(claimView(e.claim, e.ok ? 'verified' : 'rejected'))
      if (!e.ok) note.append(h('ul', { class: 'reasons' }, e.reasons.map((x) => h('li', {}, ...inlineCode(x)))))
      note.scrollTop = note.scrollHeight
    }
  }

  const reset = (): void => {
    checkerCaught = false
    resetStages()
    clear(events)
    clear(note)
    append(note, [h('h3', { class: 'wt-heading' }, `Triage note for #${WALKTHROUGH_ISSUE}`), h('p', { class: 'wt-empty' }, 'Running the pipeline...')])
  }

  const finish = (result: RunResult): void => {
    clear(note)
    note.scrollTop = 0
    if (result.ok) {
      setStage('classify', 'passed')
      setStage('investigate', 'passed')
      setStage('checker', result.note.sentBack.length > 0 || result.note.rejected.length > 0 ? 'caught' : 'passed')
      setStage('duplicates', 'passed')
      setStage('draft', 'passed')
      append(note, finalNote(result.note))
    } else {
      append(note, [h('p', { class: 'warning' }, `The sample run failed: ${result.error.message}`)])
    }
    root.dataset.state = 'done'
  }

  if (reducedMotion) {
    root.dataset.mode = 'still'
    const done = runSample(new InstantClock(), (e) => addEvent(e)).then((result) => {
      finish(result)
      return result
    })
    return { done }
  }

  root.dataset.mode = 'loop'
  const clock = new PlaybackClock(1)
  let userPaused = false
  let offscreen = false
  const applyPause = (): void => {
    const paused = userPaused || offscreen || document.hidden
    clock.setPaused(paused)
    root.dataset.paused = String(userPaused)
  }
  pause.addEventListener('click', () => {
    userPaused = !userPaused
    pause.textContent = userPaused ? 'Play the walkthrough' : 'Pause the walkthrough'
    pause.setAttribute('aria-pressed', String(userPaused))
    applyPause()
  })
  document.addEventListener('visibilitychange', applyPause)
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      offscreen = !entries.some((e) => e.isIntersecting)
      applyPause()
    }).observe(frame)
  }

  let resolveFirst: (r: RunResult) => void = () => undefined
  const done = new Promise<RunResult>((r) => (resolveFirst = r))
  void (async () => {
    for (;;) {
      root.dataset.state = 'running'
      reset()
      const result = await runSample(clock, (e) => addEvent(e))
      finish(result)
      resolveFirst(result)
      await clock.sleep(HOLD_MS)
    }
  })()
  return { done }
}
