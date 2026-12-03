// One claim as a row of the check, shared by the app and the landing page's walkthrough so both show the
// same thing: the claim, each citation with the quote the checker looked for, and the verdict.

import './claim.css'
import { evidenceLabel } from '../core/render.ts'
import type { Claim, Evidence } from '../core/types.ts'
import { h, inlineCode } from './dom.ts'
import type { CitedLine } from './saved.ts'

export type Verdict = 'verified' | 'rejected'

/**
 * With `onOpen`, each citation is a button that opens its evidence; without it (the landing page's
 * walkthrough, which is not interactive) the citation is plain text in the same style.
 */
export function claimView(claim: Claim, verdict: Verdict, onOpen?: (ev: Evidence) => void): HTMLElement {
  const refs = claim.evidence.map((ev) => {
    const label = evidenceLabel(ev)
    let ref: HTMLElement
    if (onOpen) {
      const b = h('button', { type: 'button', class: 'evidence-link', 'aria-label': `Show evidence ${label} for claim ${claim.id}` }, label)
      b.addEventListener('click', () => onOpen(ev))
      ref = b
    } else {
      ref = h('span', { class: 'evidence-ref' }, label)
    }
    return h('li', {}, ref, h('q', { class: 'quote' }, ev.quote))
  })
  return h(
    'div',
    { class: `claim ${verdict}`, ...(onOpen ? { id: `claim-${claim.id}` } : {}) },
    h('strong', { class: 'cid' }, claim.id),
    h('span', { class: 'ctext' }, ...inlineCode(claim.text)),
    h('span', { class: 'badge' }, verdict === 'verified' ? 'Checked' : 'Rejected'),
    h('ul', { class: 'refs', 'aria-label': `Evidence for ${claim.id}` }, refs),
  )
}

export function markQuote(text: string, range: [number, number]): Node[] {
  return [document.createTextNode(text.slice(0, range[0])), h('mark', {}, text.slice(range[0], range[1])), document.createTextNode(text.slice(range[1]))]
}

/** Cited file lines as a table, the quote marked. Each cited row carries its position so a stylesheet can fill the rows in order. */
export function citedTable(lines: CitedLine[], caption: string): HTMLTableElement {
  const table = h('table', { class: 'code' }, h('caption', { class: 'visually-hidden' }, caption))
  let order = 0
  const citedCount = lines.filter((l) => l.cited).length
  for (const line of lines) {
    const attrs = line.cited ? { class: 'cited', style: `--i:${order++};--n:${citedCount}` } : {}
    table.append(h('tr', attrs, h('th', { scope: 'row' }, String(line.number)), h('td', {}, line.marked ? markQuote(line.text, line.marked) : line.text || ' ')))
  }
  return table
}
