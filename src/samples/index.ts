import snapshotJson from '../data/ferryq.snapshot.json' with { type: 'json' }
import newIssuesJson from '../data/ferryq.new-issues.json' with { type: 'json' }
import { arr, type Result } from '../core/schema.ts'
import { issueSchema, snapshotSchema, type Issue, type Snapshot } from '../core/types.ts'
import { SCRIPTS } from './scripts.ts'

function must<T>(r: Result<T>, what: string): T {
  if (!r.ok) throw new Error(`bundled ${what} is invalid: ${r.errors.join('; ')}`)
  return r.value
}

/** The synthetic ferryq repository, validated on load like any other snapshot. */
export const SAMPLE_SNAPSHOT: Snapshot = must(snapshotSchema.parse(snapshotJson), 'snapshot')
export const SAMPLE_ISSUES: Issue[] = must(arr(issueSchema).parse(newIssuesJson), 'sample issues')
export { SCRIPTS }
