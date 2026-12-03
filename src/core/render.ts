import type { TriageNote } from './pipeline.ts'
import type { Claim, Evidence } from './types.ts'

/** Where a piece of evidence lives: a URL when the snapshot has link bases, otherwise a plain location. */
export function evidenceHref(ev: Evidence, note: Pick<TriageNote, 'snapshot'>): string | undefined {
  if (ev.kind === 'file') {
    if (!note.snapshot.blobUrl) return undefined
    try {
      return `${note.snapshot.blobUrl.replace(/\/+$/, '')}/${ev.path.split('/').map(encodeURIComponent).join('/')}#L${ev.startLine}-L${ev.endLine}`
    } catch {
      // encodeURIComponent throws URIError on a lone surrogate, which a hand-edited saved run can carry; show the evidence unlinked.
      return undefined
    }
  }
  return note.snapshot.issuesUrl ? `${note.snapshot.issuesUrl.replace(/\/+$/, '')}/${ev.number}` : undefined
}

export type ReplyPart = { kind: 'text' | 'code'; text: string } | { kind: 'marker'; id: string }

/**
 * Splits a draft reply into plain text, `code spans` and [F1] claim markers. Code spans are taken first, so
 * brackets inside one, such as `list[idx]`, stay code. Only ids in `ids` become markers.
 */
export function replyParts(reply: string, ids: ReadonlySet<string>): ReplyPart[] {
  const out: ReplyPart[] = []
  for (const piece of reply.split(/(`[^`]+`)/g)) {
    if (piece.length > 2 && piece.startsWith('`') && piece.endsWith('`')) {
      out.push({ kind: 'code', text: piece.slice(1, -1) })
      continue
    }
    for (const part of piece.split(/(\[[A-Za-z][A-Za-z0-9_-]*\])/g)) {
      const id = /^\[([A-Za-z][A-Za-z0-9_-]*)\]$/.exec(part)?.[1]
      if (id && ids.has(id)) out.push({ kind: 'marker', id })
      else if (part) out.push({ kind: 'text', text: part })
    }
  }
  return out
}

export function evidenceLabel(ev: Evidence): string {
  return ev.kind === 'file' ? `${ev.path}:${ev.startLine}${ev.endLine === ev.startLine ? '' : `-${ev.endLine}`}` : `#${ev.number}`
}

function claimLine(c: Claim, note: TriageNote): string {
  const refs = c.evidence.map((ev) => {
    const href = evidenceHref(ev, note)
    return href ? `[${evidenceLabel(ev)}](${href})` : `\`${evidenceLabel(ev)}\``
  })
  return `- **${c.id}** ${c.text} (${refs.join(', ')})`
}

/** The triage note as Markdown, ready to paste into an issue comment after a human has read it. */
export function renderMarkdown(note: TriageNote): string {
  const out: string[] = []
  out.push(`## Triage note for #${note.issue.number}: ${note.issue.title}`)
  out.push('')
  if (note.mode === 'scripted') out.push('> Scripted sample: the model replies in this run were written by hand, not produced by a model.')
  if (note.snapshot.synthetic) out.push(`> The repository ${note.snapshot.name} and its issues are synthetic sample data.`)
  if (note.mode === 'scripted' || note.snapshot.synthetic) out.push('')
  out.push(`**Kind:** ${note.classification.kind} · **Component:** ${note.classification.component} · **Labels:** ${note.labels.length > 0 ? note.labels.map((l) => `\`${l}\``).join(' ') : 'none'}`)
  out.push('')
  out.push(note.classification.summary)
  out.push('')
  out.push('### Findings (each verified against its evidence)')
  out.push(...(note.findings.length > 0 ? note.findings.map((c) => claimLine(c, note)) : ['- none survived the checker']))
  out.push('')
  out.push('### Earlier issues')
  if (note.duplicates.length === 0) out.push('- none considered')
  for (const d of note.duplicates) {
    out.push(`- #${d.number} (${d.state}) ${d.title}: **${d.verdict}**`)
    if (d.claim) out.push(`  ${claimLine(d.claim, note).trimStart()}`)
  }
  out.push('')
  out.push('### Draft reply')
  if (note.replyProblems.length > 0) {
    out.push(`> Do not post as is. The reply checker found: ${note.replyProblems.join('; ')}`)
    out.push('')
  }
  out.push(...note.reply.split('\n').map((l) => `> ${l}`))
  if (note.sentBack.length > 0) {
    out.push('')
    out.push('### Sent back by the checker during the run')
    for (const r of note.sentBack) out.push(`- ${r.step} ${r.claim.id}: ${r.claim.text} (${r.reasons.join('; ')})`)
  }
  if (note.rejected.length > 0) {
    out.push('')
    out.push('### Rejected by the checker (not used above)')
    for (const r of note.rejected) out.push(`- ${r.step} ${r.claim.id}: ${r.claim.text} (${r.reasons.join('; ')})`)
  }
  out.push('')
  out.push(`<sub>Model: ${note.modelLabel}.</sub>`)
  return out.join('\n')
}
