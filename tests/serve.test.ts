import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fileFor } from '../scripts/serve.ts'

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
