import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sampleSnapshot } from '../src/cli/sample.ts'
import { buildSnapshot, collectFiles, fitBody, normalizeIssues } from '../src/cli/snapshot.ts'
import { MAX_ISSUE_BODY } from '../src/core/types.ts'
import { SAMPLE_SNAPSHOT } from '../src/samples/index.ts'

describe('snapshot', () => {
  it('the bundled sample matches what the builder makes from samples/ferryq (run scripts/build-sample.ts if not)', () => {
    expect(SAMPLE_SNAPSHOT).toEqual(sampleSnapshot())
    const newIssues = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'samples', 'ferryq', 'new-issues.json'), 'utf8')) as unknown
    const bundled = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'src', 'data', 'ferryq.new-issues.json'), 'utf8')) as unknown
    expect(bundled).toEqual(newIssues)
  })

  it('collects text files, skipping dependency folders, lockfiles and other extensions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'snap-'))
    mkdirSync(join(dir, 'src'))
    mkdirSync(join(dir, 'node_modules'))
    writeFileSync(join(dir, 'src', 'a.ts'), 'x')
    writeFileSync(join(dir, 'node_modules', 'b.js'), 'x')
    writeFileSync(join(dir, 'package-lock.json'), '{}')
    writeFileSync(join(dir, 'logo.png'), 'x')
    expect(collectFiles(dir).map((f) => f.path)).toEqual(['src/a.ts'])
  })

  it('skips a Python virtual environment and a tagged cache folder whatever they are named, but not a source folder named venv', () => {
    const dir = mkdtempSync(join(tmpdir(), 'snap-'))
    for (const sub of ['.venv/lib', 'env', '.pytest_cache', 'Lib/venv']) mkdirSync(join(dir, sub), { recursive: true })
    writeFileSync(join(dir, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n')
    writeFileSync(join(dir, '.venv', 'lib', 'site.py'), 'x = 1\n')
    writeFileSync(join(dir, 'env', 'pyvenv.cfg'), 'home = /usr/bin\n')
    writeFileSync(join(dir, 'env', 'activate.sh'), 'x\n')
    writeFileSync(join(dir, '.pytest_cache', 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55\n')
    writeFileSync(join(dir, '.pytest_cache', 'README.md'), 'cache\n')
    writeFileSync(join(dir, 'Lib', 'venv', '__init__.py'), 'x = 1\n')
    writeFileSync(join(dir, 'app.py'), 'x = 1\n')
    expect(collectFiles(dir).map((f) => f.path)).toEqual(['Lib/venv/__init__.py', 'app.py'])
  })

  it('skips only lockfiles, not a source file whose name merely ends in lock, such as clock.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'snap-'))
    for (const name of ['clock.json', 'unlock.yaml', 'package-lock.json', 'pnpm-lock.yaml', 'npm-shrinkwrap.json']) writeFileSync(join(dir, name), '{}')
    expect(collectFiles(dir).map((f) => f.path)).toEqual(['clock.json', 'unlock.yaml'])
  })

  it('does not follow symbolic links, so a checkout cannot pull in files from outside it or loop forever', () => {
    const outside = mkdtempSync(join(tmpdir(), 'secret-'))
    writeFileSync(join(outside, 'credentials'), 'token=abc')
    const dir = mkdtempSync(join(tmpdir(), 'snap-'))
    writeFileSync(join(dir, 'a.ts'), 'x')
    symlinkSync(join(outside, 'credentials'), join(dir, 'leak.txt'))
    symlinkSync(outside, join(dir, 'linked'))
    symlinkSync(dir, join(dir, 'loop'))
    expect(collectFiles(dir).map((f) => f.path)).toEqual(['a.ts'])
  })

  it('leaves out an excluded file named through another path to the same directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'snap-'))
    writeFileSync(join(dir, 'a.ts'), 'x')
    writeFileSync(join(dir, 's.json'), '{}')
    const alias = join(mkdtempSync(join(tmpdir(), 'alias-')), 'link')
    symlinkSync(dir, alias)
    expect(collectFiles(alias, [join(dir, 's.json')]).map((f) => f.path)).toEqual(['a.ts'])
    expect(collectFiles(dir, [join(alias, 's.json')]).map((f) => f.path)).toEqual(['a.ts'])
  })

  it('accepts the issue shape that gh issue list prints', () => {
    const gh = [{ number: 5, title: 'T', body: 'B', state: 'CLOSED', labels: [{ name: 'bug', color: 'red' }] }]
    expect(normalizeIssues(gh)).toEqual([{ number: 5, title: 'T', body: 'B', state: 'closed', labels: ['bug'] }])
    expect(() => normalizeIssues({})).toThrow('JSON array')
    expect(() => normalizeIssues([{ title: 'no number' }])).toThrow('issue 0')
    expect(() => normalizeIssues([{ number: 1, title: 't' }, null])).toThrow('issue 1: expected an object, got null')
    expect(() => normalizeIssues(['#3'])).toThrow('issue 0: expected an object, got string')
  })

  it('keeps an issue whose body is longer than the snapshot allows, cutting the body and saying so', () => {
    // GitHub allows issue bodies of up to 65,536 characters; one long body must not make a whole repository unusable.
    const dir = mkdtempSync(join(tmpdir(), 'snap-'))
    writeFileSync(join(dir, 'a.md'), 'hi')
    const body = `stack trace start\n${'at frame (x.ts:1:1)\n'.repeat(3_000)}`
    const snap = buildSnapshot({ name: 'n', description: '', dir, issues: [{ number: 1, title: 't', body, state: 'open', labels: [] }], synthetic: false })
    const kept = snap.issues[0]!.body
    expect(kept.length).toBeLessThanOrEqual(MAX_ISSUE_BODY)
    expect(kept.startsWith('stack trace start\nat frame (x.ts:1:1)')).toBe(true)
    expect(kept.endsWith(`[body cut at ${MAX_ISSUE_BODY} characters by the snapshot builder]`)).toBe(true)
  })

  it('cuts a long body before a character made of two code units rather than through it', () => {
    const marker = `\n\n[body cut at ${MAX_ISSUE_BODY} characters by the snapshot builder]`
    const keep = MAX_ISSUE_BODY - marker.length
    // The emoji's high surrogate sits at the last kept position, so a plain slice would keep half of it.
    const cut = fitBody(`${'a'.repeat(keep - 1)}\u{1F600}${'b'.repeat(MAX_ISSUE_BODY)}`)
    expect(cut).toBe(`${'a'.repeat(keep - 1)}${marker}`)
    expect(cut).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    // Plain text is cut exactly where it was before.
    expect(fitBody('c'.repeat(MAX_ISSUE_BODY + 1))).toBe(`${'c'.repeat(keep)}${marker}`)
  })

  it('derives the label set from the issues and validates link bases', () => {
    const dir = mkdtempSync(join(tmpdir(), 'snap-'))
    writeFileSync(join(dir, 'a.md'), 'hi')
    const snap = buildSnapshot({ name: 'n', description: '', dir, issues: [{ number: 1, title: 't', state: 'open', labels: ['b', 'a'] }], synthetic: false })
    expect(snap.labels.map((l) => l.name)).toEqual(['a', 'b'])
    expect(() => buildSnapshot({ name: 'n', description: '', dir, issues: [], synthetic: false, blobUrl: 'javascript:alert(1)' })).toThrow('blobUrl')
  })
})
