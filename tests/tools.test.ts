import { describe, expect, it } from 'vitest'
import { buildIndex } from '../src/core/retrieval.ts'
import { MAX_READ_LINES, mergeOverlaps, runTool } from '../src/core/tools.ts'
import { NEW_ISSUE, tinySnapshot } from './helpers.ts'

const snapshot = tinySnapshot({
  files: [...tinySnapshot().files, { path: 'long.ts', text: Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1}`).join('\n') }],
})
const ctx = { snapshot, index: buildIndex(snapshot), issue: NEW_ISSUE }

describe('tools', () => {
  it('search_code returns numbered windows and a summary', () => {
    const r = runTool('search_code', { query: 'setTimeout delayMs' }, ctx)
    expect(r.ok).toBe(true)
    expect(r.summary).toBe('1 match: src/a.ts:1-4')
    expect(r.text).toContain('3 |   return setTimeout(run, delayMs)')
  })

  it('search_code joins overlapping windows of one file into one range', () => {
    const r = runTool('search_code', { query: 'v20 v30', limit: 8 }, ctx)
    // v20 is in windows 1-24 and 13-36, v30 in 13-36 and 25-48: one joined range, not three overlapping copies.
    expect(r.summary).toBe('1 match: long.ts:1-48')
  })

  it('joins every range a later hit connects, so no lines are printed twice', () => {
    const at = (startLine: number) => ({ path: 'long.ts', startLine, endLine: startLine + 23, lines: [] })
    // Ranked 1-24, then 37-60, then 25-48, which touches both earlier ranges.
    expect(mergeOverlaps([at(1), at(37), at(25)], snapshot).map((m) => `${m.startLine}-${m.endLine}`)).toEqual(['1-60'])
  })

  it('read_file reads a range and caps it', () => {
    expect(runTool('read_file', { path: 'src/a.ts', startLine: 2, endLine: 3 }, ctx).text).toBe(
      'src/a.ts lines 2-3 of 4\n  2 | export function go(delayMs: number) {\n  3 |   return setTimeout(run, delayMs)',
    )
    const long = runTool('read_file', { path: 'long.ts', startLine: 10 }, ctx)
    expect(long.summary).toBe(`long.ts:10-${10 + MAX_READ_LINES - 1}`)
  })

  it('read_file shows a CRLF file without carriage returns and with the same line numbers as LF', () => {
    const snap = tinySnapshot({ files: [{ path: 'w.ts', text: 'one\r\ntwo\r\n' }] })
    expect(runTool('read_file', { path: 'w.ts' }, { snapshot: snap, index: buildIndex(snap), issue: NEW_ISSUE }).text).toBe('w.ts lines 1-2 of 2\n  1 | one\n  2 | two')
  })

  it('read_file reports unknown files with the list of files, and ranges past the end', () => {
    expect(runTool('read_file', { path: 'nope.ts' }, ctx)).toMatchObject({ ok: false, text: 'error: no file "nope.ts". Files: src/a.ts, README.md, long.ts' })
    expect(runTool('read_file', { path: 'src/a.ts', startLine: 9 }, ctx).text).toBe('error: src/a.ts has 4 lines; startLine 9 is past the end')
    expect(runTool('read_file', { path: 'src/a.ts', startLine: 3, endLine: 2 }, ctx).ok).toBe(false)
  })

  it('read_file reads only snapshot files by their exact path, so traversal and absolute paths reach nothing outside it', () => {
    for (const path of ['../../etc/passwd', '/etc/passwd', 'src/../src/a.ts', './src/a.ts', 'C:\\Windows\\win.ini']) {
      const r = runTool('read_file', { path }, ctx)
      expect(r.ok).toBe(false)
      expect(r.text.startsWith(`error: no file ${JSON.stringify(path)}.`)).toBe(true)
    }
  })

  it('search_issues and get_issue read earlier issues, never the issue being triaged', () => {
    expect(runTool('search_issues', { query: 'delay fires' }, ctx).summary).toBe('1 matches: #1')
    expect(runTool('get_issue', { number: 2 }, ctx).text).toContain('Please add colours')
    expect(runTool('get_issue', { number: 9 }, ctx).text).toBe('error: no issue #9')
  })

  it('search_issues still returns up to its limit when the issue being triaged is itself among the earlier issues', () => {
    // A loaded snapshot holds the open issue the user picked, so the index contains the issue being triaged.
    const triaged = { ...ctx, issue: snapshot.issues[0]! }
    expect(runTool('search_issues', { query: 'timer fires early, add colours', limit: 1 }, triaged).summary).toBe('1 matches: #2')
  })

  it('rejects unknown tools and bad arguments with the expected shape', () => {
    expect(runTool('rm', {}, ctx).text).toBe('error: unknown tool "rm". Tools: search_code, read_file, search_issues, get_issue')
    expect(runTool('read_file', { file: 'x' }, ctx).text).toBe(
      'error: bad arguments for read_file: args.path: required; args.file: unknown field. Expected {"path": string, "startLine"?: number, "endLine"?: number}',
    )
  })
})
