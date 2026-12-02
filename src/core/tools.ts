import type { CodeChunk, Index } from './retrieval.ts'
import { int, obj, optional, str, type Infer, type Schema } from './schema.ts'
import { numbered, splitLines } from './text.ts'
import type { Issue, Snapshot } from './types.ts'

export interface ToolContext {
  snapshot: Snapshot
  index: Index
  /** The issue being triaged. */
  issue: Issue
}

export interface ToolResult {
  ok: boolean
  /** What the model sees. */
  text: string
  /** One line for the trace. */
  summary: string
}

export interface Tool<A> {
  name: string
  description: string
  /** Argument shape, shown to the model in the prompt. */
  usage: string
  args: Schema<A>
  run(args: A, ctx: ToolContext): ToolResult
}

export const MAX_READ_LINES = 80

/** Windows overlap by design; hits in the same file that overlap are joined into one range, in rank order. */
export function mergeOverlaps(hits: CodeChunk[], snapshot: Snapshot): CodeChunk[] {
  const merged: { path: string; startLine: number; endLine: number }[] = []
  for (const h of hits) {
    const touches = (m: { path: string; startLine: number; endLine: number }) => m.path === h.path && h.startLine <= m.endLine + 1 && h.endLine >= m.startLine - 1
    const first = merged.find(touches)
    if (!first) {
      merged.push({ path: h.path, startLine: h.startLine, endLine: h.endLine })
      continue
    }
    // A hit can bridge several earlier ranges; all of them join the best-ranked one, which keeps its place.
    for (let i = merged.length - 1; i >= 0; i--) {
      const m = merged[i]!
      if (m === first || !touches(m)) continue
      first.startLine = Math.min(first.startLine, m.startLine)
      first.endLine = Math.max(first.endLine, m.endLine)
      merged.splice(i, 1)
    }
    first.startLine = Math.min(first.startLine, h.startLine)
    first.endLine = Math.max(first.endLine, h.endLine)
  }
  return merged.map((m) => {
    const lines = splitLines(snapshot.files.find((f) => f.path === m.path)?.text ?? '')
    return { ...m, lines: lines.slice(m.startLine - 1, m.endLine) }
  })
}
const MAX_TOOL_OUTPUT = 6_000

function cap(text: string): string {
  return text.length <= MAX_TOOL_OUTPUT ? text : `${text.slice(0, MAX_TOOL_OUTPUT)}\n[output cut at ${MAX_TOOL_OUTPUT} characters]`
}

function fail(text: string): ToolResult {
  return { ok: false, text: `error: ${text}`, summary: `error: ${text}` }
}

const searchArgs = obj({ query: str({ min: 1, max: 200 }), limit: optional(int({ min: 1, max: 8 })) })

export const searchCode: Tool<Infer<typeof searchArgs>> = {
  name: 'search_code',
  description: 'Ranked search over the repository files. Returns matching line windows with line numbers.',
  usage: '{"query": string, "limit"?: 1-8}',
  args: searchArgs,
  run({ query, limit = 4 }, ctx) {
    const hits = mergeOverlaps(ctx.index.code.search(query, limit).map((h) => h.item), ctx.snapshot)
    if (hits.length === 0) return { ok: true, text: `no matches for ${JSON.stringify(query)}`, summary: '0 matches' }
    const text = hits.map((h) => `${h.path} lines ${h.startLine}-${h.endLine}\n${numbered(h.lines, h.startLine)}`).join('\n\n')
    return {
      ok: true,
      text: cap(text),
      summary: `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}: ${hits.map((h) => `${h.path}:${h.startLine}-${h.endLine}`).join(', ')}`,
    }
  },
}

const readArgs = obj({
  path: str({ min: 1, max: 300 }),
  startLine: optional(int({ min: 1 })),
  endLine: optional(int({ min: 1 })),
})

