import { arr, bool, int, obj, oneOf, optional, str, tagged, literal, type Infer } from './schema.ts'

/** Longest issue body a snapshot holds; the snapshot builder cuts longer ones. */
export const MAX_ISSUE_BODY = 20_000

export const issueSchema = obj({
  number: int({ min: 1 }),
  title: str({ min: 1, max: 300 }),
  body: str({ max: MAX_ISSUE_BODY }),
  state: oneOf(['open', 'closed'] as const),
  labels: arr(str({ min: 1, max: 60 })),
})
export type Issue = Infer<typeof issueSchema>

export const labelSchema = obj({ name: str({ min: 1, max: 60 }), description: str({ max: 200 }) })
export type Label = Infer<typeof labelSchema>

export const sourceFileSchema = obj({ path: str({ min: 1, max: 300 }), text: str({ max: 400_000 }) })
export type SourceFile = Infer<typeof sourceFileSchema>

/** Everything the pipeline may read: files at one revision, earlier issues and the label set. */
export const snapshotSchema = obj({
  name: str({ min: 1, max: 100 }),
  description: str({ max: 500 }),
  /** True when the repository and issues were written as sample data. Shown on screen when true. */
  synthetic: bool(),
  /** Base for links to file lines, for example https://github.com/owner/repo/blob/<sha>. */
  blobUrl: optional(str({ pattern: /^https:\/\/\S+$/ })),
  /** Base for links to issues, for example https://github.com/owner/repo/issues. */
  issuesUrl: optional(str({ pattern: /^https:\/\/\S+$/ })),
  files: arr(sourceFileSchema, { max: 2_000 }),
  issues: arr(issueSchema, { max: 5_000 }),
  labels: arr(labelSchema, { max: 200 }),
})
export type Snapshot = Infer<typeof snapshotSchema>

const LINE = int({ min: 1, max: 1_000_000 })
export const evidenceSchema = tagged('kind', {
  file: obj({ kind: literal('file'), path: str({ min: 1, max: 300 }), startLine: LINE, endLine: LINE, quote: str({ min: 1, max: 600 }) }),
  issue: obj({ kind: literal('issue'), number: int({ min: 1 }), quote: str({ min: 1, max: 600 }) }),
})
export type Evidence = Infer<typeof evidenceSchema>

export const claimSchema = obj({
  id: str({ min: 1, max: 20, pattern: /^[A-Za-z][A-Za-z0-9_-]*$/ }),
  text: str({ min: 1, max: 400 }),
  evidence: arr(evidenceSchema, { min: 1, max: 3 }),
})
export type Claim = Infer<typeof claimSchema>

export const ISSUE_KINDS = ['bug', 'feature', 'question', 'docs', 'other'] as const
export type IssueKind = (typeof ISSUE_KINDS)[number]

export interface CheckVerdict {
  claimId: string
  ok: boolean
  reasons: string[]
}

export interface CheckedClaim {
  claim: Claim
  step: StepName
  verdict: CheckVerdict
}

export const STEP_NAMES = ['classify', 'investigate', 'duplicates', 'draft'] as const
export type StepName = (typeof STEP_NAMES)[number]
