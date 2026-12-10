import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fileFor, resolveFile } from '../scripts/serve.ts'

describe('static server path resolution', () => {
  const root = join('/srv', 'dist')

  it('serves files inside dist under the base path', () => {
    expect(fileFor(root, '/triage-desk/assets/a.js')).toBe(join(root, 'assets', 'a.js'))
    expect(fileFor(root, '/triage-desk/')).toBe(root)
  })

  it('refuses a path that leaves dist, including into a sibling folder whose name starts the same', () => {
    expect(fileFor(root, '/triage-desk/..%2fdist-private%2fsecret.txt')).toBeUndefined()
    expect(fileFor(root, '/triage-desk/..%2f..%2fetc%2fpasswd')).toBeUndefined()
    expect(fileFor(root, '/elsewhere/a.js')).toBeUndefined()
  })

  it('serves a name inside dist that starts with two dots, which is not a parent segment', () => {
    expect(fileFor(root, '/triage-desk/..assets/a.js')).toBe(join(root, '..assets', 'a.js'))
    expect(fileFor(root, '/triage-desk/..')).toBeUndefined()
  })

  it('refuses a request path that is not valid percent-encoding instead of throwing', () => {
    expect(fileFor(root, '/triage-desk/%E0%A4%A')).toBeUndefined()
  })
})

describe('static server file lookup', () => {
  const root = mkdtempSync(join(tmpdir(), 'serve-'))
  writeFileSync(join(root, 'index.html'), 'landing')
  mkdirSync(join(root, 'app'))
  writeFileSync(join(root, 'app', 'index.html'), 'app')

  it('serves the index.html of a folder, as GitHub Pages does, so /app/ is the app and not the landing page', () => {
    expect(resolveFile(root, '/triage-desk/')).toBe(join(root, 'index.html'))
    expect(resolveFile(root, '/triage-desk/app/')).toBe(join(root, 'app', 'index.html'))
    expect(resolveFile(root, '/triage-desk/app')).toBe(join(root, 'app', 'index.html'))
  })

  it('finds nothing for a missing file or a folder without index.html, as GitHub Pages answers 404, so the smoke test sees a broken asset link', () => {
    mkdirSync(join(root, 'empty'))
    expect(resolveFile(root, '/triage-desk/nothing-here.js')).toBeUndefined()
    expect(resolveFile(root, '/triage-desk/assets/font.woff2')).toBeUndefined()
    expect(resolveFile(root, '/triage-desk/empty/')).toBeUndefined()
    expect(resolveFile(root, '/elsewhere/')).toBeUndefined()
  })
})