export const readFile: Tool<Infer<typeof readArgs>> = {
  name: 'read_file',
  description: `Reads lines of one file, at most ${MAX_READ_LINES} lines per call, with line numbers.`,
  usage: '{"path": string, "startLine"?: number, "endLine"?: number}',
  args: readArgs,
  run({ path, startLine = 1, endLine }, ctx) {
    const file = ctx.snapshot.files.find((f) => f.path === path)
    if (!file) {
      const known = ctx.snapshot.files.map((f) => f.path).join(', ')
      return fail(`no file ${JSON.stringify(path)}. Files: ${known}`)
    }
    const lines = splitLines(file.text)
    if (startLine > lines.length) return fail(`${path} has ${lines.length} lines; startLine ${startLine} is past the end`)
    const last = Math.min(endLine ?? startLine + MAX_READ_LINES - 1, startLine + MAX_READ_LINES - 1, lines.length)
    if (last < startLine) return fail(`endLine ${last} is before startLine ${startLine}`)
    const slice = lines.slice(startLine - 1, last)
    return {
      ok: true,
      text: cap(`${path} lines ${startLine}-${last} of ${lines.length}\n${numbered(slice, startLine)}`),
      summary: `${path}:${startLine}-${last}`,
    }
  },
}

export const searchIssues: Tool<Infer<typeof searchArgs>> = {
  name: 'search_issues',
  description: 'Ranked search over earlier issues (title and body). Returns number, state, labels and title.',
  usage: '{"query": string, "limit"?: 1-8}',
  args: searchArgs,
  run({ query, limit = 5 }, ctx) {
    // One extra result, because the issue being triaged may be in the index and is dropped here.
    const hits = ctx.index.issues
      .search(query, limit + 1)
      .filter((h) => h.item.number !== ctx.issue.number)
      .slice(0, limit)
    if (hits.length === 0) return { ok: true, text: `no issues match ${JSON.stringify(query)}`, summary: '0 matches' }
    const text = hits
      .map((h) => `#${h.item.number} [${h.item.state}] [${h.item.labels.join(', ')}] ${h.item.title}\n  ${h.item.body.slice(0, 160)}`)
      .join('\n')
    return { ok: true, text: cap(text), summary: `${hits.length} matches: ${hits.map((h) => `#${h.item.number}`).join(', ')}` }
  },
}

const issueArgs = obj({ number: int({ min: 1 }) })

export const getIssue: Tool<Infer<typeof issueArgs>> = {
  name: 'get_issue',
  description: 'Returns one earlier issue in full.',
  usage: '{"number": number}',
  args: issueArgs,
  run({ number }, ctx) {
    const issue = ctx.snapshot.issues.find((i) => i.number === number)
    if (!issue) return fail(`no issue #${number}`)
    return {
      ok: true,
      text: cap(`#${issue.number} [${issue.state}] [${issue.labels.join(', ')}] ${issue.title}\n\n${issue.body}`),
      summary: `#${issue.number}`,
    }
  },
}

// Each tool keeps its own argument type; the registry erases it, and runTool restores safety by parsing first.
export const TOOLS: readonly Tool<never>[] = [searchCode, readFile, searchIssues, getIssue] as unknown as Tool<never>[]

/** Validates the arguments against the tool's schema, then runs it. Unknown tools and bad arguments are reported, not thrown. */
export function runTool(name: string, args: unknown, ctx: ToolContext): ToolResult {
  const tool = TOOLS.find((t) => t.name === name)
  if (!tool) return fail(`unknown tool ${JSON.stringify(name)}. Tools: ${TOOLS.map((t) => t.name).join(', ')}`)
  const parsed = (tool.args as Schema<unknown>).parse(args, 'args')
  if (!parsed.ok) return fail(`bad arguments for ${name}: ${parsed.errors.join('; ')}. Expected ${tool.usage}`)
  return (tool as unknown as Tool<unknown>).run(parsed.value, ctx)
}
