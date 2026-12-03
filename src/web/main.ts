import './style.css'
import { HttpModelClient, ScriptedModelClient, type ModelClient } from '../core/model.ts'
import { runTriage, type RunResult, type TriageNote } from '../core/pipeline.ts'
import { evidenceLabel, renderMarkdown, replyParts } from '../core/render.ts'
import { describe, type TraceEvent } from '../core/trace.ts'
import { snapshotSchema, type Claim, type Evidence, type Issue, type Snapshot } from '../core/types.ts'
import { SAMPLE_ISSUES, SAMPLE_SNAPSHOT, SCRIPTS } from '../samples/index.ts'
import { append, clear, h, inlineCode } from './dom.ts'
import { citedText, evidenceContext, parseSavedRun, type RunContext, type SavedRun } from './saved.ts'

/** The repository being triaged: the bundled synthetic sample, or a snapshot the user loads. */
let snapshot: Snapshot = SAMPLE_SNAPSHOT
const isSample = () => snapshot === SAMPLE_SNAPSHOT
/** How many open issues of a loaded snapshot the picker offers. */
const PICKER_OPEN_ISSUES = 15
const CUSTOM = 'custom'
/** Scripted runs are paced like a modest live endpoint so the trace can be followed as it fills in. */
const SCRIPTED_RPM = 60

interface State {
  issue: number | typeof CUSTOM
  mode: 'scripted' | 'live'
  controller: AbortController | undefined
  events: TraceEvent[]
  selected: number
  follow: boolean
  result: RunResult | undefined
  /** The snapshot and issue of the run made in this tab; undefined for a run opened from a file. */
  run: RunContext | undefined
  replayTimer: number | undefined
}

const state: State = { issue: 41, mode: 'scripted', controller: undefined, events: [], selected: -1, follow: true, result: undefined, run: undefined, replayTimer: undefined }

// ---------- layout ----------

const banner = h('p', { class: 'banner', role: 'note' })
const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' }, 'Ready. Pick an issue and press Run.')

const issueList = h('div', { class: 'issue-list', role: 'radiogroup', 'aria-labelledby': 'issue-legend' })
const issuePreview = h('div', { class: 'issue-preview' })
const customTitle = h('input', { id: 'custom-title', type: 'text', maxlength: 300, autocomplete: 'off' })
const customBody = h('textarea', { id: 'custom-body', rows: 5, maxlength: 20000 })
const customFields = h(
  'div',
  { class: 'custom', hidden: true },
  h('label', { for: 'custom-title' }, 'Title'),
  customTitle,
  h('label', { for: 'custom-body' }, 'Body'),
  customBody,
  h('p', { class: 'hint' }, 'Your own issue needs a live run: scripted replies exist only for the three samples.'),
)

const modeScripted = h('input', { type: 'radio', name: 'mode', id: 'mode-scripted', value: 'scripted', checked: true })
const modeLive = h('input', { type: 'radio', name: 'mode', id: 'mode-live', value: 'live' })
const baseUrl = h('input', { id: 'base-url', type: 'url', value: 'https://api.openai.com/v1', autocomplete: 'off', spellcheck: 'false' })
const modelName = h('input', { id: 'model', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'the model name your endpoint expects' })
const apiKey = h('input', { id: 'api-key', type: 'password', autocomplete: 'off', spellcheck: 'false' })
const jsonMode = h('input', { id: 'json-mode', type: 'checkbox' })
const liveFields = h(
  'div',
  { class: 'live', hidden: true },
  h('label', { for: 'base-url' }, 'Endpoint (OpenAI-compatible chat completions)'),
  baseUrl,
  h('label', { for: 'model' }, 'Model'),
  modelName,
  h('label', { for: 'api-key' }, 'API key'),
  apiKey,
  h('div', { class: 'radio' }, jsonMode, h('label', { for: 'json-mode', class: 'inline' }, 'Ask the endpoint for JSON mode (not every endpoint supports it)')),
  h(
    'p',
    { class: 'hint' },
    'The key stays in this tab\'s memory. It is sent only in the Authorization header of requests to the endpoint above, and is gone when you reload. The endpoint must allow requests from a browser.',
  ),
)

