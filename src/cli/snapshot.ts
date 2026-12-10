// Builds a snapshot from a local checkout and an issues file, for example the output of
// `gh issue list --state all --limit 500 --json number,title,body,state,labels`.

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { TEXT_FILE_EXTENSIONS } from '../core/text.ts'
import { MAX_ISSUE_BODY, snapshotSchema, type Issue, type Label, type Snapshot } from '../core/types.ts'

const TEXT_EXTENSIONS = new RegExp(`\\.(${TEXT_FILE_EXTENSIONS.join('|')})$`, 'i')
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'target', '.cache', 'vendor', 'coverage'])
/** Lockfiles a snapshot would otherwise read as text: package-lock.json, pnpm-lock.yaml, npm-shrinkwrap.json, and any *.lock. */
const LOCKFILE = /-lock\.(?:json|ya?ml)$|^npm-shrinkwrap\.json$|\.lock$/
/** The first line of a CACHEDIR.TAG file, from the Cache Directory Tagging Specification (bford.info/cachedir). */
const CACHEDIR_SIGNATURE = 'Signature: 8a477f597d28d172789f06886806bc55'

/**
 * A folder made by tools rather than written by people, whatever its name: a Python virtual environment (it holds
 * pyvenv.cfg) or a cache tagged with CACHEDIR.TAG, such as .pytest_cache or .mypy_cache. Read by marker, not by
 * name, so a source folder that happens to be called venv is kept.
 */
function isToolFolder(dir: string): boolean {
  if (existsSync(join(dir, 'pyvenv.cfg'))) return true
  try {
    return readFileSync(join(dir, 'CACHEDIR.TAG'), 'utf8').startsWith(CACHEDIR_SIGNATURE)
  } catch {
    return false
  }
}
export const MAX_FILE_BYTES = 200_000
export const MAX_FILES = 2_000

/** `exclude` lists files never to read, such as the snapshot being written into the same directory. */
export function collectFiles(root: string, exclude: readonly string[] = []): { path: string; text: string }[] {
  // Canonical paths, so a file named through a linked directory is still recognised; one not yet written cannot be in the tree.
  const canonical = (p: string) => {
    try {
      return realpathSync(p)
    } catch {
      return resolve(p)
    }
  }
  const skip = new Set(exclude.map(canonical))
  const out: { path: string; text: string }[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      // lstat, not stat: a symbolic link is skipped, so a file outside the checkout is never read and a link loop cannot recurse.
      const st = lstatSync(full)
      if (st.isSymbolicLink() || (skip.size > 0 && st.isFile() && skip.has(canonical(full)))) continue
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name) && !isToolFolder(full)) walk(full)
      } else if (st.isFile() && TEXT_EXTENSIONS.test(name) && st.size <= MAX_FILE_BYTES && !LOCKFILE.test(name)) {
        if (out.length >= MAX_FILES) throw new Error(`more than ${MAX_FILES} text files under ${root}; point at a smaller directory`)
        out.push({ path: relative(root, full).split(sep).join('/'), text: readFileSync(full, 'utf8') })
      }
    }
  }
  walk(root)
  return out
}

/** Cuts a body longer than a snapshot holds, and says so at the end, so a quote from the cut part fails the checker visibly. */
export function fitBody(body: string): string {
  if (body.length <= MAX_ISSUE_BODY) return body
  const marker = `\n\n[body cut at ${MAX_ISSUE_BODY} characters by the snapshot builder]`
  let end = MAX_ISSUE_BODY - marker.length
  // Do not keep the first half of a surrogate pair (an emoji, for example) whose second half falls past the cut.
  const code = body.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end -= 1
  return body.slice(0, end) + marker
}

/** Accepts our own issue shape and the shape `gh issue list --json` prints (uppercase state, label objects). */
export function normalizeIssues(raw: unknown): Issue[] {
  if (!Array.isArray(raw)) throw new Error('the issues file must hold a JSON array')
  return raw.map((entry: unknown, i) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`issue ${i}: expected an object, got ${entry === null ? 'null' : Array.isArray(entry) ? 'array' : typeof entry}`)
    }
    const r = entry as Record<string, unknown>
    const labels = Array.isArray(r.labels) ? r.labels.map((l) => (typeof l === 'string' ? l : String((l as { name?: unknown }).name ?? ''))) : []
    const state = String(r.state ?? 'open').toLowerCase()
    if (typeof r.number !== 'number' || typeof r.title !== 'string') throw new Error(`issue ${i}: needs a number and a title`)
    return { number: r.number, title: r.title, body: typeof r.body === 'string' ? fitBody(r.body) : '', state: state === 'closed' ? 'closed' : 'open', labels }
  })
}

export function buildSnapshot(opts: {
  name: string
  description: string
  dir: string
  issues: unknown
  labels?: Label[]
  synthetic: boolean
  blobUrl?: string
  issuesUrl?: string
  /** Files under `dir` to leave out. */
  exclude?: string[]
}): Snapshot {
  const issues = normalizeIssues(opts.issues)
  const labels = opts.labels ?? [...new Set(issues.flatMap((i) => i.labels))].sort().map((name) => ({ name, description: '' }))
  const candidate: Record<string, unknown> = {
    name: opts.name,
    description: opts.description,
    synthetic: opts.synthetic,
    files: collectFiles(opts.dir, opts.exclude),
    issues,
    labels,
  }
  if (opts.blobUrl) candidate.blobUrl = opts.blobUrl
  if (opts.issuesUrl) candidate.issuesUrl = opts.issuesUrl
  const parsed = snapshotSchema.parse(candidate, 'snapshot')
  if (!parsed.ok) throw new Error(`invalid snapshot:\n${parsed.errors.slice(0, 10).join('\n')}`)
  return parsed.value
}
