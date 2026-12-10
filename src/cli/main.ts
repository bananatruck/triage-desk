#!/usr/bin/env node
// Command-line entry point. Runs the same pipeline as the web app.

import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'
import { HttpModelClient, ScriptedModelClient, type ModelClient } from '../core/model.ts'
import { runTriage } from '../core/pipeline.ts'
import { renderMarkdown } from '../core/render.ts'
import { describe } from '../core/trace.ts'
import { issueSchema, snapshotSchema, type Issue, type Snapshot } from '../core/types.ts'
import { SAMPLE_ISSUES, SAMPLE_SNAPSHOT, SCRIPTS } from '../samples/index.ts'
import { buildSnapshot } from './snapshot.ts'

const USAGE = `Usage:
  triage-desk run --issue <n> [options]          triage one issue
  triage-desk snapshot --dir <path> --issues <file.json> --name <name> --out <file.json> [--blob-url URL] [--issues-url URL]

run options:
  --issue <n>            a sample issue number (41, 42, 43), or with --snapshot an issue in that snapshot
  --issue-file <file>    JSON {number, title, body, state, labels} for an issue that is not a sample
  --snapshot <file>      a snapshot built with "triage-desk snapshot" (default: the synthetic ferryq sample)
  --live                 call a model; otherwise replay the scripted sample replies
  --base-url <url>       OpenAI-compatible endpoint, default https://api.openai.com/v1 (live only)
  --model <name>         model name (live only, required)
  --json-mode            ask the endpoint for JSON replies (response_format); not every endpoint supports it
  --rpm <n>              requests per minute the client allows itself (default 30)
  --trace <file>         write the run trace as JSON
  --note <file>          write the triage note as Markdown
  --quiet                print only the note

The API key for --live is read from the TRIAGE_DESK_API_KEY environment variable, never from an argument.`

function fail(message: string): never {
  console.error(`error: ${message}\n\n${USAGE}`)
  process.exit(2)
}

/** parseArgs, with a mistyped option or a missing value reported as a usage error rather than a crash. */
function parseOptions<O extends ParseArgsOptionsConfig>(argv: string[], options: O) {
  try {
    return parseArgs({ args: argv, options })
  } catch (err) {
    if ((err as { code?: unknown }).code?.toString().startsWith('ERR_PARSE_ARGS_')) return fail((err as Error).message)
    throw err
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch (err) {
    return fail(`cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function run(argv: string[]): Promise<number> {
  const { values } = parseOptions(argv, {
    issue: { type: 'string' },
    'issue-file': { type: 'string' },
    snapshot: { type: 'string' },
    live: { type: 'boolean', default: false },
    'base-url': { type: 'string', default: 'https://api.openai.com/v1' },
    model: { type: 'string' },
    'json-mode': { type: 'boolean', default: false },
    rpm: { type: 'string', default: '30' },
    trace: { type: 'string' },
    note: { type: 'string' },
    quiet: { type: 'boolean', default: false },
  })

  let snapshot: Snapshot = SAMPLE_SNAPSHOT
  if (values.snapshot) {
    const parsed = snapshotSchema.parse(readJson(values.snapshot), 'snapshot')
    if (!parsed.ok) return fail(`invalid snapshot:\n${parsed.errors.slice(0, 10).join('\n')}`)
    snapshot = parsed.value
  }

  let issue: Issue | undefined
  if (values['issue-file']) {
    const parsed = issueSchema.parse(readJson(values['issue-file']), 'issue')
    if (!parsed.ok) return fail(`invalid issue file:\n${parsed.errors.join('\n')}`)
    issue = parsed.value
  } else if (values.issue && values.snapshot) {
    // A loaded snapshot's own issue, as the web app's picker offers, never the sample issue with the same number.
    issue = snapshot.issues.find((i) => i.number === Number(values.issue))
    if (!issue) return fail(`no issue #${values.issue} in ${values.snapshot}`)
  } else if (values.issue) {
    issue = SAMPLE_ISSUES.find((i) => i.number === Number(values.issue))
    if (!issue) return fail(`no sample issue #${values.issue}; samples are ${SAMPLE_ISSUES.map((i) => i.number).join(', ')}`)
  } else return fail('--issue or --issue-file is required')

  let model: ModelClient
  if (values.live) {
    const apiKey = process.env.TRIAGE_DESK_API_KEY ?? ''
    if (!apiKey) return fail('--live needs the TRIAGE_DESK_API_KEY environment variable')
    if (!values.model) return fail('--live needs --model')
    model = new HttpModelClient({ baseUrl: values['base-url'], apiKey, model: values.model, jsonMode: values['json-mode'] })
  } else {
    const script = snapshot === SAMPLE_SNAPSHOT && !values['issue-file'] ? SCRIPTS[issue.number] : undefined
    if (!script) return fail('scripted replies exist only for the sample issues on the sample snapshot; use --live for anything else')
    model = new ScriptedModelClient(script)
  }

  const rpm = Number(values.rpm)
  if (!(rpm > 0)) return fail('--rpm must be a positive number')
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())

  const result = await runTriage({
    snapshot,
    issue,
    model,
    ratePerMinute: rpm,
    signal: controller.signal,
    onEvent: (e) => {
      if (!values.quiet) console.error(`[${(e.t / 1000).toFixed(1).padStart(5)}s] ${describe(e)}`)
    },
  })
  if (values.trace) writeFileSync(values.trace, `${JSON.stringify(result.trace, null, 1)}\n`)
  if (!result.ok) {
    console.error(`\nrun failed: ${result.error.name}: ${result.error.message}`)
    for (const d of result.error.details ?? []) console.error(`  - ${d}`)
    return 1
  }
  const markdown = renderMarkdown(result.note)
  if (values.note) writeFileSync(values.note, `${markdown}\n`)
  console.log(`\n${markdown}`)
  return 0
}

function snapshotCommand(argv: string[]): number {
  const { values } = parseOptions(argv, {
    dir: { type: 'string' },
    issues: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string', default: '' },
    out: { type: 'string' },
    'blob-url': { type: 'string' },
    'issues-url': { type: 'string' },
  })
  if (!values.dir || !values.issues || !values.name || !values.out) return fail('snapshot needs --dir, --issues, --name and --out')
  if (!isDirectory(values.dir)) return fail(`--dir ${values.dir} is not a directory`)
  const snap = buildSnapshot({
    name: values.name,
    description: values.description,
    dir: values.dir,
    issues: readJson(values.issues),
    synthetic: false,
    // A snapshot written into the directory it reads must not be read into the next one.
    exclude: [values.out],
    ...(values['blob-url'] ? { blobUrl: values['blob-url'] } : {}),
    ...(values['issues-url'] ? { issuesUrl: values['issues-url'] } : {}),
  })
  writeFileSync(values.out, `${JSON.stringify(snap)}\n`)
  console.log(`wrote ${values.out}: ${snap.files.length} files, ${snap.issues.length} issues, ${snap.labels.length} labels`)
  return 0
}

const [command, ...rest] = process.argv.slice(2)
try {
  if (command === 'run') process.exitCode = await run(rest)
  else if (command === 'snapshot') process.exitCode = snapshotCommand(rest)
  else if (command === undefined || command === '--help' || command === '-h') console.log(USAGE)
  else fail(`unknown command ${JSON.stringify(command)}`)
} catch (err) {
  console.error(`error: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
}