const runButton = h('button', { type: 'button', class: 'primary', id: 'run' }, 'Run triage')
const cancelButton = h('button', { type: 'button', id: 'cancel', disabled: true }, 'Cancel')
const loadInput = h('input', { type: 'file', id: 'load-run', accept: 'application/json,.json', class: 'visually-hidden' })
const snapshotInput = h('input', { type: 'file', id: 'load-snapshot', accept: 'application/json,.json', class: 'visually-hidden' })
const issueLegend = h('legend', { id: 'issue-legend' })

const noteEl = h('section', { id: 'note', class: 'note sheet', 'aria-labelledby': 'note-heading', tabindex: -1 })
const traceList = h('ol', { class: 'trace-list', 'aria-label': 'Trace events' })
// Not a live region: it is redrawn on every event of a run. The status line announces what matters.
const traceDetail = h('div', { class: 'trace-detail' })
const prevButton = h('button', { type: 'button', disabled: true, 'aria-label': 'Previous event' }, 'Previous')
const nextButton = h('button', { type: 'button', disabled: true, 'aria-label': 'Next event' }, 'Next')
const replayButton = h('button', { type: 'button', disabled: true }, 'Replay')
const downloadButton = h('button', { type: 'button', disabled: true }, 'Download run')
const tracePosition = h('span', { class: 'position' })

const dialog = h('dialog', { class: 'evidence', 'aria-labelledby': 'evidence-title' })

const app = document.getElementById('app')!
append(app, [
  h(
    'header',
    { class: 'top' },
    h('h1', {}, 'Triage Desk'),
    h('p', { class: 'tagline' }, 'Issue triage that shows its work. Every claim links to the lines or the issue it rests on, and a checker removes any claim its evidence does not support.'),
    banner,
  ),
  h(
    'main',
    { class: 'grid' },
    h(
      'section',
      { class: 'controls', 'aria-labelledby': 'controls-heading' },
      h('h2', { id: 'controls-heading', class: 'visually-hidden' }, 'Issue and model'),
      h('fieldset', {}, issueLegend, issueList, customFields),
      issuePreview,
      h(
        'fieldset',
        {},
        h('legend', {}, 'Model'),
        h('div', { class: 'radio' }, modeScripted, h('label', { for: 'mode-scripted' }, 'Scripted sample (no key; replies written by hand)')),
        h('div', { class: 'radio' }, modeLive, h('label', { for: 'mode-live' }, 'Live (your own key)')),
        liveFields,
      ),
      h('div', { class: 'actions' }, runButton, cancelButton),
      status,
      h('p', { class: 'hint' }, h('label', { for: 'load-run', class: 'link-like' }, 'Open a saved run'), loadInput),
      h(
        'p',
        { class: 'hint' },
        h('label', { for: 'load-snapshot', class: 'link-like' }, 'Load your own repository snapshot'),
        snapshotInput,
        ' (made with the command line: ',
        h('code', {}, 'triage-desk snapshot'),
        '). It stays in this tab; live mode only.',
      ),
    ),
    h(
      'div',
      { class: 'desk' },
      noteEl,
      h(
        'section',
        { class: 'trace', 'aria-labelledby': 'trace-heading' },
        h('h2', { id: 'trace-heading' }, 'Run trace'),
        h('p', { class: 'hint' }, 'Every model call, tool call, retry and checker verdict of the run. Select an event to see its detail.'),
        h('div', { class: 'trace-controls' }, prevButton, nextButton, replayButton, downloadButton, tracePosition),
        h('div', { class: 'trace-body' }, traceList, traceDetail),
      ),
    ),
  ),
  h(
    'footer',
    {},
    h(
      'p',
      {},
      'The checker verifies that each quote is at the cited place and that the code names and numbers a claim mentions appear in what it cites. It does not prove that a claim\'s reasoning is right. ',
      h('a', { href: 'https://github.com/bananatruck/triage-desk' }, 'Source, tests and limits'),
      '.',
    ),
  ),
  dialog,
])

// ---------- issue picker ----------

function pickable(): Issue[] {
  if (isSample()) return SAMPLE_ISSUES
  return snapshot.issues
    .filter((i) => i.state === 'open')
    .sort((a, b) => b.number - a.number)
    .slice(0, PICKER_OPEN_ISSUES)
}

function selectedIssue(): Issue | undefined {
  if (state.issue !== CUSTOM) return pickable().find((i) => i.number === state.issue)
  const title = customTitle.value.trim()
  if (!title) return undefined
  const number = Math.max(0, ...snapshot.issues.map((i) => i.number), ...(isSample() ? SAMPLE_ISSUES.map((i) => i.number) : [])) + 1
  return { number, title, body: customBody.value, state: 'open', labels: [] }
}

