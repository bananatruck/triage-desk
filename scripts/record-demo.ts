// Records the demo video of the production build: screenshots of the real app in headless Chromium,
// each shown for a set time, with the caption drawn into the same frame below the page (so a caption can
// never be out of step with its frame), plus an SRT sidecar from the same timeline.
// Usage: pnpm build && node scripts/record-demo.ts [outDir]   (default .cache/demo)
// Needs ffmpeg with libx264. Every caption describes what is on screen at that moment.

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { chromium, type Locator, type Page } from 'playwright-core'
import { chromiumPath, serveDist } from './serve.ts'

const outDir = process.argv[2] ?? join(import.meta.dirname, '..', '.cache', 'demo')
const framesDir = join(outDir, 'frames')
rmSync(framesDir, { recursive: true, force: true })
mkdirSync(framesDir, { recursive: true })

const PAGE_W = 1280
const PAGE_H = 640
const SCALE = 1.5 // 1920 x 960 page, plus a 120 px caption bar = 1920 x 1080

interface Frame {
  file: string
  seconds: number
}
interface Cue {
  start: number
  end: number
  text: string
}

const frames: Frame[] = []
const cues: Cue[] = []
let clock = 0

function caption(text: string): void {
  const last = cues.at(-1)
  if (last && last.end < 0) last.end = clock
  cues.push({ start: clock, end: -1, text })
}

/** Frame times are whole 1/12 s steps, the output frame rate, so captions and frames cannot drift apart. */
const FPS = 12
async function shot(seconds: number, name?: string): Promise<string> {
  seconds = Math.max(1, Math.round(seconds * FPS)) / FPS
  const file = join(framesDir, `f${String(frames.length).padStart(4, '0')}.png`)
  const png = await page.screenshot()
  await composer.setContent(composeHtml(png.toString('base64'), cues.at(-1)?.text ?? ''))
  await composer.screenshot({ path: file })
  frames.push({ file, seconds })
  clock += seconds
  // Named scenes are also kept without the caption, as gallery screenshots.
  if (name) writeFileSync(join(outDir, `${name}.png`), png)
  return file
}

/** Draws attention to an element the way a pointer would, since headless recordings have none. */
async function spotlight(target: Locator, on = true): Promise<void> {
  await target.evaluate((el, on) => {
    ;(el as HTMLElement).style.outline = on ? '4px solid #c2410c' : ''
    ;(el as HTMLElement).style.outlineOffset = on ? '3px' : ''
  }, on)
}

async function click(target: Locator, seconds = 1.2): Promise<void> {
  await target.scrollIntoViewIfNeeded()
  await spotlight(target)
  await shot(seconds)
  await spotlight(target, false)
  await target.click()
}

/** Screenshots every `every` seconds of video while the action runs, each frame shown for that long. */
async function during(action: Promise<unknown>, every: number): Promise<void> {
  let done = false
  void action.finally(() => {
    done = true
  })
  while (!done) {
    await shot(every)
    await new Promise((r) => setTimeout(r, every * 1000))
  }
  await action
}

async function selectEvent(text: string): Promise<void> {
  const ev = page.locator('.trace-list button.event', { hasText: text }).first()
  await ev.scrollIntoViewIfNeeded()
  await ev.click()
  await page.locator('.trace-detail').scrollIntoViewIfNeeded()
}

function srtTime(s: number): string {
  const ms = Math.round(s * 1000)
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const sec = Math.floor((ms % 60_000) / 1000)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** One 1920 x 1080 frame: the page screenshot on top, the caption in a dark bar below it. */
function composeHtml(pngBase64: string, text: string): string {
  return `<!doctype html><html><body style="margin:0;width:1920px;height:1080px;background:#202020;overflow:hidden">
<img src="data:image/png;base64,${pngBase64}" style="display:block;width:1920px;height:960px">
<div style="height:120px;display:flex;align-items:center;justify-content:center;padding:0 60px;box-sizing:border-box;color:#fff;font:34px/1.3 'DejaVu Sans',sans-serif;text-align:center">${escapeHtml(text)}</div>
</body></html>`
}

function terminalHtml(lines: string[]): string {
  const esc = escapeHtml
  return `<!doctype html><html><body style="margin:0;background:#0f1720;color:#e6edf3;font:15px/1.45 'DejaVu Sans Mono',monospace;padding:18px 22px">
<pre style="margin:0;white-space:pre-wrap">${lines.map(esc).join('\n')}</pre></body></html>`
}

const { server, url } = await serveDist()
const browser = await chromium.launch({ executablePath: chromiumPath() })
const page: Page = await browser.newPage({ viewport: { width: PAGE_W, height: PAGE_H }, deviceScaleFactor: SCALE })
const composer: Page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })

