import type { Issue, Snapshot } from './types.ts'
import { splitLines, tokenize } from './text.ts'

/** Okapi BM25 over a fixed set of documents. */
export class Bm25<D> {
  private readonly docs: { item: D; tf: Map<string, number>; len: number }[]
  private readonly df = new Map<string, number>()
  private readonly avgLen: number

  private readonly k1: number
  private readonly b: number

  constructor(items: D[], text: (item: D) => string, k1 = 1.2, b = 0.75) {
    this.k1 = k1
    this.b = b
    this.docs = items.map((item) => {
      const tokens = tokenize(text(item))
      const tf = new Map<string, number>()
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1)
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1)
      return { item, tf, len: tokens.length }
    })
    const total = this.docs.reduce((s, d) => s + d.len, 0)
    this.avgLen = this.docs.length === 0 ? 0 : total / this.docs.length
  }

  search(query: string, limit: number): { item: D; score: number }[] {
    const terms = [...new Set(tokenize(query))]
    const n = this.docs.length
    const scored = this.docs.map((d) => {
      let score = 0
      for (const t of terms) {
        const f = d.tf.get(t)
        if (!f) continue
        const df = this.df.get(t) ?? 0
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5))
        score += (idf * f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * d.len) / (this.avgLen || 1)))
      }
      return { item: d.item, score }
    })
    return scored
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  }
}

export interface CodeChunk {
  path: string
  startLine: number
  endLine: number
  lines: string[]
}

export const CHUNK_LINES = 24
export const CHUNK_STRIDE = 12

/** Overlapping windows of lines, so a match near a window edge still comes back with context. */
export function chunkFiles(snapshot: Snapshot): CodeChunk[] {
  const chunks: CodeChunk[] = []
  for (const file of snapshot.files) {
    const lines = splitLines(file.text)
    for (let start = 0; start < lines.length; start += CHUNK_STRIDE) {
      const slice = lines.slice(start, start + CHUNK_LINES)
      chunks.push({ path: file.path, startLine: start + 1, endLine: start + slice.length, lines: slice })
      if (start + CHUNK_LINES >= lines.length) break
    }
  }
  return chunks
}

export interface Index {
  code: Bm25<CodeChunk>
  issues: Bm25<Issue>
}

export function buildIndex(snapshot: Snapshot): Index {
  return {
    // The path is indexed too, so "scheduler" finds src/scheduler.ts.
    code: new Bm25(chunkFiles(snapshot), (c) => `${c.path}\n${c.lines.join('\n')}`),
    issues: new Bm25(snapshot.issues, (i) => `${i.title}\n${i.title}\n${i.body}`),
  }
}