function renderIssuePicker(): void {
  clear(issueList)
  issueLegend.textContent = isSample() ? `New issue for ${snapshot.name}` : `Open issue in ${snapshot.name}`
  const options: { value: number | typeof CUSTOM; label: string }[] = [
    ...pickable().map((i) => ({ value: i.number, label: `#${i.number} ${i.title}` })),
    { value: CUSTOM, label: 'Write your own (live only)' },
  ]
  if (state.issue !== CUSTOM && !options.some((o) => o.value === state.issue)) state.issue = options[0]!.value
  for (const o of options) {
    const id = `issue-${o.value}`
    const input = h('input', { type: 'radio', name: 'issue', id, value: String(o.value), checked: state.issue === o.value })
    input.addEventListener('change', () => {
      state.issue = o.value
      renderIssuePreview()
      updateBanner()
    })
    issueList.append(h('div', { class: 'radio' }, input, h('label', { for: id }, o.label)))
  }
  renderIssuePreview()
}

function renderIssuePreview(): void {
  clear(issuePreview)
  customFields.hidden = state.issue !== CUSTOM
  const issue = state.issue === CUSTOM ? undefined : selectedIssue()
  if (issue) append(issuePreview, [h('h3', {}, `#${issue.number} ${issue.title}`), h('p', {}, ...inlineCode(issue.body.length > 600 ? `${issue.body.slice(0, 600)}...` : issue.body))])
}

function updateMode(): void {
  state.mode = modeLive.checked ? 'live' : 'scripted'
  liveFields.hidden = state.mode !== 'live'
  updateBanner()
}
modeScripted.addEventListener('change', updateMode)
modeLive.addEventListener('change', updateMode)

function updateBanner(): void {
  const synthetic = snapshot.synthetic
    ? `The repository ${snapshot.name} and its issues are synthetic sample data.`
    : `Repository: your snapshot of ${snapshot.name} (${snapshot.files.length} files, ${snapshot.issues.length} issues).`
  banner.className = state.mode === 'scripted' ? 'banner scripted' : 'banner live'
  clear(banner)
  append(
    banner,
    state.mode === 'scripted'
      ? [
          h('strong', {}, 'Scripted sample:'),
          ` the model replies are written by hand and replayed through the real pipeline (retrieval, tools, schema checks, retries and the evidence checker all run for real). No model is called. ${synthetic}`,
        ]
      : [h('strong', {}, 'Live:'), ` replies come from the model you name, using your key. ${synthetic}`],
  )
}

// ---------- running ----------