try {
  await page.goto(`${url}app/`)
  await page.addStyleTag({ content: '.trace-list{max-height:250px}' })

  caption('Triage Desk: an issue triage agent for open source maintainers that shows its work.')
  await shot(4.5, 'scene-start')
  caption('Every claim in its triage note links to the lines or issue it rests on. A checker removes claims the evidence does not support.')
  await shot(5)
  caption('This is the scripted sample: no key, no model call. Hand-written replies go through the real pipeline. The repository is synthetic.')
  await spotlight(page.locator('.banner'))
  await shot(6)
  await spotlight(page.locator('.banner'), false)
  caption('Issue #41 is picked: "Job scheduled for next month runs right away". Run triage.')
  await shot(3.5)
  await click(page.locator('#run'), 1.5)

  caption('The trace fills in live: classify, investigate with tools, duplicates, draft. Each step is validated against a schema.')
  await page.evaluate(() => window.scrollTo(0, 0))
  await during(page.locator('.status', { hasText: 'Done:' }).waitFor({ timeout: 90_000 }), 0.8)
  await shot(2)

  caption('The note: kind, component, and labels taken only from the repository\'s own label set.')
  await page.locator('#note').evaluate((el) => el.scrollIntoView())
  await shot(4.5, 'note-top')
  caption('Findings F1 to F4, each checked against its evidence. Every evidence button opens what it cites.')
  await page.locator('.note .claims').scrollIntoViewIfNeeded()
  await shot(4.5)
  await click(page.locator('.note .evidence-link').first(), 1.2)
  await page.locator('dialog.evidence[open]').waitFor()
  caption('F1 cites src/scheduler.ts lines 13 to 21. The cited lines are highlighted, and the quote is marked.')
  await shot(6, 'evidence')
  await page.keyboard.press('Escape')

  caption('Duplicate of #27, backed by a quote from #27. The draft reply may cite only verified claims, like [D1] and [F3].')
  await page.locator('.note .dups').scrollIntoViewIfNeeded()
  await shot(6.5, 'duplicates-reply')
  caption('The reply is checked too: every code name, number and issue in it must come from a claim it cites, so "30 days" cites [F4].')
  await page.locator('.note blockquote.reply').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot(6, 'reply-check')
  caption('What the checker caught: F3 claimed a MAX_DELAY cap. The quote is not in lines 13 to 17, and MAX_DELAY is not there either.')
  await page.locator('.note details.rejected').scrollIntoViewIfNeeded()
  await shot(7, 'checker-caught')

  caption('Step through the trace. The first call got HTTP 429 (a scripted fault); the client waited the Retry-After time, 2 seconds.')
  await selectEvent('rate limited')
  await shot(6.5, 'trace-retry')
  caption('The first classify reply said kind "defect". The schema rejected it and sent the exact error back.')
  await selectEvent('classify: reply to call 1')
  await shot(4)
  await selectEvent('reply rejected')
  await shot(4.5)
  caption('Tool calls run for real: search_code ranks windows of the repository with BM25 and returns numbered lines.')
  await selectEvent('search_code ->')
  await shot(6, 'trace-tool')
  caption('The checker\'s reasons for F3 went back to the model, which read #27 and replaced F3 with a claim that passes.')
  await selectEvent('claim F3 REJECTED')
  await shot(5)
  await selectEvent('get_issue ->')
  await shot(3.5)
  await selectEvent('claim F3 VERIFIED')
  await shot(3.5)

  caption('Issue #43 shows the draft checks: a label the repository lacks is rejected, then a reply naming an uncited file.')
  await page.locator('#issue-43').scrollIntoViewIfNeeded()
  await page.locator('#issue-43').check()
  await shot(3.5)
  await page.locator('#run').click()
  await page.evaluate(() => window.scrollTo(0, 0))
  await during(page.locator('.status', { hasText: 'Done:' }).waitFor({ timeout: 90_000 }), 1)
  await selectEvent('reply rejected')
  caption('Schema: "backoff" is not one of the repository\'s labels.')
  await shot(4.5)
  await selectEvent('draft: reply fails')
  caption('Reply checker: the reply names src/queue.ts, but no claim it cites rests on that file. It goes back to the model.')
  await shot(6, 'trace-reply-check')
  await selectEvent('draft: reply passes')
  caption('The rewritten reply names only what its cited claims back, and passes. A reply that still failed would be marked "Do not post as is".')
  await shot(6)

  // The command line, captured from a real run of the same pipeline.
  const cli = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli', 'main.ts'), 'run', '--issue', '41'], { encoding: 'utf8' })
  if (cli.status !== 0) throw new Error(`the command line run failed: ${cli.stderr}`)
  const traceLines = cli.stderr.trimEnd().split('\n')
  const noteLines = cli.stdout.trim().split('\n')
  await page.setContent(terminalHtml(['$ node src/cli/main.ts run --issue 41', ...traceLines.slice(0, 24), '...']))
  caption('The same pipeline from the command line: node src/cli/main.ts run --issue 41. It prints the trace as it runs...')
  await shot(5.5, 'cli-trace')
  await page.setContent(terminalHtml(['...', ...traceLines.slice(-3), '', ...noteLines.slice(0, 22), '...']))
  caption('...and the note as Markdown, with the scripted label at the top. Live runs read the key from an environment variable.')
  await shot(5.5, 'cli-note')

  await page.goto(`${url}app/`)
  await page.locator('#mode-live').check()
  await page.locator('#base-url').scrollIntoViewIfNeeded()
  caption('Live mode: any OpenAI-compatible endpoint with your own key, held in the tab\'s memory and sent only to that endpoint.')
  await shot(6, 'live-mode')
  caption('Limits: the checker proves each quote is where it is cited and that names and numbers match. It does not prove the reasoning.')
  await page.locator('footer').scrollIntoViewIfNeeded()
  await shot(6)
  caption('No live model run is shown in this video. Code, tests and the limits are at github.com/bananatruck/triage-desk (MIT).')
  await page.goto(`${url}app/`)
  await shot(6)
} finally {
  await browser.close()
  server.close()
}

const last = cues.at(-1)
if (last) last.end = clock
writeFileSync(join(outDir, 'demo.srt'), cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n'))
// The concat demuxer reads each file name relative to the list's own folder, so the list holds bare names
// (frames live beside it), which works for a relative outDir too. It only honours a duration when another
// entry follows, so the last frame is listed once more, and -t below ends the video exactly at the timeline's end.
const list = frames.map((f) => `file '${basename(f.file)}'\nduration ${f.seconds}`)
const lastFrame = frames.at(-1)
if (lastFrame) list.push(`file '${basename(lastFrame.file)}'\nduration ${1 / FPS}`)
writeFileSync(join(framesDir, 'list.txt'), `${list.join('\n')}\n`)
execFileSync(
  'ffmpeg',
  [
    '-y',
    '-loglevel', 'error',
    '-f', 'concat', '-safe', '0', '-i', join(framesDir, 'list.txt'),
    '-t', clock.toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '30', '-r', String(FPS), '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    join(outDir, 'demo.mp4'),
  ],
  { stdio: 'inherit' },
)
console.log(`wrote ${join(outDir, 'demo.mp4')} (${clock.toFixed(1)} s, ${frames.length} frames, ${cues.length} captions)`)
