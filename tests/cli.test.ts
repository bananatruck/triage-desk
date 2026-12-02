import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const cli = join(import.meta.dirname, '..', 'src', 'cli', 'main.ts')
const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, TRIAGE_DESK_API_KEY: '', ...env }, timeout: 30_000 })

describe('command line', () => {
  it('runs a scripted sample and writes the note and trace', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-'))
    const r = run(['run', '--issue', '42', '--rpm', '6000', '--note', join(dir, 'n.md'), '--trace', join(dir, 't.json')])
    expect(r.status).toBe(0)
    expect(r.stderr).toContain('SCRIPTED replies')
    expect(r.stdout).toContain('## Triage note for #42')
    expect(readFileSync(join(dir, 'n.md'), 'utf8')).toContain('Scripted sample')
    const trace = JSON.parse(readFileSync(join(dir, 't.json'), 'utf8')) as { version: number; events: { type: string }[] }
    expect(trace.version).toBe(1)
    expect(trace.events.at(-1)!.type).toBe('run.end')
  }, 30_000)

  it('refuses a live run without a key, and a scripted run for an issue without a script', () => {
    expect(run(['run', '--issue', '41', '--live', '--model', 'm']).stderr).toContain('TRIAGE_DESK_API_KEY')
    const dir = mkdtempSync(join(tmpdir(), 'cli-'))
    writeFileSync(join(dir, 'i.json'), JSON.stringify({ number: 99, title: 't', body: 'b', state: 'open', labels: [] }))
    const r = run(['run', '--issue-file', join(dir, 'i.json')])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('scripted replies exist only for the sample issues')
    expect(run(['run', '--issue', '7']).stderr).toContain('no sample issue #7')
  })

  it('treats an unknown option or a missing option value as a usage error (exit 2, with the usage text)', () => {
    for (const args of [['run', '--isue', '41'], ['run', '--issue'], ['snapshot', '--dri', 'x']]) {
      const r = run(args)
      expect(r.status).toBe(2)
      expect(r.stderr).toMatch(/^error: (Unknown option '--(isue|dri)'|Option '--issue <value>' argument missing)/)
      expect(r.stderr).toContain('Usage:')
    }
  })

  it('leaves its own output file out when it is written inside the directory, so building twice gives the same snapshot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-'))
    writeFileSync(join(dir, 'x.ts'), 'export const a = 1\n')
    writeFileSync(join(dir, 'issues.json'), '[]')
    const args = [cli, 'snapshot', '--dir', dir, '--issues', join(dir, 'issues.json'), '--name', 'x', '--out', join(dir, 's.json')]
    execFileSync(process.execPath, args, { encoding: 'utf8' })
    const first = readFileSync(join(dir, 's.json'), 'utf8')
    expect(execFileSync(process.execPath, args, { encoding: 'utf8' })).toContain('2 files')
    expect(readFileSync(join(dir, 's.json'), 'utf8')).toBe(first)
  })

  it('reports a snapshot directory that does not exist as a usage error naming it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-'))
    writeFileSync(join(dir, 'issues.json'), '[]')
    const r = run(['snapshot', '--dir', join(dir, 'missing'), '--issues', join(dir, 'issues.json'), '--name', 'x', '--out', join(dir, 's.json')])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain(`error: --dir ${join(dir, 'missing')} is not a directory`)
  })

  it('builds a snapshot from a directory and a gh-style issues file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-'))
    writeFileSync(join(dir, 'x.ts'), 'export const a = 1\n')
    writeFileSync(join(dir, 'issues.json'), JSON.stringify([{ number: 1, title: 'T', body: '', state: 'OPEN', labels: [{ name: 'bug' }] }]))
    const out = execFileSync(process.execPath, [cli, 'snapshot', '--dir', dir, '--issues', join(dir, 'issues.json'), '--name', 'x', '--out', join(dir, 's.json')], { encoding: 'utf8' })
    expect(out).toContain('2 files, 1 issues, 1 labels')
  })
})