function makeModel(issue: Issue): ModelClient | string {
  if (state.mode === 'scripted') {
    const script = SCRIPTS[issue.number]
    return script && isSample() && state.issue !== CUSTOM
      ? new ScriptedModelClient(script)
      : 'Scripted replies exist only for the three sample issues of the sample repository. Choose Live to triage anything else.'
  }
  try {
    return new HttpModelClient({ baseUrl: baseUrl.value.trim(), apiKey: apiKey.value, model: modelName.value.trim(), jsonMode: jsonMode.checked })
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

function setRunning(running: boolean): void {
  runButton.disabled = running
  cancelButton.disabled = !running
  for (const el of document.querySelectorAll<HTMLInputElement>('.controls input, .controls textarea')) el.disabled = running
}

async function run(): Promise<void> {
  stopReplay()
  const issue = selectedIssue()
  if (!issue) {
    status.textContent = 'Write a title for your issue first.'
    customTitle.focus()
    return
  }
  const model = makeModel(issue)
  if (typeof model === 'string') {
    status.textContent = model
    return
  }
  state.events = []
  state.selected = -1
  state.follow = true
  state.result = undefined
  state.run = { snapshot, issue }
  clear(traceList)
  clear(traceDetail)
  renderNotePlaceholder('Running...')
  const controller = new AbortController()
  state.controller = controller
  setRunning(true)
  status.textContent = `Running triage of #${issue.number}...`
  const result = await runTriage({
    snapshot,
    issue,
    model,
    signal: controller.signal,
    ...(state.mode === 'scripted' ? { ratePerMinute: SCRIPTED_RPM } : {}),
    onEvent: (e) => addEvent(e),
  })
  state.controller = undefined
  setRunning(false)
  finish({ version: 1, result })
}

function finish(saved: SavedRun): void {
  state.result = saved.result
  downloadButton.disabled = false
  if (saved.result.ok) {
    renderNote(saved.result.note)
    const n = saved.result.note
    status.textContent = `Done: ${n.findings.length} verified findings; ${n.sentBack.length} ${n.sentBack.length === 1 ? 'claim' : 'claims'} sent back by the checker, ${n.rejected.length} dropped; ${saved.result.trace.events.length} trace events.`
  } else {
    renderFailure(saved.result)
    status.textContent = `The run failed: ${saved.result.error.message}`
  }
  updateTraceControls()
}

runButton.addEventListener('click', () => void run())
cancelButton.addEventListener('click', () => state.controller?.abort())

// ---------- trace ----------

const TYPE_LABEL: Record<TraceEvent['type'], string> = {
  'run.start': 'run',
  'run.end': 'run',
  'step.start': 'step',
  'step.skip': 'step',
  'step.end': 'step',
  'rate.wait': 'rate',
  'model.request': 'model',
  'model.reply': 'model',
  'model.retry': 'retry',
  'reply.rejected': 'schema',
  'tool.call': 'tool',
  'tool.result': 'tool',
  check: 'check',
  'check.reply': 'check',
  feedback: 'feedback',
}

function eventTone(e: TraceEvent): string {
  if (e.type === 'check' || e.type === 'check.reply') return e.ok ? 'good' : 'bad'
  if (e.type === 'reply.rejected' || (e.type === 'run.end' && !e.ok)) return 'bad'
  if (e.type === 'model.retry' || e.type === 'rate.wait' || e.type === 'feedback') return 'warn'
  if (e.type === 'tool.result' && !e.ok) return 'warn'
  return 'plain'
}

function addEvent(e: TraceEvent): void {
  state.events.push(e)
  const index = state.events.length - 1
  const button = h(
    'button',
    { type: 'button', class: `event ${eventTone(e)}`, 'data-index': index },
    h('span', { class: 'time' }, `${(e.t / 1000).toFixed(1)}s`),
    h('span', { class: 'tag' }, TYPE_LABEL[e.type]),
    h('span', { class: 'text' }, describe(e)),
  )
  button.addEventListener('click', () => {
    state.follow = false
    select(index)
  })
  traceList.append(h('li', {}, button))
  if (state.follow) select(index)
  if (state.controller && e.type === 'check' && !e.ok) {
    status.textContent = `Running: claim ${e.claim.id} rejected by the checker (${e.reasons[0] ?? 'no reason given'}).`
  }
}

function select(index: number): void {
  if (index < 0 || index >= state.events.length) return
  state.selected = index
  for (const b of traceList.querySelectorAll('button.event')) b.setAttribute('aria-current', String(Number((b as HTMLElement).dataset.index) === index))
  const current = traceList.querySelector<HTMLElement>(`button[data-index="${index}"]`)?.parentElement
  // Scroll only the list, never the page, so a running trace does not move the view.
  if (current) {
    const top = current.offsetTop - traceList.offsetTop
    if (top < traceList.scrollTop) traceList.scrollTop = top
    else if (top + current.offsetHeight > traceList.scrollTop + traceList.clientHeight) traceList.scrollTop = top + current.offsetHeight - traceList.clientHeight
  }
  renderDetail(state.events[index]!)
  updateTraceControls()
}

function renderDetail(e: TraceEvent): void {
  clear(traceDetail)
  traceDetail.append(h('h3', {}, `Event ${e.seq}: ${e.type}`))
  if (e.type === 'model.reply') {
    const first = state.events[0]
    const label = first?.type === 'run.start' && first.mode === 'scripted' ? 'Scripted reply (written by hand, not by a model)' : 'Model reply'
    traceDetail.append(h('p', { class: 'hint' }, label), h('pre', {}, prettyJson(e.text)))
  } else if (e.type === 'tool.result') traceDetail.append(h('pre', {}, e.text))
  else if (e.type === 'reply.rejected') traceDetail.append(h('ul', {}, e.errors.map((x) => h('li', {}, x))))
  else if (e.type === 'check') {
    traceDetail.append(claimView(e.claim, e.ok ? 'verified' : 'rejected', e.ok ? [] : e.reasons))
    if (!e.ok) traceDetail.append(h('ul', { class: 'reasons' }, e.reasons.map((r) => h('li', {}, r))))
  } else if (e.type === 'feedback') traceDetail.append(h('pre', {}, e.message))
  else {
    const { seq, t, type, ...rest } = e

    traceDetail.append(h('pre', {}, JSON.stringify(rest, null, 2)))
  }
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

function updateTraceControls(): void {
  const n = state.events.length
  prevButton.disabled = state.selected <= 0
  nextButton.disabled = state.selected >= n - 1
  replayButton.disabled = n === 0 || state.controller !== undefined
  tracePosition.textContent = n === 0 ? '' : `${state.selected + 1} of ${n}`
}

prevButton.addEventListener('click', () => {
  state.follow = false
  select(state.selected - 1)
})
nextButton.addEventListener('click', () => {
  state.follow = false
  select(state.selected + 1)
})
traceList.addEventListener('keydown', (ev) => {
  if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return
  ev.preventDefault()
  state.follow = false
  select(state.selected + (ev.key === 'ArrowDown' ? 1 : -1))
  traceList.querySelector<HTMLElement>(`button[data-index="${state.selected}"]`)?.focus()
})

function stopReplay(): void {
  if (state.replayTimer !== undefined) window.clearInterval(state.replayTimer)
  state.replayTimer = undefined
  replayButton.textContent = 'Replay'
}

replayButton.addEventListener('click', () => {
  if (state.replayTimer !== undefined) return stopReplay()
  state.follow = false
  select(0)
  replayButton.textContent = 'Stop replay'
  state.replayTimer = window.setInterval(() => {
    if (state.selected >= state.events.length - 1) return stopReplay()
    select(state.selected + 1)
  }, 450)
})

downloadButton.addEventListener('click', () => {
  if (!state.result) return
  const saved: SavedRun = { version: 1, result: state.result }
  const blob = new Blob([JSON.stringify(saved, null, 1)], { type: 'application/json' })
  const a = h('a', { href: URL.createObjectURL(blob), download: `triage-run-${state.events[0]?.type === 'run.start' ? state.events[0].issue : 'x'}.json` })
  a.click()
  URL.revokeObjectURL(a.href)
})

loadInput.addEventListener('change', async () => {
  const file = loadInput.files?.[0]
  if (!file) return
  const parsed = parseSavedRun(await file.text())
  loadInput.value = ''
  if (typeof parsed === 'string') {
    status.textContent = `Could not open that file: ${parsed}`
    return
  }
  stopReplay()
  state.events = []
  state.run = undefined
  state.selected = -1
  state.follow = false
  clear(traceList)
  for (const e of parsed.result.trace.events) addEvent(e)
  select(0)
  finish(parsed)
  status.textContent = `Opened a saved run (${parsed.result.trace.events.length} events). ${status.textContent}`
})

snapshotInput.addEventListener('change', async () => {
  const file = snapshotInput.files?.[0]
  if (!file) return
  snapshotInput.value = ''
  let data: unknown
  try {
    data = JSON.parse(await file.text())
  } catch {
    status.textContent = 'Could not load that snapshot: it is not JSON.'
    return
  }
  const parsed = snapshotSchema.parse(data, 'snapshot')
  if (!parsed.ok) {
    status.textContent = `Could not load that snapshot: ${parsed.errors.slice(0, 3).join('; ')}`
    return
  }
  snapshot = parsed.value
  modeLive.checked = true
  updateMode()
  renderIssuePicker()
  status.textContent = `Loaded ${snapshot.name}: ${snapshot.files.length} files, ${snapshot.issues.length} issues. Enter your endpoint, model and key, then Run.`
})

// ---------- note ----------

function renderNotePlaceholder(text: string): void {
  clear(noteEl)
  append(noteEl, [h('h2', { id: 'note-heading' }, 'Triage note'), h('p', { class: 'empty' }, text)])
}

function evidenceButton(ev: Evidence, claim: Claim): HTMLButtonElement {
  return h('button', { type: 'button', class: 'evidence-link', 'aria-label': `Show evidence ${evidenceLabel(ev)} for claim ${claim.id}` }, evidenceLabel(ev))
}

type Verdict = 'verified' | 'rejected'

/** One claim as a row of the check: the claim, each citation with the quote the checker looked for, and the verdict. */
function claimView(claim: Claim, verdict: Verdict, reasons: string[] = []): HTMLElement {
  const refs = claim.evidence.map((ev) => {
    const b = evidenceButton(ev, claim)
    b.addEventListener('click', () => openEvidence(ev, claim, verdict, reasons))
    return h('li', {}, b, h('q', { class: 'quote' }, ev.quote))
  })
  return h(
    'div',
    { class: `claim ${verdict}`, id: `claim-${claim.id}` },
    h('strong', { class: 'cid' }, claim.id),
    h('span', { class: 'ctext' }, ...inlineCode(claim.text)),
    h('span', { class: 'badge' }, verdict === 'verified' ? 'Checked' : 'Rejected'),
    h('ul', { class: 'refs', 'aria-label': `Evidence for ${claim.id}` }, refs),
  )
}

function rejectedList(items: { claim: Claim; reasons: string[] }[]): HTMLElement[] {
  return items.map((r) => h('div', { class: 'caught' }, claimView(r.claim, 'rejected', r.reasons), h('ul', { class: 'reasons' }, r.reasons.map((x) => h('li', {}, x)))))
}

function replyView(reply: string, note: TriageNote): HTMLElement {
  const ids = new Set([...note.findings, ...note.duplicates.flatMap((d) => (d.claim ? [d.claim] : []))].map((c) => c.id))
  const nodes = replyParts(reply, ids).map((p) =>
    p.kind === 'marker' ? h('a', { href: `#claim-${p.id}`, class: 'marker' }, `[${p.id}]`) : p.kind === 'code' ? h('code', {}, p.text) : document.createTextNode(p.text),
  )
  return h('blockquote', { class: 'reply' }, ...nodes)
}

function renderNote(note: TriageNote): void {
  clear(noteEl)
  const c = note.classification
  const copy = h('button', { type: 'button' }, 'Copy as Markdown')
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(renderMarkdown(note))
      status.textContent = 'Copied the note as Markdown.'
    } catch {
      status.textContent = 'Copying was blocked by the browser.'
    }
  })
  const caught = note.sentBack.length + note.rejected.length
  append(noteEl, [
    h('h2', { id: 'note-heading' }, `Triage note for #${note.issue.number}`),
    note.mode === 'scripted' ? h('p', { class: 'flag scripted' }, 'Scripted sample: these replies were written by hand, not by a model.') : h('p', { class: 'flag live' }, `Live run: ${note.modelLabel}`),
    h('p', { class: 'summary' }, c.summary),
    h(
      'dl',
      { class: 'facts' },
      h('div', {}, h('dt', {}, 'Kind'), h('dd', {}, c.kind)),
      h('div', {}, h('dt', {}, 'Component'), h('dd', {}, c.component)),
      h('div', {}, h('dt', {}, 'Labels'), h('dd', {}, note.labels.length > 0 ? note.labels.map((l) => h('span', { class: 'label' }, l)) : 'none')),
    ),
    h(
      'p',
      { class: 'tally' },
      `${note.findings.length} ${note.findings.length === 1 ? 'finding' : 'findings'} passed the checker. `,
      caught === 0
        ? 'Every claim passed on the first try.'
        : `${note.sentBack.length} ${note.sentBack.length === 1 ? 'claim was' : 'claims were'} rejected and sent back to the model; ${note.rejected.length} dropped.`,
    ),
    h('h3', {}, 'Findings'),
    note.findings.length > 0 ? h('div', { class: 'claims' }, note.findings.map((f) => claimView(f, 'verified'))) : h('p', { class: 'empty' }, 'No finding survived the checker.'),
    caught > 0 ? h('h3', {}, 'What the checker caught') : null,
    note.sentBack.length > 0
      ? h('details', { class: 'rejected', open: true }, h('summary', {}, `Sent back to the model (${note.sentBack.length})`), rejectedList(note.sentBack))
      : null,
    note.rejected.length > 0
      ? h('details', { class: 'rejected', open: true }, h('summary', {}, `Still wrong after revision, dropped (${note.rejected.length})`), rejectedList(note.rejected))
      : null,
    h('h3', {}, 'Earlier issues'),
    note.duplicates.length === 0
      ? h('p', { class: 'empty' }, 'None considered.')
      : h(
          'ul',
          { class: 'dups' },
          note.duplicates.map((d) =>
            h(
              'li',
              {},
              h('p', { class: 'dup-head' }, h('span', { class: `verdict ${d.verdict}` }, d.verdict), ` #${d.number} (${d.state}) ${d.title}`),
              d.claim ? claimView(d.claim, 'verified') : null,
            ),
          ),
        ),
    h('h3', {}, 'Draft first reply'),
    h('p', { class: 'hint' }, 'The reply checker verifies that every code name, number, line, file path and issue number in it comes from a claim it cites. It does not check plain words: read it before posting.'),
    note.replyProblems.length > 0 ? h('div', { class: 'warning', role: 'alert' }, h('strong', {}, 'Do not post as is. '), note.replyProblems.join('; ')) : null,
    replyView(note.reply, note),
    h('div', { class: 'actions' }, copy),
  ])
}

