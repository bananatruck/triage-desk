import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Label, Snapshot } from '../core/types.ts'
import { buildSnapshot } from './snapshot.ts'

export const SAMPLE_DIR = join(import.meta.dirname, '..', '..', 'samples', 'ferryq')

export function sampleSnapshot(): Snapshot {
  const read = (f: string) => JSON.parse(readFileSync(join(SAMPLE_DIR, f), 'utf8')) as unknown
  return buildSnapshot({
    name: 'ferryq',
    description: 'a small in-process job queue for Node.js with retries, backoff and delayed jobs (synthetic sample repository)',
    dir: join(SAMPLE_DIR, 'repo'),
    issues: read('issues.json'),
    labels: read('labels.json') as Label[],
    synthetic: true,
  })
}
