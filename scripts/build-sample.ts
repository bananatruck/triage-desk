// Regenerates src/data/ferryq.snapshot.json from samples/ferryq with the same code the CLI uses.
// The test suite fails if the committed file differs from what this produces.

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sampleSnapshot } from '../src/cli/sample.ts'

const out = join(import.meta.dirname, '..', 'src', 'data', 'ferryq.snapshot.json')
writeFileSync(out, `${JSON.stringify(sampleSnapshot(), null, 1)}\n`)
const issues = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'samples', 'ferryq', 'new-issues.json'), 'utf8')) as unknown
writeFileSync(join(import.meta.dirname, '..', 'src', 'data', 'ferryq.new-issues.json'), `${JSON.stringify(issues, null, 1)}\n`)
console.log(`wrote ${out}`)