function renderFailure(result: Extract<RunResult, { ok: false }>): void {
  clear(noteEl)
  append(noteEl, [
    h('h2', { id: 'note-heading' }, 'Triage note'),
    h(
      'div',
      { class: 'warning', role: 'alert' },
      h('strong', {}, `${result.error.name}${result.error.step ? ` in ${result.error.step}` : ''}: `),
      result.error.message,
      result.error.details ? h('ul', {}, result.error.details.map((d) => h('li', {}, d))) : null,
    ),
    h('p', {}, 'No note was produced. The run trace below shows every step up to the failure.'),
  ])
}

// ---------- evidence viewer ----------

function openEvidence(ev: Evidence, claim: Claim, verdict: Verdict, reasons: string[]): void {
  clear(dialog)
  const close = h('button', { type: 'button', class: 'close' }, 'Close')
  close.addEventListener('click', () => dialog.close())
  const title = h('h2', { id: 'evidence-title' }, `${claim.id}: ${evidenceLabel(ev)}`)
  const body = h('div', { class: `evidence-body ${verdict}` })
  const where = ev.kind === 'file' ? 'these lines' : 'this issue'
  const ruling =
    verdict === 'verified'
      ? h('p', { class: 'ruling verified' }, h('strong', {}, 'Checked.'), ` The checker found the quote in ${where}.`)
      : h('div', { class: 'ruling rejected' }, h('p', {}, h('strong', {}, 'Rejected by the checker.')), reasons.length > 0 ? h('ul', { class: 'reasons' }, reasons.map((r) => h('li', {}, r))) : null)
  // A saved run from another repository cannot be looked up in this page's snapshot.
  const context = evidenceContext(state.run, state.result, snapshot)
  const cited = context ? citedText(ev, context.snapshot, context.issue) : undefined
  if (!cited) {
    body.append(h('p', {}, 'The cited text is not available in this page.'), h('p', {}, 'Quote: ', h('mark', {}, ev.quote)))
  } else if (cited.kind === 'file') {
    const table = h('table', { class: 'code' }, h('caption', { class: 'visually-hidden' }, `${ev.kind === 'file' ? ev.path : ''} with the cited lines highlighted`))
    // Each cited row carries its position so the stylesheet can fill the rows in order, the one animated moment.
    let order = 0
    const citedCount = cited.lines.filter((l) => l.cited).length
    for (const line of cited.lines) {
      const attrs = line.cited ? { class: 'cited', style: `--i:${order++};--n:${citedCount}` } : {}
      table.append(h('tr', attrs, h('th', { scope: 'row' }, String(line.number)), h('td', {}, line.marked ? markQuote(line.text, line.marked) : line.text || ' ')))
    }
    body.append(table)
  } else {
    body.append(h('h3', {}, cited.title), h('p', { class: 'issue-body' }, ...markAll(cited.body, ev.quote)))
  }
  append(dialog, [h('div', { class: 'dialog-head' }, title, close), h('p', { class: 'ctext' }, ...inlineCode(claim.text)), ruling, body])
  dialog.showModal()
  dialog.querySelector<HTMLElement>('tr.cited')?.scrollIntoView({ block: 'center' })
}

function markQuote(text: string, range: [number, number]): Node[] {
  return [document.createTextNode(text.slice(0, range[0])), h('mark', {}, text.slice(range[0], range[1])), document.createTextNode(text.slice(range[1]))]
}

function markAll(text: string, quote: string): Node[] {
  const i = text.indexOf(quote)
  if (i === -1) return [document.createTextNode(text)]
  return markQuote(text, [i, i + quote.length])
}

dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close()
})

// ---------- start ----------

renderIssuePicker()
updateMode()
renderNotePlaceholder('Press Run triage to produce a note. Each claim in it will link to its evidence.')
