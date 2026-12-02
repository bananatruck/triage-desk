// Serves dist/ under /triage-desk/, the path GitHub Pages uses, for the browser smoke test and the demo recording.

import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { extname, join, normalize } from 'node:path'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

export const BASE = '/triage-desk/'

export function serveDist(port = 0): Promise<{ server: Server; url: string }> {
  const root = join(import.meta.dirname, '..', 'dist')
  if (!existsSync(join(root, 'index.html'))) throw new Error('dist/index.html is missing; run the build first')
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    if (!path.startsWith(BASE)) {
      res.writeHead(404).end()
      return
    }
    let file = normalize(join(root, path.slice(BASE.length)))
    if (!file.startsWith(root)) {
      res.writeHead(403).end()
      return
    }
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html')
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    createReadStream(file).pipe(res)
  })
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address()
      const p = typeof addr === 'object' && addr ? addr.port : port
      resolve({ server, url: `http://127.0.0.1:${p}${BASE}` })
    })
  })
}

export function chromiumPath(): string {
  const fromEnv = process.env.CHROMIUM_PATH
  if (fromEnv) return fromEnv
  for (const p of ['/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p
  }
  throw new Error('no Chromium found; set CHROMIUM_PATH')
}
