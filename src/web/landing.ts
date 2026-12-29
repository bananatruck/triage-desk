// The landing page: the hero walkthrough, and three pieces of the same sample run for the proof blocks.
// Every piece comes from the real pipeline running the scripted sample in this page, and says so.

import './tokens.css'
import './landing.css'
import './summits.css'
import type { TriageNote } from '../core/pipeline.ts'
import { replyParts } from '../core/render.ts'
import { SAMPLE_SNAPSHOT } from '../samples/index.ts'
import { citedTable, claimView } from './claim.ts'
import { append, h, inlineCode } from './dom.ts'
import { citedText } from './saved.ts'
import { InstantClock, runSample } from './playback.ts'
import { mountWalkthrough } from './walkthrough.ts'

const PIECE_NOTE = 'From the scripted sample run of issue #41, computed in this page: the model replies are written by hand, and ferryq is synthetic.'

function caption(): HTMLElement {
  return h('figcaption', { class: 'sample-disclosure' }, PIECE_NOTE)
}

function evidencePiece(note: TriageNote): HTMLElement[] {
  const claim = note.findings.find((f) => f.id === 'F1')
  const ev = claim?.evidence[0]
  if (!claim || !ev) return []
  const cited = citedText(ev, SAMPLE_SNAPSHOT, note.issue)
  return [
    claimView(claim, 'verified'),
    cited?.kind === 'file' ? h('div', { class: 'piece-code verified' }, citedTable(cited.lines, `${ev.kind === 'file' ? ev.path : ''} with the cited lines highlighted`)) : null,
    caption(),
  ].filter((x): x is HTMLElement => x !== null)
}

function caughtPiece(note: TriageNote): HTMLElement[] {
  const sent = note.sentBack[0]
  if (!sent) return []
  const fixed = note.findings.find((f) => f.id === sent.claim.id)
  return [
    h('p', { class: 'piece-step' }, 'First reply'),
    h('div', { class: 'caught' }, claimView(sent.claim, 'rejected'), h('ul', { class: 'reasons' }, sent.reasons.map((r) => h('li', {}, ...inlineCode(r))))),
    fixed ? h('p', { class: 'piece-step' }, 'After the checker sent it back') : null,
    fixed ? claimView(fixed, 'verified') : null,
    caption(),
  ].filter((x): x is HTMLElement => x !== null)
}

function replyPiece(note: TriageNote): HTMLElement[] {
  const ids = new Set([...note.findings, ...note.duplicates.flatMap((d) => (d.claim ? [d.claim] : []))].map((c) => c.id))
  const parts = replyParts(note.reply, ids).map((p) =>
    p.kind === 'marker' ? h('span', { class: 'marker' }, `[${p.id}]`) : p.kind === 'code' ? h('code', {}, p.text) : document.createTextNode(p.text),
  )
  return [
    h('blockquote', { class: 'reply' }, ...parts),
    h('p', { class: 'piece-verdict' }, note.replyProblems.length === 0 ? 'Reply checker: every name and number in it is backed by a claim it cites.' : `Reply checker: do not post as is. ${note.replyProblems.join('; ')}`),
    caption(),
  ]
}

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const root = document.getElementById('walkthrough')!
mountWalkthrough(root, reduced)
// The proof blocks use their own run of the same sample, with waits passing at once, so they are filled in
// as the page loads rather than when the hero's walkthrough reaches its end.
void runSample(new InstantClock()).then((result) => {
  if (!result.ok) return
  const pieces: [string, HTMLElement[]][] = [
    ['proof-evidence', evidencePiece(result.note)],
    ['proof-caught', caughtPiece(result.note)],
    ['proof-reply', replyPiece(result.note)],
  ]
  for (const [id, els] of pieces) append(document.getElementById(id)!, els)
})
