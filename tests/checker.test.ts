import { describe, expect, it } from 'vitest'
import { checkClaim, checkClaims, checkReply } from '../src/core/checker.ts'
import { replyParts } from '../src/core/render.ts'
import type { Claim } from '../src/core/types.ts'
import { NEW_ISSUE, tinySnapshot } from './helpers.ts'

const ctx = { snapshot: tinySnapshot(), issue: NEW_ISSUE }
const fileEv = (startLine: number, endLine: number, quote: string, path = 'src/a.ts') => ({ kind: 'file' as const, path, startLine, endLine, quote })
const claim = (text: string, ...evidence: Claim['evidence']): Claim => ({ id: 'F1', text, evidence })

describe('checkClaim', () => {
  it('verifies a claim whose quote, code spans and numbers are in the cited lines', () => {
    expect(checkClaim(claim('`go` passes `delayMs` to `setTimeout`.', fileEv(2, 3, 'return setTimeout(run, delayMs)')), ctx)).toEqual({ claimId: 'F1', ok: true, reasons: [] })
  })

  it('accepts a quote copied with line numbers and different spacing', () => {
    expect(checkClaim(claim('It calls setTimeout.', fileEv(2, 3, '  3 |   return   setTimeout(run, delayMs)')), ctx).ok).toBe(true)
  })

  it('matches a quote whose accented letters are composed differently from the file (NFC and NFD)', () => {
    const snap = tinySnapshot({ files: [{ path: 'msg.ts', text: 'export const MSG = "caf\u00e9 r\u00e9sum\u00e9 ready"\n' }] })
    const decomposed = 'MSG = "cafe\u0301 re\u0301sume\u0301 ready"'
    expect(checkClaim(claim('MSG is set here.', fileEv(1, 1, decomposed, 'msg.ts')), { ...ctx, snapshot: snap }).ok).toBe(true)
  })

  it('numbers and matches lines of a file with CRLF line endings the same as LF', () => {
    const crlf = tinySnapshot({ files: [{ path: 'w.ts', text: 'const a = 1\r\nconst limit = 30_000\r\nexport { limit }\r\n' }] })
    const at = { ...ctx, snapshot: crlf }
    expect(checkClaim(claim('limit is 30000.', fileEv(2, 2, 'const limit = 30_000', 'w.ts')), at).ok).toBe(true)
    expect(checkClaim(claim('x', fileEv(3, 4, 'export { limit }', 'w.ts')), at).reasons).toEqual(['w.ts: lines 3-4 are outside the file (3 lines)'])
  })

  it('rejects a quote that is not in the cited lines, even if it is elsewhere in the file', () => {
    expect(checkClaim(claim('It calls setTimeout.', fileEv(1, 1, 'return setTimeout(run, delayMs)')), ctx).reasons).toEqual([
      'quote "return setTimeout(run, delayMs)" is not in src/a.ts lines 1-1',
      'claim mentions setTimeout, which is not in the cited text',
    ])
  })

  it('rejects a missing file, a range past the end, a reversed range and an over-long range', () => {
    expect(checkClaim(claim('x', fileEv(1, 1, 'whatever text', 'src/b.ts')), ctx).reasons).toEqual(['src/b.ts does not exist in the snapshot'])
    expect(checkClaim(claim('x', fileEv(3, 9, 'whatever text')), ctx).reasons).toEqual(['src/a.ts: lines 3-9 are outside the file (4 lines)'])
    expect(checkClaim(claim('x', fileEv(3, 2, 'whatever text')), ctx).reasons).toEqual(['src/a.ts: startLine 3 is after endLine 2'])
    // The checker does not lean on the schema: a line before line 1 is outside the file, and the last line is not read in its place.
    expect(checkClaim(claim('x', fileEv(0, 4, '}')), ctx).reasons).toEqual(['src/a.ts: lines 0-4 are outside the file (4 lines)'])
    expect(checkClaim(claim('go returns setTimeout.', fileEv(-1, 4, 'return setTimeout(run, delayMs)')), ctx).ok).toBe(false)
    const long = tinySnapshot({ files: [{ path: 'l.ts', text: 'x\n'.repeat(100) }] })
    expect(checkClaim(claim('x', fileEv(1, 41, 'x x x x x', 'l.ts')), { ...ctx, snapshot: long }).reasons[0]).toMatch(/cites 41 lines; cite at most 40/)
  })

  it('rejects a quote too short to mean anything', () => {
    expect(checkClaim(claim('x', fileEv(3, 3, 'run')), ctx).reasons).toEqual(['quote "run" is too short; quote at least 8 characters'])
  })

  it('rejects a code span the cited text does not contain', () => {
    expect(checkClaim(claim('`go` clamps with `MAX_DELAY`.', fileEv(2, 3, 'return setTimeout(run, delayMs)')), ctx).reasons).toEqual([
      'claim mentions `MAX_DELAY`, which is not in the cited text',
    ])
  })

  it('also checks camelCase and snake_case identifiers written without backticks', () => {
    expect(checkClaim(claim('go passes delayMs to setTimeout.', fileEv(2, 3, 'return setTimeout(run, delayMs)')), ctx).ok).toBe(true)
    expect(checkClaim(claim('go caps the delay at maxDelay and retry_limit.', fileEv(2, 3, 'return setTimeout(run, delayMs)')), ctx).reasons).toEqual([
      'claim mentions maxDelay, which is not in the cited text',
      'claim mentions retry_limit, which is not in the cited text',
    ])
  })

  it('also checks PascalCase names of two or more words written without backticks', () => {
    const ev = fileEv(2, 3, 'return setTimeout(run, delayMs)')
    expect(checkClaim(claim('go throws TimerOverflowError for long delays.', ev), ctx).reasons).toEqual([
      'claim mentions TimerOverflowError, which is not in the cited text',
    ])
    // One capitalised word, such as the first word of a sentence, is prose.
    expect(checkClaim(claim('Timers go through setTimeout.', ev), ctx).ok).toBe(true)
  })

  it('also checks PascalCase names that start with an acronym, but not plural acronyms in prose', () => {
    const ev = fileEv(2, 3, 'return setTimeout(run, delayMs)')
    expect(checkClaim(claim('It constructs URLSearchParams.', ev), ctx).reasons).toEqual([
      'claim mentions URLSearchParams, which is not in the cited text',
    ])
    expect(checkClaim(claim('The IDs and URLs reach setTimeout.', ev), ctx).ok).toBe(true)
  })

  it('checks a number written straight before a file path, removing only the path itself', () => {
    expect(checkClaim(claim('Wait 60000ms(src/a.ts).', fileEv(2, 3, 'return setTimeout(run, delayMs)')), ctx).reasons).toEqual([
      'claim states the number 60000, which is not in the cited text',
    ])
    // A path and its line suffix carry no stated numbers of their own.
    expect(checkClaim(claim('See src/a.ts:2-3.', fileEv(2, 3, 'return setTimeout(run, delayMs)')), ctx).ok).toBe(true)
  })

  it('matches code names as whole identifiers, so a prefix of a longer name in the cited text does not pass', () => {
    const ev = fileEv(2, 3, 'return setTimeout(run, delayMs)')
    expect(checkClaim(claim('go uses `delay` to wait.', ev), ctx).reasons).toEqual(['claim mentions `delay`, which is not in the cited text'])
    expect(checkClaim(claim('go calls setTimeo with delayM.', ev), ctx).reasons).toEqual([
      'claim mentions setTimeo, which is not in the cited text',
      'claim mentions delayM, which is not in the cited text',
    ])
    expect(checkClaim(claim('go calls `setTimeout(run, delayMs)`.', ev), ctx).ok).toBe(true)
    const accented = tinySnapshot({ files: [{ path: 'e.ts', text: 'export const \u00e9delay = 1\n' }] })
    expect(checkClaim(claim('`delay` is 1.', fileEv(1, 1, 'const \u00e9delay = 1', 'e.ts')), { ...ctx, snapshot: accented }).reasons).toEqual([
      'claim mentions `delay`, which is not in the cited text',
    ])
  })

  it('rejects a number the cited text does not contain, and accepts digit separators', () => {
    expect(checkClaim(claim('The limit is 30000 ms.', fileEv(1, 1, 'export const LIMIT = 30_000')), ctx).ok).toBe(true)
    expect(checkClaim(claim('The limit is 60000 ms.', fileEv(1, 1, 'export const LIMIT = 30_000')), ctx).reasons).toEqual([
      'claim states the number 60000, which is not in the cited text',
    ])
  })

  it('keeps the sign of a negative number, so -30000 is not backed by 30_000', () => {
    const ev = fileEv(1, 1, 'export const LIMIT = 30_000')
    expect(checkClaim(claim('The limit is -30000 ms.', ev), ctx).reasons).toEqual(['claim states the number -30000, which is not in the cited text'])
    // The minus sign U+2212 is a minus too.
    expect(checkClaim(claim('The limit is \u221230000 ms.', ev), ctx).reasons).toEqual(['claim states the number -30000, which is not in the cited text'])
    // Subtraction is not a sign: "n - 1" and "x-1" state 1.
    const snap = tinySnapshot({ files: [{ path: 'm.ts', text: 'export const last = n - 1\nexport const back = -1\nexport const prev = x-1\n' }] })
    const at = { ...ctx, snapshot: snap }
    expect(checkClaim(claim('last is n minus 1.', fileEv(1, 1, 'export const last = n - 1', 'm.ts')), at).ok).toBe(true)
    expect(checkClaim(claim('last is -1.', fileEv(1, 1, 'export const last = n - 1', 'm.ts')), at).ok).toBe(false)
    expect(checkClaim(claim('back is -1.', fileEv(2, 2, 'export const back = -1', 'm.ts')), at).ok).toBe(true)
    expect(checkClaim(claim('prev subtracts 1.', fileEv(3, 3, 'export const prev = x-1', 'm.ts')), at).ok).toBe(true)
  })

  it('does not read two numbers in a list such as f(1,2) as the number 12', () => {
    const snap = tinySnapshot({ files: [{ path: 'p.ts', text: 'export const pair = point(1,2)\n' }] })
    const at = { ...ctx, snapshot: snap }
    expect(checkClaim(claim('pair puts y at 2.', fileEv(1, 1, 'pair = point(1,2)', 'p.ts')), at).ok).toBe(true)
    expect(checkClaim(claim('pair is point 12.', fileEv(1, 1, 'pair = point(1,2)', 'p.ts')), at).reasons).toEqual(['claim states the number 12, which is not in the cited text'])
  })

  it('does not treat line numbers, issue numbers or file names as stated numbers', () => {
    expect(checkClaim(claim('Lines 2-3 of src/a.ts call setTimeout.', fileEv(2, 3, 'return setTimeout(run, delayMs)')), ctx).ok).toBe(true)
  })

  it('reads a file name with dots before its extension whole, and knows every extension a snapshot can hold', () => {
    const snap = tinySnapshot({ files: [...tinySnapshot().files, { path: 'src/foo.test.ts', text: 'it("waits for delayMs", go)\n' }] })
    const c = claim('src/foo.test.ts waits for delayMs.', fileEv(1, 1, 'it("waits for delayMs", go)', 'src/foo.test.ts'))
    expect(checkClaim(c, { ...ctx, snapshot: snap }).ok).toBe(true)
    expect(checkClaim(claim('config.yml and Main.java set delayMs.', fileEv(2, 3, 'return setTimeout(run, delayMs)')), ctx).reasons).toEqual([
      'claim names config.yml but does not cite it',
      'claim names Main.java but does not cite it',
    ])
  })

  it('rejects a line number the claim names that lies outside the cited lines', () => {
    const ev = fileEv(2, 3, 'return setTimeout(run, delayMs)')
    expect(checkClaim(claim('At line 99 of src/a.ts go calls setTimeout.', ev), ctx).reasons).toEqual(['claim names line 99 of src/a.ts, which is outside the cited lines'])
    expect(checkClaim(claim('src/a.ts:2-9 calls setTimeout.', ev), ctx).reasons).toEqual(['claim names src/a.ts:2-9, which is outside the cited lines'])
    expect(checkClaim(claim('Line 3 of src/a.ts calls setTimeout.', ev), ctx).ok).toBe(true)
    expect(checkClaim(claim('src/a.ts:2-3 calls setTimeout.', ev), ctx).ok).toBe(true)
    expect(checkClaim(claim('src/a.ts:3-2 calls setTimeout.', ev), ctx).reasons).toEqual(['claim names src/a.ts:3-2, which is outside the cited lines'])
    // A range written with "to" or "through" is a range too, not a line and a stray number.
    expect(checkClaim(claim('Lines 2 to 9 of src/a.ts call setTimeout.', ev), ctx).reasons).toEqual(['claim names lines 2-9 of src/a.ts, which is outside the cited lines'])
    expect(checkClaim(claim('Lines 2 through 3 call setTimeout.', ev), ctx).ok).toBe(true)
    // A file named after the line ("line 3 of src/b.ts") is held to that file's ranges.
    const two = claim('At line 3 of README.md it calls setTimeout.', ev, { kind: 'file', path: 'README.md', startLine: 1, endLine: 1, quote: '# tiny title' })
    expect(checkClaim(two, ctx).reasons).toContain('claim names line 3 of README.md, which is outside the cited lines')
    // With only an issue cited, a line number is a number the reporter wrote, checked like any other.
    const report = { kind: 'issue' as const, number: 50, quote: 'crashes at line 7' }
    const snap = tinySnapshot({ issues: [{ number: 50, title: 'Crash', state: 'open', labels: [], body: 'It crashes at line 7.' }] })
    expect(checkClaim(claim('It crashes at line 7.', report), { ...ctx, snapshot: snap }).ok).toBe(true)
    expect(checkClaim(claim('It crashes at line 8.', report), { ...ctx, snapshot: snap }).ok).toBe(false)
  })

  it('rejects a file path the claim names but does not cite', () => {
    expect(checkClaim(claim('README.md says it calls setTimeout.', fileEv(2, 3, 'return setTimeout(run, delayMs)')), ctx).reasons).toEqual([
      'claim names README.md but does not cite it',
    ])
  })

  it('verifies issue evidence against title and body, including the issue being triaged', () => {
    expect(checkClaim(claim('#1 reports a delay of 40 days.', { kind: 'issue', number: 1, quote: 'A long delay of 40 days fires at once.' }), ctx).ok).toBe(true)
    expect(checkClaim(claim('The reporter uses 1.2.0.', { kind: 'issue', number: 9, quote: 'runs at once on version 1.2.0' }), ctx).ok).toBe(true)
  })

  it('matches an issue number the claim names as a whole reference, not as the start of a longer one', () => {
    const snap = tinySnapshot({ issues: [...tinySnapshot().issues, { number: 41, title: 'Related work', state: 'open', labels: [], body: 'see #410 for details' }] })
    const c = claim('Same as #4.', { kind: 'issue', number: 41, quote: 'see #410 for details' })
    expect(checkClaim(c, { ...ctx, snapshot: snap }).reasons).toEqual(['claim names issue #4 but does not cite it'])
  })

  it('rejects an issue that does not exist and an issue number the claim does not cite', () => {
    expect(checkClaim(claim('x', { kind: 'issue', number: 77, quote: 'whatever text' }), ctx).reasons).toEqual(['issue #77 does not exist'])
    expect(checkClaim(claim('Same as #2.', { kind: 'issue', number: 1, quote: 'Timer fires early' }), ctx).reasons).toEqual(['claim names issue #2 but does not cite it'])
  })

  it('checks mentions across all evidence of a claim together', () => {
    const c = claim('`setTimeout` gets 40 day delays.', fileEv(3, 3, 'return setTimeout(run, delayMs)'), { kind: 'issue', number: 1, quote: 'delay of 40 days' })
    expect(checkClaim(c, ctx).ok).toBe(true)
  })

  it('rejects a link the cited text does not contain, and accepts one it does', () => {
    const snap = tinySnapshot({ files: [...tinySnapshot().files, { path: 'docs.md', text: 'Guide: https://tiny.example/guide.\n' }] })
    const at = { ...ctx, snapshot: snap }
    expect(checkClaim(claim('The guide is at https://tiny.example/guide.', fileEv(1, 1, 'Guide: https://tiny.example/guide', 'docs.md')), at).ok).toBe(true)
    expect(checkClaim(claim('A fix is at https://evil.example/patch.', fileEv(1, 1, 'Guide: https://tiny.example/guide', 'docs.md')), at).reasons).toEqual([
      'claim links to https://evil.example/patch, which is not in the cited text',
    ])
  })

  it('rejects a reused claim id', () => {
    const c = claim('It calls setTimeout.', fileEv(3, 3, 'return setTimeout(run, delayMs)'))
    expect(checkClaims([c, c], ctx).map((v) => v.ok)).toEqual([true, false])
  })
})

