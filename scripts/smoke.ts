// Browser smoke test of the production build at desktop and phone widths, keyboard only where it matters.
// Usage: pnpm build && pnpm smoke   (CHROMIUM_PATH may point at any Chromium or Chrome binary)

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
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

  // Step the trace.
  const before = await page.locator('.position').innerText()
  await page.locator('.trace-controls button', { hasText: 'Previous' }).click()
  check((await page.locator('.position').innerText()) !== before, `${width}px: Previous moves through the trace`)

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  check(overflow <= 0, `${width}px: no horizontal scrolling`)
  check(errors.length === 0, `${width}px: no page errors (${errors.join(' | ')})`)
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
  console.log('smoke passed')
} finally {
  await browser.close()
  server.close()
}
