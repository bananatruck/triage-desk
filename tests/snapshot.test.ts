import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sampleSnapshot } from '../src/cli/sample.ts'
import { buildSnapshot, collectFiles, normalizeIssues } from '../src/cli/snapshot.ts'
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

  it('accepts the issue shape that gh issue list prints', () => {
    const gh = [{ number: 5, title: 'T', body: 'B', state: 'CLOSED', labels: [{ name: 'bug', color: 'red' }] }]
    expect(normalizeIssues(gh)).toEqual([{ number: 5, title: 'T', body: 'B', state: 'closed', labels: ['bug'] }])
    expect(() => normalizeIssues({})).toThrow('JSON array')
    expect(() => normalizeIssues([{ title: 'no number' }])).toThrow('issue 0')
  })

  it('derives the label set from the issues and validates link bases', () => {
    const dir = mkdtempSync(join(tmpdir(), 'snap-'))
    writeFileSync(join(dir, 'a.md'), 'hi')
    const snap = buildSnapshot({ name: 'n', description: '', dir, issues: [{ number: 1, title: 't', state: 'open', labels: ['b', 'a'] }], synthetic: false })
    expect(snap.labels.map((l) => l.name)).toEqual(['a', 'b'])
    expect(() => buildSnapshot({ name: 'n', description: '', dir, issues: [], synthetic: false, blobUrl: 'javascript:alert(1)' })).toThrow('blobUrl')
  })
})
