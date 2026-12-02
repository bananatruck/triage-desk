// Browser smoke test of the production build at desktop and phone widths, keyboard only where it matters.
// Usage: pnpm build && pnpm smoke   (CHROMIUM_PATH may point at any Chromium or Chrome binary)

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { SAMPLE_SNAPSHOT, SCRIPTS } from '../src/samples/index.ts'
import { chromiumPath, serveDist } from './serve.ts'

const outDir = join(import.meta.dirname, '..', '.cache', 'smoke')
mkdirSync(outDir, { recursive: true })

function check(cond: unknown, message: string): void {
  if (!cond) throw new Error(`smoke check failed: ${message}`)
  console.log(`ok - ${message}`)
}

async function scenario(page: Page, url: string, width: number): Promise<void> {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.goto(url)
  check((await page.locator('.banner').innerText()).includes('Scripted sample'), `${width}px: the scripted-sample banner is shown`)

  // Keyboard only: focus the Run button and press Enter.
  await page.locator('#run').focus()
  await page.keyboard.press('Enter')
  // The status line is the live region: it announces a claim the checker rejects while the run goes on.
  await page.locator('.status', { hasText: 'rejected by the checker' }).waitFor({ timeout: 60_000 })
  check(true, `${width}px: the status line announces a claim rejected by the checker during the run`)
  check((await page.locator('.trace-detail[aria-live]').count()) === 0, `${width}px: the trace detail, redrawn on every event, is not a live region`)
  await page.locator('.status', { hasText: 'Done:' }).waitFor({ timeout: 60_000 })
  check((await page.locator('.status').innerText()).includes('4 verified findings; 1 claim sent back by the checker, 0 dropped'), `${width}px: sample #41 ends with 4 verified findings and 1 claim sent back`)
  check((await page.locator('.note .claim.verified').count()) === 5, `${width}px: 4 findings and 1 duplicate claim are shown as checked`)
  check((await page.locator('.note .claim.rejected').count()) === 1, `${width}px: the claim sent back is shown as rejected`)
  check((await page.locator('.trace-list .event.bad').count()) >= 2, `${width}px: the trace shows the rejected reply and the rejected claim`)
  await page.screenshot({ path: join(outDir, `note-${width}.png`), fullPage: true })

  // Evidence opens in a dialog with the cited lines highlighted, and Escape closes it.
  const link = page.locator('.note .evidence-link').first()
  await link.focus()
  await page.keyboard.press('Enter')
  await page.locator('dialog.evidence[open]').waitFor()
  check((await page.locator('dialog tr.cited').count()) === 9, `${width}px: F1 evidence highlights lines 13 to 21`)
  check((await page.locator('dialog mark').innerText()) === '}, delayMs)', `${width}px: the quote is marked inside the cited lines`)
  await page.screenshot({ path: join(outDir, `evidence-${width}.png`) })
  await page.keyboard.press('Escape')
  check((await page.locator('dialog.evidence[open]').count()) === 0, `${width}px: Escape closes the evidence dialog`)
  check(await link.evaluate((el) => el === document.activeElement), `${width}px: focus returns to the evidence button after Escape`)
  await page.keyboard.press('Enter')
  await page.locator('dialog.evidence[open]').waitFor()
  await page.locator('dialog .close').focus()
  await page.keyboard.press('Enter')
  check(await link.evaluate((el) => el === document.activeElement), `${width}px: focus returns to the evidence button after Close`)

  // The file inputs are visually hidden behind their labels; a keyboard user must still see where focus is.
  for (const id of ['load-run', 'load-snapshot']) {
    await page.locator(`#${id}`).focus()
    const outline = await page.locator(`label[for="${id}"]`).evaluate((el) => getComputedStyle(el).outlineStyle)
    check(outline === 'solid', `${width}px: focusing #${id} outlines its label`)
  }

  // Step the trace.
  const before = await page.locator('.position').innerText()
  await page.locator('.trace-controls button', { hasText: 'Previous' }).click()
  check((await page.locator('.position').innerText()) !== before, `${width}px: Previous moves through the trace`)

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  check(overflow <= 0, `${width}px: no horizontal scrolling`)
  check(errors.length === 0, `${width}px: no page errors (${errors.join(' | ')})`)
}

// Live mode in the browser, against a fake endpoint that serves the hand-written replies for #42.
// This checks the browser wiring (form, key header, request shape), not any real provider.
async function liveScenario(page: Page, url: string): Promise<void> {
  const replies = SCRIPTS[42]!.flatMap((e) => ('reply' in e ? [e.reply] : []))
  let authorization = ''
  await page.route('https://fake-endpoint.test/v1/chat/completions', async (route) => {
    authorization = route.request().headers().authorization ?? ''
    const content = replies.shift()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
    })
  })
  await page.goto(url)
  await page.locator('#issue-42').check()
  await page.locator('#mode-live').check()
  await page.locator('#base-url').fill('https://fake-endpoint.test/v1')
  await page.locator('#model').fill('fake-model')
  await page.locator('#api-key').fill('smoke-key')
  check((await page.locator('.banner').innerText()).startsWith('Live:'), 'live: the banner switches to live')
  await page.locator('#run').click()
  await page.locator('.status', { hasText: 'Done:' }).waitFor({ timeout: 60_000 })
  check(authorization === 'Bearer smoke-key', 'live: the key is sent as the Authorization header')
  check((await page.locator('.note .flag').innerText()) === 'Live run: fake-model at fake-endpoint.test', 'live: the note names the endpoint and model')
  check((await page.locator('.trace-list').innerText()).includes('50 input and 25 output tokens'), 'live: token usage is summed in the trace')

  // Loading a snapshot of another repository switches the picker to its open issues.
  const file = join(outDir, 'my-repo.snapshot.json')
  writeFileSync(file, JSON.stringify({ ...SAMPLE_SNAPSHOT, name: 'my-repo', synthetic: false }))
  await page.locator('#load-snapshot').setInputFiles(file)
  await page.locator('.status', { hasText: 'Loaded my-repo' }).waitFor()
  check((await page.locator('.banner').innerText()).includes('your snapshot of my-repo'), 'snapshot: the banner names the loaded repository')
  check((await page.locator('#issue-33').count()) === 1 && (await page.locator('#issue-41').count()) === 0, 'snapshot: the picker lists its open issues')
}

const { server, url } = await serveDist()
const browser = await chromium.launch({ executablePath: chromiumPath() })
try {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    const page = await browser.newPage({ viewport: { width, height } })
    await scenario(page, url, width)
    await page.close()
  }
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await liveScenario(page, url)
  await page.close()
  console.log('smoke passed')
} finally {
  await browser.close()
  server.close()
}
