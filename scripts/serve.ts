// Serves dist/ under /triage-desk/, the path GitHub Pages uses, for the browser smoke test and the demo recording.

import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { extname, isAbsolute, join, relative, sep } from 'node:path'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
}

export const BASE = '/triage-desk/'

/**
 * The file under `root` a request path names, or undefined when the path is outside the base, is not valid
 * percent-encoding, or leads outside `root` (checked as a directory boundary, so dist-private is outside dist).
 */
export function fileFor(root: string, requestPath: string): string | undefined {
  let path: string
  try {
    path = decodeURIComponent(new URL(requestPath, 'http://x').pathname)
  } catch {
    return undefined
  }
  if (!path.startsWith(BASE)) return undefined
  const file = join(root, path.slice(BASE.length))
  const rel = relative(root, file)
  // Only a leading parent segment leaves root; a name such as ..assets stays inside it.
  const leaves = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
  return leaves ? undefined : file
}

/**
 * The file to send for a request path: the file itself, or the index.html of a folder (as GitHub Pages serves
 * /app/ from app/index.html). Undefined, answered with 404 as Pages does, when nothing matches or fileFor refuses
 * it, so a page that links to a missing asset logs an error the smoke test reports.
 */
export function resolveFile(root: string, requestPath: string): string | undefined {
  const file = fileFor(root, requestPath)
  if (file === undefined || !existsSync(file)) return undefined
  if (!statSync(file).isDirectory()) return file
  const index = join(file, 'index.html')
  return existsSync(index) ? index : undefined
}

export function serveDist(port = 0): Promise<{ server: Server; url: string }> {
  const root = join(import.meta.dirname, '..', 'dist')
  if (!existsSync(join(root, 'index.html'))) throw new Error('dist/index.html is missing; run the build first')
  const server = createServer((req, res) => {
    const file = resolveFile(root, req.url ?? '/')
    if (file === undefined) {
      res.writeHead(404).end()
      return
    }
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