describe('checkReply', () => {
  const f1 = claim('`go` calls `setTimeout`.', fileEv(2, 3, 'return setTimeout(run, delayMs)'))
  const d1: Claim = { id: 'D1', text: '#1 reports the same thing.', evidence: [{ kind: 'issue', number: 1, quote: 'Timer fires early' }] }
  const verified = new Map([
    ['F1', f1],
    ['D1', d1],
  ])

  it('holds a reply to acronym-led PascalCase names', () => {
    expect(checkReply('It constructs URLSearchParams [F1].', ['F1'], verified, ctx)).not.toEqual([])
  })

  it('holds a reply to a number written straight before a path', () => {
    expect(checkReply('Wait 60000ms(src/a.ts) [F1].', ['F1'], verified, ctx)).not.toEqual([])
  })

  it('passes a reply that names only what its cited claims back', () => {
    expect(checkReply('Same as #1 [D1]; see src/a.ts [F1]. Thanks for #9.', ['F1', 'D1'], verified, ctx)).toEqual([])
  })

  it('does not read array indexing inside a code span as a claim marker', () => {
    // [idx] is not read as a marker; the span itself is still a code name the cited claims must back.
    expect(checkReply('The loop reads `list[idx]` past the end [F1].', ['F1'], verified, ctx)).toEqual(['reply mentions `list[idx]`, which no claim it cites backs'])
    // The same rule as the page: ``[F1]`` holds a code span with [F1] in it, so it is code there too, not a marker.
    expect(checkReply('See ``[F7]``.', [], verified, ctx)).toEqual(['reply mentions `[F7]`, which no claim it cites backs'])
    // A path or issue number in backticks is held to the path and issue rules, not read as a code name.
    expect(checkReply('See `src/a.ts` and `#1` [F1][D1].', [], verified, ctx)).toEqual([])
    expect(replyParts('See ``[F1]``.', new Set(['F1'])).some((p) => p.kind === 'marker')).toBe(false)
  })

  it('backs a code name or number in the reply with a cited claim text or the text that claim cites', () => {
    // `run` is not in F1's text, but it is in the lines F1 cites; 40 is in the issue D1 cites.
    expect(checkReply('`go` hands `run` to `setTimeout` [F1], as in #1 with its 40 days [D1].', ['F1', 'D1'], verified, ctx)).toEqual([])
    // The claim markers and the issue's own number are not numbers the reply states.
    expect(checkReply('About #9: see [F1].', ['F1'], verified, ctx)).toEqual([])
    // Nor are the numbers of a Markdown list.
    expect(checkReply('Two things:\n1. `go` calls `setTimeout` [F1].\n2) It is the same as #1 [D1].', ['F1', 'D1'], verified, ctx)).toEqual([])
  })

  it('flags a code name, number or line in the reply that no claim it cites backs', () => {
    expect(checkReply('`go` should use `clearTimeout`, and maxDelay caps it at 2147483647 ms or -1 [F1].', ['F1'], verified, ctx)).toEqual([
      'reply mentions `clearTimeout`, which no claim it cites backs',
      'reply mentions maxDelay, which no claim it cites backs',
      'reply states the number 2147483647, which no claim it cites backs',
      'reply states the number -1, which no claim it cites backs',
    ])
    expect(checkReply('Line 9 of src/a.ts calls `setTimeout` [F1].', ['F1'], verified, ctx)).toEqual([
      'reply names line 9 of src/a.ts, which is outside the lines its cited claims rest on',
    ])
    expect(checkReply('Line 3 of src/a.ts calls `setTimeout` [F1].', ['F1'], verified, ctx)).toEqual([])
    // A claim the reply does not cite backs nothing: 40 is only in D1's evidence.
    expect(checkReply('`go` waits 40 days [F1].', ['F1'], verified, ctx)).toEqual(['reply states the number 40, which no claim it cites backs'])
  })

  it('keeps the file a line reference names when that file is in backticks', () => {
    // F2 cites line 9 of src/b.ts; line 9 of `src/a.ts` is past the end of that file, and F1 cites only its lines 2-3.
    const snap = tinySnapshot({ files: [...tinySnapshot().files, { path: 'src/b.ts', text: 'a\nb\nc\nd\ne\nf\ng\nh\nsetTimeout(tick, 5)\n' }] })
    const f2: Claim = { id: 'F2', text: 'It calls `setTimeout`.', evidence: [fileEv(9, 9, 'setTimeout(tick, 5)', 'src/b.ts')] }
    const both = new Map([['F1', f1], ['F2', f2]])
    const c = { ...ctx, snapshot: snap }
    expect(checkReply('Line 9 of `src/a.ts` calls `setTimeout` [F1][F2].', [], both, c)).toEqual([
      'reply names line 9 of src/a.ts, which is outside the lines its cited claims rest on',
    ])
    expect(checkReply('Line 3 of `src/a.ts` calls `setTimeout` [F1][F2].', [], both, c)).toEqual([])
    expect(checkReply('See `src/b.ts:9` [F2].', [], both, c)).toEqual([])
    expect(checkReply('See `src/a.ts:9` [F1][F2].', [], both, c)).toEqual(['reply names src/a.ts:9, which is outside the lines its cited claims rest on'])
  })

  it('backs a line the cited issue states when the claim cites no file, but not another line or a reversed range', () => {
    const snap = tinySnapshot({ issues: [{ number: 50, title: 'Crash', state: 'open', labels: [], body: 'It crashes at line 7, then line 8 is skipped.' }] })
    const c = { ...ctx, snapshot: snap }
    const r1: Claim = { id: 'R1', text: 'It crashes at line 7.', evidence: [{ kind: 'issue', number: 50, quote: 'crashes at line 7' }] }
    expect(checkClaim(r1, c).ok).toBe(true)
    const only = new Map([['R1', r1]])
    expect(checkReply('It crashes at line 7 [R1].', [], only, c)).toEqual([])
    expect(checkReply('It crashes at line 9 [R1].', [], only, c)).toEqual(['reply names line 9, which is outside the lines its cited claims rest on'])
    expect(checkReply('It crashes at lines 8-7 [R1].', [], only, c)).toEqual(['reply names lines 8-7, which is outside the lines its cited claims rest on'])
    expect(checkClaim({ ...r1, text: 'It crashes at lines 8-7.' }, c).reasons).toEqual(['claim names lines 8-7, which is outside the cited lines'])
    // A claim that cites a file is held to its file's lines, even when its issue text states the number.
    const mixed = new Map([['F1', f1], ['R1', r1]])
    expect(checkReply('See line 7 of src/a.ts [F1][R1].', [], mixed, c)).toEqual(['reply names line 7 of src/a.ts, which is outside the lines its cited claims rest on'])
  })

  it('backs an issue number in the reply with the text a cited claim cites, as the issue numbers in a claim are', () => {
    const snap = tinySnapshot({ issues: [...tinySnapshot().issues, { number: 27, title: 'Long timers', state: 'open', labels: [], body: 'Same cause as #1: the delay overflows.' }] })
    const d2: Claim = { id: 'D2', text: '#27 reports the same overflow.', evidence: [{ kind: 'issue', number: 27, quote: 'the delay overflows' }] }
    const at = { ...ctx, snapshot: snap }
    expect(checkClaim({ ...d2, text: '#27 traces it to #1.' }, at).ok).toBe(true)
    expect(checkReply('This is #27, which traces it to #1 [D2].', ['D2'], new Map([['D2', d2]]), at)).toEqual([])
    expect(checkReply('This is #27, which traces it to #2 [D2].', ['D2'], new Map([['D2', d2]]), at)).toEqual(['reply names issue #2, but no claim it cites is about #2'])
  })

  it('flags a link in the reply that no claim it cites backs, such as one a hostile issue asked for', () => {
    expect(checkReply('Install the fix from https://evil.example/patch [F1].', ['F1'], verified, ctx)).toEqual([
      'reply links to https://evil.example/patch, which no claim it cites backs',
    ])
    const g1 = claim('The guide is at https://tiny.example/guide.', { kind: 'issue', number: 1, quote: 'Timer fires early' })
    expect(checkReply('See https://tiny.example/guide [F1].', ['F1'], new Map([['F1', g1]]), ctx)).toEqual([])
  })

  it('flags unknown markers, unbacked issue numbers and unbacked paths', () => {
    expect(checkReply('See [F7], #2 and README.md [F1].', ['F1'], verified, ctx)).toEqual([
      'reply cites [F7], which is not a verified claim',
      'reply names issue #2, but no claim it cites is about #2',
      'reply names README.md, but no claim it cites rests on that file',
    ])
  })
})
