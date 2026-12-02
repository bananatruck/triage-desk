import { describe, expect, it } from 'vitest'
import { Bm25, chunkFiles, CHUNK_LINES, CHUNK_STRIDE } from '../src/core/retrieval.ts'
import { normalize, numbered, numbersIn, splitLines, stem, tokenize } from '../src/core/text.ts'
import { SAMPLE_ISSUES, SAMPLE_SNAPSHOT } from '../src/samples/index.ts'
import { buildIndex } from '../src/core/retrieval.ts'
import { tinySnapshot } from './helpers.ts'

describe('text', () => {
  it('splits camelCase and snake_case, keeps the whole identifier, drops stop words and stems plurals', () => {
    expect(tokenize('The maxDelay of retry_count jobs')).toEqual(['max', 'delay', 'maxdelay', 'retry', 'count', 'retry_count', 'job'])
    // Terms of a word are kept once computed; a caller changing its result must not change the next one.
    const first = tokenize('maxDelay maxDelay')
    expect(first).toEqual(['max', 'delay', 'maxdelay', 'max', 'delay', 'maxdelay'])
    first.length = 0
    expect(tokenize('maxDelay')).toEqual(['max', 'delay', 'maxdelay'])
  })
  it('stems only plain plurals', () => {
    expect([stem('delays'), stem('class'), stem('is'), stem('100s')]).toEqual(['delay', 'class', 'is', '100s'])
  })
  it('normalizes quotes, dashes, whitespace and copied line-number prefixes', () => {
    expect(normalize('  12 | const a = \u201Cx\u201D\n  13 |   b \u2013 c')).toBe('const a = "x" b - c')
    expect(normalize('a | b\nnot numbered')).toBe('a | b not numbered')
  })
  it('reads numbers with separators the same way', () => {
    expect(numbersIn('30_000 and 30,000 and 0.6.2.')).toEqual(['30000', '30000', '0.6.2'])
  })
  it('keeps numbers separated by a comma apart unless the comma groups thousands', () => {
    expect(numbersIn('f(1,2) and [1,2,3]')).toEqual(['1', '2', '1', '2', '3'])
    expect(numbersIn('1,234,567 items, then 1,2345')).toEqual(['1234567', '1', '2345'])
  })
  it('numbers lines with aligned widths', () => {
    expect(numbered(['a', 'b'], 9)).toBe('   9 | a\n  10 | b')
    expect(splitLines('a\nb\n')).toEqual(['a', 'b'])
  })
})

describe('retrieval', () => {
  it('ranks the matching document first and returns nothing for unknown terms', () => {
    const bm = new Bm25(['timer fires early on long delay', 'add colours to output', 'delay delay delay'], (s) => s)
    expect(bm.search('timer delay', 3)[0]!.item).toBe('timer fires early on long delay')
    expect(bm.search('zebra', 3)).toEqual([])
  })

  it('covers every line of a file with overlapping windows', () => {
    const text = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n')
    const chunks = chunkFiles(tinySnapshot({ files: [{ path: 'f.ts', text }] }))
    expect(chunks.map((c) => [c.startLine, c.endLine])).toEqual([
      [1, CHUNK_LINES],
      [1 + CHUNK_STRIDE, CHUNK_STRIDE + CHUNK_LINES],
      [1 + 2 * CHUNK_STRIDE, 2 * CHUNK_STRIDE + CHUNK_LINES],
      [1 + 3 * CHUNK_STRIDE, 50],
    ])
  })

  it('finds the earlier report of the same problem for each sample issue', () => {
    const index = buildIndex(SAMPLE_SNAPSHOT)
    const top = SAMPLE_ISSUES.map((i) => index.issues.search(`${i.title}\n${i.body}`, 1)[0]!.item.number)
    expect(top).toEqual([27, 19, 12])
  })
})
